import { describe, reviewLine } from './planner.mjs';

export function previewSections(plan) {
  const added = [], pending = [...plan.notices], same = [];
  for (const row of plan.rows) {
    if (row.action === 'add') added.push(describe(row.host));
    else if (row.action === 'same') same.push(describe(row.host));
    else pending.push(reviewLine(row));
  }
  return [['会新增的主机', added], ['需要手动确认', pending], ['会新增的分组', plan.newGroups], ['已存在的主机', same]];
}

export function mountPreview(root, preview) {
  const doc = root.ownerDocument;
  const element = (tag, text) => {
    const node = doc.createElement(tag);
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const title = element('h2', 'Tabby SSH 导入');
  const buttons = element('div');
  const run = element('button', '预览变更');
  const change = element('button', '更换配置文件');
  buttons.append(run, change);
  const status = element('p', '首次预览时选择 Tabby 配置文件。');
  status.setAttribute('role', 'status');
  const results = element('div');
  const page = element('section');
  page.className = 'tabby-preview';
  page.append(title, buttons, status, results);
  root.append(page);
  let active = true;
  let busy = false;

  function section(label, items) {
    const block = element('section');
    block.append(element('h3', label + '（' + items.length + '）'));
    if (!items.length) return block;
    let offset = 0;
    const list = element('ul');
    const back = element('button', '上一页');
    const next = element('button', '下一页');
    const update = () => {
      list.replaceChildren(...items.slice(offset, offset + 12).map(text => element('li', text)));
      back.disabled = offset === 0;
      next.disabled = offset + 12 >= items.length;
    };
    back.onclick = () => { offset -= 12; update(); };
    next.onclick = () => { offset += 12; update(); };
    update();
    block.append(list);
    if (items.length > 12) block.append(back, next);
    return block;
  }

  async function refresh(replace) {
    if (busy) return;
    busy = true;
    run.disabled = change.disabled = true;
    results.replaceChildren();
    status.textContent = '正在读取文件并核对主机…';
    try {
      const plan = await preview(replace);
      if (!active) return;
      if (!plan) { status.textContent = '已取消选择。'; return; }
      results.replaceChildren(...previewSections(plan).map(([label, items]) => section(label, items)));
      status.textContent = '本次预览完成，未写入主机库。';
    } catch (error) {
      if (active) status.textContent = error instanceof Error ? error.message : '预览失败，请重试。';
    } finally {
      busy = false;
      if (active) run.disabled = change.disabled = false;
    }
  }
  run.onclick = () => refresh(false);
  change.onclick = () => refresh(true);
  return () => { active = false; run.onclick = change.onclick = null; };
}
