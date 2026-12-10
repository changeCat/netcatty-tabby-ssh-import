import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { buildVersion, releaseVersion, stampVersion } from '../scripts/release-version.mjs';
import { version } from '../dist/package/version.mjs';

test('the displayed build version matches the packaged plugin manifest', () => {
  const manifest = JSON.parse(readFileSync(new URL('../dist/package/netcatty.plugin.json', import.meta.url)));
  assert.equal(version, manifest.version);
});

test('selects only stable tags and validates explicitly requested releases', () => {
  assert.equal(releaseVersion(['v3.0.0-beta.1'], [], '0.1.0'), '0.1.0');
  assert.equal(releaseVersion(['v1.0.9', 'v1.0.10'], [], '9.0.0'), '1.0.11');
  assert.equal(releaseVersion(['v1.2.0'], [], '0.1.0', 'v2.0.0'), '2.0.0');
  assert.throws(() => releaseVersion([], [], '0.1.0', 'v1.0.0'), /首次发布/);
  assert.throws(() => releaseVersion([], [], '0.1.0', 'v01.0.0'), /格式/);
  assert.throws(() => releaseVersion(['v1.2.0'], [], '0.1.0', 'v1.1.0'), /高于/);
  assert.throws(() => releaseVersion(['v1.2.0'], ['v1.2.0'], '0.1.0', 'v2.0.0'), /已有版本/);
});

test('local builds and release reruns agree using lightweight and annotated remote tags', t => {
  const root = mkdtempSync(join(tmpdir(), 'netcatty-version-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, 'work'), origin = join(root, 'origin.git');
  mkdirSync(join(cwd, 'src'), { recursive: true });
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.org',
    '-c', 'commit.gpgsign=false', '-c', 'tag.gpgSign=false', ...args], { cwd, stdio: 'pipe' });
  const write = (file, data) => writeFileSync(join(cwd, file), JSON.stringify(data, null, 2) + '\n');
  git('init', '--bare', origin);
  git('init');
  git('remote', 'add', 'origin', origin);
  write('package.json', { version: '0.1.0' });
  write('package-lock.json', { version: '0.1.0', packages: { '': { version: '0.1.0' } } });
  write('src/netcatty.plugin.json', { version: '0.1.0' });
  git('add', '.');
  git('commit', '-m', 'Initial');
  git('tag', 'v9.0.0');
  assert.equal(buildVersion(cwd), '0.1.0');
  git('tag', '-a', 'v1.2.3', '-m', 'Release');
  git('push', 'origin', 'refs/tags/v1.2.3');
  assert.equal(stampVersion(cwd), '1.2.3');
  assert.equal(buildVersion(cwd), '1.2.3');
  write('src/netcatty.plugin.json', { version: '1.2.3', displayName: 'Updated' });
  assert.equal(stampVersion(cwd), '1.2.4');
  assert.equal(stampVersion(cwd), '1.2.4');
  git('add', '.');
  git('commit', '-m', 'Update');
  assert.equal(buildVersion(cwd), '1.2.4');
  git('push', 'origin', 'HEAD:refs/tags/v1.2.4');
  assert.equal(buildVersion(cwd), '1.2.4');
  git('checkout', '--detach', 'HEAD~1');
  assert.equal(buildVersion(cwd), '1.2.3');
  write('new-file.json', {});
  assert.equal(buildVersion(cwd), '1.2.5');
});
