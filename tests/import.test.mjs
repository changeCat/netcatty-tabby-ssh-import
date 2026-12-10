import test from 'node:test';
import assert from 'node:assert/strict';
import plugin from '../dist/package/plugin.mjs';
import { normalizePluginImporterRecords, mergePluginImporterDrafts } from '../vendor/netcatty/domain/pluginImporter.ts';
import { applyGroupDefaults } from '../vendor/netcatty/domain/groupConfig.ts';
import { compare, coverage, readProfiles } from '../src/planner.mjs';
import { canApplyDirectly, createSelection } from '../src/selection.mjs';
import { resolveHostAuth } from '../vendor/netcatty/domain/sshAuth.ts';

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

test('reserve exact pairs before reviewing shared addresses', () => {
  const message = {...base, label:'s3-OTMessage', hostname:'s3.serv00.com', username:'zhaoqi'};
  const other = {...message, label:'s3-test', username:'liyuan'};
  const dst = [ {...other, protocol:'ssh'}, {...message, hostname:'web3.serv00.com', protocol:'ssh'} ];
  const rows = compare([message, other], dst, () => true);
  assert.deepEqual(rows.map(row => row.action), ['manual', 'same']);
  assert.deepEqual(rows[0].targets, [dst[1]]);
  assert.deepEqual(rows[0].neighbors, []);
  assert.deepEqual(difference([other, message], [dst[0], {...message,protocol:'ssh'}]), ['same','same']);
  assert.deepEqual(difference([other,message], [dst[0]]), ['same','conflict']);
  assert.deepEqual(difference([other,other], [dst[0]]), ['conflict','conflict']);
});

test('previews never open a host picker, incomplete groups cannot create hosts', async () => {
  const h = harness([], 1);
  h.context.vault.selectHosts = () => assert.fail('unexpected host picker');
  const data = await h.preview();
  assert.equal(data.rows[0].action, 'incomplete');
  await assert.rejects(h.preview.apply(data.rows[0]), /手动/);
  assert.deepEqual(h.edits, []);
});

test('keep applies only to the reviewed pair, persists across previews and can be undone', async () => {
  const current = {...old, hostname:'old.example'};
  const h = harness([current]);
  const row = (await h.preview.authorize()).rows[0];
  await h.preview.setKept(row, true);
  assert.equal((await h.preview()).rows[0].kept, true);
  assert.equal((await h.run()).output.some(record => record.type === 'warning'), false);
  current.hostname = 'changed.example';
  assert.ok(!(await h.preview()).rows[0].kept);
  current.hostname = 'old.example';
  h.context.ui.reopenFileHandle = async () => ({found:true, handleId:'again', data:yaml.replace('192.0.2.1','changed.example')});
  assert.ok(!(await h.preview()).rows[0].kept);
  await h.preview.setKept(row, false);
  assert.ok((await h.run()).output.some(record => record.type === 'warning'));
  assert.deepEqual(h.edits, []);
});

test('manual endpoint change copies the selected Tabby field and never drafts a duplicate', async () => {
  const h = harness([{...old, hostname:'old.example'}]);
  const row = (await h.preview.authorize()).rows[0];
  const copied = [];
  h.context.clipboard = {writeText: async text => {copied.push(text); return true;}};
  assert.equal(await h.preview.copyField(row,'hostname'), true);
  assert.deepEqual(copied, [base.hostname]);
  await assert.rejects(h.preview.apply(row), /手动/);
  assert.deepEqual(h.edits, []);
});

test('apply rechecks current inventory and submits only the explicitly chosen change', async () => {
  const h = harness();
  const [row] = (await h.preview()).rows;
  assert.equal(await h.preview.apply(row), true);
  assert.deepEqual(h.edits, [{draft:base}]);
  h.context.vault.listGroups = async () => ({ groups:[{path:base.group,hostCount:1}] });
  await assert.rejects(h.preview.apply(row), /变化/);
  assert.equal(h.edits.length, 1);
  const renamed = harness([{...old, label:'以前'}]);
  const [change] = (await renamed.preview.authorize()).rows;
  assert.equal(await renamed.preview.apply(change), true);
  assert.deepEqual(renamed.edits[0].draft, {label:base.label});
  renamed.context.vault.selectHosts = async () => ({cancelled:true});
  assert.equal(await renamed.preview.apply(change), false);
  assert.equal(renamed.edits.length, 1);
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
    options: { host: 192.0.2.1, socksProxyHost: PRIVATE_PROXY, auth: password, password: PRIVATE_PASSWORD, privateKeys: [PRIVATE_KEY] }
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
      async selectHosts() { return { cancelled:selectCancelled, hosts:selected.map((metadata, i) => ({metadata,target:{handle:'handle',revision:'1'},hostBindingToken:'host-' + i})) }; },
      async resolveHostBindings({hostBindingTokens}) { return {hosts:hostBindingTokens.map(token => {
        const metadata = selected[Number(token.slice(5))];
        return {hostBindingToken:token, status:metadata ? 'available' : 'missing', metadata};
      })}; },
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

test('selected import binds only selected hosts to reusable local file references', async () => {
  const h = harness();
  const path = 'D:\\SSH keys\\100%\\id_rsa';
  const config = { groups: [{id:'g',name:'Work'}, {id:'e',name:'Empty'}, {id:'x',name:'Excluded'}],
    profileDefaults: {ssh:{options:{auth:'publicKey',privateKeys:['file://' + path]}}},
    profiles: ['one','two','three'].map((name, i) => ({name, type:'ssh', group: i === 2 ? 'x' : 'g',
      options:{host:name + '.test',password:'SECRET', ...(i === 2 ? {privateKeys:['/excluded.key']} : {})}})) };
  h.context.ui.openFile = async () => ({data:JSON.stringify(config),handleId:'in'});
  const plan = await h.preview();
  const selection = createSelection(plan);
  assert.equal(selection.hosts.size, 3);
  assert.equal(selection.groups.size, 3);
  selection.group('Excluded', false);
  assert.equal(canApplyDirectly(selection), false);
  assert.ok(await h.preview.saveSelection(selection));
  assert.doesNotMatch(h.saved[0], /SECRET|excluded\.key|three\.test|Excluded/);
  const {output} = await h.run(h.saved[0]);
  const drafts = normalizePluginImporterRecords(output);
  assert.deepEqual(drafts.errors, []);
  const baseline = { hosts: [], keys: [], identities: [], snippets: [], customGroups: [] };
  const merged = mergePluginImporterDrafts(baseline, drafts);
  assert.deepEqual(merged.customGroups.sort(), ['Empty', 'Work']);
  assert.equal(merged.keys.length, 1);
  assert.equal(merged.keys[0].privateKey, '');
  assert.equal(merged.hosts.length, 2);
  for (const host of merged.hosts) {
    const auth = resolveHostAuth({host, keys:merged.keys, identities:[]});
    assert.equal(auth.identityFilePath, path);
    assert.equal(auth.authMethod, 'key');
  }
});

test('a missing parent deselects its subtree, and selecting a host restores only required groups', async () => {
  const h = harness();
  const row = {action:'add',host:{...base,group:'A/B'}};
  const other = {action:'add',host:{...base,group:'Another'}};
  const s = createSelection({rows:[row, other],newGroups:['A','A/B','A/C','Another']});
  s.group('A', false);
  assert.deepEqual([...s.hosts], [other]);
  assert.deepEqual([...s.groups], ['Another']);
  s.host(row, true);
  assert.deepEqual([...s.groups].sort(), ['A','A/B','Another']);
  assert.equal(canApplyDirectly(s), true);
  s.host(row, false);
  s.host(other, false);
  assert.equal(canApplyDirectly(s), false);
  await h.preview.saveSelection(s);
  const {output} = await h.run(h.saved[0]);
  assert.deepEqual(output.map(record => record.draft.value.path).sort(), ['A','A/B','Another']);
});

test('stale existing groups cannot be implicitly recreated by selected imports or inline drafts', async () => {
  const h = harness();
  const row = {action:'add', host:base};
  const s = createSelection({rows:[row], newGroups:[]});
  await h.preview.saveSelection(s);
  await assert.rejects(h.run(h.saved[0]), /分组现已缺失/);
  await assert.rejects(h.preview.apply(row, s.groups), /目标分组/);
  assert.deepEqual(h.edits, []);
});

test('consecutive selected hosts in the same group recheck newly added members', async () => {
  const selected = [];
  const h = harness(selected);
  const profiles = ['one', 'two'].map(name => ({type:'ssh', group:'g', name, options:{host:name}}));
  const data = JSON.stringify({groups:[{id:'g',name:'Work'}], profiles});
  h.context.ui.openFile = async () => ({data,handleId:'in'});
  h.context.ui.reopenFileHandle = async () => ({found:true,data,handleId:'again'});
  h.context.vault.listGroups = async () => ({groups:[{path:'Work',hostCount:selected.length}]});
  const [first, second] = (await h.preview()).rows;
  assert.ok(await h.preview.apply(first, new Set()));
  selected.push({...first.host, protocol:'ssh'});
  h.context.vault.selectHosts = async () => ({cancelled:true});
  assert.equal(await h.preview.apply(second, new Set(), true), false);
  assert.equal(h.edits.length, 1);
  h.context.vault.selectHosts = async () => ({hosts:[{metadata:selected[0],hostBindingToken:'host-0'}]});
  assert.ok(await h.preview.apply(second, new Set(), true));
  assert.deepEqual(h.edits.map(edit => edit.draft.hostname), ['one','two']);
});

test('only active local key paths are used, and unsupported references never expose their contents', () => {
  const parse = (refs, auth) => readProfiles({profiles:[{type:'ssh',name:'h',options:{host:'h',auth,privateKeys:refs}}]});
  assert.deepEqual(parse(['file:///a b/%23key'], 'publicKey').hosts[0].keyPaths, ['/a b/%23key']);
  assert.equal(parse(['~/.ssh/id_rsa'], 'password').hosts[0].keyPaths, undefined);
  const multi = parse(['vault://SECRET','~/.ssh/id_rsa','/alt.key','~/.ssh/id_rsa']);
  assert.deepEqual(multi.hosts[0].keyPaths, ['~/.ssh/id_rsa', '/alt.key']);
  const invalid = parse(['vault://SECRET', '-----BEGIN PRIVATE KEY-----\nSECRET']);
  assert.equal(invalid.hosts[0].keyPaths, undefined);
  assert.doesNotMatch(JSON.stringify(invalid), /SECRET/);
});

test('an already imported host retains its Tabby key paths for manual review without a duplicate draft', async () => {
  const h = harness([old]);
  const source = yaml.replace('auth: password', 'auth: publicKey').replace('[PRIVATE_KEY]', '["file:///first.key", "/second.key"]');
  h.context.ui.openFile = async () => ({data:source, handleId:'in'});
  const plan = await h.preview.authorize();
  const [row] = plan.rows;
  assert.equal(row.action, 'same');
  assert.deepEqual(plan.notices, []);
  assert.deepEqual(row.host.keyPaths, ['/first.key', '/second.key']);
  const copied = [];
  h.context.clipboard = {writeText: async path => { copied.push(path); return true; }};
  assert.ok(await h.preview.copyKeyPath(row, '/second.key'));
  assert.deepEqual(copied, ['/second.key']);
  assert.throws(() => h.preview.copyKeyPath(row, '/other.key'));
  const {output} = await h.run(source);
  assert.ok(!output.some(record => ['host','key'].includes(record.draft?.kind)));
  assert.ok(!output.some(record => record.type === 'warning'));
  const newHost = await harness().run(source);
  assert.ok(newHost.output.some(record => record.type === 'warning' && record.message.includes('首个')));
  assert.deepEqual(h.edits, []);
});

test('partial selection cannot emit a new host and cancellation stops preview', async () => {
  const result = await harness([],2).run();
  assert.ok(result.output.some(r=>r.type==='warning' && r.message.includes('未完整核对')));
  assert.equal(result.output.some(r=>r.draft?.kind==='host'),false);
  await assert.rejects(harness([],2,true).run(),/取消/);
  await assert.rejects(harness().run('profiles: [ invalid PRIVATE_PASSWORD'), error => !error.message.includes('PRIVATE_'));
});

test('ignoring key prompts is reversible, survives reopening and follows each host’s ordered paths', async () => {
  let paths = ['/first.key','/second.key'];
  const other = { ...old, label:'other', hostname:'other.example' };
  const contextHosts = [old, other];
  const source = () => JSON.stringify({groups:[{id:'p',name:'公司'}, {id:'g',parentGroupId:'p',name:'上海'}],
    profiles: [base,other].map(host => ({type:'ssh', name:host.label, group:'g', options:{
      host:host.hostname, user:host.username, port:host.port, privateKeys:paths,
    }}))});
  const h = harness(contextHosts);
  h.context.ui.openFile = async () => ({data:source(),handleId:'in'});
  const [first, second] = (await h.preview.authorize()).rows;
  assert.equal(first.keyIgnored, false);
  await h.preview.setKeyIgnored(first, true);
  assert.equal(second.keyIgnored, false);
  const next = harness(contextHosts);
  next.context.storage = h.context.storage;
  next.context.ui.reopenFileHandle = async () => ({found:true, data:source(),handleId:'in'});
  const rows = async () => (await next.preview()).rows;
  assert.deepEqual((await rows()).map(row => row.keyIgnored), [true, false]);
  contextHosts[0] = {...old, port:22};
  const [changedHost] = await rows();
  assert.equal(changedHost.keyIgnored, true);
  assert.equal(changedHost.action, 'manual');
  assert.ok(!changedHost.kept);
  paths.reverse();
  assert.equal((await rows())[0].keyIgnored, false);
  paths = [];
  const [removed] = await rows();
  assert.equal(removed.keyIgnored, false);
  await next.preview.setKeyIgnored(removed, true);
  assert.equal((await rows())[0].keyIgnored, true);
  await next.preview.setKeyIgnored(removed, false);
  assert.equal((await rows())[0].keyIgnored, undefined);
  assert.deepEqual(next.edits, []);
});

test('preview reuses file and host authorizations and compares fresh contents after reactivation', async () => {
  const h = harness([old]);
  const closed = [];
  h.context.ui.closeFileHandle = async handle => closed.push(handle);
  const first = await h.preview.authorize();
  assert.equal(first.rows[0].action, 'same');
  assert.deepEqual([...h.context.storage.values()], ['token', ['host-0']]);
  const restarted = harness([old]);
  restarted.context.storage = h.context.storage;
  restarted.context.ui.openFile = async () => assert.fail('unexpected file picker');
  restarted.context.ui.reopenFileHandle = async token => {
    assert.equal(token, 'token');
    return { found: true, handleId: 'fresh', data: yaml.replace('192.0.2.1', '192.0.2.9') };
  };
  restarted.context.ui.closeFileHandle = async handle => closed.push(handle);
  restarted.context.vault.selectHosts = () => assert.fail('unexpected host picker');
  const {rows} = await restarted.preview();
  assert.deepEqual(rows.map(row => row.action), ['manual']);
  assert.equal(rows[0].host.hostname, '192.0.2.9');
  assert.equal(rows[0].targets[0].hostname, '192.0.2.1');
  assert.deepEqual(closed, ['file', 'fresh']);
  assert.deepEqual(restarted.edits, []);
});

test('cancelled or invalid replacement preserves the last good binding', async () => {
  const h = harness();
  const {storage, ui} = h.context;
  const before = await h.preview();
  assert.deepEqual(before.rows.map(row => [row.host.label, row.action]), [['主机一', 'add']]);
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
