#!/usr/bin/env node
/** Copy bin/ and the plugin into sdk/ so `npm pack` in sdk/ ships a self-contained package. */
import { cpSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sdk = join(root, 'sdk');
const skip = (src) => !/__pycache__|node_modules|\.pyc$/.test(src);
for (const [from, to] of [['bin', 'bin'], ['plugins/dev-workflow', 'plugins/dev-workflow']]) {
  rmSync(join(sdk, to), { recursive: true, force: true });
  cpSync(join(root, from), join(sdk, to), { recursive: true, filter: skip });
}
cpSync(join(root, 'LICENSE'), join(sdk, 'LICENSE'));
console.log('sdk/ ready');
