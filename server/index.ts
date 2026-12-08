import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cors from 'cors';
import express, { type NextFunction, type Request, type Response } from 'express';
import {
  createAuthToken,
  createLifetimeInviteToken,
  extractBearerToken,
  getTokenInfo,
  isValidLifetimeInviteToken,
  requireAuth,
  requireOwner,
  verifyPassword,
  type AuthRole,
} from './auth.js';
import { isValidEmail, sendEmailMessage, toPublicEmailConfig } from './email.js';
import { generateWithFailover, testProviderConnection, toPublicProvider, type ProviderErrorEvent } from './llm.js';
import { buildDocumentChunks, retrieveChunks } from './rag.js';
import { Store } from './store.js';
import type { AgentRoomMessage, ChatImage, ChatMessage, ChatSession, EmailLog, KnowledgeDocument, LlmProvider, Persona, PersonalWorkflow, RoomInvite } from './types.js';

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
    store.state.emailLogs.unshift(log);
    store.state.emailLogs = store.state.emailLogs.slice(0, 50);
    store.save();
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

// --- Role-Based Authentication (Owner = full admin; Member = chatbot only, keys & email hidden) ---
app.get('/api/auth/status', (req, res) => {
  const info = getTokenInfo(extractBearerToken(req));
  res.json({ authenticated: Boolean(info), role: info?.role ?? null, userName: info?.name ?? null });
});

app.post('/api/auth/login', (req, res) => {
  const password = String(req.body?.password ?? '');
  const rawName = String(req.body?.name ?? '').trim().slice(0, 32);
  const role = verifyPassword(password);
  if (!role) {
    res.status(401).json({ error: 'Incorrect password' });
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
    p === '/auth/login' ||
    p === '/auth/status' ||
    p.startsWith('/invites/verify/') ||
    (p === '/agent-room' && req.method === 'GET') ||
    p === '/agent-room/message'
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
  res.json({
    role,
    userName,
    cloudDb: store.hasCloudDb,
    sessions: isOwner
      ? store.state.sessions.filter((s) => s.ownerRole !== 'member')
      : store.state.sessions.filter(
          (s) => s.ownerRole === 'member' && (s.memberName || 'Member') === userName,
        ),
    memberSessions: isOwner
      ? store.state.sessions.filter((s) => s.ownerRole === 'member')
      : [],
    documents: store.state.documents,
    personas: store.state.personas,
    workflows: store.state.workflows,
    providers: isOwner ? store.state.providers.map(toPublicProvider) : [],
    emailConfig: isOwner ? toPublicEmailConfig(store.state.emailConfig) : null,
    emailLogs: isOwner ? store.state.emailLogs : [],
    agentRoom: store.state.agentRoom,
    invites: isOwner ? store.state.invites.filter((i) => !i.revoked) : [],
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

  let session: ChatSession | undefined = sessionId
    ? store.state.sessions.find(
        (s) =>
          s.id === sessionId &&
          (isOwner
            ? s.ownerRole !== 'member'
            : s.ownerRole === 'member' && (s.memberName || 'Member') === userName),
      )
    : undefined;

  if (!session) {
    const firstUserMsg = clientHistory.find((m) => m.role === 'user')?.content || message;
    session = {
      id: sessionId || `chat_${crypto.randomBytes(6).toString('hex')}`,
      title: firstUserMsg.length > 46 ? `${firstUserMsg.slice(0, 46).trim()}...` : firstUserMsg,
      personaId,
      useRag,
      messages: [...clientHistory],
      updatedAt: new Date().toISOString(),
      ownerRole: role,
      memberName: isOwner ? undefined : userName,
    };
    store.state.sessions.unshift(session);
  } else {
    session.personaId = personaId;
    session.useRag = useRag;
    if (session.messages.length === 0 && clientHistory.length > 0) {
      session.messages = [...clientHistory];
    }
  }

  const persona =
    store.state.personas.find((p) => p.id === personaId) ?? store.state.personas[0];

  const userMsg: ChatMessage = {
    id: `msg_${crypto.randomBytes(6).toString('hex')}`,
    role: 'user',
    content: message,
    images: images.length > 0 ? images : undefined,
    createdAt: new Date().toISOString(),
  };

  const priorHistory = [...session.messages];
  session.messages.push(userMsg);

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

  session.messages.push(assistantMsg);
  session.updatedAt = new Date().toISOString();
  store.state.sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  await store.saveAsync();

  const clientReply = isOwner
    ? assistantMsg
    : { ...assistantMsg, providerUsed: undefined, modelUsed: undefined };
  const clientSession = isOwner
    ? session
    : {
        ...session,
        messages: session.messages.map((m) =>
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
  store.state.sessions = store.state.sessions.filter((s) => {
    if (s.id !== req.params.id) return true;
    // Members can only delete their own sessions
    return !isOwner && (s.ownerRole !== 'member' || (s.memberName || 'Member') !== userName);
  });
  await store.saveAsync();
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

  store.state.documents.unshift(doc);
  store.state.chunks.push(...chunks);
  await store.saveAsync();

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

    store.state.documents.unshift(doc);
    store.state.chunks.push(...chunks);
    await store.saveAsync();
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
  store.state.documents = store.state.documents.filter((d) => d.id !== req.params.id);
  store.state.chunks = store.state.chunks.filter((c) => c.documentId !== req.params.id);
  await store.saveAsync();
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
app.post('/api/personas', (req, res) => {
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

  store.state.personas.push(persona);
  store.save();
  res.status(201).json({ persona });
});

app.delete('/api/personas/:id', (req, res) => {
  const target = store.state.personas.find((p) => p.id === req.params.id);
  if (target?.builtIn) {
    res.status(400).json({ error: 'Built-in modes cannot be deleted' });
    return;
  }
  store.state.personas = store.state.personas.filter((p) => p.id !== req.params.id);
  store.save();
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

  store.state.workflows.unshift(wf);
  await store.saveAsync();
  res.status(201).json({ workflow: wf });
});

app.delete('/api/workflows/:id', async (req, res) => {
  store.state.workflows = store.state.workflows.filter((w) => w.id !== req.params.id);
  await store.saveAsync();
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
      const r = await fetch(wf.webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          workflow: wf.name,
          input,
          output: result.answer,
          provider: result.providerUsed,
        }),
      });
      clearTimeout(t);
      webhookStatus = r.ok ? `Webhook delivered (HTTP ${r.status})` : `Webhook HTTP ${r.status}`;
    } catch (err) {
      webhookStatus = `Webhook failed: ${err instanceof Error ? err.message : 'error'}`;
    }
  }

  wf.runCount += 1;
  await store.saveAsync();

  const isOwner = (res.locals.role as AuthRole) === 'owner';
  res.json({
    workflow: wf,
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
  const provider = store.state.providers.find((p) => p.id === req.params.id);
  if (!provider) {
    res.status(404).json({ error: 'Provider not found' });
    return;
  }

  if (typeof req.body?.model === 'string' && req.body.model.trim()) {
    provider.model = req.body.model.trim();
  }
  if (typeof req.body?.baseUrl === 'string' && req.body.baseUrl.trim()) {
    if (!isSafeHttpUrl(req.body.baseUrl.trim())) {
      res.status(400).json({ error: 'Invalid provider endpoint URL' });
      return;
    }
    provider.baseUrl = req.body.baseUrl.trim();
  }
  if (typeof req.body?.apiKey === 'string') {
    provider.apiKey = req.body.apiKey.trim();
  }
  if (typeof req.body?.enabled === 'boolean') {
    provider.enabled = req.body.enabled;
  }

  await store.saveAsync();
  res.json({ provider: toPublicProvider(provider) });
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

  const provider: LlmProvider = {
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

  store.state.providers.push(provider);
  await store.saveAsync();
  res.status(201).json({ provider: toPublicProvider(provider) });
});

app.delete('/api/providers/:id', async (req, res) => {
  store.state.providers = store.state.providers.filter((p) => p.id !== req.params.id);
  await store.saveAsync();
  res.json({ ok: true });
});

app.post('/api/providers/:id/test', async (req, res) => {
  const provider = store.state.providers.find((p) => p.id === req.params.id);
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
  await store.saveAsync();
  res.json({ ...result, provider: toPublicProvider(provider) });
});

// --- Email (Resend API + Gmail/Custom SMTP) ---
app.get('/api/email/config', (_req, res) => {
  res.json({
    emailConfig: toPublicEmailConfig(store.state.emailConfig),
    emailLogs: store.state.emailLogs,
  });
});

app.patch('/api/email/config', async (req, res) => {
  const cfg = store.state.emailConfig;
  if (req.body?.provider === 'resend' || req.body?.provider === 'smtp') {
    cfg.provider = req.body.provider;
  }
  if (typeof req.body?.fromEmail === 'string') cfg.fromEmail = req.body.fromEmail.trim();
  if (typeof req.body?.resendApiKey === 'string') cfg.resendApiKey = req.body.resendApiKey.trim();
  if (typeof req.body?.smtpHost === 'string') cfg.smtpHost = req.body.smtpHost.trim();
  if (req.body?.smtpPort !== undefined) {
    const port = Number(req.body.smtpPort);
    if (Number.isFinite(port) && port > 0 && port <= 65535) cfg.smtpPort = port;
  }
  if (typeof req.body?.smtpUser === 'string') cfg.smtpUser = req.body.smtpUser.trim();
  if (typeof req.body?.smtpPass === 'string') cfg.smtpPass = req.body.smtpPass.trim();
  if (typeof req.body?.ownerAlertEmail === 'string') {
    cfg.ownerAlertEmail = req.body.ownerAlertEmail.trim();
  }
  if (typeof req.body?.alertOnKeyError === 'boolean') {
    cfg.alertOnKeyError = req.body.alertOnKeyError;
  }

  await store.saveAsync();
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

  store.state.emailLogs.unshift(log);
  store.state.emailLogs = store.state.emailLogs.slice(0, 50);
  await store.saveAsync();

  if (!sent.ok) {
    res.status(400).json({ error: sent.error || 'Email send failed', log });
    return;
  }
  res.json({ ok: true, id: sent.id, log });
});

// --- Multi-Agent Group Chat (Agent Room — CircleChat-style, Vercel-compatible) ---
const ROOM_AGENTS = [
  {
    id: 'planner',
    name: 'Planner',
    prompt:
      'You are @Planner in Abdul Wasay’s AI Agent Room. Break the user’s goal into crisp, practical steps and architecture decisions in 4-6 short bullets.',
  },
  {
    id: 'coder',
    name: 'Coder',
    prompt:
      'You are @Coder in Abdul Wasay’s AI Agent Room. Build directly on @Planner’s plan and write clean, minimal, copy-paste-ready code.',
  },
  {
    id: 'reviewer',
    name: 'Reviewer',
    prompt:
      'You are @Reviewer in Abdul Wasay’s AI Agent Room. Check the plan and code above for bugs, edge cases, or security risks and give 2-4 crisp fixes.',
  },
] as const;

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

  store.state.invites.unshift(invite);
  store.state.invites = store.state.invites.slice(0, 200);
  await store.saveAsync();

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
  const target = store.state.invites.find((i) => i.id === req.params.id);
  if (target) target.revoked = true;
  await store.saveAsync();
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
  res.json({
    ok: true,
    invite: { id: invite?.id ?? token.split('.')[0], email: invite?.email ?? '' },
    agentRoom: store.state.agentRoom,
  });
});

app.get('/api/agent-room', (req, res) => {
  const info = getTokenInfo(extractBearerToken(req));
  const guestToken = typeof req.query.invite === 'string' ? req.query.invite : '';
  const matchedInv = guestToken ? store.state.invites.find((i) => i.token === guestToken) : undefined;
  const validGuest = Boolean(
    guestToken && !matchedInv?.revoked && (matchedInv || isValidLifetimeInviteToken(guestToken)),
  );
  if (!info && !validGuest) {
    res.status(401).json({ error: 'Sign-in or valid invite required' });
    return;
  }
  res.json({ agentRoom: store.state.agentRoom });
});

app.post('/api/agent-room/message', async (req, res) => {
  const message = String(req.body?.message ?? '').trim();
  const useRag = req.body?.useRag !== false;
  const inviteToken = req.body?.inviteToken ? String(req.body.inviteToken) : null;
  const info = getTokenInfo(extractBearerToken(req));
  const senderName =
    String(req.body?.senderName ?? info?.name ?? 'Member')
      .trim()
      .slice(0, 40) || 'Member';

  if (!info) {
    if (!inviteToken) {
      res.status(401).json({ error: 'Sign-in or valid invite required' });
      return;
    }
    const inv = store.state.invites.find((i) => i.token === inviteToken);
    if (inv?.revoked || (!inv && !isValidLifetimeInviteToken(inviteToken))) {
      res.status(403).json({ error: 'Invite link is no longer valid' });
      return;
    }
    if (inv && !inv.acceptedBy) {
      inv.acceptedBy = senderName;
      inv.acceptedAt = new Date().toISOString();
    }
  }

  if (!message) {
    res.status(400).json({ error: 'Message cannot be empty' });
    return;
  }

  const userEntry: AgentRoomMessage = {
    id: `arm_${crypto.randomBytes(5).toString('hex')}`,
    senderType: 'user',
    senderName,
    content: message,
    createdAt: new Date().toISOString(),
  };
  store.state.agentRoom.push(userEntry);

  const lower = message.toLowerCase();
  const mentioned = ROOM_AGENTS.filter((a) => lower.includes(`@${a.id}`));
  const activeAgents = mentioned.length > 0 ? mentioned : [...ROOM_AGENTS];

  const hits = useRag ? retrieveChunks(message, store.state.chunks, 3) : [];
  const newReplies: AgentRoomMessage[] = [];

  for (const agent of activeAgents) {
    const contextHistory: ChatMessage[] = store.state.agentRoom.slice(-8).map((m) => ({
      id: m.id,
      role: m.senderType === 'user' ? 'user' : 'assistant',
      content: m.senderType === 'user' ? m.content : `[${m.senderName}]: ${m.content}`,
      createdAt: m.createdAt,
    }));

    const result = await generateWithFailover(
      store.state.providers,
      null,
      agent.prompt,
      message,
      hits,
      contextHistory,
      [],
      (ev) => notifyOwnerOnKeyError(`Agent Room (@${agent.name})`, ev),
    );

    const agentEntry: AgentRoomMessage = {
      id: `arm_${crypto.randomBytes(5).toString('hex')}`,
      senderType: 'agent',
      senderName: agent.name,
      agentId: agent.id,
      content: result.answer,
      providerUsed: result.providerUsed,
      latencyMs: result.latencyMs,
      createdAt: new Date().toISOString(),
    };
    store.state.agentRoom.push(agentEntry);
    newReplies.push(agentEntry);
  }

  store.state.agentRoom = store.state.agentRoom.slice(-60);
  await store.saveAsync();

  res.json({ userMessage: userEntry, replies: newReplies, agentRoom: store.state.agentRoom });
});

app.delete('/api/agent-room', async (_req, res) => {
  store.state.agentRoom = [];
  await store.saveAsync();
  res.json({ ok: true });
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
