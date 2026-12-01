#!/usr/bin/env node
/**
 * dev-workflow <command> [args]
 *   init [dir]         copy the skills/agents into a project and offer integration setup
 *   connect|status|disconnect [dir]   manage GitHub / GitLab / Jira / Zoho
 */
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const [cmd = 'help', ...rest] = process.argv.slice(2);
const script = { init: 'install.mjs', connect: 'setup.mjs', status: 'setup.mjs', disconnect: 'setup.mjs' }[cmd];

if (!script) {
  console.log(`Usage: dev-workflow <init|connect|status|disconnect> [project-dir] [options]

  init          install the workflow skills into a project (then set up integrations)
  connect       add or update GitHub / GitLab / Jira / Zoho
  status        show configured integrations (--verify checks tokens)
  disconnect    remove one (--platform github|gitlab|jira|zoho)

Options for init: --tracker jira|zoho  --with-hook  --force  --dry-run  --no-setup`);
  process.exit(cmd === 'help' || cmd === '--help' ? 0 : 1);
}
const args = script === 'setup.mjs' ? [cmd, ...rest] : rest;
process.exit(spawnSync(process.execPath, [join(here, script), ...args], { stdio: 'inherit' }).status ?? 1);
