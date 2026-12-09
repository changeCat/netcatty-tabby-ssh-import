import { coverage } from './planner.mjs';

const storageKey = 'previewHostBindings';
const identity = host => JSON.stringify([host.group || '', host.label, host.hostname, host.username, host.port ?? 22]);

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
    return makePlan(source, { groups, selected, complete: coverage(groups, selected, rootComplete) });
  }

  preview.authorize = () => preview(false, true);
  preview.apply = async (row) => {
    if (applying) throw new Error('正在应用另一项变更。');
    if (!['add', 'rename'].includes(row.action)) throw new Error('此项需要在主机库手动核对。');
    applying = true;
    try {
      const fresh = await preview();
      if (!fresh) throw new Error('已取消读取配置。');
      if (!row.host.group) throw new Error('请使用主机库的批量导入窗口核对未分组主机。');
      const match = fresh.rows.find(item => identity(item.host) === identity(row.host) && item.action === row.action);
      if (!match || (row.action === 'rename' && identity(match.targets[0]) !== identity(row.targets[0]))) {
        throw new Error('配置、主机或授权范围已有变化，请重新预览。');
      }
      let request = { draft: { ...match.host } };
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
