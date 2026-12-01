/**
 * Read and update `.claude/dev-workflow.conf` (plain KEY='value' lines).
 * Holds non-secret settings only: tokens are never written here.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const LINE = /^\s*([A-Z][A-Z0-9_]*)\s*=\s*'([^']*)'\s*$/;
const HEADER = "# Read by the dev-workflow skills. Plain KEY='value' lines. No secrets in this file.";

export function readConf(path) {
  const out = {};
  if (!existsSync(path)) return out;
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const m = LINE.exec(line);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

/** Set and/or remove keys, keeping every other line (comments included) as it was. */
export function updateConf(path, { set = {}, remove = [] }) {
  for (const [k, v] of Object.entries(set)) {
    if (/['\r\n]/.test(v)) throw new Error(`Value for ${k} contains a quote or line break`);
  }
  const lines = existsSync(path) ? readFileSync(path, 'utf8').split('\n') : [HEADER, ''];
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  const written = new Set();
  const out = [];
  for (const line of lines) {
    const m = LINE.exec(line);
    if (m && remove.includes(m[1])) continue;
    if (m && m[1] in set) {
      out.push(`${m[1]}='${set[m[1]]}'`);
      written.add(m[1]);
      continue;
    }
    out.push(line);
  }
  for (const [k, v] of Object.entries(set)) if (!written.has(k)) out.push(`${k}='${v}'`);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, out.join('\n') + '\n');
}
