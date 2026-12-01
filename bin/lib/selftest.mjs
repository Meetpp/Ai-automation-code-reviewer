/** Self-test against a local mock of the GitHub and GitLab APIs. Run: node bin/setup.mjs --selftest */
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readConf, updateConf } from './conf.mjs';
import { SetupError, normalizeHost, validateGithub, validateGitlab, checkName, checkGroupPath } from './platforms.mjs';
import { connect, disconnect } from './setup.mjs';

const GOOD = 'good-token-0123456789';

function mock() {
  return createServer((req, res) => {
    const send = (code, body, headers = {}) => {
      res.writeHead(code, { 'content-type': 'application/json', ...headers });
      res.end(JSON.stringify(body));
    };
    const gh = req.headers.authorization === `Bearer ${GOOD}`;
    const gl = req.headers['private-token'] === GOOD;
    const url = req.url;
    if (url === '/user') return gh ? send(200, { login: 'Octo' }, { 'x-oauth-scopes': 'repo, read:org' }) : send(401, {});
    if (url === '/repos/acme/app') return send(200, { default_branch: 'main', permissions: { push: true } });
    if (url === '/repos/acme/readonly') return send(200, { permissions: { push: false } });
    if (url.startsWith('/repos/')) return send(404, {});
    if (url === '/api/v4/user') return gl ? send(200, { username: 'gitty' }) : send(401, {});
    if (url === '/api/v4/personal_access_tokens/self') return send(200, { scopes: ['read_api'], expires_at: null });
    if (url === '/api/v4/projects/team%2Fapp') return send(200, { default_branch: 'main', permissions: { project_access: { access_level: 30 } } });
    if (url === '/api/v4/projects/team%2Fguest') return send(200, { permissions: { project_access: { access_level: 10 } } });
    return send(404, {});
  });
}

export async function selftest() {
  const server = mock();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const dir = mkdtempSync(join(tmpdir(), 'wf-setup-'));
  const confPath = join(dir, '.claude/dev-workflow.conf');
  let passed = 0;
  let total = 0;
  const test = async (name, fn) => {
    total++;
    try {
      await fn();
      passed++;
    } catch (e) {
      console.error(`FAIL ${name}: ${e.message}`);
    }
  };
  const eq = (a, b) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${JSON.stringify(a)} !== ${JSON.stringify(b)}`); };
  const rejects = async (p, re) => {
    try { await p; } catch (e) { if (e instanceof SetupError && re.test(e.message)) return; throw new Error(`wrong error: ${e.message}`); }
    throw new Error('did not reject');
  };
  const gh = { token: GOOD, user: 'octo', repo: 'acme/app', apiUrl: base };
  const gl = { token: GOOD, user: 'gitty', project: 'team/app', host: base };

  try {
    await test('github ok', async () => { const r = await validateGithub(gh); eq([r.login, r.canPush, r.warnings.length], ['Octo', true, 0]); });
    await test('github bad token', () => rejects(validateGithub({ ...gh, token: 'nope' }), /rejected/));
    await test('github wrong user', () => rejects(validateGithub({ ...gh, user: 'someone' }), /belongs to/));
    await test('github repo missing', () => rejects(validateGithub({ ...gh, repo: 'acme/ghost' }), /not found/));
    await test('github read-only warns', async () => { const r = await validateGithub({ ...gh, repo: 'acme/readonly' }); eq(r.canPush, false); if (!r.warnings.length) throw new Error('no warning'); });
    await test('gitlab ok + scope warning', async () => { const r = await validateGitlab(gl); eq([r.login, r.canPush], ['gitty', true]); if (!/api/.test(r.warnings[0] ?? '')) throw new Error('no scope warning'); });
    await test('gitlab bad token', () => rejects(validateGitlab({ ...gl, token: 'nope' }), /rejected/));
    await test('gitlab wrong user', () => rejects(validateGitlab({ ...gl, user: 'other' }), /belongs to/));
    await test('gitlab project missing', () => rejects(validateGitlab({ ...gl, project: 'team/ghost' }), /not found/));
    await test('gitlab guest role warns', async () => { const r = await validateGitlab({ ...gl, project: 'team/guest' }); eq(r.canPush, false); });
    await test('unreachable host', () => rejects(validateGitlab({ ...gl, host: 'http://127.0.0.1:9' }), /Could not reach/));

    await test('input validation', async () => {
      await rejects(Promise.resolve().then(() => checkName('x', 'a b')), /may only contain/);
      await rejects(Promise.resolve().then(() => checkGroupPath('g', 'a/../b')), /may only contain/);
      await rejects(Promise.resolve().then(() => normalizeHost('http://gitlab.example.com')), /https/);
      await rejects(Promise.resolve().then(() => normalizeHost('https://user:pw@gitlab.example.com')), /credentials/);
      eq(normalizeHost('gitlab.example.com/'), 'https://gitlab.example.com');
    });

    await test('conf keeps comments, replaces and removes', () => {
      writeFileSync(join(dir, 'c.conf'), "# keep me\nA='1'\nB='2'\n");
      updateConf(join(dir, 'c.conf'), { set: { A: 'x', C: '3' }, remove: ['B'] });
      eq(readFileSync(join(dir, 'c.conf'), 'utf8'), "# keep me\nA='x'\nC='3'\n");
      let threw = false;
      try { updateConf(join(dir, 'c.conf'), { set: { A: "x'; rm" } }); } catch { threw = true; }
      if (!threw) throw new Error('quote injection accepted');
    });

    const env = { WORKFLOW_SETUP_TOKEN: GOOD };
    const ni = { confPath, nonInteractive: true, storeCredentials: false, env };
    process.env.GITHUB_API_URL = base;
    const quiet = async (fn) => { const o = [console.log, console.error]; console.log = console.error = () => {}; try { return await fn(); } finally { [console.log, console.error] = o; } };

    await test('invalid credentials save nothing', async () => {
      await rejects(quiet(() => connect({ ...ni, env: { WORKFLOW_SETUP_TOKEN: 'nope' }, values: { user: 'octo', repo: 'app', org: 'acme' } }, 'github')), /rejected/);
      eq(readConf(confPath), {});
    });
    await test('github connect (org) writes config, never the token', async () => {
      await quiet(() => connect({ ...ni, values: { user: 'octo', repo: 'app', org: 'acme' } }, 'github'));
      eq(readConf(confPath), { CODE_HOST: 'github', GITHUB_USER: 'octo', GITHUB_REPO: 'acme/app' });
      if (readFileSync(confPath, 'utf8').includes(GOOD)) throw new Error('token leaked into conf');
    });
    await test('gitlab connect (self-managed host)', async () => {
      await quiet(() => connect({ ...ni, values: { user: 'gitty', group: 'team', project: 'app', host: base } }, 'gitlab'));
      eq(readConf(confPath).GITLAB_PROJECT, 'team/app');
      eq(readConf(confPath).CODE_HOST, 'gitlab');
      if (readFileSync(confPath, 'utf8').includes(GOOD)) throw new Error('token leaked into conf');
    });
    await test('zoho + jira selection', async () => {
      await quiet(() => connect({ ...ni, values: { email: 'me@example.com' } }, 'zoho'));
      eq([readConf(confPath).TRACKER, readConf(confPath).ZOHO_OWNER_EMAIL], ['zoho', 'me@example.com']);
      await quiet(() => connect({ ...ni, values: {} }, 'jira'));
      eq(readConf(confPath).TRACKER, 'jira');
    });
    await test('disconnect removes only that integration', async () => {
      await quiet(async () => disconnect(confPath, 'gitlab'));
      const c = readConf(confPath);
      eq([c.GITLAB_PROJECT, c.CODE_HOST, c.GITHUB_REPO, c.TRACKER], [undefined, undefined, 'acme/app', 'jira']);
    });
  } finally {
    delete process.env.GITHUB_API_URL;
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
  console.log(`selftest: ${passed}/${total} ${passed === total ? 'OK' : 'FAILED'}`);
  if (passed !== total) process.exit(1);
}
