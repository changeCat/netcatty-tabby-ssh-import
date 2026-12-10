import { describe } from './planner.mjs';
import { createSelection, canApplyDirectly } from './selection.mjs';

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
  const selections = new WeakMap();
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
  function keyPaths(row) {
    return paged(row.host.keyPaths, path => {
      const line = el('div'), feedback = el('span');
      line.className = 'key-path';
      feedback.setAttribute('role', 'status');
      const copy = button('复制路径', async () => {
        if (busy) return;
        lock(true);
        try { feedback.textContent = await preview.copyKeyPath(row, path) ? '已复制' : '已取消复制'; }
        catch { feedback.textContent = '可选中路径手动复制。'; }
        finally { if (active) lock(false); }
      });
      line.append(el('code', path), copy, feedback);
      return line;
    });
  }
  function existingKeyReview(rows) {
    const box = el('section'), search = el('input'), matches = el('div');
    const ignored = el('details'), summary = el('summary'), ignoredList = el('div');
    const title = el('h3', '本地密钥核对'), count = el('span');
    title.append(count);
    box.className = 'result-group key-review';
    search.type = 'text';
    search.placeholder = '搜索主机名、地址或分组';
    search.setAttribute('aria-label', search.placeholder);
    ignored.append(summary, ignoredList);
    box.append(title, el('p', '这里列出 Tabby 的本地密钥路径。Netcatty 的绑定需手动核对，可以忽略已确认的主机。'), search, matches);
    function entry(row) {
      const card = el('article'), label = el('label'), input = el('input');
      input.type = 'checkbox';
      input.checked = row.keyIgnored;
      label.className = 'selection-option';
      label.append(input, el('span', '忽略此主机的密钥提示'));
      input.onchange = async () => {
        if (busy) { input.checked = row.keyIgnored; return; }
        lock(true);
        try {
          await preview.setKeyIgnored(row, input.checked);
          if (active) draw();
        } catch (error) {
          input.checked = row.keyIgnored;
          status.textContent = error.message || '保存忽略设置失败，请重试。';
        } finally { if (active) lock(false); }
      };
      card.append(el('h4', describe(row.host)), row.host.keyPaths?.length
        ? keyPaths(row) : el('p', 'Tabby 当前没有可识别的本地密钥路径。'), label);
      return card;
    }
    function draw() {
      const term = search.value.trim().toLowerCase();
      const filtered = rows.filter(row => describe(row.host).toLowerCase().includes(term));
      const pending = filtered.filter(row => !row.keyIgnored);
      const skipped = filtered.filter(row => row.keyIgnored);
      count.textContent = String(rows.filter(row => !row.keyIgnored).length);
      matches.replaceChildren();
      if (pending.length) matches.append(paged(pending, entry, 4));
      if (!filtered.length) matches.append(el('p', '没有匹配的主机。'));
      if (skipped.length) {
        summary.textContent = '已忽略的密钥提示（' + skipped.length + '）';
        ignoredList.replaceChildren(paged(skipped, entry, 4));
        if (!ignored.parentNode) box.append(ignored);
      } else ignored.remove();
    }
    search.oninput = draw;
    draw();
    return box;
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
  function section(title, items, render, selector) {
    const box = el('section');
    const titleLine = el('h3', title);
    titleLine.append(el('span', String(items.length)));
    if (selector && items.length) titleLine.append(selector);
    box.className = 'result-group';
    box.append(titleLine);
    if (items.length) box.append(paged(items, render));
    return box;
  }
  function show(plan) {
    const pending = plan.rows.filter(row => !row.kept && !['same', 'add'].includes(row.action));
    const same = plan.rows.filter(row => row.action === 'same');
    const adds = plan.rows.filter(row => row.action === 'add');
    if (!selections.has(plan)) selections.set(plan, createSelection(plan));
    const selection = selections.get(plan);
    const count = el('span'), guidance = el('p');
    const batchHelp = '在主机库导入窗口选择「Tabby SSH 主机与分组」和「保留原分组」，打开刚保存的文件并确认。';
    const checks = new WeakMap();
    function option(label, selected, toggle) {
      const line = el('label'), input = el('input');
      input.type = 'checkbox';
      input.className = 'import-choice';
      input.checked = selected();
      checks.set(input, selected);
      input.onchange = () => {
        if (!busy) toggle(input.checked);
        updateSelection();
      };
      line.className = 'selection-option';
      line.append(input, el('span', label));
      return line;
    }
    function updateSelection() {
      for (const input of results.querySelectorAll('input.import-choice')) input.checked = checks.get(input)();
      count.textContent = '已选 ' + selection.hosts.size + ' 台主机、' + selection.groups.size + ' 个新分组';
      apply.disabled = !(selection.hosts.size || selection.groups.size);
      const direct = canApplyDirectly(selection);
      apply.textContent = direct ? '应用所选变更…' : '保存所选导入文件…';
      guidance.textContent = direct ? '将在 Netcatty 中逐台确认新增主机。' : '保存后，' + batchHelp;
    }
    const apply = button('', async () => {
      if (busy || !(selection.hosts.size || selection.groups.size)) return;
      lock(true);
      updateSelection();
      const total = selection.hosts.size;
      let saved = 0;
      try {
        if (canApplyDirectly(selection)) {
          const changedGroups = new Set();
          for (const row of selection.hosts) {
            if (!active) return;
            status.textContent = '正在确认 ' + (saved + 1) + ' / ' + total + ' · ' + row.host.label;
            if (!await preview.apply(row, selection.groups, changedGroups.has(row.host.group))) break;
            saved++;
            changedGroups.add(row.host.group);
          }
          status.textContent = '已保存 ' + saved + ' / ' + total + ' 台所选主机。' + (saved < total ? '已停止后续新增。' : '');
        } else {
          status.textContent = await preview.saveSelection(selection)
            ? '所选导入文件已保存。' + batchHelp : '已取消保存。';
        }
      } catch (error) {
        status.textContent = (saved ? '已保存 ' + saved + ' / ' + total + ' 台。' : '') + (error.message || '应用失败，请重新预览。');
      } finally {
        if (active) {
          lock(false);
          if (saved) results.replaceChildren();
          else updateSelection();
        }
      }
    });
    const unchanged = el('details');
    const reviewKeys = plan.rows.filter(row => typeof row.keyIgnored === 'boolean')
      .sort((a, b) => (a.host.keyPaths?.length ?? 0) - (b.host.keyPaths?.length ?? 0));
    unchanged.append(el('summary', '连接字段已一致的主机（' + same.length + '）'), paged(same, row => el('p', describe(row.host))));
    results.replaceChildren();
    const missing = [...new Set(pending.filter(row => row.action === 'incomplete').map(row => row.host.group || '未分组'))];
    if (missing.length) {
      results.append(el('p', '需补充主机授权的分组 · ' + missing.join('、')), button('授权 / 补充主机', () => refresh(preview.authorize)));
    }
    results.append(section('需要核对', pending, row => hostCard(row, plan)),
      section('会新增的主机', adds, row => option(describe(row.host) + (row.host.keyPaths?.length ? ' · 密钥文件：' + row.host.keyPaths[0] : ''),
        () => selection.hosts.has(row), checked => selection.host(row, checked)),
        option('全选主机', () => selection.hosts.size === adds.length, checked => adds.forEach(row => selection.host(row, checked)))),
      section('会新增的分组', plan.newGroups, path => option(path,
        () => selection.groups.has(path), checked => selection.group(path, checked)),
        option('全选分组', () => selection.groups.size === plan.newGroups.length, checked => plan.newGroups.forEach(path => selection.group(path, checked)))));
    if (reviewKeys.length) results.append(existingKeyReview(reviewKeys));
    results.append(unchanged);
    const kept = plan.rows.filter(row => row.kept);
    if (kept.length) {
      const details = el('details');
      details.append(el('summary', '已保留 Netcatty（' + kept.length + '）'), paged(kept, row => hostCard(row, plan)));
      results.append(details);
    }
    if (plan.notices.length) results.append(section('配置读取提示', plan.notices, text => el('p', text)));
    if (!adds.length && !plan.newGroups.length) return;
    const applySection = el('section');
    applySection.className = 'apply-section';
    const bar = el('div');
    bar.className = 'actions';
    apply.className = 'primary';
    bar.append(apply, count);
    applySection.append(el('h2', '应用所选变更'), guidance, bar);
    results.append(applySection);
    updateSelection();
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
