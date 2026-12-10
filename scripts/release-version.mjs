import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { pathToFileURL } from 'node:url';

const stable = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
function compare(a, b) {
  const left = a.slice(1).split('.').map(Number);
  const right = b.slice(1).split('.').map(Number);
  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2];
}
export function releaseVersion(tags, atHead, base, requested = '') {
  if (requested && !stable.test(requested)) throw new Error('发布标签须使用 vX.Y.Z 格式');
  const existing = atHead.filter(tag => stable.test(tag)).sort(compare).at(-1);
  if (existing) {
    if (requested && requested !== existing) throw new Error('该提交已有版本 ' + existing);
    return existing.slice(1);
  }
  const latest = tags.filter(tag => stable.test(tag)).sort(compare).at(-1);
  if (!latest) {
    if (requested && requested !== 'v' + base) throw new Error('首次发布使用项目版本 v' + base);
    return base;
  }
  if (requested) {
    if (compare(requested, latest) <= 0) throw new Error('指定版本必须高于 ' + latest);
    return requested.slice(1);
  }
  const [major, minor, patch] = latest.slice(1).split('.');
  return [major, minor, Number(patch) + 1].join('.');
}

const manifests = ['package.json', 'package-lock.json', 'src/netcatty.plugin.json'];
function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

function hasLocalChanges(cwd) {
  if (git(cwd, 'status', '--porcelain', '--', '.', ...manifests.map(file => ':(exclude)' + file))) return true;
  return manifests.some(file => {
    const committed = JSON.parse(git(cwd, 'show', 'HEAD:' + file));
    const current = JSON.parse(readFileSync(join(cwd, file), 'utf8'));
    // Building writes these version fields back into the checkout.
    current.version = committed.version;
    if (file === 'package-lock.json' && current.packages?.[''] && committed.packages?.['']) {
      current.packages[''].version = committed.packages[''].version;
    }
    return !isDeepStrictEqual(current, committed);
  });
}

export function buildVersion(cwd, requested = '') {
  const head = git(cwd, 'rev-parse', 'HEAD');
  const refs = git(cwd, 'ls-remote', '--tags', 'origin', 'v*');
  const tags = [], atHead = [];
  for (const line of refs.split(/\r?\n/)) {
    const match = /^(\S+)\s+refs\/tags\/(v[\d.]+)(?:\^\{\})?$/.exec(line);
    if (!match || !stable.test(match[2])) continue;
    tags.push(match[2]);
    if (match[1] === head) atHead.push(match[2]);
  }
  const base = JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8')).version;
  return releaseVersion(tags, atHead.length && hasLocalChanges(cwd) ? [] : atHead, base, requested);
}

export function stampVersion(cwd, version = buildVersion(cwd)) {
  if (!stable.test('v' + version)) throw new Error('无效构建版本 ' + version);
  for (const file of manifests) {
    const path = join(cwd, file);
    const source = readFileSync(path, 'utf8');
    const data = JSON.parse(source);
    const rootPackage = file === 'package-lock.json' ? data.packages[''] : null;
    if (data.version === version && (!rootPackage || rootPackage.version === version)) continue;
    data.version = version;
    if (rootPackage) rootPackage.version = version;
    const updated = file === 'src/netcatty.plugin.json'
      ? source.replace(/("version"\s*:\s*)"[^"]*"/, '$1"' + version + '"')
      : JSON.stringify(data, null, 2) + '\n';
    writeFileSync(path, updated);
  }
  return version;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(buildVersion(process.cwd(), process.env.REQUESTED_TAG?.trim()));
}
