#!/usr/bin/env node
/**
 * Configure, check or remove integrations (GitHub, GitLab, Jira, Zoho) for a project.
 *
 *   node bin/setup.mjs [connect|status|disconnect] [project-dir] [options]
 *
 *   connect      interactive menu (or --platform github|gitlab|jira|zoho)
 *   status       show what is configured; --verify checks tokens against the APIs
 *   disconnect   --platform <name> removes that integration's settings
 *
 * Non-interactive connect: --non-interactive --platform github --user U --repo R [--org O]
 *   or --platform gitlab --user U --group G --project P [--host https://gitlab.example.com]
 * with the token in the WORKFLOW_SETUP_TOKEN env var (never on the command line).
 * Add --store-credentials to hand it to gh/glab's own credential store.
 */
import { join, resolve } from 'node:path';
import { SetupError } from './lib/platforms.mjs';
import { createPrompter } from './lib/prompt.mjs';
import { connect, connectInteractive, disconnect, status } from './lib/setup.mjs';

const argv = process.argv.slice(2);

if (argv.includes('--selftest')) {
  const { selftest } = await import('./lib/selftest.mjs');
  await selftest();
  process.exit(0);
}

const VALUE_FLAGS = ['--platform', '--user', '--repo', '--org', '--group', '--project', '--host', '--email'];
const opt = (name) => {
  const i = argv.indexOf(name);
  return i === -1 ? undefined : argv[i + 1];
};
const consumed = new Set(VALUE_FLAGS.map(opt).filter((v) => v !== undefined));
const positional = argv.filter((a) => !a.startsWith('--') && !consumed.has(a));
const command = ['connect', 'status', 'disconnect'].includes(positional[0]) ? positional.shift() : 'connect';
const confPath = join(resolve(positional[0] ?? process.cwd()), '.claude/dev-workflow.conf');
const nonInteractive = argv.includes('--non-interactive');
const platform = opt('--platform');
const values = Object.fromEntries(
  ['user', 'repo', 'org', 'group', 'project', 'host', 'email'].filter((k) => opt(`--${k}`) !== undefined).map((k) => [k, opt(`--${k}`)]),
);

try {
  if (command === 'status') {
    await status(confPath, { verify: argv.includes('--verify') });
  } else if (command === 'disconnect') {
    if (!platform) throw new SetupError('Pass --platform github|gitlab|jira|zoho.');
    disconnect(confPath, platform);
  } else if (nonInteractive) {
    if (!platform) throw new SetupError('Pass --platform github|gitlab|jira|zoho.');
    await connect({ confPath, values, nonInteractive: true, storeCredentials: argv.includes('--store-credentials') }, platform);
  } else {
    if (!process.stdin.isTTY) throw new SetupError('No terminal detected. Use --non-interactive with flags, or run this in a terminal.');
    const prompter = createPrompter();
    try {
      const ctx = { confPath, values, nonInteractive: false, prompter };
      if (platform) await connect(ctx, platform);
      else await connectInteractive(ctx);
    } finally {
      prompter.close();
    }
  }
} catch (e) {
  if (!(e instanceof SetupError)) throw e;
  console.error(`✗ ${e.message}`);
  process.exit(1);
}
