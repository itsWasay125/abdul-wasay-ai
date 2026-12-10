import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cors from 'cors';
import express, { type NextFunction, type Request, type Response } from 'express';
import {
  createAuthToken,
  createLifetimeInviteToken,
  decryptSecret,
  encryptSecret,
  extractBearerToken,
  getTokenInfo,
  isValidLifetimeInviteToken,
  requireAuth,
  requireOwner,
  verifyPassword,
  type AuthRole,
} from './auth.js';
import { isValidEmail, sendEmailMessage, toPublicEmailConfig } from './email.js';
import {
  commitRepoFile,
  createGithubRepo,
  createRepoBranch,
  createRepoIssue,
  createRepoPullRequest,
  downloadRepoArchive,
  getRepoBranches,
  getRepoCommits,
  getRepoContents,
  getRepoIssuesAndPrs,
  listGithubRepos,
  pushRepoFiles,
  resolveRepoArchiveDownload,
  toPublicGithubAccount,
  verifyGithubToken,
} from './github.js';
import { generateWithFailover, testProviderConnection, toPublicProvider, type ProviderErrorEvent } from './llm.js';
import { getKarachiNamazSchedule } from './namaz.js';
import { ensureVapidKeys, sendWebPushBatch } from './push.js';
import { buildDocumentChunks, retrieveChunks } from './rag.js';
import { DEFAULT_ROOM_ID, Store } from './store.js';
import type { AgentRoom, AgentRoomMessage, ChatImage, ChatMessage, ChatSession, EmailLog, KnowledgeDocument, LlmProvider, Persona, PersonalWorkflow, RoomInvite, RoomParticipant } from './types.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const DATA_DIR = process.env.VERCEL ? '/tmp/abdul-wasay-ai-data' : path.join(ROOT_DIR, 'data');
const DIST_DIR = path.join(ROOT_DIR, 'dist');

const store = new Store(DATA_DIR);
const app = express();

// 30-minute per-provider cooldown so owner inbox never gets spammed on repeated retries
const alertCooldown = new Map<string, number>();

function isKeyOrQuotaError(message: string): boolean {
  return /\b(401|402|403|429)\b|api.?key|expired|unauthoriz|invalid_api_key|quota|rate.?limit|insufficient|credit|billing|revoked/i.test(
    message,
  );
}

function notifyOwnerOnKeyError(source: string, event: ProviderErrorEvent): void {
  const cfg = store.state.emailConfig;
  if (!cfg.alertOnKeyError || !isValidEmail(cfg.ownerAlertEmail)) return;
  if (!isKeyOrQuotaError(event.error)) return;

  const now = Date.now();
  const lastSent = alertCooldown.get(event.providerId) ?? 0;
  if (now - lastSent < 30 * 60 * 1000) return;
  alertCooldown.set(event.providerId, now);

  const subject = `[KEY ALERT] ${event.providerName} API key failed or expired`;
  const body = [
    'Hi Abdul Wasay,',
    '',
    'One of your AI providers failed during a live request in Abdul Wasay AI:',
    '',
    `Provider: ${event.providerName}`,
    `Model: ${event.model}`,
    `Triggered in: ${source}`,
    `Time: ${new Date().toLocaleString()}`,
    `Error: ${event.error}`,
    '',
    'Open Models & API Keys in Abdul Wasay AI to update or rotate this key. Failover automatically routed to your next enabled provider.',
  ].join('\n');

  void sendEmailMessage(cfg, { to: cfg.ownerAlertEmail, subject, body }).then((res) => {
    const log: EmailLog = {
      id: `alert_${crypto.randomBytes(5).toString('hex')}`,
      to: cfg.ownerAlertEmail,
      subject,
      body,
      provider: cfg.provider,
      status: res.ok ? 'sent' : 'failed',
      detail: res.ok ? `Auto alert delivered (${res.id})` : res.error || 'Auto alert failed',
      createdAt: new Date().toISOString(),
    };
    void store.mutateAndSave(() => {
      store.state.emailLogs.unshift(log);
      store.state.emailLogs = store.state.emailLogs.slice(0, 50);
    });
  });
}

app.use(cors());
app.use(express.json({ limit: '20mb' }));

function isSafeHttpUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (
      host === '169.254.169.254' ||
      host === '169.254.170.2' ||
      host === 'metadata.google.internal' ||
      host === 'fd00:ec2::254'
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, app: 'Abdul Wasay AI' });
});

app.get('/api/namaz/karachi', async (_req, res) => {
  const schedule = await getKarachiNamazSchedule();
  res.json(schedule);
});

async function dispatchWebPush(
  filterFn: (sub: { userName: string; role: 'owner' | 'member' | 'guest' }) => boolean,
  payload: { title: string; body: string; url?: string; tag?: string; image?: string; requireInteraction?: boolean },
): Promise<number> {
  const subs = (store.state.pushSubscriptions ?? []).filter(filterFn);
  if (subs.length === 0) return 0;
  const { keys, created } = await ensureVapidKeys(store.state.vapidKeys);
  if (created) {
    await store.mutateAndSave(() => {
      store.state.vapidKeys = keys;
    });
  }
  const { sent, expiredEndpoints } = await sendWebPushBatch(keys, subs, payload);
  if (expiredEndpoints.length > 0) {
    const expiredSet = new Set(expiredEndpoints);
    await store.mutateAndSave(() => {
      store.state.pushSubscriptions = (store.state.pushSubscriptions ?? []).filter(
        (s) => !expiredSet.has(s.endpoint),
      );
    });
  }
  return sent;
}

app.get('/api/push/public-key', async (_req, res) => {
  await store.syncFromCloud();
  const { keys, created } = await ensureVapidKeys(store.state.vapidKeys);
  if (created) {
    await store.mutateAndSave(() => {
      store.state.vapidKeys = keys;
    });
  }
  res.json({ publicKey: keys.publicKey });
});

app.post('/api/push/subscribe', async (req, res) => {
  const actor = resolveRoomActor(req);
  const sub = req.body?.subscription;
  const endpoint = typeof sub?.endpoint === 'string' ? sub.endpoint.trim() : '';
  const p256dh = typeof sub?.keys?.p256dh === 'string' ? sub.keys.p256dh.trim() : '';
  const auth = typeof sub?.keys?.auth === 'string' ? sub.keys.auth.trim() : '';
  if (!endpoint || !p256dh || !auth) {
    res.status(400).json({ error: 'Invalid push subscription payload' });
    return;
  }
  const userName =
    actor?.name ||
    String(req.body?.userName ?? '').trim().slice(0, 40) ||
    'User';
  const role: 'owner' | 'member' | 'guest' = actor?.role || 'member';

  await store.mutateAndSave(() => {
    const list = store.state.pushSubscriptions ?? [];
    const next = list.filter((s) => s.endpoint !== endpoint);
    next.unshift({
      endpoint,
      keys: { p256dh, auth },
      userName,
      role,
      updatedAt: new Date().toISOString(),
    });
    store.state.pushSubscriptions = next.slice(0, 120);
  });
  res.json({ ok: true });
});

app.get('/api/namaz/cron', async (_req, res) => {
  await store.syncFromCloud();
  const schedule = await getKarachiNamazSchedule();
  const [curH, curM] = schedule.currentKarachiTime.split(':').map(Number);
  const curTotal = (curH || 0) * 60 + (curM || 0);
  let triggered: string | null = null;
  let pushed = 0;

  for (const p of schedule.prayers) {
    if (!p.autoCall) continue;
    const [pH, pM] = p.namaz.split(':').map(Number);
    const pTotal = (pH || 0) * 60 + (pM || 0);
    const diff = curTotal - pTotal;
    if (diff < 0 || diff > 5) continue;
    const key = `${schedule.date}_${p.id}`;
    if (store.state.namazCronSent?.[key]) continue;

    await store.mutateAndSave(() => {
      if (!store.state.namazCronSent) store.state.namazCronSent = {};
      store.state.namazCronSent[key] = true;
    });

    pushed = await dispatchWebPush(
      () => true,
      {
        title: `${p.name} Namaz Time (Karachi)`,
        body: `${p.name} ki namaz ka time ho gaya hai — ${p.hadith.urdu}`,
        url: `/?namaz=${p.id}`,
        tag: `namaz-${p.id}`,
        requireInteraction: true,
      },
    );
    triggered = p.id;
    break;
  }

  res.json({ ok: true, karachiTime: schedule.currentKarachiTime, triggered, pushed });
});

// --- Role-Based Authentication (Owner = full admin; Member = chatbot only, keys & email hidden) ---
app.get('/api/auth/status', (req, res) => {
  const info = getTokenInfo(extractBearerToken(req));
  res.json({ authenticated: Boolean(info), role: info?.role ?? null, userName: info?.name ?? null });
});

app.post('/api/auth/login', (req, res) => {
  const mode = String(req.body?.mode ?? '').trim().toLowerCase();
  const password = String(req.body?.password ?? '');
  const rawName = String(req.body?.name ?? '').trim().slice(0, 32);

  // Passwordless "Continue as User" (Member role: API keys, Email & Owner controls stay 100% hidden/blocked)
  if (mode === 'user') {
    if (!rawName) {
      res.status(400).json({ error: 'Please enter your name to continue' });
      return;
    }
    res.json({ token: createAuthToken('member', rawName), role: 'member', userName: rawName });
    return;
  }

  const role = verifyPassword(password);
  if (!role) {
    res.status(401).json({ error: 'Incorrect owner password' });
    return;
  }
  const userName = role === 'owner' ? 'Abdul Wasay' : rawName || 'Member';
  res.json({ token: createAuthToken(role, userName), role, userName });
});

// Sync latest shared state from Upstash Redis / Vercel KV on every API call
app.use('/api', async (req, _res, next) => {
  if (req.path !== '/health' && req.path !== '/auth/login' && req.path !== '/auth/status') {
    await store.syncFromCloud();
  }
  next();
});

// Enforce Auth on all /api/* routes (Owner-only routes return 403 for members)
app.use('/api', (req, res, next) => {
  const p = req.path;
  if (
    p === '/health' ||
    p === '/namaz/karachi' ||
    p === '/namaz/cron' ||
    p === '/push/public-key' ||
    p === '/push/subscribe' ||
    p === '/auth/login' ||
    p === '/auth/status' ||
    p.startsWith('/invites/verify/') ||
    (p === '/agent-room' && req.method === 'GET') ||
    p === '/agent-room/message' ||
    p === '/agent-room/join' ||
    p === '/agent-room/rooms' ||
    p.startsWith('/agent-room/rooms/') ||
    p.startsWith('/agent-room/messages/')
  ) {
    next();
    return;
  }

  const isOwnerOnly =
    p.startsWith('/providers') ||
    p.startsWith('/email') ||
    p.startsWith('/invites') ||
    (p === '/agent-room' && req.method === 'DELETE') ||
    (p.startsWith('/documents/') && req.method === 'DELETE') ||
    p.startsWith('/personas') ||
    (p === '/workflows' && req.method === 'POST') ||
    (p.startsWith('/workflows/') && req.method === 'DELETE');

  if (isOwnerOnly) {
    requireOwner(req, res, next);
    return;
  }
  requireAuth(req, res, next);
});

app.get('/api/bootstrap', (_req, res) => {
  const role = (res.locals.role as AuthRole) || 'member';
  const userName = (res.locals.userName as string) || (role === 'owner' ? 'Abdul Wasay' : 'Member');
  const isOwner = role === 'owner';
  const generalRoom = getOrEnsureRoom(DEFAULT_ROOM_ID);
  const actor: RoomActor = { name: userName, role, isOwner };
  res.json({
    role,
    userName,
    cloudDb: store.hasCloudDb,
    sessions: isOwner
      ? store.state.sessions.filter((s) => s.ownerRole !== 'member')
      : store.state.sessions.filter(
          (s) => s.ownerRole === 'member' && normName(s.memberName || 'Member') === normName(userName),
        ),
    memberSessions: isOwner
      ? store.state.sessions.filter((s) => s.ownerRole === 'member')
      : [],
    documents: store.state.documents,
    personas: store.state.personas,
    workflows: isOwner
      ? store.state.workflows
      : store.state.workflows.map((w) => ({ ...w, webhookUrl: '' })),
    providers: isOwner ? store.state.providers.map(toPublicProvider) : [],
    emailConfig: isOwner ? toPublicEmailConfig(store.state.emailConfig) : null,
    emailLogs: isOwner ? store.state.emailLogs : [],
    agentRoom: sanitizeMessagesForActor(generalRoom.messages, userName, isOwner, generalRoom),
    agentRooms: summarizeRoomsForActor(store.state.agentRooms, actor),
    roomMembers: store.state.roomMembers,
    invites: isOwner ? store.state.invites.filter((i) => !i.revoked) : [],
    githubAccount: getPublicGithubForResponse(res),
  });
});

// --- Chat ---
app.post('/api/chat', async (req, res) => {
  const rawMessage = String(req.body?.message ?? '').trim();
  const rawImages = Array.isArray(req.body?.images) ? req.body.images : [];
  const images: ChatImage[] = rawImages
    .slice(0, 4)
    .filter(
      (img: unknown): img is ChatImage =>
        typeof img === 'object' &&
        img !== null &&
        typeof (img as ChatImage).dataUrl === 'string' &&
        (img as ChatImage).dataUrl.startsWith('data:image/'),
    )
    .map((img: ChatImage) => ({
      name: String(img.name || 'image').slice(0, 80),
      dataUrl: img.dataUrl,
    }));

  const message = rawMessage || (images.length > 0 ? 'Describe and analyze the attached image(s).' : '');
  if (!message) {
    res.status(400).json({ error: 'Message or image is required' });
    return;
  }

  const role = (res.locals.role as AuthRole) || 'member';
  const userName = (res.locals.userName as string) || (role === 'owner' ? 'Abdul Wasay' : 'Member');
  const isOwner = role === 'owner';
  const sessionId = req.body?.sessionId ? String(req.body.sessionId) : null;
  const personaId = String(req.body?.personaId ?? 'persona-general');
  const useRag = req.body?.useRag !== false;
  const providerId = isOwner && req.body?.providerId ? String(req.body.providerId) : null;

  // Client-sent recent history guarantees seamless context across model switches & Vercel cold starts
  const rawClientHistory = Array.isArray(req.body?.history) ? req.body.history : [];
  const clientHistory: ChatMessage[] = rawClientHistory
    .slice(-16)
    .filter(
      (m: unknown): m is { role: 'user' | 'assistant'; content: string } =>
        typeof m === 'object' &&
        m !== null &&
        ((m as { role?: unknown }).role === 'user' || (m as { role?: unknown }).role === 'assistant') &&
        typeof (m as { content?: unknown }).content === 'string' &&
        (m as { content: string }).content.trim().length > 0,
    )
    .map((m: { role: 'user' | 'assistant'; content: string }, idx: number) => ({
      id: `hist_${idx}`,
      role: m.role,
      content: m.content.slice(0, 6000),
      createdAt: new Date().toISOString(),
    }));

  const existingSession: ChatSession | undefined = sessionId
    ? store.state.sessions.find(
        (s) =>
          s.id === sessionId &&
          (isOwner
            ? s.ownerRole !== 'member'
            : s.ownerRole === 'member' && normName(s.memberName || 'Member') === normName(userName)),
      )
    : undefined;

  const firstUserMsg = clientHistory.find((m) => m.role === 'user')?.content || message;
  const targetSessionId = existingSession?.id || sessionId || `chat_${crypto.randomBytes(6).toString('hex')}`;
  const sessionTitle =
    existingSession?.title ||
    (firstUserMsg.length > 46 ? `${firstUserMsg.slice(0, 46).trim()}...` : firstUserMsg);
  const priorHistory: ChatMessage[] =
    existingSession && existingSession.messages.length > 0
      ? [...existingSession.messages]
      : [...clientHistory];

  const persona =
    store.state.personas.find((p) => p.id === personaId) ?? store.state.personas[0];

  const userMsg: ChatMessage = {
    id: `msg_${crypto.randomBytes(6).toString('hex')}`,
    role: 'user',
    content: message,
    images: images.length > 0 ? images : undefined,
    createdAt: new Date().toISOString(),
  };

  const hits = useRag ? retrieveChunks(message, store.state.chunks, 4) : [];

  const result = await generateWithFailover(
    store.state.providers,
    providerId,
    persona.systemPrompt,
    message,
    hits,
    priorHistory,
    images,
    (ev) => notifyOwnerOnKeyError('Personal Chat', ev),
  );

  const assistantMsg: ChatMessage = {
    id: `msg_${crypto.randomBytes(6).toString('hex')}`,
    role: 'assistant',
    content: result.answer,
    createdAt: new Date().toISOString(),
    providerUsed: result.providerUsed,
    modelUsed: result.modelUsed,
    latencyMs: result.latencyMs,
    fallbackUsed: result.fallbackUsed,
    citations: hits,
  };

  const savedSession = await store.mutateAndSave(() => {
    let latest = store.state.sessions.find(
      (s) =>
        s.id === targetSessionId &&
        (isOwner
          ? s.ownerRole !== 'member'
          : s.ownerRole === 'member' && normName(s.memberName || 'Member') === normName(userName)),
    );
    if (!latest) {
      latest = {
        id: targetSessionId,
        title: sessionTitle,
        personaId,
        useRag,
        messages: [...priorHistory],
        updatedAt: new Date().toISOString(),
        ownerRole: role,
        memberName: isOwner ? undefined : userName,
      };
      store.state.sessions.unshift(latest);
    } else {
      latest.personaId = personaId;
      latest.useRag = useRag;
    }
    latest.messages.push(userMsg, assistantMsg);
    latest.updatedAt = new Date().toISOString();
    store.state.sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return latest;
  });

  const clientReply = isOwner
    ? assistantMsg
    : { ...assistantMsg, providerUsed: undefined, modelUsed: undefined };
  const clientSession = isOwner
    ? savedSession
    : {
        ...savedSession,
        messages: savedSession.messages.map((m) =>
          m.role === 'assistant' ? { ...m, providerUsed: undefined, modelUsed: undefined } : m,
        ),
      };

  res.json({
    session: clientSession,
    reply: clientReply,
    providers: isOwner ? store.state.providers.map(toPublicProvider) : [],
  });
});

app.delete('/api/sessions/:id', async (req, res) => {
  const isOwner = (res.locals.role as AuthRole) === 'owner';
  const userName = (res.locals.userName as string) || 'Member';
  await store.mutateAndSave(() => {
    store.state.sessions = store.state.sessions.filter((s) => {
      if (s.id !== req.params.id) return true;
      // Members can only delete their own sessions
      return !isOwner && (s.ownerRole !== 'member' || normName(s.memberName || 'Member') !== normName(userName));
    });
  });
  res.json({ ok: true });
});

// --- Personal RAG Files ---
app.post('/api/documents', async (req, res) => {
  const title = String(req.body?.title ?? '').trim();
  const content = String(req.body?.content ?? '').trim();
  const tag = String(req.body?.tag ?? 'Notes').trim() || 'Notes';
  const filename =
    String(req.body?.filename ?? '').trim() ||
    `${title.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'note'}.txt`;

  if (!title || !content) {
    res.status(400).json({ error: 'Title and content are required' });
    return;
  }

  const docId = `doc_${crypto.randomBytes(6).toString('hex')}`;
  const chunks = buildDocumentChunks(docId, title, content);
  const doc: KnowledgeDocument = {
    id: docId,
    title,
    filename,
    tag,
    content,
    chunkCount: chunks.length,
    sizeBytes: Buffer.byteLength(content, 'utf8'),
    createdAt: new Date().toISOString(),
  };

  await store.mutateAndSave(() => {
    store.state.documents.unshift(doc);
    store.state.chunks.push(...chunks);
  });

  res.status(201).json({ document: doc });
});

app.post('/api/documents/pdf', async (req, res) => {
  const filename = String(req.body?.filename ?? 'document.pdf').trim() || 'document.pdf';
  const title =
    String(req.body?.title ?? '').trim() ||
    filename.replace(/\.pdf$/i, '').replace(/[-_]+/g, ' ');
  const tag = String(req.body?.tag ?? 'PDF').trim() || 'PDF';
  const dataBase64 = String(req.body?.dataBase64 ?? '').trim();

  if (!dataBase64) {
    res.status(400).json({ error: 'PDF file data is required' });
    return;
  }

  const cleanBase64 = dataBase64.includes(',') ? dataBase64.split(',')[1] : dataBase64;
  const buffer = Buffer.from(cleanBase64, 'base64');

  let parser: { getText: () => Promise<{ text?: string }>; destroy: () => Promise<void> } | null = null;
  try {
    const { PDFParse } = await import('pdf-parse');
    parser = new PDFParse({ data: buffer });
    const parsed = await parser.getText();
    const text = (parsed.text || '').trim();
    if (!text) {
      res.status(400).json({ error: 'No extractable text found in this PDF (scanned image PDFs need OCR).' });
      return;
    }

    const docId = `doc_${crypto.randomBytes(6).toString('hex')}`;
    const chunks = buildDocumentChunks(docId, title, text);
    const doc: KnowledgeDocument = {
      id: docId,
      title,
      filename,
      tag,
      content: text,
      chunkCount: chunks.length,
      sizeBytes: buffer.byteLength,
      createdAt: new Date().toISOString(),
    };

    await store.mutateAndSave(() => {
      store.state.documents.unshift(doc);
      store.state.chunks.push(...chunks);
    });
    res.status(201).json({ document: doc });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? `Failed to parse PDF: ${err.message}` : 'Failed to parse PDF',
    });
  } finally {
    await parser?.destroy().catch(() => {});
  }
});

app.delete('/api/documents/:id', async (req, res) => {
  const id = req.params.id;
  await store.mutateAndSave(() => {
    store.state.documents = store.state.documents.filter((d) => d.id !== id);
    store.state.chunks = store.state.chunks.filter((c) => c.documentId !== id);
  });
  res.json({ ok: true });
});

app.post('/api/documents/search', (req, res) => {
  const query = String(req.body?.query ?? '').trim();
  if (!query) {
    res.json({ hits: [] });
    return;
  }
  res.json({ hits: retrieveChunks(query, store.state.chunks, 6) });
});

// --- Personas / AI Modes ---
app.post('/api/personas', async (req, res) => {
  const name = String(req.body?.name ?? '').trim();
  const description = String(req.body?.description ?? '').trim();
  const systemPrompt = String(req.body?.systemPrompt ?? '').trim();

  if (!name || !systemPrompt) {
    res.status(400).json({ error: 'Name and system prompt are required' });
    return;
  }

  const persona: Persona = {
    id: `persona_${crypto.randomBytes(5).toString('hex')}`,
    name,
    description: description || 'Custom personal AI mode',
    systemPrompt,
  };

  await store.mutateAndSave(() => {
    store.state.personas.push(persona);
  });
  res.status(201).json({ persona });
});

app.delete('/api/personas/:id', async (req, res) => {
  const id = req.params.id;
  const target = store.state.personas.find((p) => p.id === id);
  if (target?.builtIn) {
    res.status(400).json({ error: 'Built-in modes cannot be deleted' });
    return;
  }
  await store.mutateAndSave(() => {
    store.state.personas = store.state.personas.filter((p) => p.id !== id);
  });
  res.json({ ok: true });
});

// --- Personal Workflows / Automations ---
app.post('/api/workflows', async (req, res) => {
  const name = String(req.body?.name ?? '').trim();
  const description = String(req.body?.description ?? '').trim();
  const promptTemplate = String(req.body?.promptTemplate ?? '').trim();
  const useRag = Boolean(req.body?.useRag);
  const webhookUrl = String(req.body?.webhookUrl ?? '').trim();

  if (!name || !promptTemplate) {
    res.status(400).json({ error: 'Workflow name and prompt template are required' });
    return;
  }
  if (webhookUrl && !isSafeHttpUrl(webhookUrl)) {
    res.status(400).json({ error: 'Invalid webhook URL' });
    return;
  }

  const wf: PersonalWorkflow = {
    id: `wf_${crypto.randomBytes(5).toString('hex')}`,
    name,
    description: description || 'Personal AI prompt automation',
    promptTemplate,
    useRag,
    webhookUrl,
    runCount: 0,
    createdAt: new Date().toISOString(),
  };

  await store.mutateAndSave(() => {
    store.state.workflows.unshift(wf);
  });
  res.status(201).json({ workflow: wf });
});

app.delete('/api/workflows/:id', async (req, res) => {
  const id = req.params.id;
  await store.mutateAndSave(() => {
    store.state.workflows = store.state.workflows.filter((w) => w.id !== id);
  });
  res.json({ ok: true });
});

app.post('/api/workflows/:id/run', async (req, res) => {
  const wf = store.state.workflows.find((w) => w.id === req.params.id);
  if (!wf) {
    res.status(404).json({ error: 'Workflow not found' });
    return;
  }

  const input = String(req.body?.input ?? '').trim();
  if (!input) {
    res.status(400).json({ error: 'Provide input text to run this workflow' });
    return;
  }

  const prompt = wf.promptTemplate.includes('{{input}}')
    ? wf.promptTemplate.replace(/\{\{input\}\}/g, input)
    : `${wf.promptTemplate}\n\n${input}`;

  const hits = wf.useRag ? retrieveChunks(input, store.state.chunks, 4) : [];
  const result = await generateWithFailover(
    store.state.providers,
    null,
    'You are Abdul Wasay AI running a structured personal automation workflow. Return a clear, actionable, Markdown-formatted result.',
    prompt,
    hits,
    [],
    [],
    (ev) => notifyOwnerOnKeyError(`Automation: ${wf.name}`, ev),
  );

  let webhookStatus: string | null = null;
  if (wf.webhookUrl && isSafeHttpUrl(wf.webhookUrl)) {
    try {
      const controller = new AbortController();
      const t = setTimeout(() => controller.abort(), 5000);
      const hookLower = wf.webhookUrl.toLowerCase();
      const summaryText = `**${wf.name}**\n${result.answer}`.slice(0, 1900);
      const webhookPayload = hookLower.includes('discord.com/api/webhooks') || hookLower.includes('discordapp.com/api/webhooks')
        ? { content: summaryText }
        : hookLower.includes('hooks.slack.com')
          ? { text: summaryText }
          : {
              workflow: wf.name,
              input,
              output: result.answer,
              provider: result.providerUsed,
            };
      const r = await fetch(wf.webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify(webhookPayload),
      });
      clearTimeout(t);
      webhookStatus = r.ok ? `Webhook delivered (HTTP ${r.status})` : `Webhook HTTP ${r.status}`;
    } catch (err) {
      webhookStatus = `Webhook failed: ${err instanceof Error ? err.message : 'error'}`;
    }
  }

  const updatedWf = await store.mutateAndSave(() => {
    const latestWf = store.state.workflows.find((w) => w.id === wf.id);
    if (latestWf) {
      latestWf.runCount += 1;
      return latestWf;
    }
    wf.runCount += 1;
    return wf;
  });

  const isOwner = (res.locals.role as AuthRole) === 'owner';
  res.json({
    workflow: isOwner ? updatedWf : { ...updatedWf, webhookUrl: '' },
    output: result.answer,
    providerUsed: isOwner ? result.providerUsed : 'Abdul Wasay AI',
    modelUsed: isOwner ? result.modelUsed : undefined,
    latencyMs: result.latencyMs,
    citations: hits,
    webhookStatus,
  });
});

// --- Free LLM Providers ---
app.patch('/api/providers/:id', async (req, res) => {
  const id = req.params.id;
  if (typeof req.body?.baseUrl === 'string' && req.body.baseUrl.trim()) {
    if (!isSafeHttpUrl(req.body.baseUrl.trim())) {
      res.status(400).json({ error: 'Invalid provider endpoint URL' });
      return;
    }
  }

  const updated = await store.mutateAndSave(() => {
    const provider = store.state.providers.find((p) => p.id === id);
    if (!provider) return null;
    if (typeof req.body?.model === 'string' && req.body.model.trim()) {
      provider.model = req.body.model.trim();
    }
    if (typeof req.body?.baseUrl === 'string' && req.body.baseUrl.trim()) {
      provider.baseUrl = req.body.baseUrl.trim();
    }
    if (typeof req.body?.apiKey === 'string') {
      provider.apiKey = req.body.apiKey.trim();
    }
    if (typeof req.body?.enabled === 'boolean') {
      provider.enabled = req.body.enabled;
    }
    return provider;
  });

  if (!updated) {
    res.status(404).json({ error: 'Provider not found' });
    return;
  }
  res.json({ provider: toPublicProvider(updated) });
});

app.post('/api/providers', async (req, res) => {
  const name = String(req.body?.name ?? '').trim();
  const baseUrl = String(req.body?.baseUrl ?? '').trim();
  const model = String(req.body?.model ?? '').trim();
  const apiKey = String(req.body?.apiKey ?? '').trim();

  if (!name || !baseUrl || !model) {
    res.status(400).json({ error: 'Name, endpoint URL, and model are required' });
    return;
  }
  if (!isSafeHttpUrl(baseUrl)) {
    res.status(400).json({ error: 'Invalid endpoint URL' });
    return;
  }

  const provider = await store.mutateAndSave(() => {
    const created: LlmProvider = {
      id: `prov_${crypto.randomBytes(5).toString('hex')}`,
      name,
      baseUrl,
      model,
      apiKey,
      enabled: true,
      priority: store.state.providers.length + 1,
      signupUrl: '',
      lastStatus: 'untested',
      lastLatencyMs: null,
      lastError: null,
    };
    store.state.providers.push(created);
    return created;
  });
  res.status(201).json({ provider: toPublicProvider(provider) });
});

app.delete('/api/providers/:id', async (req, res) => {
  const id = req.params.id;
  await store.mutateAndSave(() => {
    store.state.providers = store.state.providers.filter((p) => p.id !== id);
  });
  res.json({ ok: true });
});

app.post('/api/providers/:id/test', async (req, res) => {
  const id = req.params.id;
  const provider = store.state.providers.find((p) => p.id === id);
  if (!provider) {
    res.status(404).json({ error: 'Provider not found' });
    return;
  }
  const result = await testProviderConnection(provider);
  if (!result.ok) {
    notifyOwnerOnKeyError('Provider Test', {
      providerId: provider.id,
      providerName: provider.name,
      model: provider.model,
      error: result.message,
    });
  }
  const saved = await store.mutateAndSave(() => {
    const fresh = store.state.providers.find((p) => p.id === id);
    if (fresh) {
      fresh.lastStatus = provider.lastStatus;
      fresh.lastLatencyMs = provider.lastLatencyMs;
      fresh.lastError = provider.lastError;
      return fresh;
    }
    return provider;
  });
  res.json({ ...result, provider: toPublicProvider(saved) });
});

// --- Email (Resend API + Gmail/Custom SMTP) ---
app.get('/api/email/config', (_req, res) => {
  res.json({
    emailConfig: toPublicEmailConfig(store.state.emailConfig),
    emailLogs: store.state.emailLogs,
  });
});

app.patch('/api/email/config', async (req, res) => {
  const cfg = await store.mutateAndSave(() => {
    const c = store.state.emailConfig;
    if (req.body?.provider === 'resend' || req.body?.provider === 'smtp') {
      c.provider = req.body.provider;
    }
    if (typeof req.body?.fromEmail === 'string') c.fromEmail = req.body.fromEmail.trim();
    if (typeof req.body?.resendApiKey === 'string') c.resendApiKey = req.body.resendApiKey.trim();
    if (typeof req.body?.smtpHost === 'string') c.smtpHost = req.body.smtpHost.trim();
    if (req.body?.smtpPort !== undefined) {
      const port = Number(req.body.smtpPort);
      if (Number.isFinite(port) && port > 0 && port <= 65535) c.smtpPort = port;
    }
    if (typeof req.body?.smtpUser === 'string') c.smtpUser = req.body.smtpUser.trim();
    if (typeof req.body?.smtpPass === 'string') c.smtpPass = req.body.smtpPass.trim();
    if (typeof req.body?.ownerAlertEmail === 'string') {
      c.ownerAlertEmail = req.body.ownerAlertEmail.trim();
    }
    if (typeof req.body?.alertOnKeyError === 'boolean') {
      c.alertOnKeyError = req.body.alertOnKeyError;
    }
    return c;
  });
  res.json({ emailConfig: toPublicEmailConfig(cfg) });
});

app.post('/api/email/draft', async (req, res) => {
  const instructions = String(req.body?.instructions ?? '').trim();
  const to = String(req.body?.to ?? '').trim();
  if (!instructions) {
    res.status(400).json({ error: 'Tell the AI what email to draft' });
    return;
  }

  const hits = retrieveChunks(instructions, store.state.chunks, 3);
  const result = await generateWithFailover(
    store.state.providers,
    null,
    'You write clear, concise, professional emails for Abdul Wasay. Reply ONLY with:\nSubject: <one line subject>\n\n<email body>\nNo extra commentary.',
    `Draft an email${to ? ` to ${to}` : ''} about: ${instructions}`,
    hits,
    [],
    [],
    (ev) => notifyOwnerOnKeyError('AI Email Draft', ev),
  );

  const lines = result.answer.trim().split('\n');
  let subject = 'Quick update from Abdul Wasay';
  let body = result.answer.trim();
  if (/^subject:/i.test(lines[0] || '')) {
    subject = lines[0].replace(/^subject:\s*/i, '').trim() || subject;
    body = lines.slice(1).join('\n').trim();
  }

  res.json({ subject, body, providerUsed: result.providerUsed, latencyMs: result.latencyMs });
});

app.post('/api/email/send', async (req, res) => {
  const to = String(req.body?.to ?? '').trim();
  const subject = String(req.body?.subject ?? '').trim();
  const body = String(req.body?.body ?? '').trim();

  if (!isValidEmail(to)) {
    res.status(400).json({ error: 'Enter a valid recipient email address' });
    return;
  }
  if (!subject || !body) {
    res.status(400).json({ error: 'Subject and email body are required' });
    return;
  }

  const sent = await sendEmailMessage(store.state.emailConfig, { to, subject, body });
  const log: EmailLog = {
    id: `mail_${crypto.randomBytes(5).toString('hex')}`,
    to,
    subject,
    body,
    provider: store.state.emailConfig.provider,
    status: sent.ok ? 'sent' : 'failed',
    detail: sent.ok ? `Delivered (${sent.id})` : sent.error || 'Failed to send',
    createdAt: new Date().toISOString(),
  };

  await store.mutateAndSave(() => {
    store.state.emailLogs.unshift(log);
    store.state.emailLogs = store.state.emailLogs.slice(0, 50);
  });

  if (!sent.ok) {
    res.status(400).json({ error: sent.error || 'Email send failed', log });
    return;
  }
  res.json({ ok: true, id: sent.id, log });
});

// --- Multi-Agent Group Chat (Agent Room — Rooms, DMs, Presence, Visibility) ---
const ROOM_AGENTS = [
  {
    id: 'planner',
    name: 'Planner',
    prompt:
      'You are @Planner in Abdul Wasay’s AI Agent Room. Break the user’s goal into crisp, practical steps and architecture decisions in 4-6 short bullets. Reply directly without prefixing your message with [Planner]: or any agent label.',
  },
  {
    id: 'coder',
    name: 'Coder',
    prompt:
      'You are @Coder in Abdul Wasay’s AI Agent Room. Build directly on the discussion and write clean, minimal, copy-paste-ready code. Reply directly without prefixing your message with [Coder]: or any agent label.',
  },
  {
    id: 'reviewer',
    name: 'Reviewer',
    prompt:
      'You are @Reviewer in Abdul Wasay’s AI Agent Room. Check the plan and code for bugs, edge cases, or security risks and give 2-4 crisp fixes. Reply directly without prefixing your message with [Reviewer]: or any agent label.',
  },
] as const;

type RoomActor = { name: string; role: 'owner' | 'member' | 'guest'; isOwner: boolean };

const AGENT_PREFIX_RE = /^(?:\[(?:Planner|Coder|Reviewer)\]|\(@?(?:Planner|Coder|Reviewer)\)):\s*/i;
const JOIN_COOLDOWN_MS = 60 * 1000;
const MAX_ROOM_MESSAGES = 300;
const MAX_ROOMS = 60;

function trimRoomsPreservingDefault(rooms: AgentRoom[]): AgentRoom[] {
  if (rooms.length <= MAX_ROOMS) return rooms;
  const def = rooms.find((r) => r.id === DEFAULT_ROOM_ID);
  const others = rooms
    .filter((r) => r.id !== DEFAULT_ROOM_ID)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, def ? MAX_ROOMS - 1 : MAX_ROOMS);
  return def ? [def, ...others] : others;
}

function normName(name: string): string {
  return name.trim().toLowerCase();
}

function stripAgentPrefix(text: string): string {
  return text.replace(AGENT_PREFIX_RE, '').trim();
}

function getOrEnsureRoom(roomId?: string | null): AgentRoom {
  const id = (roomId || DEFAULT_ROOM_ID).trim() || DEFAULT_ROOM_ID;
  const found = store.state.agentRooms.find((r) => r.id === id);
  if (found) return found;
  const fallback = store.state.agentRooms.find((r) => r.id === DEFAULT_ROOM_ID);
  if (fallback) return fallback;
  const now = new Date().toISOString();
  const created: AgentRoom = {
    id: DEFAULT_ROOM_ID,
    name: 'General',
    type: 'group',
    createdBy: 'Abdul Wasay',
    createdAt: now,
    updatedAt: now,
    participants: [],
    messages: [],
  };
  store.state.agentRooms.unshift(created);
  return created;
}

function resolveRoomActor(req: Request): RoomActor | null {
  const info = getTokenInfo(extractBearerToken(req));
  if (info) {
    return { name: info.name, role: info.role, isOwner: info.role === 'owner' };
  }
  const guestToken =
    (typeof req.query.invite === 'string' ? req.query.invite : '') ||
    (typeof req.body?.inviteToken === 'string' ? req.body.inviteToken : '');
  if (!guestToken) return null;
  const matchedInv = store.state.invites.find((i) => i.token === guestToken);
  const validGuest = !matchedInv?.revoked && Boolean(matchedInv || isValidLifetimeInviteToken(guestToken));
  if (!validGuest) return null;

  const rawGuestName =
    (typeof req.body?.senderName === 'string' ? req.body.senderName : '') ||
    (typeof req.query.userName === 'string' ? req.query.userName : '') ||
    matchedInv?.acceptedBy ||
    'Guest';
  const cleanGuestName = rawGuestName.trim().slice(0, 40) || 'Guest';
  if (matchedInv && !matchedInv.acceptedBy && cleanGuestName !== 'Guest') {
    matchedInv.acceptedBy = cleanGuestName;
    matchedInv.acceptedAt = new Date().toISOString();
  }
  return { name: cleanGuestName, role: 'guest', isOwner: false };
}

function canAccessRoom(room: AgentRoom, actor: RoomActor): boolean {
  const me = normName(actor.name);
  if (room.type === 'dm') {
    return Boolean(room.dmParticipants?.some((p) => normName(p) === me));
  }
  if (!room.allowedUsers || room.allowedUsers.length === 0) return true;
  if (actor.isOwner || normName(room.createdBy) === me) return true;
  return room.allowedUsers.some((u) => normName(u) === me);
}

function canSeeMessage(msg: AgentRoomMessage, viewerName: string): boolean {
  const viewer = normName(viewerName);
  if (msg.senderType === 'user' && normName(msg.senderName) === viewer) return true;
  if (msg.visibleTo && msg.visibleTo.length > 0) {
    return msg.visibleTo.some((u) => normName(u) === viewer);
  }
  if (msg.hiddenFrom && msg.hiddenFrom.length > 0) {
    return !msg.hiddenFrom.some((u) => normName(u) === viewer);
  }
  return true;
}

function sanitizeMessagesForActor(
  messages: AgentRoomMessage[],
  actorName: string,
  isOwner: boolean,
  room?: AgentRoom,
): AgentRoomMessage[] {
  let minCreatedAt: string | null = null;
  if (room && room.shareHistory === false && !isOwner) {
    const part = room.participants.find((p) => normName(p.name) === normName(actorName));
    minCreatedAt = part?.joinedAt || new Date().toISOString();
  }
  return messages
    .filter((m) => {
      if (!canSeeMessage(m, actorName)) return false;
      if (minCreatedAt && m.createdAt < minCreatedAt) return false;
      return true;
    })
    .map((m) => {
      if (isOwner) return m;
      if (m.deleted) {
        return {
          ...m,
          content: '',
          providerUsed: undefined,
        };
      }
      return { ...m, providerUsed: undefined };
    });
}

function summarizeRoomsForActor(rooms: AgentRoom[], actor: RoomActor) {
  return rooms
    .filter((r) => canAccessRoom(r, actor))
    .sort((a, b) => {
      if (a.id === DEFAULT_ROOM_ID) return -1;
      if (b.id === DEFAULT_ROOM_ID) return 1;
      return b.updatedAt.localeCompare(a.updatedAt);
    })
    .map((r) => ({
      id: r.id,
      name: r.name,
      type: r.type,
      createdBy: r.createdBy,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      shareHistory: r.shareHistory !== false,
      allowedUsers: r.allowedUsers,
      dmParticipants: r.dmParticipants,
      participantCount: r.participants.length,
      messageCount: sanitizeMessagesForActor(r.messages, actor.name, actor.isOwner, r).length,
    }));
}

function upsertParticipant(
  list: RoomParticipant[],
  name: string,
  role: 'owner' | 'member' | 'guest',
): { isFirstTime: boolean } {
  const clean = name.trim().slice(0, 40);
  if (!clean || normName(clean) === 'guest') return { isFirstTime: false };
  const now = new Date().toISOString();
  const idx = list.findIndex((p) => normName(p.name) === normName(clean));
  if (idx >= 0) {
    list[idx] = { name: clean, role, lastSeenAt: now, joinedAt: list[idx].joinedAt || now };
    return { isFirstTime: false };
  }
  list.push({ name: clean, role, lastSeenAt: now, joinedAt: now });
  return { isFirstTime: true };
}

function markMessagesSeenBy(room: AgentRoom, actor: RoomActor): boolean {
  const viewer = normName(actor.name);
  if (!viewer || viewer === 'guest') return false;
  let minCreatedAt: string | null = null;
  if (room.shareHistory === false && !actor.isOwner) {
    const part = room.participants.find((p) => normName(p.name) === viewer);
    minCreatedAt = part?.joinedAt || new Date().toISOString();
  }
  let changed = false;
  for (const m of room.messages) {
    if (m.senderType === 'system') continue;
    if (m.senderType === 'user' && normName(m.senderName) === viewer) continue;
    if (!canSeeMessage(m, actor.name)) continue;
    if (minCreatedAt && m.createdAt < minCreatedAt) continue;
    const list = Array.isArray(m.seenBy) ? m.seenBy : [];
    if (!list.some((u) => normName(u) === viewer)) {
      m.seenBy = [...list, actor.name];
      changed = true;
    }
  }
  return changed;
}

function mergeMessagesById(base: AgentRoomMessage[], incoming: AgentRoomMessage[]): AgentRoomMessage[] {
  const byId = new Map<string, AgentRoomMessage>();
  for (const m of base) byId.set(m.id, m);
  for (const m of incoming) byId.set(m.id, m);
  return Array.from(byId.values())
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .slice(-MAX_ROOM_MESSAGES);
}

// --- Team Invites for Shared Agent Room ---
app.get('/api/invites', (_req, res) => {
  res.json({ invites: store.state.invites.filter((i) => !i.revoked) });
});

app.post('/api/invites', async (req, res) => {
  const email = String(req.body?.email ?? '').trim();
  const origin =
    String(req.body?.origin ?? '').trim() ||
    `${req.protocol}://${req.get('host') || 'localhost:3000'}`;

  if (email && !isValidEmail(email)) {
    res.status(400).json({ error: 'Enter a valid email address or leave blank for a shareable link' });
    return;
  }

  const inviteId = `inv_${crypto.randomBytes(5).toString('hex')}`;
  const invite: RoomInvite = {
    id: inviteId,
    token: createLifetimeInviteToken(inviteId),
    email,
    createdAt: new Date().toISOString(),
  };

  await store.mutateAndSave(() => {
    store.state.invites.unshift(invite);
    store.state.invites = store.state.invites.slice(0, 200);
  });

  const link = `${origin.replace(/\/$/, '')}/?invite=${invite.token}`;
  let emailStatus: string | null = null;

  if (email) {
    const sent = await sendEmailMessage(store.state.emailConfig, {
      to: email,
      subject: 'Abdul Wasay invited you to his AI Agent Room',
      body: [
        'Hi,',
        '',
        'Abdul Wasay invited you to collaborate in his live AI Agent Room (@Planner, @Coder, @Reviewer).',
        '',
        `Join here: ${link}`,
        '',
        '— Abdul Wasay AI',
      ].join('\n'),
    });
    emailStatus = sent.ok ? `Invite emailed to ${email}` : `Link created (email failed: ${sent.error})`;
  }

  res.status(201).json({ invite, link, emailStatus });
});

app.delete('/api/invites/:id', async (req, res) => {
  const id = req.params.id;
  await store.mutateAndSave(() => {
    const target = store.state.invites.find((i) => i.id === id);
    if (target) target.revoked = true;
  });
  res.json({ ok: true });
});

app.get('/api/invites/verify/:token', (req, res) => {
  const token = req.params.token;
  const invite = store.state.invites.find((i) => i.token === token);
  if (invite?.revoked) {
    res.status(404).json({ error: 'This invite link has been revoked.' });
    return;
  }
  const validLifetime = isValidLifetimeInviteToken(token);
  if (!invite && !validLifetime) {
    res.status(404).json({ error: 'This invite link is invalid or has been revoked.' });
    return;
  }
  const general = getOrEnsureRoom(DEFAULT_ROOM_ID);
  // Never impersonate a previous guest's acceptedBy on a shared link before the new guest enters their name
  const guestActor: RoomActor = {
    name: 'Guest',
    role: 'guest',
    isOwner: false,
  };
  res.json({
    ok: true,
    invite: { id: invite?.id ?? token.split('.')[0], email: invite?.email ?? '' },
    agentRoom: sanitizeMessagesForActor(general.messages, guestActor.name, false, general),
    agentRooms: summarizeRoomsForActor(store.state.agentRooms, guestActor),
    roomMembers: store.state.roomMembers,
  });
});

app.get('/api/agent-room', async (req, res) => {
  const actor = resolveRoomActor(req);
  if (!actor) {
    res.status(401).json({ error: 'Sign-in or valid invite required' });
    return;
  }
  const requestedRoomId = typeof req.query.roomId === 'string' ? req.query.roomId : DEFAULT_ROOM_ID;
  const target = store.state.agentRooms.find((r) => r.id === requestedRoomId);
  const room = target && canAccessRoom(target, actor) ? target : getOrEnsureRoom(DEFAULT_ROOM_ID);

  const isActiveView = req.query.active !== '0';
  const meNorm = normName(actor.name);
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const memberEntry = store.state.roomMembers.find((p) => normName(p.name) === meNorm);
  const prevSeenMs = memberEntry ? Date.parse(memberEntry.lastSeenAt || '') || 0 : nowMs;
  if (memberEntry) memberEntry.lastSeenAt = nowIso;
  const roomPart = room.participants.find((p) => normName(p.name) === meNorm);
  if (roomPart) roomPart.lastSeenAt = nowIso;

  const needsSeenUpdate = isActiveView && markMessagesSeenBy(room, actor);
  if ((memberEntry && nowMs - prevSeenMs > 20_000) || needsSeenUpdate) {
    await store.mutateAndSave(() => {
      const m = store.state.roomMembers.find((p) => normName(p.name) === meNorm);
      if (m) m.lastSeenAt = nowIso;
      const r = store.state.agentRooms.find((rm) => rm.id === room.id);
      if (r) {
        const rp = r.participants.find((p) => normName(p.name) === meNorm);
        if (rp) rp.lastSeenAt = nowIso;
        if (isActiveView) markMessagesSeenBy(r, actor);
      }
    });
  }

  const latestRoom = store.state.agentRooms.find((r) => r.id === room.id) ?? room;
  const visibleMessages = sanitizeMessagesForActor(latestRoom.messages, actor.name, actor.isOwner, latestRoom);
  const bc = store.state.activeBroadcast;
  const recentBroadcast =
    bc && Date.now() - (Date.parse(bc.createdAt) || 0) < 60_000 ? bc : null;
  res.json({
    roomId: room.id,
    messages: visibleMessages,
    agentRoom: visibleMessages,
    rooms: summarizeRoomsForActor(store.state.agentRooms, actor),
    participants: store.state.roomMembers,
    activeBroadcast: recentBroadcast,
  });
});

app.post('/api/agent-room/broadcast-call', requireOwner, async (req, res) => {
  const message = String(req.body?.message ?? '').trim().slice(0, 200) || 'Attention everyone';
  const requestedRoomId = typeof req.body?.roomId === 'string' ? req.body.roomId : DEFAULT_ROOM_ID;
  const ownerName = (res.locals.userName as string) || 'Abdul Wasay';
  const ownerActor: RoomActor = { name: ownerName, role: 'owner', isOwner: true };
  const prayerId = typeof req.body?.prayerId === 'string' ? req.body.prayerId.trim().toLowerCase() : '';
  const imageUrl = typeof req.body?.imageUrl === 'string' ? req.body.imageUrl.trim() : undefined;
  const rawHadith = req.body?.hadith;
  const hadith =
    rawHadith && typeof rawHadith === 'object'
      ? {
          arabic: String(rawHadith.arabic ?? '').slice(0, 300),
          english: String(rawHadith.english ?? '').slice(0, 400),
          urdu: String(rawHadith.urdu ?? '').slice(0, 400),
          reference: String(rawHadith.reference ?? '').slice(0, 120),
          sourceUrl: String(rawHadith.sourceUrl ?? 'https://theislam360.com/').slice(0, 200),
        }
      : undefined;

  const outcome = await store.mutateAndSave(() => {
    const now = new Date().toISOString();
    const broadcast = {
      id: `call_${crypto.randomBytes(5).toString('hex')}`,
      from: ownerName,
      message,
      imageUrl,
      hadith,
      createdAt: now,
    };
    store.state.activeBroadcast = broadcast;

    const room = getOrEnsureRoom(requestedRoomId);
    const sysEntry: AgentRoomMessage = {
      id: `sys_${crypto.randomBytes(5).toString('hex')}`,
      roomId: room.id,
      senderType: 'system',
      senderName: 'System',
      content: `Call Alert from ${ownerName}: ${message}`,
      createdAt: now,
    };
    room.messages = mergeMessagesById(room.messages, [sysEntry]);
    room.updatedAt = now;

    return {
      broadcast,
      roomId: room.id,
      messages: sanitizeMessagesForActor(room.messages, ownerName, true, room),
      rooms: summarizeRoomsForActor(store.state.agentRooms, ownerActor),
    };
  });

  const pushed = await dispatchWebPush(
    (s) => normName(s.userName) !== normName(ownerName),
    {
      title: `Call Alert · ${ownerName}`,
      body: hadith ? `${message} — ${hadith.urdu}` : message,
      url: prayerId ? `/?namaz=${encodeURIComponent(prayerId)}` : '/',
      tag: outcome.broadcast.id,
      requireInteraction: true,
    },
  );

  res.json({ ok: true, ...outcome, pushed });
});

app.post('/api/agent-room/join', async (req, res) => {
  const actor = resolveRoomActor(req);
  if (!actor) {
    res.status(401).json({ error: 'Sign-in or valid invite required' });
    return;
  }
  const requestedRoomId = typeof req.body?.roomId === 'string' ? req.body.roomId : DEFAULT_ROOM_ID;

  const { roomId, announced, visibleMessages, rooms, participants } = await store.mutateAndSave(() => {
    const target = store.state.agentRooms.find((r) => r.id === requestedRoomId);
    const room = target && canAccessRoom(target, actor) ? target : getOrEnsureRoom(DEFAULT_ROOM_ID);

    upsertParticipant(store.state.roomMembers, actor.name, actor.role);
    const { isFirstTime } = upsertParticipant(room.participants, actor.name, actor.role);

    let joinEntry: AgentRoomMessage | null = null;
    if (isFirstTime && normName(actor.name) !== 'guest') {
      const now = new Date().toISOString();
      joinEntry = {
        id: `sys_${crypto.randomBytes(5).toString('hex')}`,
        roomId: room.id,
        senderType: 'system',
        senderName: 'System',
        content: `${actor.name} joined the room`,
        createdAt: now,
      };
      room.messages = mergeMessagesById(room.messages, [joinEntry]);
      room.updatedAt = now;
    }

    markMessagesSeenBy(room, actor);

    return {
      roomId: room.id,
      announced: Boolean(joinEntry),
      visibleMessages: sanitizeMessagesForActor(room.messages, actor.name, actor.isOwner, room),
      rooms: summarizeRoomsForActor(store.state.agentRooms, actor),
      participants: [...store.state.roomMembers],
    };
  });

  res.json({
    joined: true,
    announced,
    roomId,
    messages: visibleMessages,
    agentRoom: visibleMessages,
    rooms,
    participants,
  });
});

app.patch('/api/agent-room/rooms/:id/history', requireOwner, async (req, res) => {
  const shareHistory = Boolean(req.body?.shareHistory);
  const ownerName = (res.locals.userName as string) || 'Abdul Wasay';
  const ownerActor: RoomActor = { name: ownerName, role: 'owner', isOwner: true };

  const outcome = await store.mutateAndSave(() => {
    const room = store.state.agentRooms.find((r) => r.id === req.params.id);
    if (!room) return null;
    room.shareHistory = shareHistory;
    return {
      roomId: room.id,
      shareHistory: room.shareHistory,
      rooms: summarizeRoomsForActor(store.state.agentRooms, ownerActor),
    };
  });

  if (!outcome) {
    res.status(404).json({ error: 'Room not found' });
    return;
  }
  res.json(outcome);
});

app.post('/api/agent-room/rooms', async (req, res) => {
  const actor = resolveRoomActor(req);
  if (!actor) {
    res.status(401).json({ error: 'Sign-in or valid invite required' });
    return;
  }
  const type = req.body?.type === 'dm' ? 'dm' : 'group';
  const now = new Date().toISOString();

  if (type === 'dm') {
    const targetUser = String(req.body?.targetUser ?? '').trim().slice(0, 40);
    if (!targetUser || normName(targetUser) === normName(actor.name)) {
      res.status(400).json({ error: 'Choose another person to start a direct chat' });
      return;
    }

    const outcome = await store.mutateAndSave(() => {
      upsertParticipant(store.state.roomMembers, actor.name, actor.role);
      const existing = store.state.agentRooms.find(
        (r) =>
          r.type === 'dm' &&
          r.dmParticipants &&
          r.dmParticipants.some((p) => normName(p) === normName(actor.name)) &&
          r.dmParticipants.some((p) => normName(p) === normName(targetUser)),
      );
      if (existing) {
        return {
          status: 200,
          roomId: existing.id,
          messages: sanitizeMessagesForActor(existing.messages, actor.name, actor.isOwner, existing),
          rooms: summarizeRoomsForActor(store.state.agentRooms, actor),
          participants: [...store.state.roomMembers],
        };
      }

      const dmRoom: AgentRoom = {
        id: `dm_${crypto.randomBytes(5).toString('hex')}`,
        name: `${actor.name} & ${targetUser}`,
        type: 'dm',
        createdBy: actor.name,
        createdAt: now,
        updatedAt: now,
        dmParticipants: [actor.name, targetUser],
        participants: [{ name: actor.name, role: actor.role, lastSeenAt: now, joinedAt: now }],
        messages: [],
      };
      store.state.agentRooms.push(dmRoom);
      store.state.agentRooms = trimRoomsPreservingDefault(store.state.agentRooms);
      return {
        status: 201,
        roomId: dmRoom.id,
        messages: [] as AgentRoomMessage[],
        rooms: summarizeRoomsForActor(store.state.agentRooms, actor),
        participants: [...store.state.roomMembers],
      };
    });

    res.status(outcome.status).json({
      roomId: outcome.roomId,
      messages: outcome.messages,
      rooms: outcome.rooms,
      participants: outcome.participants,
    });
    return;
  }

  const rawName = String(req.body?.name ?? '').trim().slice(0, 48);
  if (!rawName) {
    res.status(400).json({ error: 'Room name is required' });
    return;
  }

  const rawAllowed = Array.isArray(req.body?.allowedUsers)
    ? req.body.allowedUsers
        .map((u: unknown) => String(u ?? '').trim().slice(0, 40))
        .filter((u: string) => u.length > 0)
    : [];
  const allowedUsers =
    rawAllowed.length > 0
      ? Array.from(new Set([...rawAllowed, actor.name]))
      : undefined;

  const newRoom: AgentRoom = {
    id: `room_${crypto.randomBytes(5).toString('hex')}`,
    name: rawName,
    type: 'group',
    createdBy: actor.name,
    createdAt: now,
    updatedAt: now,
    allowedUsers,
    participants: [{ name: actor.name, role: actor.role, lastSeenAt: now, joinedAt: now }],
    messages: [
      {
        id: `sys_${crypto.randomBytes(5).toString('hex')}`,
        senderType: 'system',
        senderName: 'System',
        content: `${actor.name} created #${rawName}`,
        createdAt: now,
      },
    ],
  };

  const created = await store.mutateAndSave(() => {
    upsertParticipant(store.state.roomMembers, actor.name, actor.role);
    store.state.agentRooms.push(newRoom);
    store.state.agentRooms = trimRoomsPreservingDefault(store.state.agentRooms);
    return {
      roomId: newRoom.id,
      messages: sanitizeMessagesForActor(newRoom.messages, actor.name, actor.isOwner, newRoom),
      rooms: summarizeRoomsForActor(store.state.agentRooms, actor),
      participants: [...store.state.roomMembers],
    };
  });

  res.status(201).json(created);
});

app.delete('/api/agent-room/rooms/:id', async (req, res) => {
  const actor = resolveRoomActor(req);
  if (!actor) {
    res.status(401).json({ error: 'Sign-in or valid invite required' });
    return;
  }
  const roomId = req.params.id;
  if (roomId === DEFAULT_ROOM_ID) {
    res.status(400).json({ error: 'The General room cannot be deleted' });
    return;
  }
  const target = store.state.agentRooms.find((r) => r.id === roomId);
  if (!target) {
    res.status(404).json({ error: 'Room not found' });
    return;
  }
  const canDelete =
    actor.isOwner ||
    normName(target.createdBy) === normName(actor.name) ||
    (target.type === 'dm' && Boolean(target.dmParticipants?.some((p) => normName(p) === normName(actor.name))));
  if (!canDelete) {
    res.status(403).json({ error: 'You cannot delete this room' });
    return;
  }
  const remainingRooms = await store.mutateAndSave(() => {
    store.state.agentRooms = store.state.agentRooms.filter((r) => r.id !== roomId);
    return summarizeRoomsForActor(store.state.agentRooms, actor);
  });
  res.json({ ok: true, rooms: remainingRooms });
});

app.post('/api/agent-room/message', async (req, res) => {
  const actor = resolveRoomActor(req);
  if (!actor) {
    res.status(401).json({ error: 'Sign-in or valid invite required' });
    return;
  }

  const message = String(req.body?.message ?? '').trim();
  const useRag = req.body?.useRag !== false;
  const requestedRoomId = typeof req.body?.roomId === 'string' ? req.body.roomId : DEFAULT_ROOM_ID;
  const targetRoom = store.state.agentRooms.find((r) => r.id === requestedRoomId);
  const room = targetRoom && canAccessRoom(targetRoom, actor) ? targetRoom : getOrEnsureRoom(DEFAULT_ROOM_ID);

  if (!message) {
    res.status(400).json({ error: 'Message cannot be empty' });
    return;
  }

  // Per-message visibility controls (for group rooms)
  const rawVisibleTo = Array.isArray(req.body?.visibleTo)
    ? req.body.visibleTo.map((u: unknown) => String(u ?? '').trim()).filter(Boolean)
    : [];
  const rawHiddenFrom = Array.isArray(req.body?.hiddenFrom)
    ? req.body.hiddenFrom.map((u: unknown) => String(u ?? '').trim()).filter(Boolean)
    : [];

  const visibleTo =
    room.type === 'group' && rawVisibleTo.length > 0
      ? Array.from(new Set([...rawVisibleTo, actor.name]))
      : undefined;
  const hiddenFrom =
    room.type === 'group' && !visibleTo && rawHiddenFrom.length > 0
      ? rawHiddenFrom.filter((u: string) => normName(u) !== normName(actor.name))
      : undefined;

  // Enforce single-agent selection (never trigger 3 agents at once)
  const rawTargetAgent = typeof req.body?.targetAgent === 'string' ? req.body.targetAgent.toLowerCase().trim() : '';
  let selectedAgent: (typeof ROOM_AGENTS)[number] | null = null;
  if (rawTargetAgent === 'none') {
    selectedAgent = null;
  } else if (rawTargetAgent) {
    selectedAgent = ROOM_AGENTS.find((a) => a.id === rawTargetAgent) ?? null;
  } else {
    const lower = message.toLowerCase();
    selectedAgent = ROOM_AGENTS.find((a) => lower.includes(`@${a.id}`)) ?? null;
  }

  const now = new Date().toISOString();
  const userEntry: AgentRoomMessage = {
    id: `arm_${crypto.randomBytes(5).toString('hex')}`,
    roomId: room.id,
    senderType: 'user',
    senderName: actor.name,
    content: message,
    visibleTo,
    hiddenFrom: hiddenFrom && hiddenFrom.length > 0 ? hiddenFrom : undefined,
    createdAt: now,
  };

  // Persist user message immediately via serialized read-modify-write so concurrent sends never overwrite each other
  const isRestricted = Boolean(visibleTo || (hiddenFrom && hiddenFrom.length > 0));
  const isContextMessageSafeForAudience = (m: AgentRoomMessage): boolean => {
    const mHasVisible = Boolean(m.visibleTo && m.visibleTo.length > 0);
    const mHasHidden = Boolean(m.hiddenFrom && m.hiddenFrom.length > 0);
    if (!mHasVisible && !mHasHidden) return true;
    // Public reply must never include any restricted message
    if (!isRestricted) return false;
    // visibleTo reply: every recipient in the new audience must be allowed to see `m`
    if (visibleTo && visibleTo.length > 0) {
      return visibleTo.every((recipient) => canSeeMessage(m, recipient));
    }
    // hiddenFrom reply: cannot include visibleTo-restricted messages, and any user hidden from `m` must also be hidden from this reply
    if (hiddenFrom && hiddenFrom.length > 0) {
      if (mHasVisible) return false;
      const hiddenSet = new Set(hiddenFrom.map(normName));
      return (m.hiddenFrom ?? []).every((u) => hiddenSet.has(normName(u)));
    }
    return false;
  };

  const { savedRoomId, contextHistory } = await store.mutateAndSave(() => {
    const t = store.state.agentRooms.find((r) => r.id === requestedRoomId);
    const active = t && canAccessRoom(t, actor) ? t : getOrEnsureRoom(DEFAULT_ROOM_ID);
    upsertParticipant(store.state.roomMembers, actor.name, actor.role);
    upsertParticipant(active.participants, actor.name, actor.role);
    const savedAt = new Date().toISOString();
    userEntry.roomId = active.id;
    // Stamp createdAt after upsertParticipant so a member's own first message is never filtered out by joinedAt
    userEntry.createdAt = savedAt;

    // Enforce History: New only (shareHistory: false) in LLM context as well as UI
    let minCreatedAt: string | null = null;
    if (active.shareHistory === false && !actor.isOwner) {
      const part = active.participants.find((p) => normName(p.name) === normName(actor.name));
      minCreatedAt = part?.joinedAt || savedAt;
    }

    // Build context from prior messages only (exclude current userEntry so it is never duplicated,
    // enforce joinedAt cutoff when shareHistory is false, and never leak private messages across audiences)
    const history: ChatMessage[] = active.messages
      .filter((m) => {
        if (m.senderType === 'system' || m.id === userEntry.id || m.deleted) return false;
        if (!canSeeMessage(m, actor.name)) return false;
        if (minCreatedAt && m.createdAt < minCreatedAt) return false;
        if (!isContextMessageSafeForAudience(m)) return false;
        return true;
      })
      .slice(-24)
      .map((m) => ({
        id: m.id,
        role: m.senderType === 'user' ? 'user' : 'assistant',
        content:
          m.senderType === 'user'
            ? `${m.senderName}: ${m.content}`
            : `(@${m.senderName}): ${m.content}`,
        createdAt: m.createdAt,
      }));

    active.messages = mergeMessagesById(active.messages, [userEntry]);
    active.updatedAt = savedAt;
    return { savedRoomId: active.id, contextHistory: history };
  });

  const newReplies: AgentRoomMessage[] = [];

  if (selectedAgent) {
    const hits = useRag ? retrieveChunks(message, store.state.chunks, 3) : [];
    const sharedMemoryPrompt =
      `${selectedAgent.prompt}\n\n` +
      `Shared room awareness: You are in a multi-person group chat alongside human teammates and fellow AI agents (@Planner, @Coder, @Reviewer). ` +
      `You can see the full recent room conversation above — human messages are prefixed with "Name:" and fellow AI agent replies with "(@Agent):". ` +
      `Always keep track of who said what (never confuse two teammates), build directly on what @Planner, @Coder, @Reviewer, and teammates already discussed, and reply naturally without putting your own name/prefix at the start.`;

    const result = await generateWithFailover(
      store.state.providers,
      null,
      sharedMemoryPrompt,
      `${actor.name}: ${message}`,
      hits,
      contextHistory,
      [],
      (ev) => notifyOwnerOnKeyError(`Agent Room (@${selectedAgent.name})`, ev),
    );

    const agentEntry: AgentRoomMessage = {
      id: `arm_${crypto.randomBytes(5).toString('hex')}`,
      roomId: savedRoomId,
      senderType: 'agent',
      senderName: selectedAgent.name,
      agentId: selectedAgent.id,
      content: stripAgentPrefix(result.answer) || result.answer,
      providerUsed: result.providerUsed,
      latencyMs: result.latencyMs,
      visibleTo,
      hiddenFrom: hiddenFrom && hiddenFrom.length > 0 ? hiddenFrom : undefined,
      createdAt: new Date().toISOString(),
    };
    newReplies.push(agentEntry);

    // Re-sync & merge inside serialized write queue so messages sent by others during AI generation are never lost
    await store.mutateAndSave(() => {
      const freshRoom = getOrEnsureRoom(savedRoomId);
      freshRoom.messages = mergeMessagesById(freshRoom.messages, [userEntry, agentEntry]);
      freshRoom.updatedAt = agentEntry.createdAt;
    });
  }

  const latestRoom = getOrEnsureRoom(savedRoomId);
  const visibleMessages = sanitizeMessagesForActor(latestRoom.messages, actor.name, actor.isOwner, latestRoom);

  // Send background Web Push to subscribed room members (even if their browser tab is closed)
  void dispatchWebPush(
    (sub) => {
      if (normName(sub.userName) === normName(actor.name)) return false;
      const subActor: RoomActor = {
        name: sub.userName,
        role: sub.role,
        isOwner: sub.role === 'owner',
      };
      if (!canAccessRoom(latestRoom, subActor)) return false;
      return canSeeMessage(userEntry, sub.userName);
    },
    {
      title: `${actor.name} · ${latestRoom.type === 'dm' ? 'Direct Message' : `#${latestRoom.name}`}`,
      body: message.length > 100 ? `${message.slice(0, 97).trim()}...` : message,
      url: '/',
      tag: `room-${latestRoom.id}`,
    },
  );

  res.json({
    userMessage: userEntry,
    replies: sanitizeMessagesForActor(newReplies, actor.name, actor.isOwner),
    roomId: latestRoom.id,
    messages: visibleMessages,
    agentRoom: visibleMessages,
    rooms: summarizeRoomsForActor(store.state.agentRooms, actor),
    participants: store.state.roomMembers,
  });
});

app.delete('/api/agent-room/messages/:msgId', async (req, res) => {
  const actor = resolveRoomActor(req);
  if (!actor) {
    res.status(401).json({ error: 'Sign-in or valid invite required' });
    return;
  }
  const msgId = req.params.msgId;
  const requestedRoomId = typeof req.query.roomId === 'string' ? req.query.roomId : DEFAULT_ROOM_ID;

  const outcome = await store.mutateAndSave(() => {
    const target = store.state.agentRooms.find((r) => r.id === requestedRoomId);
    const room = target && canAccessRoom(target, actor) ? target : getOrEnsureRoom(DEFAULT_ROOM_ID);
    const msg = room.messages.find((m) => m.id === msgId);
    if (!msg) return { status: 404 as const, error: 'Message not found' };
    const canDelete =
      actor.isOwner ||
      (msg.senderType === 'user' && normName(msg.senderName) === normName(actor.name));
    if (!canDelete) return { status: 403 as const, error: 'You can only delete your own messages' };

    // Soft-delete WhatsApp-style: non-owners see "This message was deleted", Owner retains original content
    msg.deleted = true;
    msg.deletedBy = actor.name;
    msg.deletedAt = new Date().toISOString();
    room.updatedAt = msg.deletedAt;
    return {
      status: 200 as const,
      roomId: room.id,
      messages: sanitizeMessagesForActor(room.messages, actor.name, actor.isOwner, room),
      rooms: summarizeRoomsForActor(store.state.agentRooms, actor),
    };
  });

  if (outcome.status !== 200) {
    res.status(outcome.status).json({ error: outcome.error });
    return;
  }
  res.json({ ok: true, roomId: outcome.roomId, messages: outcome.messages, rooms: outcome.rooms });
});

app.delete('/api/agent-room', async (req, res) => {
  const roomId = typeof req.query.roomId === 'string' ? req.query.roomId : DEFAULT_ROOM_ID;
  const clearedId = await store.mutateAndSave(() => {
    const room = getOrEnsureRoom(roomId);
    room.messages = [];
    room.updatedAt = new Date().toISOString();
    return room.id;
  });
  res.json({ ok: true, roomId: clearedId });
});

// --- Workspace & Per-User GitHub & Git Repository Integration ---
function getGithubUserKey(res: Response): string {
  const role = (res.locals.role as AuthRole) || 'member';
  const name = (res.locals.userName as string) || (role === 'owner' ? 'Abdul Wasay' : 'Member');
  return `${role}:${normName(name)}`;
}

function resolveGithubAccount(res: Response): {
  account: NonNullable<typeof store.state.githubAccounts>[string] | null;
  shared: boolean;
} {
  const accounts = store.state.githubAccounts;
  if (!accounts) return { account: null, shared: false };

  const ownKey = getGithubUserKey(res);
  const own = accounts[ownKey];
  if (own?.token) {
    return { account: own, shared: false };
  }

  // Share the workspace owner's connected GitHub account with all joined members
  const ownerEntry = Object.entries(accounts).find(
    ([k, v]) => k.startsWith('owner:') && Boolean(v?.token),
  );
  if (ownerEntry?.[1]) {
    return { account: ownerEntry[1], shared: true };
  }

  return { account: null, shared: false };
}

function getPublicGithubForResponse(res: Response) {
  const { account, shared } = resolveGithubAccount(res);
  return toPublicGithubAccount(account, { shared });
}

function getUserGithubToken(res: Response): string | null {
  const { account } = resolveGithubAccount(res);
  if (!account?.token) return null;
  const plain = decryptSecret(account.token).trim();
  return plain || null;
}

app.get('/api/github/status', (_req, res) => {
  res.json({ account: getPublicGithubForResponse(res) });
});

app.post('/api/github/connect', async (req, res) => {
  const token = String(req.body?.token ?? '').trim();
  if (!token) {
    res.status(400).json({ error: 'Paste a GitHub Personal Access Token first' });
    return;
  }
  try {
    const verified = await verifyGithubToken(token);
    const key = getGithubUserKey(res);
    const role = (res.locals.role as AuthRole) || 'member';
    const userName = (res.locals.userName as string) || (role === 'owner' ? 'Abdul Wasay' : 'Member');
    const encryptedAccount = {
      ...verified,
      token: encryptSecret(verified.token),
      connectedBy: userName,
    };
    await store.mutateAndSave(() => {
      if (!store.state.githubAccounts) store.state.githubAccounts = {};
      store.state.githubAccounts[key] = encryptedAccount;
    });
    res.json({ account: toPublicGithubAccount(encryptedAccount, { shared: false }) });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? `GitHub auth failed: ${err.message}` : 'Invalid GitHub token',
    });
  }
});

app.delete('/api/github/disconnect', async (_req, res) => {
  const key = getGithubUserKey(res);
  await store.mutateAndSave(() => {
    if (store.state.githubAccounts) delete store.state.githubAccounts[key];
  });
  res.json({ account: getPublicGithubForResponse(res) });
});

app.get('/api/github/repos', async (_req, res) => {
  const token = getUserGithubToken(res);
  if (!token) {
    res.status(401).json({ error: 'Connect your GitHub account first' });
    return;
  }
  try {
    const repos = await listGithubRepos(token);
    res.json({ repos });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to load repos' });
  }
});

app.post('/api/github/repos', async (req, res) => {
  const token = getUserGithubToken(res);
  if (!token) {
    res.status(401).json({ error: 'Connect your GitHub account first' });
    return;
  }
  const name = String(req.body?.name ?? '').trim();
  const description = String(req.body?.description ?? '').trim();
  const isPrivate = Boolean(req.body?.isPrivate);
  if (!name) {
    res.status(400).json({ error: 'Repository name is required' });
    return;
  }
  try {
    const repo = await createGithubRepo(token, { name, description, isPrivate });
    res.status(201).json({ repo });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create repo' });
  }
});

app.get('/api/github/repo/:owner/:repo/overview', async (req, res) => {
  const token = getUserGithubToken(res);
  if (!token) {
    res.status(401).json({ error: 'Connect your GitHub account first' });
    return;
  }
  const { owner, repo } = req.params;
  const branch = typeof req.query.branch === 'string' && req.query.branch ? req.query.branch : 'main';
  try {
    const [branches, commits, contents, issues] = await Promise.all([
      getRepoBranches(token, owner, repo),
      getRepoCommits(token, owner, repo, branch).catch(() => []),
      getRepoContents(token, owner, repo, '', branch).catch(() => ({ kind: 'dir' as const, entries: [] })),
      getRepoIssuesAndPrs(token, owner, repo).catch(() => []),
    ]);
    res.json({
      branches,
      commits,
      latestPush: commits[0] ?? null,
      entries: contents.kind === 'dir' ? contents.entries : [],
      issues,
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to load repo overview' });
  }
});

app.get('/api/github/repo/:owner/:repo/download', async (req, res) => {
  const token = getUserGithubToken(res);
  if (!token) {
    res.status(401).json({ error: 'Connect your GitHub account first' });
    return;
  }
  const { owner, repo } = req.params;
  const branch = typeof req.query.branch === 'string' && req.query.branch ? req.query.branch : 'main';
  const safeRepo = repo.replace(/[^a-zA-Z0-9._-]/g, '_') || 'repo';
  const safeBranch = branch.replace(/[^a-zA-Z0-9._-]/g, '_') || 'main';
  const filename = `${safeRepo}-${safeBranch}.zip`;

  try {
    // Vercel-optimized mode: return GitHub's temporary signed codeload URL when available to bypass the 4.5 MB serverless limit
    if (req.query.mode === 'url') {
      const resolved = await resolveRepoArchiveDownload(token, owner, repo, branch);
      if (resolved.kind === 'redirect') {
        res.setHeader('Cache-Control', 'no-store');
        res.json({ mode: 'redirect', url: resolved.url, filename });
        return;
      }
      res.setHeader('Content-Type', resolved.contentType);
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('Cache-Control', 'no-store');
      res.send(resolved.buffer);
      return;
    }

    const { buffer, contentType } = await downloadRepoArchive(token, owner, repo, branch);
    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(buffer);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to download repository' });
  }
});

app.post('/api/github/repo/:owner/:repo/push', async (req, res) => {
  const token = getUserGithubToken(res);
  if (!token) {
    res.status(401).json({ error: 'Connect your GitHub account first' });
    return;
  }
  const { owner, repo } = req.params;
  const branch = String(req.body?.branch ?? 'main').trim() || 'main';
  const message = String(req.body?.message ?? '').trim();
  const rawFiles = Array.isArray(req.body?.files) ? req.body.files : [];
  if (!message) {
    res.status(400).json({ error: 'Commit message is required' });
    return;
  }
  const files: Array<{ path: string; content: string; encoding?: 'utf8' | 'base64' }> = rawFiles
    .slice(0, 50)
    .filter(
      (f: unknown): f is { path: string; content: string; encoding?: 'utf8' | 'base64' } =>
        typeof f === 'object' &&
        f !== null &&
        typeof (f as { path?: unknown }).path === 'string' &&
        (f as { path: string }).path.trim().length > 0 &&
        typeof (f as { content?: unknown }).content === 'string',
    )
    .map((f: { path: string; content: string; encoding?: 'utf8' | 'base64' }) => ({
      path: f.path.trim(),
      content: f.content,
      encoding: f.encoding === 'base64' ? 'base64' : 'utf8',
    }));

  if (files.length === 0) {
    res.status(400).json({ error: 'Provide at least one file to push' });
    return;
  }

  try {
    const push = await pushRepoFiles(token, { owner, repo, branch, message, files });
    res.status(201).json({ push });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Push failed' });
  }
});

app.get('/api/github/repo/:owner/:repo/contents', async (req, res) => {
  const token = getUserGithubToken(res);
  if (!token) {
    res.status(401).json({ error: 'Connect your GitHub account first' });
    return;
  }
  const { owner, repo } = req.params;
  const filePath = typeof req.query.path === 'string' ? req.query.path : '';
  const branch = typeof req.query.branch === 'string' && req.query.branch ? req.query.branch : 'main';
  try {
    const result = await getRepoContents(token, owner, repo, filePath, branch);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to read path' });
  }
});

app.put('/api/github/repo/:owner/:repo/file', async (req, res) => {
  const token = getUserGithubToken(res);
  if (!token) {
    res.status(401).json({ error: 'Connect your GitHub account first' });
    return;
  }
  const { owner, repo } = req.params;
  const filePath = String(req.body?.path ?? '').trim();
  const branch = String(req.body?.branch ?? 'main').trim() || 'main';
  const message = String(req.body?.message ?? '').trim();
  const content = String(req.body?.content ?? '');
  const sha = typeof req.body?.sha === 'string' && req.body.sha ? req.body.sha : undefined;
  if (!filePath || !message) {
    res.status(400).json({ error: 'File path and commit message are required' });
    return;
  }
  try {
    const commit = await commitRepoFile(token, {
      owner,
      repo,
      path: filePath,
      branch,
      message,
      content,
      sha,
    });
    res.json({ commit });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Commit failed' });
  }
});

app.post('/api/github/repo/:owner/:repo/branches', async (req, res) => {
  const token = getUserGithubToken(res);
  if (!token) {
    res.status(401).json({ error: 'Connect your GitHub account first' });
    return;
  }
  const { owner, repo } = req.params;
  const name = String(req.body?.name ?? '').trim();
  const fromSha = String(req.body?.fromSha ?? '').trim();
  if (!name || !fromSha) {
    res.status(400).json({ error: 'Branch name and base commit SHA are required' });
    return;
  }
  try {
    const branch = await createRepoBranch(token, owner, repo, name, fromSha);
    res.status(201).json({ branch });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Branch creation failed' });
  }
});

app.post('/api/github/repo/:owner/:repo/issues', async (req, res) => {
  const token = getUserGithubToken(res);
  if (!token) {
    res.status(401).json({ error: 'Connect your GitHub account first' });
    return;
  }
  const { owner, repo } = req.params;
  const title = String(req.body?.title ?? '').trim();
  const body = String(req.body?.body ?? '').trim();
  if (!title) {
    res.status(400).json({ error: 'Issue title is required' });
    return;
  }
  try {
    const issue = await createRepoIssue(token, owner, repo, title, body);
    res.status(201).json({ issue });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Issue creation failed' });
  }
});

app.post('/api/github/repo/:owner/:repo/pulls', async (req, res) => {
  const token = getUserGithubToken(res);
  if (!token) {
    res.status(401).json({ error: 'Connect your GitHub account first' });
    return;
  }
  const { owner, repo } = req.params;
  const title = String(req.body?.title ?? '').trim();
  const body = String(req.body?.body ?? '').trim();
  const head = String(req.body?.head ?? '').trim();
  const base = String(req.body?.base ?? '').trim();
  if (!title || !head || !base) {
    res.status(400).json({ error: 'Title, head branch, and base branch are required' });
    return;
  }
  try {
    const pr = await createRepoPullRequest(token, { owner, repo, title, body, head, base });
    res.status(201).json({ pr });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Pull request failed' });
  }
});

app.post('/api/github/repo/:owner/:repo/ai-review', async (req, res) => {
  const token = getUserGithubToken(res);
  if (!token) {
    res.status(401).json({ error: 'Connect your GitHub account first' });
    return;
  }
  const { owner, repo } = req.params;
  const filePath = String(req.body?.path ?? '').trim();
  const code = String(req.body?.content ?? '').slice(0, 18000);
  const mode = String(req.body?.mode ?? 'review').trim();
  if (!code.trim()) {
    res.status(400).json({ error: 'File content is required for AI analysis' });
    return;
  }
  const instruction =
    mode === 'explain'
      ? `Explain what this file (${owner}/${repo}/${filePath}) does in clear, practical steps:`
      : `Review this file (${owner}/${repo}/${filePath}) for bugs, security issues, and improvements with concise fixes:`;

  const result = await generateWithFailover(
    store.state.providers,
    null,
    'You are a senior software engineer reviewing GitHub repository code inside Abdul Wasay AI. Give crisp, actionable, Markdown-formatted feedback.',
    `${instruction}\n\n\`\`\`\n${code}\n\`\`\``,
    [],
    [],
    [],
    (ev) => notifyOwnerOnKeyError('GitHub AI Review', ev),
  );
  res.json({ output: result.answer, latencyMs: result.latencyMs });
});

app.post('/api/github/repo/:owner/:repo/index-rag', async (req, res) => {
  const token = getUserGithubToken(res);
  if (!token) {
    res.status(401).json({ error: 'Connect your GitHub account first' });
    return;
  }
  const { owner, repo } = req.params;
  const filePath = String(req.body?.path ?? '').trim();
  const content = String(req.body?.content ?? '').trim();
  if (!filePath || !content) {
    res.status(400).json({ error: 'File path and content are required' });
    return;
  }
  const docId = `doc_${crypto.randomBytes(6).toString('hex')}`;
  const title = `${repo}/${filePath}`;
  const chunks = buildDocumentChunks(docId, title, content);
  const doc: KnowledgeDocument = {
    id: docId,
    title,
    filename: `${owner}-${repo}-${filePath.replace(/\//g, '-')}`,
    tag: `GitHub:${repo}`,
    content,
    chunkCount: chunks.length,
    sizeBytes: Buffer.byteLength(content, 'utf8'),
    createdAt: new Date().toISOString(),
  };
  await store.mutateAndSave(() => {
    store.state.documents.unshift(doc);
    store.state.chunks.push(...chunks);
  });
  res.status(201).json({ document: doc });
});

// JSON error middleware
app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
  if (err instanceof SyntaxError) {
    res.status(400).json({ error: 'Invalid JSON request body' });
    return;
  }
  if (err) {
    res.status(500).json({ error: 'Internal server error' });
    return;
  }
  next();
});

if (!process.env.VERCEL && fs.existsSync(DIST_DIR)) {
  app.use(
    express.static(DIST_DIR, {
      setHeaders: (res, filePath) => {
        if (filePath.endsWith('.html')) {
          res.setHeader('Cache-Control', 'no-store');
        }
      },
    }),
  );
  app.get('/{*splat}', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(path.join(DIST_DIR, 'index.html'));
  });
}

if (!process.env.VERCEL) {
  const PORT = Number(process.env.PORT || 3000);
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Abdul Wasay AI running at http://localhost:${PORT}`);
  });
}

export default app;
