/**
 * Validate GitHub / GitLab credentials against the official REST APIs.
 * Tokens go only into request headers. They are never logged, returned or put in error text.
 */
export class SetupError extends Error {}

const TIMEOUT_MS = 10_000;
const NAME = /^[A-Za-z0-9_.-]+$/;

export const permissionsHelp = {
  github: (_host) => `Create your own token at https://github.com/settings/personal-access-tokens/new
  Recommended: a fine-grained token limited to the one repository, with
    Contents: Read and write · Pull requests: Read and write · Issues: Read and write · Metadata: Read-only
  (Optional, to read workflow runs: Actions: Read-only.)
  A classic token also works with the "repo" scope, but it can reach every repo you can.`,
  gitlab: (host) => `Create your own token at ${host}/-/user_settings/personal_access_tokens
  Scope "api" is needed to open merge requests and edit issues ("read_api" is read-only).
  You need at least the Developer role on the project. Set an expiry date.`,
};

export function checkName(label, value) {
  if (!NAME.test(value) || value === '.' || value === '..') throw new SetupError(`${label} may only contain letters, digits, "-", "_" and ".".`);
  return value;
}

export function checkGroupPath(label, value) {
  const parts = value.split('/').filter(Boolean);
  if (!parts.length) throw new SetupError(`${label} is required.`);
  parts.forEach((p) => checkName(label, p));
  return parts.join('/');
}

/** Accept https://host[/prefix]; plain http only for localhost. Returns the cleaned base URL. */
export function normalizeHost(input) {
  let url;
  try {
    url = new URL(/^[a-z]+:\/\//i.test(input) ? input : `https://${input}`);
  } catch {
    throw new SetupError(`"${input}" is not a valid URL.`);
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    throw new SetupError('The GitLab URL must use https (http is allowed only for localhost).');
  }
  if (url.username || url.password) throw new SetupError('Do not put credentials in the URL.');
  return (url.origin + url.pathname).replace(/\/+$/, '');
}

async function call(url, headers) {
  try {
    return await fetch(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'error' });
  } catch (e) {
    const why = e?.name === 'TimeoutError' ? 'timed out' : 'network error or redirect';
    throw new SetupError(`Could not reach ${new URL(url).origin} (${why}).`);
  }
}
const json = (res) => res.json().catch(() => ({}));

export async function validateGithub({ token, user, repo, apiUrl = process.env.GITHUB_API_URL || 'https://api.github.com' }) {
  const base = apiUrl.replace(/\/+$/, '');
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'dev-workflow-setup',
  };
  const warnings = [];

  const me = await call(`${base}/user`, headers);
  if (me.status === 401) throw new SetupError('GitHub rejected the token (invalid, expired or revoked).');
  if (!me.ok) {
    const sso = me.headers.get('x-github-sso') ? ' The organization requires SAML SSO: authorize the token for it.' : '';
    throw new SetupError(`GitHub refused the request (HTTP ${me.status}).${sso}`);
  }
  const profile = await json(me);
  if (profile.login?.toLowerCase() !== user.toLowerCase()) {
    throw new SetupError(`This token belongs to "${profile.login}", not "${user}". Use the matching username or a token from that account.`);
  }
  const header = me.headers.get('x-oauth-scopes'); // classic tokens only
  const scopes = header === null ? null : header.split(',').map((s) => s.trim()).filter(Boolean);
  if (scopes && !scopes.includes('repo') && !scopes.includes('public_repo')) {
    warnings.push('Classic token has no "repo" scope: it cannot push or open pull requests.');
  }

  const r = await call(`${base}/repos/${repo}`, headers);
  if (r.status === 404) {
    throw new SetupError(`Repository "${repo}" was not found, or this token cannot see it. For a fine-grained token, add the repository to its access list.`);
  }
  if (!r.ok) {
    const sso = r.headers.get('x-github-sso') ? ' The organization requires SAML SSO: authorize the token for it.' : '';
    throw new SetupError(`Could not read "${repo}" (HTTP ${r.status}).${sso}`);
  }
  const info = await json(r);
  const canPush = Boolean(info.permissions?.push);
  if (!canPush) warnings.push(`Read-only access to ${repo}: pushing branches and opening pull requests will fail.`);
  return { login: profile.login, scopes, canPush, defaultBranch: info.default_branch ?? null, warnings };
}

export async function validateGitlab({ token, user, project, host }) {
  const base = `${normalizeHost(host)}/api/v4`;
  const headers = { 'PRIVATE-TOKEN': token, 'User-Agent': 'dev-workflow-setup' };
  const warnings = [];

  const me = await call(`${base}/user`, headers);
  if (me.status === 401) throw new SetupError('GitLab rejected the token (invalid, expired or revoked).');
  if (!me.ok) throw new SetupError(`GitLab refused the request (HTTP ${me.status}).`);
  const profile = await json(me);
  if (profile.username?.toLowerCase() !== user.toLowerCase()) {
    throw new SetupError(`This token belongs to "${profile.username}", not "${user}". Use the matching username or a token from that account.`);
  }

  let scopes = null;
  const self = await call(`${base}/personal_access_tokens/self`, headers);
  if (self.ok) {
    const t = await json(self);
    scopes = Array.isArray(t.scopes) ? t.scopes : null;
    if (scopes && !scopes.includes('api')) {
      warnings.push(`Token scopes are [${scopes.join(', ')}]: without "api" it cannot open merge requests or edit issues.`);
    }
    if (t.expires_at) {
      const days = Math.ceil((Date.parse(t.expires_at) - Date.now()) / 86_400_000);
      if (days <= 7) warnings.push(`Token expires in ${Math.max(days, 0)} day(s) (${t.expires_at}).`);
    }
  }

  const p = await call(`${base}/projects/${encodeURIComponent(project)}`, headers);
  if (p.status === 404) {
    throw new SetupError(`Project "${project}" was not found, or this token cannot see it. Check the group and project name.`);
  }
  if (!p.ok) throw new SetupError(`Could not read "${project}" (HTTP ${p.status}).`);
  const info = await json(p);
  const level = Math.max(info.permissions?.project_access?.access_level ?? 0, info.permissions?.group_access?.access_level ?? 0);
  const canPush = level >= 30; // Developer
  if (!canPush) warnings.push(`Your role on ${project} is below Developer: pushing branches and opening merge requests will fail.`);
  return { login: profile.username, scopes, canPush, defaultBranch: info.default_branch ?? null, warnings };
}
