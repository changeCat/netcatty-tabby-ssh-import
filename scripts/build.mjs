import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

export const stage = 'dist/package';
export async function build() {
  const version = process.env.RELEASE_VERSION || JSON.parse(await readFile('package.json', 'utf8')).version;
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Invalid release version');
  const manifest = JSON.parse(await readFile('src/netcatty.plugin.json', 'utf8'));
  const require = createRequire(import.meta.url);
  const yamlRoot = dirname(require.resolve('js-yaml/package.json'));
  await mkdir(stage, { recursive: true });
  await writeFile(join(stage, 'netcatty.plugin.json'), JSON.stringify({ ...manifest, version }, null, 2) + '\n');
  for (const file of ['plugin.mjs', 'planner.mjs']) await copyFile('src/' + file, join(stage, file));
  await copyFile(join(yamlRoot, 'dist/js-yaml.mjs'), join(stage, 'yaml.mjs'));
  await copyFile(join(yamlRoot, 'LICENSE'), join(stage, 'js-yaml-LICENSE.txt'));
  for (const file of ['README.md', 'LICENSE']) await copyFile(file, join(stage, file));
  return version;
}
if (import.meta.url === pathToFileURL(process.argv[1]).href) await build();
