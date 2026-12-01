#!/usr/bin/env node
/**
 * Install the dev-workflow skills into another repo's .claude/ folder.
 *
 *   node bin/install.mjs [target-dir] [options]
 *
 *   --tracker jira|zoho   write .claude/dev-workflow.conf with TRACKER (only if the file is missing)
 *   --with-hook           also install the protected-branch push gate (hook + settings.json entry)
 *   --force               overwrite skills/agents that already exist in the target
 *   --dry-run             print what would change, write nothing
 *   --no-setup            skip the interactive integration setup (GitHub / GitLab / Jira / Zoho)
 *
 * No dependencies. The plugin under plugins/dev-workflow/ is the source.
 */
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createPrompter } from './lib/prompt.mjs';
import { connectInteractive } from './lib/setup.mjs';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const plugin = join(repoRoot, 'plugins/dev-workflow');

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const valueOf = (name) => {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1];
};
const valueArgs = new Set([valueOf('--tracker')].filter(Boolean));
const target = resolve(args.find((a) => !a.startsWith('--') && !valueArgs.has(a)) ?? process.cwd());

const tracker = valueOf('--tracker');
const dry = flag('--dry-run');
const force = flag('--force');

if (tracker && !['jira', 'zoho'].includes(tracker)) {
  console.error(`--tracker must be "jira" or "zoho" (got "${tracker}")`);
  process.exit(1);
}
if (!existsSync(target)) {
  console.error(`Target directory not found: ${target}`);
  process.exit(1);
}
if (target === repoRoot) {
  console.error('Target is this repo itself; pass the path of the project to install into.');
  process.exit(1);
}

const log = (verb, path) => console.log(`${dry ? '[dry-run] ' : ''}${verb.padEnd(9)} ${path.replace(target + '/', '')}`);

function copyEntries(srcDir, dstDir) {
  for (const name of readdirSync(srcDir)) {
    const dst = join(dstDir, name);
    if (existsSync(dst) && !force) {
      log('skip', dst + '  (exists, use --force)');
      continue;
    }
    log(existsSync(dst) ? 'overwrite' : 'add', dst);
    if (!dry) {
      mkdirSync(dstDir, { recursive: true });
      cpSync(join(srcDir, name), dst, { recursive: true });
    }
  }
}
copyEntries(join(plugin, 'skills'), join(target, '.claude/skills'));
copyEntries(join(plugin, 'agents'), join(target, '.claude/agents'));

// Project settings read by intake/ship. Never overwrite an existing file.
const conf = join(target, '.claude/dev-workflow.conf');
if (existsSync(conf)) {
  log('skip', conf + '  (exists)');
} else if (tracker) {
  const body = `# Read by the dev-workflow skills. Plain KEY='value' lines.\nTRACKER='${tracker}'\n${
    tracker === 'zoho' ? "# ZOHO_OWNER_EMAIL='you@example.com'\n" : ''
  }`;
  log('add', conf);
  if (!dry) {
    mkdirSync(dirname(conf), { recursive: true });
    writeFileSync(conf, body);
  }
}

if (flag('--with-hook')) {
  const hookDst = join(target, '.claude/hooks/restrict-protected-push.mjs');
  log(existsSync(hookDst) ? 'overwrite' : 'add', hookDst);
  if (!dry) {
    mkdirSync(dirname(hookDst), { recursive: true });
    cpSync(join(plugin, 'hooks/restrict-protected-push.mjs'), hookDst);
  }

  const settingsPath = join(target, '.claude/settings.json');
  let settings = {};
  if (existsSync(settingsPath)) {
    try {
      settings = JSON.parse(readFileSync(settingsPath, 'utf8'));
    } catch {
      console.error(`${settingsPath} is not valid JSON; add the hook entry by hand.`);
      process.exit(1);
    }
  }
  const command = 'node "$CLAUDE_PROJECT_DIR"/.claude/hooks/restrict-protected-push.mjs';
  settings.hooks ??= {};
  settings.hooks.PreToolUse ??= [];
  const present = settings.hooks.PreToolUse.some((e) => e.hooks?.some((h) => h.command === command));
  if (present) {
    log('skip', settingsPath + '  (hook already registered)');
  } else {
    log('update', settingsPath);
    settings.hooks.PreToolUse.push({
      matcher: 'Bash|Edit|Write|NotebookEdit|MultiEdit',
      hooks: [{ type: 'command', command }],
    });
    if (!dry) writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + '\n');
  }
  console.log('Note: the gate stays inactive until you create .claude/push-gate.conf yourself (see docs/AGENTIC_WORKFLOW.md).');
}

if (!dry && !flag('--no-setup') && process.stdin.isTTY) {
  const prompter = createPrompter();
  try {
    if (await prompter.confirm('\nSet up integrations now (GitHub, GitLab, Jira, Zoho)?')) {
      await connectInteractive({ confPath: conf, values: {}, nonInteractive: false, prompter });
    } else {
      console.log(`Later: node ${join(repoRoot, 'bin/setup.mjs')} connect ${target}`);
    }
  } finally {
    prompter.close();
  }
}

console.log(`\n${dry ? 'Dry run finished.' : 'Done.'} Open ${target} in Claude Code and run: /feature <ticket or description>`);
