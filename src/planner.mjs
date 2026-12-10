const clean = value => typeof value === 'string' ? value.trim() : '';
const invalidText = value => /[\u0000-\u001f\u007f]/u.test(value);
function localKeyPath(ref) {
  if (typeof ref !== 'string') return '';
  // Tabby's desktop file provider prefixes the native path verbatim, including spaces and %.
  let path = ref.replace(/^file:\/\//i, '');
  if (/^\/[a-z]:[\\/]/i.test(path)) path = path.slice(1);
  if (!/^(?:[a-z]:[\\/]|\/|\\\\|~[\\/])/i.test(path) || invalidText(path) ||
      path.length > 8192 || /-----BEGIN|-----END/.test(path)) return '';
  return path;
}
const addressKey = address => {
  const value = address.trim().toLowerCase();
  if (value.includes(':')) {
    try { return new URL('http://[' + value.replace(/^\[|\]$/g, '') + ']/').hostname; }
    catch { /* Keep scoped IPv6 and other host literals as written. */ }
  }
  return value;
};

export function readProfiles(config) {
  if (config?.encrypted) throw new Error('Tabby 配置已加密。请在 Tabby 解锁后提供可读的配置副本。');
  if (!Array.isArray(config?.profiles)) throw new Error('文件中未找到 Tabby profiles 列表。');
  const groups = new Map();
  const duplicates = new Set();
  for (const group of config.groups ?? []) {
    if (!group?.id) continue;
    if (groups.has(group.id)) duplicates.add(group.id);
    groups.set(group.id, group);
  }
  const paths = new Map();
  const resolve = id => {
    if (!id) return '';
    if (paths.has(id)) return paths.get(id);
    const parts = [], seen = new Set();
    for (let cursor = id; cursor; cursor = groups.get(cursor).parentGroupId) {
      const group = groups.get(cursor);
      const name = clean(group?.name);
      if (!group || duplicates.has(cursor) || seen.has(cursor) || !name || /[/\\]/u.test(name) || invalidText(name)) {
        throw new Error('分组路径缺失、重复或无法表示');
      }
      seen.add(cursor);
      parts.unshift(name);
    }
    const path = parts.join('/');
    if ([...path].length > 512) throw new Error('分组路径过长');
    paths.set(id, path);
    return path;
  };
  const notices = [], hosts = [];
  const importKeyNotices = new Map();
  const groupPaths = new Set();
  for (const id of groups.keys()) {
    try { groupPaths.add(resolve(id)); }
    catch { notices.push('待确认分组：' + (clean(groups.get(id)?.name) || id)); }
  }
  for (const [index, profile] of config.profiles.entries()) {
    if (profile?.type !== 'ssh' || profile.isTemplate || profile.isBuiltin) continue;
    const label = clean(profile.name);
    try {
      const group = resolve(profile.group);
      const layers = [profile.options, groups.get(profile.group)?.defaults?.ssh?.options, config.profileDefaults?.ssh?.options];
      const option = (name, fallback) => layers.map(layer => layer?.[name]).find(value => value != null) ?? fallback;
      const hostname = clean(option('host', ''));
      const username = option('user', 'root');
      const rawPort = option('port', 22);
      const port = typeof rawPort === 'string' && /^\d+$/.test(rawPort) ? Number(rawPort) : rawPort;
      if (!hostname || !label || [...label].length > 512 || [...hostname].length > 1024 ||
          /[\s/@?#]/u.test(hostname) || typeof username !== 'string' || [...username].length > 512 ||
          [label, hostname, username].some(invalidText) || !Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error('名称、地址、账号或端口无效');
      }
      const auth = option('auth', null);
      const refs = option('privateKeys', []);
      const host = { label, hostname, username, port, group };
      if ((!auth || auth === 'publicKey' || auth === 'auto') && Array.isArray(refs) && refs.length) {
        const keyPaths = [...new Set(refs.map(localKeyPath).filter(Boolean))];
        if (keyPaths.length) host.keyPaths = keyPaths;
        if (!keyPaths.length) importKeyNotices.set(host, label + '：密钥不是可识别的本地文件路径，请在 Netcatty 中核对认证。');
        else if (keyPaths.length > 1) importKeyNotices.set(host, label + '：新增主机时仅绑定首个本地密钥文件。');
      }
      hosts.push(host);
    } catch (error) {
      notices.push('待确认 SSH 配置 #' + (index + 1) + ' ' + label + '：' + error.message);
    }
  }
  return { hosts, groupPaths: [...groupPaths], notices, importKeyNotices };
}

function lookup(hosts) {
  const names = new Map(), addresses = new Map();
  const key = (group, field) => JSON.stringify([group || '', field]);
  for (const host of hosts) {
    for (const [map, field] of [[names, clean(host.label)], [addresses, addressKey(host.hostname)]]) {
      const k = key(host.group, field);
      if (!map.has(k)) map.set(k, []);
      map.get(k).push(host);
    }
  }
  return host => [...new Set([
    ...(names.get(key(host.group, clean(host.label))) ?? []),
    ...(addresses.get(key(host.group, addressKey(host.hostname))) ?? []),
  ])];
}

export function compare(hosts, existing, complete) {
  const ssh = existing.filter(host => host.protocol === 'ssh');
  const sourceMatches = lookup(hosts);
  const targetMatches = lookup(ssh);
  const exact = (left, right) => clean(left.label) === clean(right.label) &&
    addressKey(left.hostname) === addressKey(right.hostname);
  const paired = new Map();
  const reserved = new Set();
  const allMatches = hosts.map(targetMatches);
  hosts.forEach((host, index) => {
    const candidates = allMatches[index].filter(target => exact(host, target));
    if (candidates.length === 1 && sourceMatches(host).filter(other => exact(host, other)).length === 1) {
      paired.set(host, candidates[0]);
      reserved.add(candidates[0]);
    }
  });
  const matches = hosts.map((host, index) => paired.has(host)
    ? [paired.get(host)] : allMatches[index].filter(target => !reserved.has(target)));
  const claims = new Map();
  for (const candidates of matches) {
    for (const item of candidates) claims.set(item, (claims.get(item) ?? 0) + 1);
  }
  return hosts.map((host, index) => {
    const occupied = !matches[index].length && allMatches[index].length > 0;
    const targets = occupied ? allMatches[index] : matches[index];
    const neighbors = paired.has(host) ? [] : sourceMatches(host).filter(other => other !== host && !paired.has(other));
    let action;
    if (!complete(host.group)) action = 'incomplete';
    else if (occupied || neighbors.length || targets.length > 1 || targets.some(t => claims.get(t) > 1)) action = 'conflict';
    else if (!targets.length) action = 'add';
    else {
      const old = targets[0];
      if (addressKey(old.hostname) !== addressKey(host.hostname) || old.username !== host.username ||
          (old.port ?? 22) !== host.port) action = 'manual';
      else if (old.label !== host.label) action = 'rename';
      else action = 'same';
    }
    return { host, targets, neighbors, action };
  });
}

export function coverage(groups, selected, rootComplete) {
  const counts = new Map(groups.map(({ path, hostCount }) => [path, hostCount]));
  const shared = new Map();
  for (const host of selected) shared.set(host.group, (shared.get(host.group) ?? 0) + 1);
  return group => {
    if (!group) return rootComplete;
    if (!counts.has(group) && groups.length >= 1000) return false;
    return (shared.get(group) ?? 0) === (counts.get(group) ?? 0);
  };
}

export function describe(host) {
  return (host.group || '未分组') + ' / ' + host.label + '  [' + host.username + '@' + host.hostname + ' · ' + (host.port ?? 22) + ']';
}

export function reviewLine(row) {
  const reasons = { manual: '请手动更新', rename: '可确认改名', conflict: '匹配有歧义', incomplete: '该组已有主机未完整核对' };
  const targets = row.targets.map(describe);
  const neighbors = row.neighbors.map(describe);
  return reasons[row.action] + '｜Tabby：' + describe(row.host) +
    (targets.length ? '｜Netcatty：' + targets.join('；') : '') +
    (neighbors.length ? '｜同批其他配置：' + neighbors.join('；') : '');
}
