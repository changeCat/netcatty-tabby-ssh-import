import test from 'node:test';
import assert from 'node:assert/strict';
import plugin from '../dist/package/plugin.mjs';
import { previewSections } from '../dist/package/preview-page.mjs';
import { normalizePluginImporterRecords, mergePluginImporterDrafts } from '../vendor/netcatty/domain/pluginImporter.ts';
import { applyGroupDefaults } from '../vendor/netcatty/domain/groupConfig.ts';
import { compare, coverage, readProfiles } from '../src/planner.mjs';

const base = { group: '公司/上海', label: '主机一', hostname: '192.0.2.1', username: 'ops', port: 2222 };
const old = { ...base, protocol: 'ssh' };
const difference = (src, dst) => compare(src, dst, () => true).map(row => row.action);

test('same-group decisions and conflicting identities', () => {
  assert.deepEqual(difference([base], [old]), ['same']);
  assert.deepEqual(difference([base], [{ ...old, hostname: '192.0.2.2' }]), ['manual']);
  assert.deepEqual(difference([base], [{ ...old, label: '旧名称' }]), ['rename']);
  assert.deepEqual(difference([base], [{ ...old, port: 22 }]), ['manual']);
  assert.deepEqual(difference([base], [{ ...old, username: 'root' }]), ['manual']);
  assert.deepEqual(difference([base], [{ ...old, group: '另一组' }]), ['add']);
  assert.deepEqual(difference([base], [{ ...old, protocol: 'rdp' }]), ['add']);
  assert.deepEqual(difference([base], [{ ...old, label: 'A' }, { ...old, hostname: 'B' }]), ['conflict']);
  assert.deepEqual(difference([base, { ...base, label: '另一条' }], []), ['conflict','conflict']);
  assert.deepEqual(difference([{ ...base, label: '别名' }, { ...base, hostname: '新地址' }], [old]), ['conflict','conflict']);
  assert.deepEqual(difference([{...base, hostname:'2001:db8::1'}], [{...old, hostname:'2001:0db8:0:0:0:0:0:1'}]), ['same']);
});

test('group coverage includes other protocols and handles missing groups at the API limit', () => {
  const g = [{ path: base.group, hostCount: 2 }];
  assert.equal(coverage(g, [old], false)(base.group), false);
  assert.equal(coverage(g, [old, { ...old, protocol: 'rdp' }], false)(base.group), true);
  assert.equal(coverage(g, [], false)('new'), true);
  assert.equal(coverage(g, [], false)(''), false);
  assert.equal(coverage(Array.from({length:1000}, (_, n) => ({ path:String(n),hostCount:1 })), [], true)('unknown'), false);
});

test('invalid entries and group cycles are held for review; only saved SSH profiles are processed', () => {
  const results = readProfiles({ groups:[{id:'a',name:'A',parentGroupId:'a'}], profiles:[
    {type:'ssh',name:'loop',group:'a'}, {type:'ssh',name:'missing-group',group:'x'},
    {type:'ssh',name:'bad',options:{host:'h',port:65536}}, {type:'ssh',isTemplate:true}, {type:'local'},
  ]});
  assert.equal(results.hosts.length,0);
  assert.equal(results.notices.length,4);
  assert.throws(() => readProfiles({ encrypted:true }), /加密/);
});

const yaml = `groups:
  - { id: c, name: 公司 }
  - id: s
    name: 上海
    parentGroupId: c
    defaults: { ssh: { options: { port: 2222 } } }
profileDefaults: { ssh: { options: { user: ops } } }
profiles:
  - type: ssh
    group: s
    name: 主机一
    options: { host: 192.0.2.1, socksProxyHost: PRIVATE_PROXY, password: PRIVATE_PASSWORD, privateKeys: [PRIVATE_KEY] }
`;

function harness(selected = [], groupCount = selected.length, selectCancelled = false) {
  const saved = [], edits = [], commands = new Map();
  let provider, preview, pick = 'report';
  const storage = new Map();
  const context = {
    storage,
    subscriptions: { add() {} },
    providers: { register(_, kind, handler) { assert.equal(kind,'importer'); provider = handler; } },
    commands: { registerCommand(id, fn) { commands.set(id,fn); } },
    vault: {
      async listGroups() { return { groups: groupCount ? [{path:base.group,hostCount:groupCount}] : [] }; },
      async selectHosts() { return { cancelled:selectCancelled, hosts:selected.map(metadata => ({metadata,target:{handle:'handle',revision:'1'}})) }; },
      async requestHostDraft(draft) { edits.push(draft); return {status:'saved'}; },
    },
    ui: {
      async openFile() { return {cancelled:false,data:yaml,handleId:'file'}; },
      async bindFileHandle() { return {bindingToken:'token'}; },
      async reopenFileHandle() { return {found:true, data:yaml, handleId:'reopened'}; },
      async revokeFileBinding() {},
      async closeFileHandle() {}, async quickPick() { return pick; }, async confirm() { return true; },
      async saveFile({data}) { saved.push(data); return {cancelled:false,handleId:'out'}; },
    },
  };
  plugin.activate(context, callback => { preview = callback; });
  return {
    saved, edits, context, preview, review(choice) { pick = choice; return [...commands.values()][0](); },
    async run(source = yaml) {
      const bytes = new TextEncoder().encode(source), chunks = [bytes.slice(0,9),bytes.slice(9),null];
      const output = []; let ended = false;
      const result = await provider.parse({ input:Promise.resolve({read: async () => chunks.shift()}),
        output:{write:async bytes => output.push(JSON.parse(new TextDecoder().decode(bytes))),end:async () => {ended=true;}} });
      assert.equal(ended,true);
      return {result,output};
    },
  };
}

test('registered importer creates nested groups and only whitelisted SSH fields, repeated import skips host', async () => {
  const {result,output} = await harness().run();
  assert.deepEqual(result,{parsed:3,warnings:0,errors:0});
  assert.deepEqual(output.map(r=>r.draft.kind),['group','group','host']);
  assert.deepEqual(output[2].draft.value,{...base,protocol:'ssh'});
  assert.doesNotMatch(JSON.stringify(output), /PRIVATE_/);
  assert.equal((await harness([old]).run()).output.filter(r => r.draft?.kind === 'host').length,0);
});

test('same name changed IP produces warning with both addresses and never creates a host', async () => {
  const h = harness([{ ...old, hostname:'192.0.2.8' }]);
  const {output} = await h.run();
  assert.equal(output.some(r=>r.draft?.kind==='host'),false);
  assert.match(output.find(r=>r.type==='warning').message,/192\.0\.2\.1.*192\.0\.2\.8/);
  await h.review('report');
  assert.match(h.saved[0],/手动更新/);
  assert.doesNotMatch(h.saved[0],/PRIVATE_/);
  assert.equal(h.edits.length,0);
});

test('Netcatty accepts the records, reuses groups, deduplicates a retry and inherits the active group proxy', async () => {
  const { output } = await harness().run();
  const drafts = normalizePluginImporterRecords(output);
  assert.deepEqual(drafts.errors, []);
  const empty = { hosts: [], identities: [], keys: [], snippets: [], customGroups: ['公司'] };
  const first = mergePluginImporterDrafts(empty, drafts);
  assert.equal(first.hosts.length, 1);
  assert.deepEqual(first.customGroups, ['公司', base.group]);
  const host = first.hosts[0];
  assert.equal(host.group, base.group);
  assert.equal(host.proxyConfig, undefined);
  const proxy = { type: 'socks5', host: 'group.example', port: 1080 };
  assert.deepEqual(applyGroupDefaults(host, { proxyConfig: proxy }).proxyConfig, proxy);
  const second = mergePluginImporterDrafts(first, normalizePluginImporterRecords(output));
  assert.deepEqual(second.hosts.map(host => host.id), [host.id]);
  assert.deepEqual(second.customGroups, first.customGroups);
});

test('review only submits the label against the selected host revision', async () => {
  const h = harness([{...old,label:'previous'}]);
  await h.review('0');
  assert.deepEqual(h.edits,[{target:{handle:'handle',revision:'1'},expectedRevision:'1',draft:{label:base.label}}]);
});

test('partial selection cannot emit a new host and cancellation stops preview', async () => {
  const result = await harness([],2).run();
  assert.ok(result.output.some(r=>r.type==='warning' && r.message.includes('未完整核对')));
  assert.equal(result.output.some(r=>r.draft?.kind==='host'),false);
  await assert.rejects(harness([],2,true).run(),/取消/);
  await assert.rejects(harness().run('profiles: [ invalid PRIVATE_PASSWORD'), error => !error.message.includes('PRIVATE_'));
});

test('preview remembers only the file token and compares fresh contents after reactivation', async () => {
  const h = harness([old]);
  const closed = [];
  h.context.ui.closeFileHandle = async handle => closed.push(handle);
  const first = await h.preview();
  assert.equal(first.rows[0].action, 'same');
  assert.deepEqual([...h.context.storage.values()], ['token']);
  const restarted = harness([old]);
  restarted.context.storage = h.context.storage;
  restarted.context.ui.openFile = async () => assert.fail('unexpected file picker');
  restarted.context.ui.reopenFileHandle = async token => {
    assert.equal(token, 'token');
    return { found: true, handleId: 'fresh', data: yaml.replace('192.0.2.1', '192.0.2.9') };
  };
  restarted.context.ui.closeFileHandle = async handle => closed.push(handle);
  const sections = new Map(previewSections(await restarted.preview()));
  assert.deepEqual(sections.get('会新增的主机'), []);
  assert.match(sections.get('需要手动确认')[0], /192\.0\.2\.9.*192\.0\.2\.1/);
  assert.deepEqual(closed, ['file', 'fresh']);
  assert.deepEqual(restarted.edits, []);
});

test('cancelled or invalid replacement preserves the last good binding', async () => {
  const h = harness();
  const {storage, ui} = h.context;
  const before = await h.preview();
  assert.match(new Map(previewSections(before)).get('会新增的主机')[0], /主机一/);
  ui.openFile = async () => ({cancelled:true});
  assert.equal(await h.preview(true), null);
  ui.openFile = async () => ({cancelled:false,handleId:'invalid',data:'profiles: ['});
  const closed = [];
  ui.closeFileHandle = async h => closed.push(h);
  await assert.rejects(h.preview(true), /YAML/);
  assert.deepEqual(closed, ['invalid']);
  assert.deepEqual([...storage.values()], ['token']);
  assert.deepEqual(h.edits, []);
});

test('missing file prompts again, successful replacement revokes only the stale token', async () => {
  const h = harness();
  await h.preview();
  const revoked = [];
  h.context.ui.reopenFileHandle = async () => ({found:false});
  h.context.ui.bindFileHandle = async () => ({bindingToken:'new'});
  h.context.ui.revokeFileBinding = async t => revoked.push(t);
  await h.preview();
  assert.deepEqual([...h.context.storage.values()], ['new']);
  assert.deepEqual(revoked, ['token']);
});

test('binding storage failure releases both the new binding and the open handle', async () => {
  const h = harness();
  const log = [];
  h.context.storage.set = async () => { throw new Error('storage unavailable'); };
  h.context.ui.revokeFileBinding = async token => log.push(token);
  h.context.ui.closeFileHandle = async handle => log.push(handle);
  await assert.rejects(h.preview(), /storage unavailable/);
  assert.deepEqual(log, ['token','file']);
});
