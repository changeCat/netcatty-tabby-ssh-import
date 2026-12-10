import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { build as bundle } from 'esbuild';
import { stampVersion } from './release-version.mjs';

export const stage = 'dist/package';
export async function build() {
  const version = stampVersion(process.cwd(), process.env.RELEASE_VERSION);
  console.log('构建版本 v' + version);
  const require = createRequire(import.meta.url);
  const yamlRoot = dirname(require.resolve('js-yaml/package.json'));
  await mkdir(stage, { recursive: true });
  await writeFile(join(stage, 'version.mjs'), 'export const version = ' + JSON.stringify(version) + ';\n');
  for (const file of ['netcatty.plugin.json', 'host.mjs', 'plugin.mjs', 'planner.mjs', 'config-file.mjs', 'preview-page.mjs', 'vault-preview.mjs', 'selection.mjs']) {
    await copyFile('src/' + file, join(stage, file));
  }
  await bundle({
    entryPoints: ['vendor/netcatty/packages/plugin-sdk/src/hostDom.ts'],
    outfile: join(stage, 'host-dom.mjs'), bundle: true, format: 'esm', platform: 'browser',
    minify: true, legalComments: 'inline',
  });
  await copyFile('vendor/netcatty/LICENSE', join(stage, 'Netcatty-SDK-LICENSE.txt'));
  await copyFile('node_modules/@remote-dom/core/LICENSE.md', join(stage, 'remote-dom-LICENSE.txt'));
  await copyFile(join(yamlRoot, 'dist/js-yaml.mjs'), join(stage, 'yaml.mjs'));
  await copyFile(join(yamlRoot, 'LICENSE'), join(stage, 'js-yaml-LICENSE.txt'));
  for (const file of ['README.md', 'LICENSE']) await copyFile(file, join(stage, file));
  return version;
}
if (import.meta.url === pathToFileURL(process.argv[1]).href) await build();
