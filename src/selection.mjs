export const inGroup = (path, group) => path === group || path.startsWith(group + '/');

export function createSelection(plan) {
  const adds = plan.rows.filter(row => row.action === 'add');
  const hosts = new Set(adds), groups = new Set(plan.newGroups);
  function selectParents(path) {
    for (const group of plan.newGroups) if (inGroup(path, group)) groups.add(group);
  }
  return {
    hosts, groups,
    host(row, checked) {
      if (checked) { hosts.add(row); selectParents(row.host.group); }
      else hosts.delete(row);
    },
    group(path, checked) {
      if (checked) selectParents(path);
      else {
        for (const group of groups) if (inGroup(group, path)) groups.delete(group);
        for (const row of hosts) if (inGroup(row.host.group, path)) hosts.delete(row);
      }
    },
  };
}

export function canApplyDirectly({ hosts, groups }) {
  const covered = new Set();
  for (const { host } of hosts) {
    if (!host.group || host.keyPaths?.length) return false;
    let path = host.group;
    while (path && !covered.has(path)) {
      covered.add(path);
      const split = path.lastIndexOf('/');
      path = split < 0 ? '' : path.slice(0, split);
    }
  }
  return hosts.size > 0 && [...groups].every(group => covered.has(group));
}

// A YAML-compatible snapshot contains only selected SSH fields. Ancestors are
// needed to resolve Tabby group IDs, but only explicitly selected groups may be created.
export function selectionFile({ hosts, groups }) {
  const definitions = new Map();
  function addPath(path) {
    let parent = '';
    for (const name of path.split('/').filter(Boolean)) {
      const id = parent ? parent + '/' + name : name;
      definitions.set(id, { id, name, ...(parent ? { parentGroupId: parent } : {}) });
      parent = id;
    }
  }
  for (const path of groups) addPath(path);
  const profiles = [];
  for (const { host } of hosts) {
    addPath(host.group);
    profiles.push({ type: 'ssh', name: host.label, group: host.group, options: {
      host: host.hostname, user: host.username, port: host.port,
      ...(host.keyPaths?.length ? { privateKeys: [host.keyPaths[0]] } : {}),
    } });
  }
  return JSON.stringify({ netcattySelectedGroups: [...groups], groups: [...definitions.values()], profiles });
}
