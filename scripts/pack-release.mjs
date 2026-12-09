import { resolve } from 'node:path';
import { buildPluginPackage, validatePluginPackage } from '@netcatty/plugin-cli';
import { build, stage } from './build.mjs';

const version = await build();
const output = resolve('dist', 'netcatty-tabby-ssh-import-' + version + '.ncpkg');
const built = await buildPluginPackage(stage, output);
const checked = await validatePluginPackage(output);
if (checked.manifest.version !== version || checked.contentSha256 !== built.contentSha256) {
  throw new Error('Package integrity mismatch');
}
console.log(output, built.sha256);
