import test from 'node:test';
import assert from 'node:assert/strict';
import plugin from '../dist/package/plugin.mjs';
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
  let provider, pick = 'report';
  const context = {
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
      async closeFileHandle() {}, async quickPick() { return pick; }, async confirm() { return true; },
      async saveFile({data}) { saved.push(data); return {cancelled:false,handleId:'out'}; },
    },
  };
  plugin.activate(context);
  return {
    saved, edits, context, review(choice) { pick = choice; return [...commands.values()][0](); },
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
