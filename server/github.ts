export interface GithubAccount {
  token: string;
  login: string;
  name: string;
  avatarUrl: string;
  connectedAt: string;
}

export interface PublicGithubAccount {
  connected: boolean;
  login: string;
  name: string;
  avatarUrl: string;
}

const GH_API = 'https://api.github.com';

async function ghFetch<T>(
  token: string,
  endpoint: string,
  init?: RequestInit,
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch(`${GH_API}${endpoint}`, {
      ...init,
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'Abdul-Wasay-AI',
        ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
        ...(init?.headers ?? {}),
      },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = (data as { message?: string }).message || `GitHub HTTP ${res.status}`;
      throw new Error(msg);
    }
    return data as T;
  } finally {
    clearTimeout(timer);
  }
}

export function toPublicGithubAccount(acc?: GithubAccount | null): PublicGithubAccount {
  if (!acc || !acc.token) {
    return { connected: false, login: '', name: '', avatarUrl: '' };
  }
  return {
    connected: true,
    login: acc.login,
    name: acc.name,
    avatarUrl: acc.avatarUrl,
  };
}

export async function verifyGithubToken(token: string): Promise<GithubAccount> {
  const user = await ghFetch<{ login: string; name?: string | null; avatar_url?: string }>(
    token,
    '/user',
  );
  return {
    token,
    login: user.login,
    name: user.name || user.login,
    avatarUrl: user.avatar_url || '',
    connectedAt: new Date().toISOString(),
  };
}

export async function listGithubRepos(token: string) {
  const repos = await ghFetch<
    Array<{
      id: number;
      name: string;
      full_name: string;
      private: boolean;
      description: string | null;
      language: string | null;
      default_branch: string;
      updated_at: string;
      html_url: string;
      owner: { login: string };
    }>
  >(token, '/user/repos?sort=updated&per_page=50&affiliation=owner,collaborator,organization_member');

  return repos.map((r) => ({
    id: r.id,
    name: r.name,
    fullName: r.full_name,
    owner: r.owner.login,
    isPrivate: r.private,
    description: r.description || '',
    language: r.language || '',
    defaultBranch: r.default_branch,
    updatedAt: r.updated_at,
    htmlUrl: r.html_url,
  }));
}

export async function createGithubRepo(
  token: string,
  params: { name: string; description?: string; isPrivate?: boolean },
) {
  const r = await ghFetch<{
    id: number;
    name: string;
    full_name: string;
    private: boolean;
    description: string | null;
    language: string | null;
    default_branch: string;
    updated_at: string;
    html_url: string;
    owner: { login: string };
  }>(token, '/user/repos', {
    method: 'POST',
    body: JSON.stringify({
      name: params.name,
      description: params.description || '',
      private: Boolean(params.isPrivate),
      auto_init: true,
    }),
  });
  return {
    id: r.id,
    name: r.name,
    fullName: r.full_name,
    owner: r.owner.login,
    isPrivate: r.private,
    description: r.description || '',
    language: r.language || '',
    defaultBranch: r.default_branch || 'main',
    updatedAt: r.updated_at,
    htmlUrl: r.html_url,
  };
}

export async function getRepoBranches(token: string, owner: string, repo: string) {
  const branches = await ghFetch<Array<{ name: string; commit: { sha: string } }>>(
    token,
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/branches?per_page=40`,
  );
  return branches.map((b) => ({ name: b.name, sha: b.commit.sha }));
}

export async function createRepoBranch(
  token: string,
  owner: string,
  repo: string,
  newBranch: string,
  fromSha: string,
) {
  await ghFetch(token, `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/refs`, {
    method: 'POST',
    body: JSON.stringify({ ref: `refs/heads/${newBranch}`, sha: fromSha }),
  });
  return { name: newBranch, sha: fromSha };
}

export async function getRepoCommits(token: string, owner: string, repo: string, branch: string) {
  const commits = await ghFetch<
    Array<{
      sha: string;
      html_url: string;
      commit: { message: string; author?: { name?: string; date?: string } };
    }>
  >(
    token,
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits?sha=${encodeURIComponent(branch)}&per_page=20`,
  );
  return commits.map((c) => ({
    sha: c.sha.slice(0, 7),
    fullSha: c.sha,
    message: c.commit.message.split('\n')[0],
    author: c.commit.author?.name || 'Unknown',
    date: c.commit.author?.date || '',
    htmlUrl: c.html_url,
  }));
}

export async function getRepoContents(
  token: string,
  owner: string,
  repo: string,
  filePath: string,
  branch: string,
) {
  const cleanPath = filePath.replace(/^\/+|\/+$/g, '');
  const encodedPath = cleanPath ? `/${cleanPath.split('/').map(encodeURIComponent).join('/')}` : '';
  const data = await ghFetch<
    | Array<{ name: string; path: string; type: 'file' | 'dir'; size: number; sha: string }>
    | { name: string; path: string; type: 'file'; size: number; sha: string; content?: string; encoding?: string }
  >(
    token,
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents${encodedPath}?ref=${encodeURIComponent(branch)}`,
  );

  if (Array.isArray(data)) {
    return {
      kind: 'dir' as const,
      entries: data
        .map((item) => ({
          name: item.name,
          path: item.path,
          type: item.type,
          size: item.size,
          sha: item.sha,
        }))
        .sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1)),
    };
  }

  const content =
    data.encoding === 'base64' && data.content
      ? Buffer.from(data.content.replace(/\n/g, ''), 'base64').toString('utf8')
      : '';

  return {
    kind: 'file' as const,
    file: {
      name: data.name,
      path: data.path,
      size: data.size,
      sha: data.sha,
      content,
    },
  };
}

export async function commitRepoFile(
  token: string,
  params: {
    owner: string;
    repo: string;
    path: string;
    branch: string;
    message: string;
    content: string;
    sha?: string;
  },
) {
  const cleanPath = params.path.replace(/^\/+|\/+$/g, '');
  const encodedPath = cleanPath.split('/').map(encodeURIComponent).join('/');
  const res = await ghFetch<{ content: { path: string; sha: string }; commit: { sha: string; html_url: string } }>(
    token,
    `/repos/${encodeURIComponent(params.owner)}/${encodeURIComponent(params.repo)}/contents/${encodedPath}`,
    {
      method: 'PUT',
      body: JSON.stringify({
        message: params.message,
        content: Buffer.from(params.content, 'utf8').toString('base64'),
        branch: params.branch,
        ...(params.sha ? { sha: params.sha } : {}),
      }),
    },
  );
  return {
    path: res.content.path,
    sha: res.content.sha,
    commitSha: res.commit.sha.slice(0, 7),
    commitUrl: res.commit.html_url,
  };
}

export async function getRepoIssuesAndPrs(token: string, owner: string, repo: string) {
  const items = await ghFetch<
    Array<{
      id: number;
      number: number;
      title: string;
      state: string;
      html_url: string;
      created_at: string;
      user?: { login?: string };
      pull_request?: unknown;
    }>
  >(
    token,
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues?state=open&per_page=25`,
  );
  return items.map((it) => ({
    id: it.id,
    number: it.number,
    title: it.title,
    state: it.state,
    isPr: Boolean(it.pull_request),
    author: it.user?.login || 'unknown',
    createdAt: it.created_at,
    htmlUrl: it.html_url,
  }));
}

export async function createRepoIssue(
  token: string,
  owner: string,
  repo: string,
  title: string,
  body: string,
) {
  const it = await ghFetch<{ number: number; title: string; html_url: string }>(
    token,
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues`,
    {
      method: 'POST',
      body: JSON.stringify({ title, body }),
    },
  );
  return { number: it.number, title: it.title, htmlUrl: it.html_url };
}

export async function createRepoPullRequest(
  token: string,
  params: { owner: string; repo: string; title: string; body: string; head: string; base: string },
) {
  const pr = await ghFetch<{ number: number; title: string; html_url: string }>(
    token,
    `/repos/${encodeURIComponent(params.owner)}/${encodeURIComponent(params.repo)}/pulls`,
    {
      method: 'POST',
      body: JSON.stringify({
        title: params.title,
        body: params.body,
        head: params.head,
        base: params.base,
      }),
    },
  );
  return { number: pr.number, title: pr.title, htmlUrl: pr.html_url };
}
