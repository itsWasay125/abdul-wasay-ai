import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

// 1. Local mock Upstash Redis REST server (also checks payload size < 1 MB)
const kvStore = { value: null as string | null, maxBytesSeen: 0, rejected413Count: 0 };
const kvServer = http.createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    res.setHeader('Content-Type', 'application/json');
    if (req.method === 'GET' && req.url?.startsWith('/get/')) {
      res.end(JSON.stringify({ result: kvStore.value }));
      return;
    }
    if (req.method === 'POST' && req.url?.startsWith('/set/')) {
      const buf = Buffer.concat(chunks);
      kvStore.maxBytesSeen = Math.max(kvStore.maxBytesSeen, buf.byteLength);
      if (buf.byteLength > 1_000_000) {
        kvStore.rejected413Count += 1;
        res.statusCode = 413;
        res.end(JSON.stringify({ error: 'Payload exceeds 1MB Upstash limit' }));
        return;
      }
      kvStore.value = buf.toString('utf8');
      res.end(JSON.stringify({ result: 'OK' }));
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ error: 'Not found' }));
  });
});
await new Promise<void>((resolve) => kvServer.listen(0, '127.0.0.1', () => resolve()));
const kvPort = (kvServer.address() as { port: number }).port;

// 2. Local mock OpenAI-compatible LLM server
const capturedLlmCalls: Array<{ messages: Array<{ role: string; content: string }> }> = [];
const llmServer = http.createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
      messages: Array<{ role: string; content: string }>;
    };
    capturedLlmCalls.push({ messages: body.messages });
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        choices: [{ message: { content: 'Clean verified reply' } }],
      }),
    );
  });
});
await new Promise<void>((resolve) => llmServer.listen(0, '127.0.0.1', () => resolve()));
const llmPort = (llmServer.address() as { port: number }).port;

// 3. Local mock GitHub API server (supports user, repos, overview, contents, zipball, atomic git push)
const MOCK_PAT = 'ghp_mock_secret_token_12345';
const FAKE_ZIP_BYTES = Buffer.from('PK\x03\x04mock-zip-archive-bytes-for-demo-app', 'binary');
let headCommitSha = 'aaaa1111bbbb2222cccc3333dddd4444eeee5555';
const mockCommits = [
  {
    sha: headCommitSha,
    html_url: `https://github.com/wasay/demo-app/commit/${headCommitSha}`,
    commit: {
      message: 'Initial commit',
      author: { name: 'Abdul Wasay', date: '2026-12-09T10:00:00Z' },
    },
  },
];
let pushCount = 0;

let emptyRepoInitialized = false;
let emptyRepoHeadSha = '99990000bbbb2222cccc3333dddd4444eeee5555';
let lastTreePaths: string[] = [];

const ghServer = http.createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const auth = req.headers.authorization;
    if (auth !== `Bearer ${MOCK_PAT}`) {
      res.statusCode = 401;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ message: 'Bad credentials' }));
      return;
    }

    const url = req.url || '';
    if (req.method === 'GET' && url === '/user') {
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          login: 'wasay',
          name: 'Abdul Wasay',
          avatar_url: 'https://avatars.githubusercontent.com/u/1?v=4',
        }),
      );
      return;
    }

    if (req.method === 'GET' && url.startsWith('/user/repos')) {
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify([
          {
            id: 101,
            name: 'demo-app',
            full_name: 'wasay/demo-app',
            private: true,
            description: 'Shared team repo',
            language: 'TypeScript',
            default_branch: 'main',
            updated_at: '2026-12-09T11:00:00Z',
            pushed_at: '2026-12-09T11:30:00Z',
            html_url: 'https://github.com/wasay/demo-app',
            owner: { login: 'wasay' },
          },
        ]),
      );
      return;
    }

    if (req.method === 'GET' && url.startsWith('/repos/wasay/demo-app/branches')) {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify([{ name: 'main', commit: { sha: headCommitSha } }]));
      return;
    }

    if (req.method === 'GET' && url.startsWith('/repos/wasay/demo-app/commits')) {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(mockCommits));
      return;
    }

    if (req.method === 'GET' && url.startsWith('/repos/wasay/demo-app/issues')) {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify([]));
      return;
    }

    if (req.method === 'GET' && url.startsWith('/repos/wasay/demo-app/contents?')) {
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify([
          { name: 'README.md', path: 'README.md', type: 'file', size: 24, sha: 'sha-readme' },
          { name: 'logo.png', path: 'logo.png', type: 'file', size: 120, sha: 'sha-logo' },
          { name: 'huge.txt', path: 'huge.txt', type: 'file', size: 1_500_000, sha: 'sha-huge' },
        ]),
      );
      return;
    }

    if (req.method === 'GET' && url.startsWith('/repos/wasay/demo-app/contents/README.md')) {
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          name: 'README.md',
          path: 'README.md',
          type: 'file',
          size: 16,
          sha: 'sha-readme',
          encoding: 'base64',
          content: Buffer.from('# Hello Demo App', 'utf8').toString('base64'),
        }),
      );
      return;
    }

    if (req.method === 'GET' && url.startsWith('/repos/wasay/demo-app/contents/logo.png')) {
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          name: 'logo.png',
          path: 'logo.png',
          type: 'file',
          size: 16,
          sha: 'sha-logo',
          encoding: 'base64',
          content: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02]).toString('base64'),
        }),
      );
      return;
    }

    if (req.method === 'GET' && url.startsWith('/repos/wasay/demo-app/contents/huge.txt')) {
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          name: 'huge.txt',
          path: 'huge.txt',
          type: 'file',
          size: 1_500_000,
          sha: 'sha-huge',
        }),
      );
      return;
    }

    if (req.method === 'GET' && url.startsWith('/repos/wasay/demo-app/zipball/feature/login')) {
      res.statusCode = 302;
      res.setHeader('Location', 'https://codeload.github.com/wasay/demo-app/legacy.zip/refs/heads/feature/login?token=signed123');
      res.end();
      return;
    }

    if (req.method === 'GET' && url.startsWith('/repos/wasay/demo-app/zipball/')) {
      res.setHeader('Content-Type', 'application/zip');
      res.end(FAKE_ZIP_BYTES);
      return;
    }

    // Empty repository bootstrap flow (409 on git/ref until first PUT /contents)
    if (req.method === 'GET' && url === '/repos/wasay/empty-repo/git/ref/heads/main') {
      res.setHeader('Content-Type', 'application/json');
      if (!emptyRepoInitialized) {
        res.statusCode = 409;
        res.end(JSON.stringify({ message: 'Git Repository is empty.' }));
        return;
      }
      res.end(JSON.stringify({ object: { sha: emptyRepoHeadSha } }));
      return;
    }

    if (req.method === 'PUT' && url.startsWith('/repos/wasay/empty-repo/contents/')) {
      emptyRepoInitialized = true;
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          content: { path: 'README.md', sha: 'init-blob-sha' },
          commit: {
            sha: emptyRepoHeadSha,
            html_url: `https://github.com/wasay/empty-repo/commit/${emptyRepoHeadSha}`,
          },
        }),
      );
      return;
    }

    if (req.method === 'GET' && url === `/repos/wasay/empty-repo/git/commits/${emptyRepoHeadSha}`) {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ tree: { sha: 'empty-base-tree' } }));
      return;
    }

    if (req.method === 'POST' && url === '/repos/wasay/empty-repo/git/trees') {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        tree: Array<{ path: string }>;
      };
      lastTreePaths = body.tree.map((t) => t.path);
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ sha: 'empty-new-tree' }));
      return;
    }

    if (req.method === 'POST' && url === '/repos/wasay/empty-repo/git/commits') {
      emptyRepoHeadSha = '99991111bbbb2222cccc3333dddd4444eeee5555';
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          sha: emptyRepoHeadSha,
          html_url: `https://github.com/wasay/empty-repo/commit/${emptyRepoHeadSha}`,
        }),
      );
      return;
    }

    if (req.method === 'PATCH' && url === '/repos/wasay/empty-repo/git/refs/heads/main') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ object: { sha: emptyRepoHeadSha } }));
      return;
    }

    // Atomic Git Push endpoints
    if (
      req.method === 'GET' &&
      (url === '/repos/wasay/demo-app/git/ref/heads/main' ||
        url === '/repos/wasay/demo-app/git/ref/heads/feature/login')
    ) {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ object: { sha: headCommitSha } }));
      return;
    }

    if (req.method === 'GET' && url === `/repos/wasay/demo-app/git/commits/${headCommitSha}`) {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ tree: { sha: 'tree-base-111' } }));
      return;
    }

    if (req.method === 'POST' && url === '/repos/wasay/demo-app/git/blobs') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ sha: `blob-sha-${Date.now()}` }));
      return;
    }

    if (req.method === 'POST' && url === '/repos/wasay/demo-app/git/trees') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ sha: 'tree-new-222' }));
      return;
    }

    if (req.method === 'POST' && url === '/repos/wasay/demo-app/git/commits') {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { message: string };
      pushCount += 1;
      const newSha = `ffff${String(pushCount).padStart(4, '0')}bbbb2222cccc3333dddd4444eeee5555`;
      mockCommits.unshift({
        sha: newSha,
        html_url: `https://github.com/wasay/demo-app/commit/${newSha}`,
        commit: {
          message: body.message,
          author: { name: 'Abdul Wasay', date: new Date().toISOString() },
        },
      });
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          sha: newSha,
          html_url: `https://github.com/wasay/demo-app/commit/${newSha}`,
        }),
      );
      return;
    }

    if (
      req.method === 'PATCH' &&
      (url === '/repos/wasay/demo-app/git/refs/heads/main' ||
        url === '/repos/wasay/demo-app/git/refs/heads/feature/login')
    ) {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { sha: string };
      headCommitSha = body.sha;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ object: { sha: headCommitSha } }));
      return;
    }

    res.statusCode = 404;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ message: `Unmocked GitHub route: ${req.method} ${url}` }));
  });
});
await new Promise<void>((resolve) => ghServer.listen(0, '127.0.0.1', () => resolve()));
const ghPort = (ghServer.address() as { port: number }).port;

// Isolate environment
process.env.VERCEL = '1';
process.env.OWNER_PASSWORD = 'test-owner-pass';
process.env.MEMBER_PASSWORD = 'test-member-pass';
process.env.AUTH_SECRET = 'test-auth-secret-for-aes-256-gcm';
process.env.KV_REST_API_URL = `http://127.0.0.1:${kvPort}`;
process.env.KV_REST_API_TOKEN = 'test-kv-token';
process.env.GITHUB_API_BASE_URL = `http://127.0.0.1:${ghPort}`;
delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.UPSTASH_REDIS_REST_TOKEN;
delete process.env.GROQ_API_KEY;
delete process.env.GEMINI_API_KEY;
delete process.env.OPENROUTER_API_KEY;
delete process.env.NVIDIA_API_KEY;

const tmpDataDir = path.join(os.tmpdir(), 'abdul-wasay-ai-data');
fs.rmSync('/tmp/abdul-wasay-ai-data', { recursive: true, force: true });
fs.rmSync(tmpDataDir, { recursive: true, force: true });

const { decryptSecret, encryptSecret } = await import('./auth.js');
const { default: app } = await import('./index.js');
const server = http.createServer(app);
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
const { port } = server.address() as { port: number };
const base = `http://127.0.0.1:${port}`;

async function req(
  urlPath: string,
  opts: { method?: string; token?: string; body?: unknown } = {},
) {
  const res = await fetch(base + urlPath, {
    method: opts.method || 'GET',
    headers: {
      'Content-Type': 'application/json',
      ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
    },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, any>;
  return { status: res.status, data };
}

try {
  // 1. Unit tests for AES-256-GCM encryption helpers
  const enc1 = encryptSecret(MOCK_PAT);
  const enc2 = encryptSecret(MOCK_PAT);
  assert.ok(enc1.startsWith('enc:v1:'), 'Encrypted secret must use enc:v1: prefix');
  assert.notEqual(enc1, enc2, 'Random IV must produce distinct ciphertexts');
  assert.ok(!enc1.includes(MOCK_PAT), 'Ciphertext must never contain plaintext token');
  assert.equal(decryptSecret(enc1), MOCK_PAT, 'Decrypt must recover exact plaintext');
  assert.equal(decryptSecret(`${enc1.slice(0, -4)}AAAA`), '', 'Tampered ciphertext must fail safely');
  assert.equal(decryptSecret('legacy-plain-token'), 'legacy-plain-token', 'Legacy plaintext compatibility');

  // 2. Login Owner, Member Ali, and Member Sara
  const ownerLogin = await req('/api/auth/login', {
    method: 'POST',
    body: { password: 'test-owner-pass' },
  });
  assert.equal(ownerLogin.status, 200);
  const ownerToken: string = ownerLogin.data.token;

  const aliLogin = await req('/api/auth/login', {
    method: 'POST',
    body: { password: 'test-member-pass', name: 'Ali' },
  });
  assert.equal(aliLogin.status, 200);
  const aliToken: string = aliLogin.data.token;

  const saraLogin = await req('/api/auth/login', {
    method: 'POST',
    body: { password: 'test-member-pass', name: 'Sara' },
  });
  assert.equal(saraLogin.status, 200);
  const saraToken: string = saraLogin.data.token;

  // Register mock LLM provider
  const addProv = await req('/api/providers', {
    method: 'POST',
    token: ownerToken,
    body: {
      name: 'Mock LLM',
      baseUrl: `http://127.0.0.1:${llmPort}/v1/chat/completions`,
      model: 'mock-1',
      apiKey: 'mock-key',
    },
  });
  assert.equal(addProv.status, 201);

  // 3. Owner connects GitHub -> token encrypted at rest in KV, never exposed
  const ghConnect = await req('/api/github/connect', {
    method: 'POST',
    token: ownerToken,
    body: { token: MOCK_PAT },
  });
  assert.equal(ghConnect.status, 200);
  assert.equal(ghConnect.data.account.connected, true);
  assert.equal(ghConnect.data.account.login, 'wasay');
  assert.equal(ghConnect.data.account.token, undefined, 'Raw token must never be returned');
  assert.ok(
    kvStore.value && !kvStore.value.includes(MOCK_PAT),
    'Raw GitHub PAT must NEVER be stored in plaintext in KV',
  );
  assert.ok(kvStore.value && kvStore.value.includes('enc:v1:'), 'Encrypted PAT must be persisted in KV');

  // 4. Shared GitHub repos visible to ALL joined members (Ali & Sara)
  for (const [label, tok] of [
    ['Ali', aliToken],
    ['Sara', saraToken],
  ] as const) {
    const boot = await req('/api/bootstrap', { token: tok });
    assert.equal(boot.status, 200);
    assert.equal(boot.data.githubAccount.connected, true, `${label} must see shared GitHub connection`);
    assert.equal(boot.data.githubAccount.shared, true, `${label} must see shared=true`);
    assert.equal(boot.data.githubAccount.token, undefined, `${label} must never receive raw token`);

    const reposRes = await req('/api/github/repos', { token: tok });
    assert.equal(reposRes.status, 200, `${label} must be able to list shared repos`);
    assert.equal(reposRes.data.repos.length, 1);
    assert.equal(reposRes.data.repos[0].fullName, 'wasay/demo-app');
    assert.equal(reposRes.data.repos[0].pushedAt, '2026-12-09T11:30:00Z');
  }

  // Member disconnect must NOT remove owner's shared connection
  const memberDisc = await req('/api/github/disconnect', { method: 'DELETE', token: aliToken });
  assert.equal(memberDisc.status, 200);
  assert.equal(memberDisc.data.account.connected, true, 'Owner shared connection must remain active');
  assert.equal(memberDisc.data.account.shared, true);

  // 5. Repo Download (ZIP) works for both Owner and Member
  for (const tok of [ownerToken, aliToken]) {
    const dlRes = await fetch(`${base}/api/github/repo/wasay/demo-app/download?branch=main`, {
      headers: { Authorization: `Bearer ${tok}` },
    });
    assert.equal(dlRes.status, 200);
    assert.ok(dlRes.headers.get('content-type')?.includes('application/zip'));
    assert.ok(dlRes.headers.get('content-disposition')?.includes('demo-app-main.zip'));
    const bytes = Buffer.from(await dlRes.arrayBuffer());
    assert.deepEqual(bytes, FAKE_ZIP_BYTES);
  }

  // 6. Latest Push + Atomic Multi-File Push (tested by Member Ali!)
  const overviewBefore = await req('/api/github/repo/wasay/demo-app/overview?branch=main', {
    token: aliToken,
  });
  assert.equal(overviewBefore.status, 200);
  assert.equal(overviewBefore.data.latestPush.message, 'Initial commit');

  const pushRes = await req('/api/github/repo/wasay/demo-app/push', {
    method: 'POST',
    token: aliToken,
    body: {
      branch: 'main',
      message: 'feat: push latest update from member',
      files: [
        { path: 'src/index.ts', content: 'export const ok = true;\n', encoding: 'utf8' },
        {
          path: 'assets/note.txt',
          content: Buffer.from('hello base64').toString('base64'),
          encoding: 'base64',
        },
      ],
    },
  });
  assert.equal(pushRes.status, 201);
  assert.equal(pushRes.data.push.filesCount, 2);
  assert.equal(pushRes.data.push.message, 'feat: push latest update from member');

  const overviewAfter = await req('/api/github/repo/wasay/demo-app/overview?branch=main', {
    token: saraToken,
  });
  assert.equal(overviewAfter.status, 200);
  assert.equal(overviewAfter.data.latestPush.message, 'feat: push latest update from member');

  // Empty push validation & path traversal guard
  const badPush = await req('/api/github/repo/wasay/demo-app/push', {
    method: 'POST',
    token: ownerToken,
    body: { branch: 'main', message: 'empty', files: [] },
  });
  assert.equal(badPush.status, 400);

  const traversalPush = await req('/api/github/repo/wasay/demo-app/push', {
    method: 'POST',
    token: ownerToken,
    body: {
      branch: 'main',
      message: 'bad path',
      files: [{ path: '../etc/passwd', content: 'nope', encoding: 'utf8' }],
    },
  });
  assert.equal(traversalPush.status, 400, 'Path traversal must be rejected');

  // Empty (uninitialized) repo push + Windows backslash normalization
  const emptyRepoPush = await req('/api/github/repo/wasay/empty-repo/push', {
    method: 'POST',
    token: ownerToken,
    body: {
      branch: 'main',
      message: 'chore: initial bootstrap push',
      files: [
        { path: 'README.md', content: '# Empty Repo Init', encoding: 'utf8' },
        { path: 'src\\utils\\math.ts', content: 'export const add = (a: number, b: number) => a + b;', encoding: 'utf8' },
      ],
    },
  });
  assert.equal(emptyRepoPush.status, 201, 'Empty repository push must bootstrap and succeed');
  assert.equal(emptyRepoPush.data.push.filesCount, 2);
  assert.deepEqual(lastTreePaths, ['src/utils/math.ts'], 'Windows backslashes must normalize to POSIX slashes');

  // Slash branch name (feature/login): Vercel-optimized mode=url signed redirect + push
  const slashUrlRes = await req('/api/github/repo/wasay/demo-app/download?branch=feature/login&mode=url', {
    token: aliToken,
  });
  assert.equal(slashUrlRes.status, 200);
  assert.equal(slashUrlRes.data.mode, 'redirect');
  assert.ok(slashUrlRes.data.url.includes('codeload.github.com'), 'mode=url must return signed codeload redirect');
  assert.equal(slashUrlRes.data.filename, 'demo-app-feature_login.zip');

  const slashPushRes = await req('/api/github/repo/wasay/demo-app/push', {
    method: 'POST',
    token: aliToken,
    body: {
      branch: 'feature/login',
      message: 'feat: push to slash branch',
      files: [{ path: 'login.ts', content: 'export const login = true;', encoding: 'utf8' }],
    },
  });
  assert.equal(slashPushRes.status, 201, 'Push to branch with slash must succeed');

  // 7. Binary & >1 MB read-only file guards
  const textFile = await req('/api/github/repo/wasay/demo-app/contents?path=README.md&branch=main', {
    token: ownerToken,
  });
  assert.equal(textFile.status, 200);
  assert.equal(textFile.data.file.readOnly, false);
  assert.equal(textFile.data.file.content, '# Hello Demo App');

  const binFile = await req('/api/github/repo/wasay/demo-app/contents?path=logo.png&branch=main', {
    token: ownerToken,
  });
  assert.equal(binFile.status, 200);
  assert.equal(binFile.data.file.readOnly, true);
  assert.equal(binFile.data.file.isBinary, true);
  assert.equal(binFile.data.file.content, '');

  const hugeFile = await req('/api/github/repo/wasay/demo-app/contents?path=huge.txt&branch=main', {
    token: ownerToken,
  });
  assert.equal(hugeFile.status, 200);
  assert.equal(hugeFile.data.file.readOnly, true);
  assert.equal(hugeFile.data.file.tooLarge, true);
  assert.equal(hugeFile.data.file.content, '');

  // 8. History: New only (shareHistory: false) MUST NOT leak pre-join messages to LLM context
  const secRoomRes = await req('/api/agent-room/rooms', {
    method: 'POST',
    token: ownerToken,
    body: { type: 'group', name: 'NewOnlyRoom' },
  });
  assert.equal(secRoomRes.status, 201);
  const secRoomId: string = secRoomRes.data.roomId;

  await req('/api/agent-room/message', {
    method: 'POST',
    token: ownerToken,
    body: { roomId: secRoomId, message: 'OLD_SECRET_BEFORE_JOIN', targetAgent: 'none' },
  });

  const toggleRes = await req(`/api/agent-room/rooms/${encodeURIComponent(secRoomId)}/history`, {
    method: 'PATCH',
    token: ownerToken,
    body: { shareHistory: false },
  });
  assert.equal(toggleRes.status, 200);
  assert.equal(toggleRes.data.shareHistory, false);

  await new Promise((r) => setTimeout(r, 20));
  await req('/api/agent-room/join', {
    method: 'POST',
    token: aliToken,
    body: { roomId: secRoomId },
  });

  const aliAsk = await req('/api/agent-room/message', {
    method: 'POST',
    token: aliToken,
    body: { roomId: secRoomId, message: 'Summarize what was said earlier', targetAgent: 'planner' },
  });
  assert.equal(aliAsk.status, 200);
  const lastCallNewOnly = capturedLlmCalls[capturedLlmCalls.length - 1];
  const leakedOld = lastCallNewOnly.messages.some((m) =>
    m.content.includes('OLD_SECRET_BEFORE_JOIN'),
  );
  assert.equal(leakedOld, false, 'History: New only must NOT leak pre-join messages into LLM context');

  // Member (Sara) posting directly WITHOUT calling /join first in a shareHistory:false room must still see her own message
  const saraDirectPost = await req('/api/agent-room/message', {
    method: 'POST',
    token: saraToken,
    body: { roomId: secRoomId, message: 'SARA_FIRST_DIRECT_MSG', targetAgent: 'none' },
  });
  assert.equal(saraDirectPost.status, 200);
  assert.ok(
    saraDirectPost.data.messages.some((m: any) => m.content === 'SARA_FIRST_DIRECT_MSG'),
    'Member posting first message in History:New only room must see their own message',
  );
  assert.equal(
    saraDirectPost.data.messages.some((m: any) => m.content === 'OLD_SECRET_BEFORE_JOIN'),
    false,
    'Member posting first message in History:New only room must not see pre-join messages',
  );

  // 9. Cross-audience private leak test (visibleTo: ['Ali'] must NOT leak into visibleTo: ['Sara'])
  await req('/api/agent-room/message', {
    method: 'POST',
    token: ownerToken,
    body: {
      roomId: secRoomId,
      message: 'ONLY_FOR_ALI_TOP_SECRET',
      targetAgent: 'none',
      visibleTo: ['Ali'],
    },
  });
  await req('/api/agent-room/message', {
    method: 'POST',
    token: ownerToken,
    body: {
      roomId: secRoomId,
      message: 'Private plan for Sara',
      targetAgent: 'planner',
      visibleTo: ['Sara'],
    },
  });
  const lastCallCross = capturedLlmCalls[capturedLlmCalls.length - 1];
  const leakedCross = lastCallCross.messages.some((m) =>
    m.content.includes('ONLY_FOR_ALI_TOP_SECRET'),
  );
  assert.equal(
    leakedCross,
    false,
    'Private message for Ali must NOT leak into LLM context for Sara',
  );

  // 10. Case-insensitive memberName on chat sessions
  const aliChat = await req('/api/chat', {
    method: 'POST',
    token: aliToken,
    body: { message: 'Hello from Ali', useRag: false },
  });
  assert.equal(aliChat.status, 200);

  const aliLowerLogin = await req('/api/auth/login', {
    method: 'POST',
    body: { password: 'test-member-pass', name: 'ali' },
  });
  const aliLowerBoot = await req('/api/bootstrap', { token: aliLowerLogin.data.token });
  assert.ok(
    aliLowerBoot.data.sessions.some((s: any) => s.id === aliChat.data.session.id),
    'Case-insensitive memberName must match existing member sessions',
  );

  // 11. Upstash 1 MB cloud payload safety (chunks omitted in KV + Stage 3 stress test > 1.3 MB raw docs)
  const kvParsed = JSON.parse(kvStore.value || '{}') as { chunks?: unknown[]; agentRoom?: unknown[] };
  assert.deepEqual(kvParsed.chunks, [], 'Cloud KV payload must not duplicate RAG chunks');
  assert.deepEqual(kvParsed.agentRoom, [], 'Cloud KV payload must not duplicate legacy agentRoom');

  const bigChunkText = 'X'.repeat(60_000);
  for (let i = 0; i < 24; i += 1) {
    const docRes = await req('/api/documents', {
      method: 'POST',
      token: ownerToken,
      body: { title: `BigDoc-${i}`, content: bigChunkText, tag: 'Stress' },
    });
    assert.equal(docRes.status, 201);
  }
  assert.equal(kvStore.rejected413Count, 0, 'Upstash KV must never reject payload with HTTP 413');
  assert.ok(
    kvStore.maxBytesSeen < 950_000,
    `KV payload stayed safely under 1 MB even after 1.44 MB of docs (${kvStore.maxBytesSeen} bytes)`,
  );

  console.log('ALL_GITHUB_AND_SECURITY_TESTS_PASSED');
} finally {
  server.close();
  kvServer.close();
  llmServer.close();
  ghServer.close();
  fs.rmSync('/tmp/abdul-wasay-ai-data', { recursive: true, force: true });
}
