import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

// 1. Local mock Upstash Redis REST server to exercise real cloud sync + concurrent write locking
let kvValue: string | null = null;
const kvServer = http.createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    res.setHeader('Content-Type', 'application/json');
    if (req.method === 'GET' && req.url?.startsWith('/get/')) {
      res.end(JSON.stringify({ result: kvValue }));
      return;
    }
    if (req.method === 'POST' && req.url?.startsWith('/set/')) {
      kvValue = Buffer.concat(chunks).toString('utf8');
      res.end(JSON.stringify({ result: 'OK' }));
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ error: 'Not found' }));
  });
});
await new Promise<void>((resolve) => kvServer.listen(0, '127.0.0.1', () => resolve()));
const kvPort = (kvServer.address() as { port: number }).port;

// 2. Local mock OpenAI-compatible LLM server to test single-agent replies, prefix stripping,
//    no duplicate user turns, no private context leakage, and concurrent chat vs agent-room writes
const capturedLlmCalls: Array<{ messages: Array<{ role: string; content: string }> }> = [];
const llmServer = http.createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
      messages: Array<{ role: string; content: string }>;
    };
    capturedLlmCalls.push({ messages: body.messages });
    const isSlowPersonalChat = body.messages.some(
      (m) => m.role === 'user' && typeof m.content === 'string' && m.content.includes('SLOW_PERSONAL_CHAT'),
    );
    const delay = isSlowPersonalChat ? 250 : 15;
    setTimeout(() => {
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          choices: [{ message: { content: '[Planner]: Actionable single reply' } }],
        }),
      );
    }, delay);
  });
});
await new Promise<void>((resolve) => llmServer.listen(0, '127.0.0.1', () => resolve()));
const llmPort = (llmServer.address() as { port: number }).port;

// Isolate test run from local data/store.json and point KV to local mock Redis
process.env.VERCEL = '1';
process.env.OWNER_PASSWORD = 'test-owner-pass';
process.env.MEMBER_PASSWORD = 'test-member-pass';
process.env.KV_REST_API_URL = `http://127.0.0.1:${kvPort}`;
process.env.KV_REST_API_TOKEN = 'test-kv-token';
delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.UPSTASH_REDIS_REST_TOKEN;
delete process.env.GROQ_API_KEY;
delete process.env.GEMINI_API_KEY;
delete process.env.OPENROUTER_API_KEY;
delete process.env.NVIDIA_API_KEY;

const tmpDataDir = path.join(os.tmpdir(), 'abdul-wasay-ai-data');
fs.rmSync('/tmp/abdul-wasay-ai-data', { recursive: true, force: true });
fs.rmSync(tmpDataDir, { recursive: true, force: true });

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
  // 1. Owner & Member login (also used by Direct Login inside Agent Room)
  const ownerLogin = await req('/api/auth/login', {
    method: 'POST',
    body: { password: 'test-owner-pass' },
  });
  assert.equal(ownerLogin.status, 200);
  assert.equal(ownerLogin.data.role, 'owner');
  const ownerToken: string = ownerLogin.data.token;

  const memberLogin = await req('/api/auth/login', {
    method: 'POST',
    body: { password: 'test-member-pass', name: 'Ali' },
  });
  assert.equal(memberLogin.status, 200);
  assert.equal(memberLogin.data.role, 'member');
  assert.equal(memberLogin.data.userName, 'Ali');
  const aliToken: string = memberLogin.data.token;

  // Register mock LLM provider for testing live agent replies
  const addProv = await req('/api/providers', {
    method: 'POST',
    token: ownerToken,
    body: {
      name: 'Mock Local LLM',
      baseUrl: `http://127.0.0.1:${llmPort}/v1/chat/completions`,
      model: 'mock-model-1',
      apiKey: 'mock-key',
    },
  });
  assert.equal(addProv.status, 201);

  // 2. Owner's first join is announced (even if GET poll happens first!)
  const prePollOwner = await req('/api/agent-room?roomId=room-general', { token: ownerToken });
  assert.equal(prePollOwner.status, 200);

  const ownerJoin = await req('/api/agent-room/join', {
    method: 'POST',
    token: ownerToken,
    body: {},
  });
  assert.equal(ownerJoin.status, 200);
  assert.equal(ownerJoin.data.announced, true, 'Owner first join must be announced even after GET poll');
  assert.ok(
    ownerJoin.data.messages.some(
      (m: any) => m.senderType === 'system' && m.content === 'Abdul Wasay joined the room',
    ),
  );

  // 3. Guest invite creation & verification
  const invRes = await req('/api/invites', {
    method: 'POST',
    token: ownerToken,
    body: { email: '' },
  });
  assert.equal(invRes.status, 201);
  const inviteToken: string = invRes.data.invite.token;

  const verifyRes = await req(`/api/invites/verify/${encodeURIComponent(inviteToken)}`);
  assert.equal(verifyRes.status, 200);
  assert.ok(Array.isArray(verifyRes.data.agentRooms));

  // 4. Guest join announcement + cooldown dedup
  const join1 = await req('/api/agent-room/join', {
    method: 'POST',
    body: { senderName: 'Haris', inviteToken },
  });
  assert.equal(join1.status, 200);
  assert.equal(join1.data.announced, true);
  assert.ok(
    join1.data.messages.some(
      (m: any) => m.senderType === 'system' && m.content === 'Haris joined the room',
    ),
  );

  const join2 = await req('/api/agent-room/join', {
    method: 'POST',
    body: { senderName: 'Haris', inviteToken },
  });
  assert.equal(join2.data.announced, false);

  const aliJoin = await req('/api/agent-room/join', {
    method: 'POST',
    token: aliToken,
    body: {},
  });
  assert.equal(aliJoin.data.announced, true);
  assert.ok(aliJoin.data.messages.some((m: any) => m.content === 'Ali joined the room'));

  // 5. Multiple rooms & restricted access
  const newRoom = await req('/api/agent-room/rooms', {
    method: 'POST',
    token: ownerToken,
    body: { type: 'group', name: 'Sprint', allowedUsers: ['Haris'] },
  });
  assert.equal(newRoom.status, 201);
  const sprintId: string = newRoom.data.roomId;

  const harisPoll = await req(
    `/api/agent-room?roomId=room-general&userName=Haris&invite=${encodeURIComponent(inviteToken)}`,
  );
  assert.ok(harisPoll.data.rooms.some((r: any) => r.id === sprintId));

  const aliPoll = await req(`/api/agent-room?roomId=${encodeURIComponent(sprintId)}`, {
    token: aliToken,
  });
  assert.equal(aliPoll.data.roomId, 'room-general', 'Ali must not access restricted Sprint room');
  assert.ok(!aliPoll.data.rooms.some((r: any) => r.id === sprintId));

  const delGen = await req('/api/agent-room/rooms/room-general', {
    method: 'DELETE',
    token: ownerToken,
  });
  assert.equal(delGen.status, 400);

  // 6. Team Only (targetAgent: none) triggers 0 AI replies; empty message returns 400
  const teamMsg = await req('/api/agent-room/message', {
    method: 'POST',
    token: ownerToken,
    body: { roomId: 'room-general', message: 'Hello team', targetAgent: 'none' },
  });
  assert.equal(teamMsg.status, 200);
  assert.equal(teamMsg.data.replies.length, 0);

  const emptyMsg = await req('/api/agent-room/message', {
    method: 'POST',
    token: ownerToken,
    body: { roomId: 'room-general', message: '   ', targetAgent: 'none' },
  });
  assert.equal(emptyMsg.status, 400);

  // 7. Single-target @Planner reply + prefix stripping + visibleTo inheritance + providerUsed stripping
  const plannerPrivate = await req('/api/agent-room/message', {
    method: 'POST',
    token: ownerToken,
    body: {
      roomId: 'room-general',
      message: 'PRIVATE_SECRET_PLAN for Haris',
      targetAgent: 'planner',
      visibleTo: ['Haris'],
    },
  });
  assert.equal(plannerPrivate.status, 200);
  assert.equal(plannerPrivate.data.replies.length, 1, 'Exactly 1 agent must reply');
  assert.equal(plannerPrivate.data.replies[0].agentId, 'planner');
  assert.equal(
    plannerPrivate.data.replies[0].content,
    'Actionable single reply',
    '[Planner]: prefix must be stripped',
  );
  assert.ok(plannerPrivate.data.replies[0].providerUsed, 'Owner sees providerUsed');

  // Verify LLM did NOT receive duplicate consecutive user turns
  const lastCall1 = capturedLlmCalls[capturedLlmCalls.length - 1];
  const userTurns = lastCall1.messages.filter((m) => m.role === 'user');
  const dupCount = userTurns.filter((m) => m.content.includes('PRIVATE_SECRET_PLAN')).length;
  assert.equal(dupCount, 1, 'Current user prompt must not be duplicated in LLM history');

  // Verify Haris sees private reply WITHOUT providerUsed, and Ali sees NEITHER
  const harisPrivateCheck = await req(
    `/api/agent-room?roomId=room-general&userName=Haris&invite=${encodeURIComponent(inviteToken)}`,
  );
  const harisAgentMsg = harisPrivateCheck.data.messages.find(
    (m: any) => m.senderType === 'agent' && m.content === 'Actionable single reply',
  );
  assert.ok(harisAgentMsg, 'Haris must see private @Planner reply');
  assert.equal(harisAgentMsg.providerUsed, undefined, 'Non-owners must not see providerUsed');

  const aliPrivateCheck = await req('/api/agent-room?roomId=room-general', { token: aliToken });
  assert.ok(
    !aliPrivateCheck.data.messages.some((m: any) => m.content.includes('PRIVATE_SECRET_PLAN')),
    'Ali must not see private user message',
  );
  assert.ok(
    !aliPrivateCheck.data.messages.some((m: any) => m.content === 'Actionable single reply'),
    'Ali must not see private AI reply',
  );

  // Verify subsequent PUBLIC @Planner prompt does NOT leak PRIVATE_SECRET_PLAN into LLM context
  await req('/api/agent-room/message', {
    method: 'POST',
    token: ownerToken,
    body: {
      roomId: 'room-general',
      message: 'Public question for everyone',
      targetAgent: 'planner',
    },
  });
  const lastCall2 = capturedLlmCalls[capturedLlmCalls.length - 1];
  const leakedPrivate = lastCall2.messages.some((m) => m.content.includes('PRIVATE_SECRET_PLAN'));
  assert.equal(leakedPrivate, false, 'Public AI prompt must not include private messages in context');

  // 8. hiddenFrom visibility check
  await req('/api/agent-room/message', {
    method: 'POST',
    token: ownerToken,
    body: {
      roomId: 'room-general',
      message: 'Hidden from Haris',
      targetAgent: 'none',
      hiddenFrom: ['Haris'],
    },
  });
  const harisHideCheck = await req(
    `/api/agent-room?roomId=room-general&userName=Haris&invite=${encodeURIComponent(inviteToken)}`,
  );
  assert.ok(!harisHideCheck.data.messages.some((m: any) => m.content === 'Hidden from Haris'));
  const aliHideCheck = await req('/api/agent-room?roomId=room-general', { token: aliToken });
  assert.ok(aliHideCheck.data.messages.some((m: any) => m.content === 'Hidden from Haris'));

  // 9. Personal DM chat privacy + non-participant isolation + invite verify privacy
  const dmRes = await req('/api/agent-room/rooms', {
    method: 'POST',
    body: { type: 'dm', targetUser: 'Abdul Wasay', senderName: 'Haris', inviteToken },
  });
  assert.equal(dmRes.status, 201);
  const dmId: string = dmRes.data.roomId;

  const dmAgain = await req('/api/agent-room/rooms', {
    method: 'POST',
    token: ownerToken,
    body: { type: 'dm', targetUser: 'Haris' },
  });
  assert.equal(dmAgain.data.roomId, dmId);

  await req('/api/agent-room/message', {
    method: 'POST',
    body: {
      roomId: dmId,
      message: 'Private DM to Wasay',
      targetAgent: 'none',
      senderName: 'Haris',
      inviteToken,
    },
  });

  // Another guest opening the same shareable invite link must NOT see Haris's private messages or DM
  const secondGuestVerify = await req(`/api/invites/verify/${encodeURIComponent(inviteToken)}`);
  assert.equal(secondGuestVerify.status, 200);
  assert.ok(
    !secondGuestVerify.data.agentRoom.some((m: any) => m.content.includes('PRIVATE_SECRET_PLAN')),
    'Invite verify must not leak previous guest private messages',
  );
  assert.ok(
    !secondGuestVerify.data.agentRooms.some((r: any) => r.id === dmId),
    'Invite verify must not leak previous guest DM rooms',
  );

  const ownerDm = await req(`/api/agent-room?roomId=${encodeURIComponent(dmId)}`, {
    token: ownerToken,
  });
  assert.equal(ownerDm.data.roomId, dmId);
  assert.ok(ownerDm.data.messages.some((m: any) => m.content === 'Private DM to Wasay'));

  const aliDmAttempt = await req(`/api/agent-room?roomId=${encodeURIComponent(dmId)}`, {
    token: aliToken,
  });
  assert.equal(aliDmAttempt.data.roomId, 'room-general', 'Ali must not read Haris-Owner DM');
  assert.ok(!aliDmAttempt.data.messages.some((m: any) => m.content === 'Private DM to Wasay'));

  // 10. Concurrency: slow Personal Chat MUST NOT wipe concurrent Agent Room messages in Redis
  const slowChatPromise = req('/api/chat', {
    method: 'POST',
    token: ownerToken,
    body: { message: 'SLOW_PERSONAL_CHAT test', useRag: false },
  });
  await new Promise((r) => setTimeout(r, 40));
  const concurrentRoomMsg = await req('/api/agent-room/message', {
    method: 'POST',
    token: aliToken,
    body: { roomId: 'room-general', message: 'CONCURRENT_SURVIVOR_MSG', targetAgent: 'none' },
  });
  assert.equal(concurrentRoomMsg.status, 200);
  const slowChatRes = await slowChatPromise;
  assert.equal(slowChatRes.status, 200);

  const afterSlowChat = await req('/api/agent-room?roomId=room-general', { token: ownerToken });
  assert.ok(
    afterSlowChat.data.messages.some((m: any) => m.content === 'CONCURRENT_SURVIVOR_MSG'),
    'Agent Room message must survive a slow concurrent Personal Chat save',
  );

  // 11. Creating >60 rooms must NEVER evict room-general
  for (let i = 0; i < 62; i++) {
    const r = await req('/api/agent-room/rooms', {
      method: 'POST',
      token: ownerToken,
      body: { type: 'group', name: `Overflow-${i}` },
    });
    assert.equal(r.status, 201);
  }
  const afterOverflow = await req('/api/agent-room?roomId=room-general', { token: ownerToken });
  assert.equal(afterOverflow.data.roomId, 'room-general');
  assert.ok(
    afterOverflow.data.messages.some((m: any) => m.content === 'CONCURRENT_SURVIVOR_MSG'),
    'room-general history must never be evicted when >60 rooms are created',
  );

  // 12. Delete custom Sprint room (if still kept) & unauthorized access check
  const delSprint = await req(`/api/agent-room/rooms/${encodeURIComponent(sprintId)}`, {
    method: 'DELETE',
    token: ownerToken,
  });
  assert.ok(delSprint.status === 200 || delSprint.status === 404);

  const unauth = await req('/api/agent-room');
  assert.equal(unauth.status, 401);

  console.log('ALL_AGENT_ROOM_TESTS_PASSED');
} finally {
  server.close();
  kvServer.close();
  llmServer.close();
  fs.rmSync('/tmp/abdul-wasay-ai-data', { recursive: true, force: true });
}
