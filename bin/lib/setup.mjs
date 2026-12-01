/**
 * Integration setup flows: connect, status, disconnect for GitHub, GitLab, Jira and Zoho.
 * Non-secret settings go to .claude/dev-workflow.conf. Tokens are validated and then handed
 * to the platform CLI's own credential store (or left to an env var). They are never written
 * to a file by this tool.
 */
import { spawnSync } from 'node:child_process';
import { readConf, updateConf } from './conf.mjs';
import { SetupError, checkGroupPath, checkName, normalizeHost, permissionsHelp, validateGithub, validateGitlab } from './platforms.mjs';

export const PLATFORMS = [
  { value: 'github', label: 'GitHub  (pull requests via the gh CLI)' },
  { value: 'gitlab', label: 'GitLab  (merge requests via GitLab MCP or glab; GitLab.com or self-managed)' },
  { value: 'jira', label: 'Jira    (tickets via the Atlassian MCP)' },
  { value: 'zoho', label: 'Zoho    (tickets via Zoho Projects / Zoho Sprints MCP)' },
];

const KEYS = {
  github: ['GITHUB_USER', 'GITHUB_REPO'],
  gitlab: ['GITLAB_HOST', 'GITLAB_USER', 'GITLAB_PROJECT'],
  jira: [],
  zoho: ['ZOHO_OWNER_EMAIL'],
};
const DEFAULT_GITLAB_HOST = 'https://gitlab.com';

function tokenFrom(ctx) {
  return ctx.nonInteractive ? (ctx.env.WORKFLOW_SETUP_TOKEN ?? '') : null;
}

/** Value from flags, else a prompt; non-interactive runs fail on a missing required value. */
async function field(ctx, key, question, { def = '', required = true } = {}) {
  const given = ctx.values[key];
  if (given !== undefined) return String(given).trim();
  if (ctx.nonInteractive) {
    if (required) throw new SetupError(`Missing --${key} (required in non-interactive mode).`);
    return def;
  }
  const answer = await ctx.prompter.ask(question, def);
  if (required && !answer) throw new SetupError(`${question} is required.`);
  return answer;
}

/** Run one attempt; on a SetupError show it and (interactively) offer a retry. Nothing is saved on failure. */
async function withRetry(ctx, attempt) {
  for (;;) {
    try {
      return await attempt();
    } catch (e) {
      if (!(e instanceof SetupError)) throw e;
      console.error(`\n✗ ${e.message}`);
      if (ctx.nonInteractive) throw e;
      if (!(await ctx.prompter.confirm('Try again?'))) {
        console.log('Nothing was saved.');
        return false;
      }
    }
  }
}

function storeToken(cli, args, token) {
  const r = spawnSync(cli, args, { input: `${token}\n`, encoding: 'utf8' });
  if (r.error?.code === 'ENOENT') return 'missing';
  return r.status === 0 ? 'stored' : 'failed';
}

async function offerStorage(ctx, { name, cli, args, token, envVar, loginCmd }) {
  console.log(`\nThe token was NOT written to any file. To let the skills use it:`);
  if (ctx.nonInteractive && !ctx.storeCredentials) {
    console.log(`  export ${envVar}=<your token>   (or run: ${loginCmd})`);
    return;
  }
  const ask = ctx.nonInteractive
    ? true
    : await ctx.prompter.confirm(`Store it in the ${name} CLI's own credential store now (replaces any existing login for that host)?`);
  if (ask) {
    const result = storeToken(cli, args, token);
    if (result === 'stored') return console.log(`✓ Stored by \`${cli}\`.`);
    console.log(result === 'missing' ? `  \`${cli}\` is not installed.` : `  \`${cli}\` could not store the token.`);
  }
  console.log(`  Instead, export ${envVar}=<your token> in your shell profile or secret manager, or run: ${loginCmd}`);
}

async function connectGithub(ctx) {
  if (!ctx.nonInteractive) console.log(`\nGitHub needs a personal access token you create yourself.\n${permissionsHelp.github()}\n`);
  const saved = await withRetry(ctx, async () => {
    const user = checkName('GitHub username', await field(ctx, 'user', 'GitHub username'));
    const org = await field(ctx, 'org', 'Organization (leave blank if the repository is under your own account)', { required: false });
    const name = checkName('Repository name', await field(ctx, 'repo', 'Repository name'));
    const owner = org ? checkName('Organization', org) : user;
    const token = tokenFrom(ctx) ?? (await ctx.prompter.secret('Personal access token'));
    if (!token) throw new SetupError('A token is required (non-interactive: set WORKFLOW_SETUP_TOKEN).');
    console.log('\nValidating with GitHub…');
    const res = await validateGithub({ token, user, repo: `${owner}/${name}` });
    return { res, user, repo: `${owner}/${name}`, token };
  });
  if (!saved) return false;
  const { res, user, repo, token } = saved;
  console.log(`✓ Authenticated as ${res.login}; access to ${repo} ${res.canPush ? '(can push)' : '(read-only)'}.`);
  res.warnings.forEach((w) => console.log(`  ! ${w}`));
  updateConf(ctx.confPath, { set: { CODE_HOST: 'github', GITHUB_USER: user, GITHUB_REPO: repo } });
  console.log(`✓ Saved to ${ctx.confPath} (no secrets).`);
  if (!process.env.GITHUB_API_URL) {
    await offerStorage(ctx, { name: 'GitHub', cli: 'gh', args: ['auth', 'login', '--hostname', 'github.com', '--with-token'], token, envVar: 'GH_TOKEN', loginCmd: 'gh auth login' });
  }
  return true;
}

async function connectGitlab(ctx) {
  const hostGiven = ctx.values.host;
  const saved = await withRetry(ctx, async () => {
    const host = normalizeHost(await field(ctx, 'host', 'GitLab URL', { def: DEFAULT_GITLAB_HOST }));
    if (!ctx.nonInteractive && hostGiven === undefined) console.log(`\nGitLab needs a personal access token you create yourself.\n${permissionsHelp.gitlab(host)}\n`);
    const user = checkName('GitLab username', await field(ctx, 'user', 'GitLab username'));
    const group = checkGroupPath('Group / namespace', await field(ctx, 'group', 'Group or namespace (e.g. my-group or my-group/sub-group; your username for a personal project)'));
    const name = checkName('Project name', await field(ctx, 'project', 'Project (repository) name'));
    const project = `${group}/${name}`;
    const token = tokenFrom(ctx) ?? (await ctx.prompter.secret('Personal access token'));
    if (!token) throw new SetupError('A token is required (non-interactive: set WORKFLOW_SETUP_TOKEN).');
    console.log(`\nValidating with ${host}…`);
    const res = await validateGitlab({ token, user, project, host });
    return { res, user, project, host, token };
  });
  if (!saved) return false;
  const { res, user, project, host, token } = saved;
  console.log(`✓ Authenticated as ${res.login}; access to ${project} ${res.canPush ? '(can push)' : '(read-only)'}.`);
  res.warnings.forEach((w) => console.log(`  ! ${w}`));
  updateConf(ctx.confPath, { set: { CODE_HOST: 'gitlab', GITLAB_HOST: host, GITLAB_USER: user, GITLAB_PROJECT: project } });
  console.log(`✓ Saved to ${ctx.confPath} (no secrets).`);
  const u = new URL(host);
  if (!u.pathname.replace(/\/+$/, '')) {
    const args = ['auth', 'login', '--hostname', u.host, '--stdin', ...(u.protocol === 'http:' ? ['--api-protocol', 'http'] : [])];
    await offerStorage(ctx, { name: 'GitLab', cli: 'glab', args, token, envVar: 'GITLAB_TOKEN', loginCmd: `glab auth login --hostname ${u.host}` });
  } else {
    console.log('  Set GITLAB_TOKEN=<your token> in your shell profile or secret manager.');
  }
  console.log('  For the GitLab MCP, run `/mcp` inside Claude Code and authenticate GitLab.');
  return true;
}

async function connectJira(ctx) {
  updateConf(ctx.confPath, { set: { TRACKER: 'jira' } });
  console.log(`\n✓ Jira selected (TRACKER='jira' saved to ${ctx.confPath}).`);
  console.log('  Jira signs in through the Atlassian MCP, so no token is collected here.');
  console.log('  Next: start Claude Code, run `/mcp` and authenticate Atlassian.');
  return true;
}

async function connectZoho(ctx) {
  const email = await field(ctx, 'email', 'Your Zoho account email (whose items count as "mine"; blank to skip)', { required: false });
  if (email && !/^[^\s@'"]+@[^\s@'"]+\.[^\s@'"]+$/.test(email)) throw new SetupError('That does not look like an email address.');
  updateConf(ctx.confPath, { set: { TRACKER: 'zoho', ...(email ? { ZOHO_OWNER_EMAIL: email } : {}) } });
  console.log(`\n✓ Zoho selected (saved to ${ctx.confPath}).`);
  console.log('  Zoho signs in through its MCP connector, so no token is collected here.');
  console.log('  Next: start Claude Code, run `/mcp` and authenticate Zoho Projects (Zoho Sprints may be read-only).');
  return true;
}

const CONNECTORS = { github: connectGithub, gitlab: connectGitlab, jira: connectJira, zoho: connectZoho };

export async function connect(ctx, platform) {
  const fn = CONNECTORS[platform];
  if (!fn) throw new SetupError(`Unknown platform "${platform}". Choose github, gitlab, jira or zoho.`);
  return fn({ values: {}, env: process.env, ...ctx });
}

export async function connectInteractive(ctx) {
  for (;;) {
    const platform = await ctx.prompter.choose('Which integration do you want to configure?', PLATFORMS);
    try {
      await connect(ctx, platform);
    } catch (e) {
      if (!(e instanceof SetupError)) throw e;
      console.error(`✗ ${e.message}`);
    }
    if (!(await ctx.prompter.confirm('\nConfigure another integration?', false))) return;
  }
}

export function disconnect(confPath, platform) {
  if (!CONNECTORS[platform]) throw new SetupError(`Unknown platform "${platform}".`);
  const conf = readConf(confPath);
  const remove = [...KEYS[platform]];
  if ((platform === 'github' || platform === 'gitlab') && conf.CODE_HOST === platform) remove.push('CODE_HOST');
  if ((platform === 'jira' || platform === 'zoho') && conf.TRACKER === platform) remove.push('TRACKER');
  updateConf(confPath, { remove });
  console.log(`✓ Removed ${platform} settings from ${confPath}.`);
  if (platform === 'github') console.log('  To also sign the CLI out: gh auth logout --hostname github.com   (and revoke the token at https://github.com/settings/tokens).');
  if (platform === 'gitlab') console.log(`  To also sign the CLI out: glab auth logout --hostname ${conf.GITLAB_HOST ? new URL(conf.GITLAB_HOST).host : 'gitlab.com'}   (and revoke the token in your GitLab access-token settings).`);
  if (platform === 'jira' || platform === 'zoho') console.log('  To sign out of the connector, run `/mcp` in Claude Code.');
}

function ghCliToken() {
  const r = spawnSync('gh', ['auth', 'token', '--hostname', 'github.com'], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : '';
}

export async function status(confPath, { verify = false, env = process.env } = {}) {
  const c = readConf(confPath);
  console.log(`Integrations in ${confPath}\n`);
  const row = (name, state, detail = '') => console.log(`  ${name.padEnd(8)} ${state.padEnd(15)} ${detail}`);
  const active = (k, v) => (c[k] === v ? ' (active)' : '');

  for (const p of ['github', 'gitlab']) {
    const keys = KEYS[p];
    if (!keys.every((k) => c[k])) {
      row(p, 'not configured');
      continue;
    }
    const detail = p === 'github' ? `${c.GITHUB_USER} @ ${c.GITHUB_REPO}` : `${c.GITLAB_USER} @ ${c.GITLAB_HOST}/${c.GITLAB_PROJECT}`;
    if (!verify) {
      row(p, 'configured', detail + active('CODE_HOST', p));
      continue;
    }
    const token = p === 'github' ? (env.GH_TOKEN || env.GITHUB_TOKEN || ghCliToken()) : (env.GITLAB_TOKEN || env.GITLAB_PRIVATE_TOKEN);
    if (!token) {
      row(p, 'unverified', `${detail} (no token found; set ${p === 'github' ? 'GH_TOKEN' : 'GITLAB_TOKEN'} or sign in with the CLI)`);
      continue;
    }
    try {
      const res = p === 'github'
        ? await validateGithub({ token, user: c.GITHUB_USER, repo: c.GITHUB_REPO })
        : await validateGitlab({ token, user: c.GITLAB_USER, project: c.GITLAB_PROJECT, host: c.GITLAB_HOST });
      row(p, 'connected', detail + active('CODE_HOST', p));
      res.warnings.forEach((w) => console.log(`           ! ${w}`));
    } catch (e) {
      if (!(e instanceof SetupError)) throw e;
      row(p, 'needs reconnect', `${detail}: ${e.message}`);
    }
  }
  row('jira', c.TRACKER === 'jira' ? 'selected' : 'not selected', 'sign-in via /mcp (Atlassian)');
  row('zoho', c.TRACKER === 'zoho' ? 'selected' : 'not selected', (c.ZOHO_OWNER_EMAIL ?? '') + ' sign-in via /mcp (Zoho)');
  if (!verify) console.log('\nRun with --verify to check each token against its API.');
}
