import { load, JSON_SCHEMA } from './yaml.mjs';
import { readProfiles, compare, coverage, describe, reviewLine } from './planner.mjs';
import { createConfigReader } from './config-file.mjs';

import { createVaultPreview, markKept } from './vault-preview.mjs';

const id = 'io.github.netcatty-tabby-ssh-import';
const limit = 8 * 1024 * 1024;
const cut = (text, size) => Array.from(text).slice(0, size).join('');
function parse(text) {
  let config;
  try { config = load(text, { schema: JSON_SCHEMA }); }
  catch { throw new Error('YAML 解析失败。请选择有效的 Tabby config.yaml。'); }
  const source = readProfiles(config);
  if (Object.hasOwn(config, 'netcattySelectedGroups')) {
    if (!Array.isArray(config.netcattySelectedGroups) || !config.netcattySelectedGroups.every(path => typeof path === 'string')) {
      throw new Error('所选导入文件的分组清单无效，请重新预览。');
    }
    source.allowedGroups = new Set(config.netcattySelectedGroups);
  }
  return source;
}

async function readStream(input) {
  const reader = await input;
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const parts = [];
  let bytes = 0;
  for (;;) {
    const chunk = await reader.read();
    if (chunk === null) break;
    bytes += chunk.byteLength;
    if (bytes > limit) throw new Error('配置超过 8 MiB，请提供仅含 SSH 配置和分组的副本。');
    parts.push(decoder.decode(chunk, { stream: true }));
  }
  return parts.join('') + decoder.decode();
}

async function inventory(context, hosts) {
  const paths = new Set(hosts.map(host => host.group));
  const first = (await context.vault.listGroups()).groups;
  let rootMode;
  if (paths.has('')) {
    rootMode = await context.ui.quickPick('Netcatty 当前未分组的主机', [
      { id: 'select', label: '有未分组主机，在下一步选择全部未分组主机' },
      { id: 'empty', label: '我已核对，当前没有未分组主机' },
      { id: 'skip', label: '暂不处理未分组主机' },
    ]);
    if (!rootMode) throw new Error('已取消核对。');
  }
  let selected = [];
  if (rootMode === 'select' || first.some(g => paths.has(g.path) && g.hostCount > 0)) {
    const result = await context.vault.selectHosts({ title: '勾选目标组内全部已有主机，含其他协议；可以只选择本次要处理的组' });
    if (result.cancelled) throw new Error('已取消主机选择。');
    selected = result.hosts.map(({ metadata, target }) => ({
      label: metadata.label, hostname: metadata.hostname, port: metadata.port,
      username: metadata.username, protocol: metadata.protocol, group: metadata.group, target,
    }));
  }
  const rootCount = selected.filter(h => !h.group).length;
  let rootComplete = rootMode === 'empty' && rootCount === 0;
  if (rootMode === 'select' && rootCount) {
    rootComplete = await context.ui.confirm({ title: '核对未分组主机', message: '已选择 ' + rootCount + ' 台未分组主机。是否包含全部未分组主机？', confirmLabel: '已选全部', cancelLabel: '跳过未分组' });
  }
  const groups = (await context.vault.listGroups()).groups;
  return { groups, selected, complete: coverage(groups, selected, rootComplete) };
}

async function plan(context, source) {
  return markKept(context.storage, makePlan(source, await inventory(context, source.hosts)));
}

function makePlan(source, { groups, selected, complete }) {
  const rows = compare(source.hosts, selected, complete);
  const notices = [...source.notices];
  for (const row of rows) {
    const notice = source.importKeyNotices.get(row.host);
    if (row.action === 'add' && notice) notices.push(notice);
  }
  const known = new Set(groups.map(group => group.path));
  const missing = source.groupPaths.filter(path => !known.has(path));
  if (source.allowedGroups && missing.some(path => !source.allowedGroups.has(path))) {
    throw new Error('勾选时已存在的分组现已缺失，请重新预览并选择要创建的分组。');
  }
  if (groups.length >= 1000) return { rows, newGroups: [], notices: [...notices, ...missing.map(path => '分组清单达到客户端上限，请手动核对：' + path)] };
  return { rows, newGroups: missing, notices };
}

function records({ rows, newGroups, notices }) {
  const result = newGroups.map(path => ({ type: 'draft', draft: { kind: 'group', value: { path } } }));
  const keyIds = new Map();
  for (const row of rows) {
    if (row.action === 'add') {
      const { group, keyPaths, ...fields } = row.host;
      const keyPath = keyPaths?.[0];
      if (keyPath && !keyIds.has(keyPath)) {
        const id = 'tabby-key-' + keyIds.size;
        const name = keyPath.split(/[\\/]/).pop() || 'SSH 密钥';
        // Netcatty uses ED25519 as its default display type for file references.
        const type = /rsa/i.test(name) ? 'RSA' : /ecdsa/i.test(name) ? 'ECDSA' : 'ED25519';
        result.push({ type: 'draft', draft: { kind: 'key', value: { id, label: cut(name, 512), type, filePath: keyPath } } });
        keyIds.set(keyPath, id);
      }
      result.push({ type: 'draft', draft: { kind: 'host', value: {
        ...fields, protocol: 'ssh', ...(group ? { group } : {}), ...(keyPath ? { identityFileId: keyIds.get(keyPath) } : {}),
      } } });
    } else if (row.action !== 'same' && !row.kept) {
      result.push({ type: 'warning', message: cut(reviewLine(row), 2000) });
    }
  }
  for (const message of notices) result.push({ type: 'warning', message: cut(message, 2000) });
  return result;
}

export default {
  activate(context, registerPreview) {
    const readConfig = createConfigReader(context, parse);
    if (registerPreview) registerPreview(createVaultPreview(context, readConfig, makePlan));
    const importer = {
      detect: ({ payload }) => ({
        confidence: /\.ya?ml$/i.test(payload.fileName ?? '') ? 1 : 0.25, format: 'Tabby SSH',
      }),
      async parse(invocation) {
        const data = await plan(context, parse(await readStream(invocation.input)));
        const output = records(data);
        const encoder = new TextEncoder();
        for (const record of output) {
          await invocation.output.write(encoder.encode(JSON.stringify(record) + '\n'));
        }
        await invocation.output.end();
        const warnings = output.filter(record => record.type === 'warning').length;
        return { parsed: output.length - warnings, warnings, errors: 0 };
      },
    };
    context.subscriptions.add(context.providers.register(id + '.import', 'importer', importer));
    context.subscriptions.add(context.commands.registerCommand(id + '.review', async () => {
      const source = await readConfig();
      if (!source) return;
      const data = await plan(context, source);
      const counts = key => data.rows.filter(row => row.action === key).length;
      const pending = data.rows.filter(row => !row.kept && !['same', 'add'].includes(row.action));
      const summary = '已保留 Netcatty ' + data.rows.filter(row => row.kept).length + ' · 可新增 ' + counts('add') + ' · 已存在 ' + counts('same') + ' · 待核对 ' + (pending.length + data.notices.length);
      const items = [
        { id: 'report', label: '保存完整核对清单', description: '包含新旧连接字段、冲突和待手动更新项目' },
        ...pending.filter(row => row.action === 'rename').slice(0, 49).map(row => ({
          id: String(data.rows.indexOf(row)), label: cut('确认改名：' + row.targets[0].label + ' → ' + row.host.label, 500),
          description: cut(describe(row.host), 500),
        })),
      ];
      const action = await context.ui.quickPick(summary, items);
      if (!action) return;
      if (action === 'report') {
        const lines = [summary, ...data.newGroups.map(g => '新增分组｜' + g), ...data.notices,
          ...data.rows.map(row => ['same','add'].includes(row.action) ? (row.action === 'add' ? '可新增｜' : '已存在｜') + describe(row.host) : (row.kept ? '已保留 Netcatty｜' : '') + reviewLine(row))];
        const saved = await context.ui.saveFile({ title: '保存 SSH 核对清单', defaultName: 'Tabby-SSH-核对清单.txt', data: lines.join('\n') + '\n', encoding: 'utf8' });
        if (!saved.cancelled) await context.ui.closeFileHandle(saved.handleId);
      } else {
        const row = data.rows[Number(action)];
        if (row?.action !== 'rename') return;
        const target = row.targets[0].target;
        await context.vault.requestHostDraft({ target, expectedRevision: target.revision, draft: { label: row.host.label } });
      }
    }));
  },
};
