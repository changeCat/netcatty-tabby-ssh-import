import { describe } from './planner.mjs';

const fields = [['label', '名称'], ['hostname', '地址'], ['port', '端口'], ['username', '用户名']];
const actions = { manual: '手动更新已有主机', rename: '可改名', conflict: '有多个匹配，请核对', incomplete: '主机授权待补全' };
const value = (host, key) => key === 'port' ? String(host.port ?? 22) : host[key] || '（空）';

export function mountPreview(root, preview) {
  const doc = root.ownerDocument;
  const el = (tag, text) => {
    const node = doc.createElement(tag);
    if (text !== undefined) node.textContent = text;
    return node;
  };
  function button(label, fn) {
    const node = el('button', label);
    node.onclick = fn;
    return node;
  }
  const page = el('section');
  page.className = 'tabby-preview';
  const results = el('div'), status = el('p', '首次预览请选择 Tabby 配置文件。');
  status.setAttribute('role', 'status');
  const run = button('预览变更', () => refresh(() => preview()));
  const share = button('授权 / 补充主机', () => refresh(preview.authorize));
  const change = button('更换配置文件', () => refresh(() => preview(true)));
  page.append(el('h2', 'Tabby SSH 导入'), run, share, change, status, results);
  root.append(page);
  let active = true, busy = false;
  function lock(flag) {
    busy = flag;
    run.disabled = share.disabled = change.disabled = flag;
  }

  function paged(items, render, size = 6, renderPage = batch => batch.map(render)) {
    const body = el('div'), list = el('div');
    body.append(list);
    let offset = 0;
    const label = el('span');
    const back = button('上一页', () => { if (!busy) { offset -= size; draw(); } });
    const next = button('下一页', () => { if (!busy) { offset += size; draw(); } });
    function draw() {
      list.replaceChildren(...renderPage(items.slice(offset, offset + size)));
      back.disabled = offset === 0;
      next.disabled = offset + size >= items.length;
      label.textContent = Math.floor(offset / size + 1) + ' / ' + Math.ceil(items.length / size);
    }
    if (items.length > size) body.append(back, label, next);
    draw();
    return body;
  }
  function table(headers, rows) {
    const node = el('table'), head = el('thead'), body = el('tbody');
    const line = (tag, cells) => {
      const row = el('tr');
      row.append(...cells.map(cell => el(tag, cell)));
      return row;
    };
    head.append(line('th', headers));
    body.append(...rows.map(row => line('td', row)));
    node.append(head, body);
    return node;
  }
  function hostCard(row) {
    const card = el('article'), host = row.host;
    card.append(el('h4', (host.group || '未分组') + ' / ' + host.label), el('p', actions[row.action]));
    if (row.action === 'manual' || row.action === 'rename') {
      const old = row.targets[0];
      const changes = fields.filter(([key]) => value(old, key) !== value(host, key));
      card.append(table(['字段', 'Netcatty 当前值', 'Tabby 配置值'], changes.map(([key, label]) => [label, value(old, key), value(host, key)])));
    } else if (row.action === 'conflict') {
      const entries = [['Tabby 来源', host], ...row.targets.map(item => ['Netcatty 候选', item]), ...row.neighbors.map(item => ['同批 Tabby', item])];
      card.append(paged(entries, null, 5, batch => [table(['来源', '名称', '地址', '端口', '用户名'],
        batch.map(([origin, item]) => [origin, ...fields.map(([key]) => value(item, key))]))]));
    } else {
      card.append(el('p', '点「授权 / 补充主机」共享此组全部成员后再核对。'));
    }
    return card;
  }
  function section(title, items, render) {
    const box = el('section');
    box.append(el('h3', title + '（' + items.length + '）'));
    if (items.length) box.append(paged(items, render));
    return box;
  }
  function show(plan) {
    const pending = plan.rows.filter(row => !['same', 'add'].includes(row.action));
    const same = plan.rows.filter(row => row.action === 'same');
    const adds = plan.rows.filter(row => row.action === 'add');
    const ready = plan.rows.filter(row => row.host.group && ['add', 'rename'].includes(row.action));
    const groupMode = path => adds.some(row => row.host.group === path)
      ? '随新增主机使用此分组' : '通过主机库批量导入创建';
    const unchanged = el('details');
    unchanged.append(el('summary', '已一致的主机（' + same.length + '）'), paged(same, row => el('p', describe(row.host))));
    results.replaceChildren(el('h2', '对比结果'),
      section('需要核对', pending, hostCard),
      section('会新增的主机', adds, row => el('p', describe(row.host))),
      section('会新增的分组', plan.newGroups, path => el('p', path + ' · ' + groupMode(path))), unchanged);
    if (plan.notices.length) results.append(section('配置读取提示', plan.notices, text => el('p', text)));
    results.append(el('h2', '应用到 Netcatty'));
    if (ready.length > 1) results.append(el('p', '可逐项确认。一次新增多台可在主机库导入窗口中批量确认。'));
    if (!ready.length) results.append(el('p', '本页没有可直接应用的主机变更。'));
    if (pending.some(row => ['manual','conflict','incomplete'].includes(row.action))) {
      results.append(el('p', '手动更新、匹配冲突和授权待补全的主机保留原配置。'));
    }
    if (plan.rows.some(row => !row.host.group && ['add','rename'].includes(row.action))) {
      results.append(el('p', '未分组主机请通过主机库导入窗口或改名命令处理。'));
    }
    const applied = new Set();
    results.append(paged(ready, row => {
      const card = el('article');
      const summary = row.action === 'add' ? '新增主机 · ' + describe(row.host)
        : '改名 · ' + row.host.group + ' / ' + row.targets[0].label + ' → ' + row.host.label;
      const receipt = el('p', applied.has(row) ? 'Netcatty 已确认保存。' : '');
      const apply = button(row.action === 'add' ? '确认新增…' : '确认改名…', async () => {
        if (busy || applied.has(row)) return;
        lock(true);
        apply.disabled = true;
        try {
          const saved = await preview.apply(row);
          if (saved) applied.add(row);
          receipt.textContent = saved ? 'Netcatty 已确认保存。' : '已取消，本项未应用。';
        } catch (error) {
          receipt.textContent = error.message || '应用失败，请重新预览核对。';
        } finally { if (active) { lock(false); apply.disabled = applied.has(row); } }
      });
      apply.disabled = applied.has(row);
      card.append(el('p', summary));
      if (row.action === 'add') card.append(el('p', (plan.newGroups.includes(row.host.group) ? '使用新分组' : '使用已有分组') + ' · ' + row.host.group + ' · 继承分组代理'));
      card.append(apply, receipt);
      return card;
    }));
  }
  async function refresh(operation) {
    if (busy) return;
    lock(true);
    status.textContent = '正在读取配置并核对主机…';
    try {
      const plan = await operation();
      if (!active) return;
      if (!plan) { status.textContent = '已取消选择。'; return; }
      show(plan);
      status.textContent = '预览完成。共比较 ' + plan.rows.length + ' 条 Tabby SSH 配置，未写入主机库。';
    } catch (error) {
      if (active) { results.replaceChildren(); status.textContent = error.message || '预览失败，请重试。'; }
    } finally { if (active) lock(false); }
  }
  return () => { active = false; page.remove(); };
}
