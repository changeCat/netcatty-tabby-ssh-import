import { coverage } from './planner.mjs';
import { inGroup, selectionFile } from './selection.mjs';

const storageKey = 'previewHostBindings';
const identity = host => JSON.stringify([host.group || '', host.label, host.hostname, host.username, host.port ?? 22]);

const keepPrefix = 'keep.';
const keyReviewPrefix = 'keyReview.';
const canKeep = row => ['manual', 'rename'].includes(row.action) && row.targets.length === 1;
async function digest(value) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
  return [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');
}
const decisionKey = async row => keepPrefix + await digest(JSON.stringify([identity(row.host), identity(row.targets[0])]));
const keyReviewKey = async row => keyReviewPrefix + await digest(identity(row.host));
const keyVersion = row => digest(JSON.stringify(row.host.keyPaths ?? []));

async function loadKeyReviews(storage, plan) {
  const saved = new Set(Array.from(await storage.keys({ prefix: keyReviewPrefix })).filter(key => key.startsWith(keyReviewPrefix)));
  await Promise.all(plan.rows.filter(row => row.action === 'same' || canKeep(row)).map(async row => {
    const key = saved.size ? await keyReviewKey(row) : null;
    if (key && saved.has(key)) row.keyIgnored = (await storage.get(key)) === (await keyVersion(row));
    else if (row.host.keyPaths?.length) row.keyIgnored = false;
  }));
  return plan;
}

export async function markKept(storage, plan) {
  const keys = new Set(Array.from(await storage.keys({ prefix: keepPrefix })).filter(key => key.startsWith(keepPrefix)));
  if (!keys.size) return plan;
  await Promise.all(plan.rows.filter(canKeep).map(async row => {
    row.kept = keys.has(await decisionKey(row));
  }));
  return plan;
}

async function resolve(context, tokens) {
  const hosts = [];
  for (let i = 0; i < tokens.length; i += 100) {
    const batch = await context.vault.resolveHostBindings({ hostBindingTokens: tokens.slice(i, i + 100) });
    hosts.push(...batch.hosts.filter(host => host.status === 'available' && host.metadata));
  }
  return hosts;
}

export function createVaultPreview(context, readConfig, makePlan) {
  let applying = false;
  async function preview(replace = false, authorize = false) {
    const source = await readConfig(replace);
    if (!source) return null;
    let tokens = await context.storage.get(storageKey) ?? [];
    if (authorize) {
      const choice = await context.vault.selectHosts({ durable: true, title: '共享主机以供以后预览。可按组选择全部成员，也可分批补充。' });
      if (choice.cancelled) return null;
      const extra = choice.hosts.map(host => host.hostBindingToken);
      if (extra.some(token => !token)) throw new Error('当前客户端未返回长期主机授权，请使用主机库的导入窗口核对。');
      tokens = [...new Set([...tokens, ...extra])];
      await context.storage.set(storageKey, tokens);
    }
    const available = await resolve(context, tokens);
    if (authorize && available.length < tokens.length) {
      await context.storage.set(storageKey, available.map(host => host.hostBindingToken));
    }
    const selected = available.map(host => host.metadata);
    let rootComplete = false;
    if (authorize && source.hosts.some(host => !host.group)) {
      const count = selected.filter(host => !host.group).length;
      rootComplete = await context.ui.confirm({ title: '核对未分组主机', message: '已共享 ' + count + ' 台未分组主机。这是目前全部未分组主机吗？', confirmLabel: '是，本次按此核对', cancelLabel: '待核对' });
    }
    const { groups } = await context.vault.listGroups();
    const plan = await markKept(context.storage, makePlan(source, { groups, selected, complete: coverage(groups, selected, rootComplete) }));
    return loadKeyReviews(context.storage, plan);
  }

  preview.authorize = () => preview(false, true);
  preview.saveSelection = async selection => {
    const file = await context.ui.saveFile({ title: '保存所选主机与分组', defaultName: 'Tabby-所选变更.yaml',
      data: selectionFile(selection), encoding: 'utf8' });
    if (file.cancelled) return false;
    await context.ui.closeFileHandle(file.handleId);
    return true;
  };
  preview.setKept = async (row, keep) => {
    if (!canKeep(row)) throw new Error('请先核对匹配的主机。');
    const key = await decisionKey(row);
    if (keep) await context.storage.set(key, true);
    else await context.storage.delete(key);
  };
  preview.copyField = (row, key) => {
    if (row.action !== 'manual' || !['label', 'hostname', 'port', 'username'].includes(key)) throw new Error('请选择一个有差异的连接字段。');
    return context.clipboard.writeText(String(row.host[key]), '复制 Tabby 配置值');
  };
  preview.copyKeyPath = (row, path) => {
    if (!row.host.keyPaths?.includes(path)) throw new Error('请选择此主机的本地密钥路径。');
    return context.clipboard.writeText(path, '复制本地密钥文件路径');
  };
  preview.setKeyIgnored = async (row, ignored) => {
    if (typeof row.keyIgnored !== 'boolean') throw new Error('请选择已有主机的密钥核对项。');
    const key = await keyReviewKey(row);
    if (ignored) await context.storage.set(key, await keyVersion(row));
    else await context.storage.delete(key);
    row.keyIgnored = ignored;
  };
  preview.apply = async (row, allowedGroups, reauthorizeGroup = false) => {
    if (applying) throw new Error('正在应用另一项变更。');
    if (!['add', 'rename'].includes(row.action)) throw new Error('此项需要在主机库手动核对。');
    applying = true;
    try {
      let fresh = await preview();
      if (!fresh) throw new Error('已取消读取配置。');
      if (!row.host.group) throw new Error('请使用主机库的批量导入窗口核对未分组主机。');
      const findRow = plan => plan.rows.find(item => identity(item.host) === identity(row.host));
      if (reauthorizeGroup && findRow(fresh)?.action === 'incomplete') {
        fresh = await preview.authorize();
        if (!fresh) return false;
      }
      const match = findRow(fresh);
      if (!match || match.action !== row.action || match.kept || (row.action === 'rename' && identity(match.targets[0]) !== identity(row.targets[0]))) {
        throw new Error('配置、主机或授权范围已有变化，请重新预览。');
      }
      let request = { draft: { ...match.host } };
      if (row.action === 'add' && (row.host.keyPaths?.length || match.host.keyPaths?.length)) {
        throw new Error('带本地密钥的主机请通过批量导入应用，请重新预览。');
      }
      if (allowedGroups && fresh.newGroups.some(path => inGroup(match.host.group, path) && !allowedGroups.has(path))) {
        throw new Error('目标分组已有变化，请重新预览。');
      }
      if (row.action === 'rename') {
        const choice = await context.vault.selectHosts({ title: '请选择要改名的主机：' + match.targets[0].label });
        if (choice.cancelled) return false;
        const [chosen] = choice.hosts;
        if (choice.hosts.length !== 1 || chosen.metadata.protocol !== 'ssh' || identity(chosen.metadata) !== identity(match.targets[0])) {
          throw new Error('所选主机与预览不一致，请重新预览。');
        }
        request = { target: chosen.target, expectedRevision: chosen.target.revision, draft: { label: match.host.label } };
      }
      const result = await context.vault.requestHostDraft(request);
      return !result.cancelled && result.status === 'saved';
    } finally { applying = false; }
  };
  return preview;
}
