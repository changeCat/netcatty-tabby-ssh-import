import { describe } from './planner.mjs';

const fields = [['label', '名称'], ['hostname', '地址'], ['port', '端口'], ['username', '用户名']];
const actions = { manual: '手动更新已有主机', rename: '可改名', conflict: '有多个匹配，请核对', incomplete: '主机授权待补全' };
const value = (host, key) => key === 'port' ? String(host.port ?? 22) : host[key] || '（空）';

export function mountPreview(root, preview, version) {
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
  const header = el('div'), toolbar = el('div');
  header.className = 'page-header';
  toolbar.className = 'actions';
  const hint = el('p', '首次预览请选择 Tabby 配置文件。');
  const panel = el('section'), heading = el('div'), results = el('div'), status = el('p');
  panel.className = 'preview-panel';
  heading.className = 'panel-heading';
  results.className = 'result-sections';
  status.setAttribute('role', 'status');
  const run = button('预览变更', () => refresh(() => preview()));
  run.className = 'primary';
  const change = button('更换配置文件', () => refresh(() => preview(true)));
  const close = button('关闭预览', () => {
    if (busy) return;
    panel.remove();
    results.replaceChildren();
    status.textContent = '';
  });
  heading.append(el('h2', '对比结果'), close);
  panel.append(heading, status, results);
  toolbar.append(run, change);
  const title = el('h2', 'Tabby SSH 导入');
  const versionLabel = el('span', '插件版本 v' + version);
  versionLabel.className = 'plugin-version';
  title.append(versionLabel);
  header.append(title, toolbar);
  page.append(header, hint);
  root.append(page);
  let active = true, busy = false;
  const applied = new WeakSet();
  function lock(flag) {
    busy = flag;
    run.disabled = change.disabled = close.disabled = flag;
  }

  function paged(items, render, size = 6, renderPage = batch => batch.map(render)) {
    const body = el('div'), list = el('div');
    list.className = 'item-list';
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
    if (items.length > size) {
      const pager = el('div');
      pager.className = 'pager';
      pager.append(back, label, next);
      body.append(pager);
    }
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
    const scroll = el('div');
    scroll.className = 'table-scroll';
    scroll.append(node);
    return scroll;
  }
  function manualSteps(row, changes, panel) {
    panel.replaceChildren(el('p', '在左侧「主机」中找到 ' + describe(row.targets[0]) + '，编辑原主机，填入以下 Tabby 值并保存。'));
    for (const [key, label] of changes) {
      const line = el('p'), feedback = el('span');
      line.append(el('code', label + ' · ' + value(row.host, key) + ' '), button('复制' + label, async () => {
        if (busy) return;
        lock(true);
        try { feedback.textContent = await preview.copyField(row, key) ? '已复制' : '已取消复制'; }
        catch { feedback.textContent = '可手动选中上面的值复制。'; }
        finally { if (active) lock(false); }
      }), feedback);
      panel.append(line);
    }
    panel.append(button('保存后重新对比', () => refresh(() => preview())));
  }
  function hostCard(row, plan) {
    const card = el('article'), host = row.host;
    card.append(el('h4', (host.group || '未分组') + ' / ' + host.label), el('p', row.kept ? '使用 Netcatty 当前值' : actions[row.action]));
    if (row.action === 'manual' || row.action === 'rename') {
      const old = row.targets[0];
      const changes = fields.filter(([key]) => value(old, key) !== value(host, key));
      card.append(table(['字段', 'Netcatty 当前值', 'Tabby 配置值'], changes.map(([key, label]) => [label, value(old, key), value(host, key)])));
      const panel = el('div');
      const choices = el('div');
      choices.className = 'actions';
      if (!row.kept && row.action === 'manual') {
        choices.append(button('采用 Tabby 值（手动更新）', () => manualSteps(row, changes, panel)));
      }
      if (!row.kept && row.action === 'rename' && row.host.group) {
        choices.append(button('采用 Tabby 名称…', async () => {
          if (busy) return;
          lock(true);
          try {
            if (await preview.apply(row)) {
              const fresh = await preview();
              if (active && fresh) show(fresh);
              status.textContent = 'Netcatty 已保存改名。';
            } else panel.textContent = '已取消改名。';
          } catch (error) { panel.textContent = error.message; }
          finally { if (active) lock(false); }
        }));
      }
      choices.append(button(row.kept ? '撤销保留' : '保留 Netcatty', async () => {
        if (busy) return;
        lock(true);
        try {
          await preview.setKept(row, !row.kept);
          row.kept = !row.kept;
          if (active) {
            show(plan);
            status.textContent = row.kept ? '已记住这项差异。任一侧的连接信息变化后会重新提示。' : '已撤销保留，差异已回到待核对列表。';
          }
        } catch (error) { panel.textContent = error.message; }
        finally { if (active) lock(false); }
      }));
      card.append(choices, panel);
    } else if (row.action === 'conflict') {
      const entries = [['Tabby 来源', host], ...row.targets.map(item => ['Netcatty 候选', item]), ...row.neighbors.map(item => ['同批 Tabby', item])];
      card.append(paged(entries, null, 5, batch => [table(['来源', '名称', '地址', '端口', '用户名'],
        batch.map(([origin, item]) => [origin, ...fields.map(([key]) => value(item, key))]))]));
    } else {
      card.append(el('p', '此组的主机尚未完整共享，补充授权后可以继续对比。'));
    }
    return card;
  }
  function section(title, items, render) {
    const box = el('section');
    const titleLine = el('h3', title);
    titleLine.append(el('span', String(items.length)));
    box.className = 'result-group';
    box.append(titleLine);
    if (items.length) box.append(paged(items, render));
    return box;
  }
  function show(plan) {
    const pending = plan.rows.filter(row => !row.kept && !['same', 'add'].includes(row.action));
    const same = plan.rows.filter(row => row.action === 'same');
    const adds = plan.rows.filter(row => row.action === 'add');
    const ready = plan.rows.filter(row => row.host.group && row.action === 'add');
    const groupMode = path => adds.some(row => row.host.group === path)
      ? '随新增主机使用此分组' : '通过主机库批量导入创建';
    const unchanged = el('details');
    unchanged.append(el('summary', '已一致的主机（' + same.length + '）'), paged(same, row => el('p', describe(row.host))));
    results.replaceChildren();
    const missing = [...new Set(pending.filter(row => row.action === 'incomplete').map(row => row.host.group || '未分组'))];
    if (missing.length) {
      results.append(el('p', '需补充主机授权的分组 · ' + missing.join('、')), button('授权 / 补充主机', () => refresh(preview.authorize)));
    }
    results.append(section('需要核对', pending, row => hostCard(row, plan)),
      section('会新增的主机', adds, row => el('p', describe(row.host))),
      section('会新增的分组', plan.newGroups, path => el('p', path + ' · ' + groupMode(path))), unchanged);
    const kept = plan.rows.filter(row => row.kept);
    if (kept.length) {
      const details = el('details');
      details.append(el('summary', '已保留 Netcatty（' + kept.length + '）'), paged(kept, row => hostCard(row, plan)));
      results.append(details);
    }
    if (plan.notices.length) results.append(section('配置读取提示', plan.notices, text => el('p', text)));
    if (plan.rows.some(row => !row.host.group && ['add','rename'].includes(row.action))) {
      results.append(el('p', '未分组主机请通过主机库导入窗口或改名命令处理。'));
    }
    if (!ready.length) return;
    const applySection = el('section');
    applySection.className = 'apply-section';
    applySection.append(el('h2', '应用新增主机到 Netcatty'));
    if (ready.length > 1) applySection.append(el('p', '可逐项确认。一次新增多台可在主机库导入窗口中批量确认。'));
    applySection.append(paged(ready, row => {
      const card = el('article');
      const receipt = el('p', applied.has(row) ? 'Netcatty 已确认保存。' : '');
      const apply = button('确认新增…', async () => {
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
      card.append(el('h4', row.host.label), el('code', row.host.username + '@' + row.host.hostname + ' · ' + (row.host.port ?? 22)));
      card.append(el('p', (plan.newGroups.includes(row.host.group) ? '使用新分组' : '使用已有分组') + ' · ' + row.host.group + ' · 继承分组代理'));
      card.append(apply, receipt);
      return card;
    }));
    results.append(applySection);
  }
  async function refresh(operation) {
    if (busy) return;
    lock(true);
    hint.remove();
    if (!panel.parentNode) page.append(panel);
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
