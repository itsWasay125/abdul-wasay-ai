export interface GithubAccount {
  token: string;
  login: string;
  name: string;
  avatarUrl: string;
  connectedAt: string;
  connectedBy?: string;
}

export interface PublicGithubAccount {
  connected: boolean;
  login: string;
  name: string;
  avatarUrl: string;
  shared?: boolean;
  connectedBy?: string;
}

function getGhApi(): string {
  return (process.env.GITHUB_API_BASE_URL || 'https://api.github.com').trim().replace(/\/$/, '');
}

const MAX_EDITABLE_FILE_BYTES = 1_000_000;
const BINARY_EXT_RE =
  /\.(?:png|jpe?g|gif|webp|ico|bmp|pdf|zip|tar|gz|tgz|7z|rar|woff2?|ttf|eot|otf|mp4|mov|webm|mp3|wav|ogg|exe|dll|so|dylib|wasm|sqlite|db|class|jar|bin)$/i;

async function ghFetch<T>(
  token: string,
  endpoint: string,
  init?: RequestInit,
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch(`${getGhApi()}${endpoint}`, {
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

export function toPublicGithubAccount(
  acc?: GithubAccount | null,
  opts?: { shared?: boolean },
): PublicGithubAccount {
  if (!acc || !acc.token) {
    return { connected: false, login: '', name: '', avatarUrl: '' };
  }
  return {
    connected: true,
    login: acc.login,
    name: acc.name,
    avatarUrl: acc.avatarUrl,
    ...(opts?.shared ? { shared: true } : {}),
    ...(acc.connectedBy ? { connectedBy: acc.connectedBy } : {}),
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
      pushed_at?: string | null;
      html_url: string;
      owner: { login: string };
    }>
  >(token, '/user/repos?sort=pushed&per_page=50&affiliation=owner,collaborator,organization_member');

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
    pushedAt: r.pushed_at || r.updated_at,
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
    pushed_at?: string | null;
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
    pushedAt: r.pushed_at || r.updated_at,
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

  const tooLarge = data.size > MAX_EDITABLE_FILE_BYTES || (data.size > 0 && !data.content);
  let isBinary = BINARY_EXT_RE.test(data.name);
  let content = '';

  if (!tooLarge && !isBinary && data.encoding === 'base64' && data.content) {
    const buf = Buffer.from(data.content.replace(/\n/g, ''), 'base64');
    const sample = buf.subarray(0, Math.min(buf.length, 8192));
    if (sample.includes(0)) {
      isBinary = true;
    } else {
      content = buf.toString('utf8');
    }
  }

  const readOnly = isBinary || tooLarge;

  return {
    kind: 'file' as const,
    file: {
      name: data.name,
      path: data.path,
      size: data.size,
      sha: data.sha,
      content: readOnly ? '' : content,
      isBinary,
      tooLarge,
      readOnly,
    },
  };
}

function sanitizeRepoFilePath(raw: string): string {
  const normalized = raw.replace(/\\/g, '/').replace(/\/+/g, '/').replace(/^\/+|\/+$/g, '');
  if (!normalized) return '';
  const segments = normalized.split('/');
  if (segments.some((s) => !s || s === '.' || s === '..')) {
    throw new Error(`Invalid repository file path: "${raw}"`);
  }
  return segments.join('/');
}

function encodeRefPath(branch: string): string {
  return branch.split('/').map(encodeURIComponent).join('/');
}

export async function resolveRepoArchiveDownload(
  token: string,
  owner: string,
  repo: string,
  branch: string,
): Promise<
  | { kind: 'redirect'; url: string }
  | { kind: 'buffer'; buffer: Buffer; contentType: string }
> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    const res = await fetch(
      `${getGhApi()}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/zipball/${encodeRefPath(branch)}`,
      {
        signal: controller.signal,
        redirect: 'manual',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'Abdul-Wasay-AI',
        },
      },
    );
    const location = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && location) {
      return { kind: 'redirect', url: location };
    }
    if (!res.ok) {
      const errData = (await res.json().catch(() => ({}))) as { message?: string };
      throw new Error(errData.message || `GitHub archive download failed (HTTP ${res.status})`);
    }
    const buffer = Buffer.from(await res.arrayBuffer());
    return {
      kind: 'buffer',
      buffer,
      contentType: res.headers.get('content-type') || 'application/zip',
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function downloadRepoArchive(
  token: string,
  owner: string,
  repo: string,
  branch: string,
): Promise<{ buffer: Buffer; contentType: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    const res = await fetch(
      `${getGhApi()}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/zipball/${encodeRefPath(branch)}`,
      {
        signal: controller.signal,
        redirect: 'follow',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'Abdul-Wasay-AI',
        },
      },
    );
    if (!res.ok) {
      const errData = (await res.json().catch(() => ({}))) as { message?: string };
      throw new Error(errData.message || `GitHub archive download failed (HTTP ${res.status})`);
    }
    const buffer = Buffer.from(await res.arrayBuffer());
    return {
      buffer,
      contentType: res.headers.get('content-type') || 'application/zip',
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function pushRepoFiles(
  token: string,
  params: {
    owner: string;
    repo: string;
    branch: string;
    message: string;
    files: Array<{ path: string; content: string; encoding?: 'utf8' | 'base64' }>;
  },
) {
  const normalizedFiles = params.files
    .map((f) => ({
      path: sanitizeRepoFilePath(f.path),
      content: f.content,
      encoding: f.encoding === 'base64' ? ('base64' as const) : ('utf8' as const),
    }))
    .filter((f) => f.path.length > 0);

  if (normalizedFiles.length === 0) {
    throw new Error('At least one valid file path is required to push');
  }

  const base = `/repos/${encodeURIComponent(params.owner)}/${encodeURIComponent(params.repo)}`;
  const refPath = encodeRefPath(params.branch);

  let headSha: string | null = null;
  let remainingFiles = normalizedFiles;
  try {
    const ref = await ghFetch<{ object: { sha: string } }>(token, `${base}/git/ref/heads/${refPath}`);
    headSha = ref.object.sha;
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    const isEmptyOrMissingRef = /empty|not found|404|409/i.test(msg);
    if (!isEmptyOrMissingRef) throw err;

    // Empty / uninitialized repository: bootstrap initial commit via Contents API (Git Data API rejects empty repos)
    const first = normalizedFiles[0];
    const encodedFirstPath = first.path.split('/').map(encodeURIComponent).join('/');
    const base64Content =
      first.encoding === 'base64' ? first.content : Buffer.from(first.content, 'utf8').toString('base64');
    const initRes = await ghFetch<{ commit: { sha: string; html_url?: string } }>(
      token,
      `${base}/contents/${encodedFirstPath}`,
      {
        method: 'PUT',
        body: JSON.stringify({
          message: params.message,
          content: base64Content,
          branch: params.branch,
        }),
      },
    );
    headSha = initRes.commit.sha;
    remainingFiles = normalizedFiles.slice(1);
    if (remainingFiles.length === 0) {
      return {
        commitSha: headSha.slice(0, 7),
        fullSha: headSha,
        message: params.message,
        branch: params.branch,
        filesCount: 1,
        commitUrl:
          initRes.commit.html_url ||
          `https://github.com/${encodeURIComponent(params.owner)}/${encodeURIComponent(params.repo)}/commit/${headSha}`,
        pushedAt: new Date().toISOString(),
      };
    }
  }

  const headCommit = await ghFetch<{ tree: { sha: string } }>(token, `${base}/git/commits/${headSha}`);
  const baseTreeSha = headCommit.tree.sha;

  const treeEntries: Array<
    | { path: string; mode: '100644'; type: 'blob'; content: string }
    | { path: string; mode: '100644'; type: 'blob'; sha: string }
  > = [];

  // Upload base64 blobs in parallel batches of 5 to stay well under Vercel serverless timeouts
  const BLOB_CONCURRENCY = 5;
  for (let i = 0; i < remainingFiles.length; i += BLOB_CONCURRENCY) {
    const batch = remainingFiles.slice(i, i + BLOB_CONCURRENCY);
    const resolved = await Promise.all(
      batch.map(async (f) => {
        if (f.encoding === 'base64') {
          const blob = await ghFetch<{ sha: string }>(token, `${base}/git/blobs`, {
            method: 'POST',
            body: JSON.stringify({ content: f.content, encoding: 'base64' }),
          });
          return { path: f.path, mode: '100644' as const, type: 'blob' as const, sha: blob.sha };
        }
        return { path: f.path, mode: '100644' as const, type: 'blob' as const, content: f.content };
      }),
    );
    treeEntries.push(...resolved);
  }

  const newTree = await ghFetch<{ sha: string }>(token, `${base}/git/trees`, {
    method: 'POST',
    body: JSON.stringify({ base_tree: baseTreeSha, tree: treeEntries }),
  });

  const newCommit = await ghFetch<{ sha: string; html_url?: string }>(token, `${base}/git/commits`, {
    method: 'POST',
    body: JSON.stringify({
      message: params.message,
      tree: newTree.sha,
      parents: [headSha],
    }),
  });

  await ghFetch(token, `${base}/git/refs/heads/${refPath}`, {
    method: 'PATCH',
    body: JSON.stringify({ sha: newCommit.sha }),
  });

  return {
    commitSha: newCommit.sha.slice(0, 7),
    fullSha: newCommit.sha,
    message: params.message,
    branch: params.branch,
    filesCount: normalizedFiles.length,
    commitUrl:
      newCommit.html_url ||
      `https://github.com/${encodeURIComponent(params.owner)}/${encodeURIComponent(params.repo)}/commit/${newCommit.sha}`,
    pushedAt: new Date().toISOString(),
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
  const cleanPath = sanitizeRepoFilePath(params.path);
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
