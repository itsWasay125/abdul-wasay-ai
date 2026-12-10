import fs from 'node:fs';
import path from 'node:path';
import { buildDocumentChunks } from './rag.js';
import type { AgentRoom, AppState, KnowledgeDocument, RoomParticipant } from './types.js';

export const DEFAULT_ROOM_ID = 'room-general';

function createDefaultGeneralRoom(now: string, seedMessages: AppState['agentRoom'] = []): AgentRoom {
  return {
    id: DEFAULT_ROOM_ID,
    name: 'General',
    type: 'group',
    createdBy: 'Abdul Wasay',
    createdAt: now,
    updatedAt: seedMessages[seedMessages.length - 1]?.createdAt || now,
    participants: [],
    messages: seedMessages,
  };
}

function createInitialState(): AppState {
  const now = new Date().toISOString();

  const starterDocContent = [
    '# Abdul Wasay AI — Personal RAG & LLM Guide',
    '',
    '## How this workspace works',
    'This is your own private ChatGPT / Claude / Antigravity-style AI workspace built for learning and daily engineering work.',
    'You own the backend, the RAG retrieval pipeline, the prompts, and the model routing with zero subscription fees.',
    '',
    '## Free LLM API Providers ($0 Permanent Free Tiers)',
    '1. Groq Free Tier: Create a free API key at https://console.groq.com/keys — super fast openai/gpt-oss-20b responses.',
    '2. Google Gemini Free: Create a free API key at https://aistudio.google.com/apikey — Gemini 3.8 Flash with generous free quota.',
    '3. OpenRouter Free: Create a free API key at https://openrouter.ai/keys — access free open-source models.',
    '4. Local Ollama: Install Ollama locally and run `ollama run llama3.2` for 100% offline private AI.',
    '',
    '## Using Personal RAG',
    'Upload your own notes, code files (.ts, .tsx, .js, .py), documentation (.md, .txt), or JSON data in the My Files (RAG) tab.',
    'Keep the RAG toggle enabled in chat so your assistant cites your exact files when answering.',
  ].join('\n');

  const starterDoc: KnowledgeDocument = {
    id: 'doc-starter-guide',
    title: 'Personal AI & Free LLM Setup Guide',
    filename: 'setup-guide.md',
    tag: 'Guide',
    content: starterDocContent,
    chunkCount: 0,
    sizeBytes: Buffer.byteLength(starterDocContent, 'utf8'),
    createdAt: now,
  };

  const chunks = buildDocumentChunks(starterDoc.id, starterDoc.title, starterDoc.content);
  starterDoc.chunkCount = chunks.length;

  return {
    documents: [starterDoc],
    chunks,
    personas: [
      {
        id: 'persona-general',
        name: 'General Assistant',
        description: 'Balanced ChatGPT / Claude-style assistant for everyday questions, writing, and brainstorming',
        systemPrompt:
          'You are Abdul Wasay AI, a sharp, helpful personal AI assistant (like Claude and ChatGPT). Give clear, direct, well-structured answers using Markdown when helpful.',
        builtIn: true,
      },
      {
        id: 'persona-coder',
        name: 'Senior Full-Stack Coder',
        description: 'Writes clean React, Next.js, TypeScript, Node.js, and Python code with explanations',
        systemPrompt:
          'You are a senior full-stack software engineer helping Abdul Wasay build and debug production apps. Write clean, minimal, working code in fenced code blocks with clear explanations.',
        builtIn: true,
      },
      {
        id: 'persona-rag-tutor',
        name: 'RAG Study & Docs Tutor',
        description: 'Answers strictly from your uploaded notes, PDFs, and code files with inline citations',
        systemPrompt:
          'You are a personal study and documentation tutor. Answer strictly using the retrieved personal documents provided in context, citing [1], [2] inline. If a detail is not in the uploaded files, say so clearly.',
        builtIn: true,
      },
      {
        id: 'persona-architect',
        name: 'Automation & AI Architect',
        description: 'Designs RAG pipelines, AI agents, n8n/webhook automations, and system architectures',
        systemPrompt:
          'You are an AI systems and automation architect. Help design practical RAG architectures, LLM failover gateways, agent workflows, and real-world automations.',
        builtIn: true,
      },
    ],
    workflows: [
      {
        id: 'wf-code-review',
        name: 'Code Review & Refactor',
        description: 'Paste any code snippet to find bugs, security holes, and a cleaner refactored version',
        promptTemplate:
          'Review the following code for bugs, edge cases, and performance issues, then provide a cleaner refactored version:\n\n{{input}}',
        useRag: false,
        webhookUrl: '',
        runCount: 0,
        createdAt: now,
      },
      {
        id: 'wf-rag-summary',
        name: 'Summarize & Action Plan',
        description: 'Turns long notes, articles, or docs into a concise summary with numbered next steps',
        promptTemplate:
          'Summarize the following topic or notes into key takeaways and a concrete step-by-step action plan:\n\n{{input}}',
        useRag: true,
        webhookUrl: '',
        runCount: 0,
        createdAt: now,
      },
      {
        id: 'wf-learning-roadmap',
        name: '7-Day Learning Roadmap',
        description: 'Generates a practical hands-on 7-day plan to master any tech stack or AI topic',
        promptTemplate:
          'Create a practical, project-based 7-day learning roadmap with daily mini-projects for:\n\n{{input}}',
        useRag: false,
        webhookUrl: '',
        runCount: 0,
        createdAt: now,
      },
      {
        id: 'wf-pitch-writer',
        name: 'Project Demo & Pitch Script',
        description: 'Turns your project idea or feature list into a crisp demo script or portfolio write-up',
        promptTemplate:
          'Write a confident, clear 2-minute demo pitch and technical overview for this project:\n\n{{input}}',
        useRag: true,
        webhookUrl: '',
        runCount: 0,
        createdAt: now,
      },
    ],
    providers: [
      {
        id: 'prov-groq',
        name: 'Groq Free Tier',
        baseUrl: 'https://api.groq.com/openai/v1/chat/completions',
        model: 'openai/gpt-oss-20b',
        apiKey: '',
        enabled: true,
        priority: 1,
        signupUrl: 'https://console.groq.com/keys',
        lastStatus: 'untested',
        lastLatencyMs: null,
        lastError: null,
      },
      {
        id: 'prov-gemini',
        name: 'Google Gemini Free',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
        model: 'gemini-3.8-flash',
        apiKey: '',
        enabled: true,
        priority: 2,
        signupUrl: 'https://aistudio.google.com/apikey',
        lastStatus: 'untested',
        lastLatencyMs: null,
        lastError: null,
      },
      {
        id: 'prov-openrouter',
        name: 'OpenRouter Free',
        baseUrl: 'https://openrouter.ai/api/v1/chat/completions',
        model: 'openrouter/free',
        apiKey: '',
        enabled: true,
        priority: 3,
        signupUrl: 'https://openrouter.ai/keys',
        lastStatus: 'untested',
        lastLatencyMs: null,
        lastError: null,
      },
      {
        id: 'prov-ollama',
        name: 'Local Ollama',
        baseUrl: 'http://127.0.0.1:11434/v1/chat/completions',
        model: 'llama3.2',
        apiKey: '',
        enabled: false,
        priority: 4,
        signupUrl: 'https://ollama.com/download',
        lastStatus: 'untested',
        lastLatencyMs: null,
        lastError: null,
      },
    ],
    sessions: [],
    emailConfig: {
      provider: 'resend',
      fromEmail: 'Abdul Wasay AI <onboarding@resend.dev>',
      resendApiKey: '',
      smtpHost: 'smtp.gmail.com',
      smtpPort: 465,
      smtpUser: '',
      smtpPass: '',
      ownerAlertEmail: 'itswasay125@gmail.com',
      alertOnKeyError: true,
    },
    emailLogs: [],
    agentRoom: [],
    agentRooms: [createDefaultGeneralRoom(now)],
    roomMembers: [{ name: 'Abdul Wasay', role: 'owner', lastSeenAt: now }],
    invites: [],
    githubAccounts: {},
    pushSubscriptions: [],
    namazCronSent: {},
  };
}

export class Store {
  public state!: AppState;
  private filePath: string;
  private kvUrl: string;
  private kvToken: string;
  private kvKey = 'aw_ai_state_v1';
  private writeQueue: Promise<void> = Promise.resolve();
  private lastCloudSyncAt = 0;

  constructor(dataDir: string) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.filePath = path.join(dataDir, 'store.json');
    this.kvUrl = (
      process.env.KV_REST_API_URL ||
      process.env.UPSTASH_REDIS_REST_URL ||
      ''
    )
      .trim()
      .replace(/\/$/, '');
    this.kvToken = (
      process.env.KV_REST_API_TOKEN ||
      process.env.UPSTASH_REDIS_REST_TOKEN ||
      ''
    ).trim();

    if (fs.existsSync(this.filePath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as Partial<AppState>;
        this.applyParsedState(parsed);
      } catch {
        this.state = createInitialState();
        this.saveLocal();
      }
    } else {
      this.state = createInitialState();
      this.saveLocal();
    }

    // Hydrate provider & email secrets from Vercel / process environment variables when present
    this.hydrateFromEnv();
  }

  private applyParsedState(parsed: Partial<AppState>): void {
    const defaults = createInitialState();
    const now = new Date().toISOString();
    const legacyMessages = Array.isArray(parsed.agentRoom) ? parsed.agentRoom : [];
    let rooms: AgentRoom[] =
      Array.isArray(parsed.agentRooms) && parsed.agentRooms.length > 0
        ? parsed.agentRooms.map((r) => ({
            ...r,
            participants: Array.isArray(r.participants) ? r.participants : [],
            messages: Array.isArray(r.messages) ? r.messages : [],
          }))
        : [createDefaultGeneralRoom(now, legacyMessages)];

    if (!rooms.some((r) => r.id === DEFAULT_ROOM_ID)) {
      rooms = [createDefaultGeneralRoom(now, legacyMessages), ...rooms];
    }

    const members: RoomParticipant[] =
      Array.isArray(parsed.roomMembers) && parsed.roomMembers.length > 0
        ? parsed.roomMembers
        : [{ name: 'Abdul Wasay', role: 'owner', lastSeenAt: now }];

    const documents = Array.isArray(parsed.documents) ? parsed.documents : defaults.documents;
    const chunks =
      Array.isArray(parsed.chunks) && parsed.chunks.length > 0
        ? parsed.chunks
        : documents.flatMap((doc) => buildDocumentChunks(doc.id, doc.title, doc.content));

    this.state = {
      ...defaults,
      ...parsed,
      documents,
      chunks,
      emailConfig: { ...defaults.emailConfig, ...(parsed.emailConfig ?? {}) },
      emailLogs: Array.isArray(parsed.emailLogs) ? parsed.emailLogs : [],
      agentRoom: rooms.find((r) => r.id === DEFAULT_ROOM_ID)?.messages ?? legacyMessages,
      agentRooms: rooms,
      roomMembers: members,
      invites: Array.isArray(parsed.invites) ? parsed.invites : [],
      githubAccounts:
        parsed.githubAccounts && typeof parsed.githubAccounts === 'object'
          ? parsed.githubAccounts
          : {},
      pushSubscriptions: Array.isArray(parsed.pushSubscriptions) ? parsed.pushSubscriptions : [],
      namazCronSent:
        parsed.namazCronSent && typeof parsed.namazCronSent === 'object' ? parsed.namazCronSent : {},
    };
  }

  public get hasCloudDb(): boolean {
    return Boolean(this.kvUrl && this.kvToken);
  }

  // Pull latest shared state from Upstash Redis / Vercel KV so all serverless containers stay in sync
  async syncFromCloud(): Promise<void> {
    // Wait for any in-flight write in this process so a concurrent poll never stomps local mutations
    await this.writeQueue.catch(() => {});
    await this.syncFromCloudRaw();
  }

  private async syncFromCloudRaw(): Promise<void> {
    if (!this.hasCloudDb) return;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 4000);
      const res = await fetch(`${this.kvUrl}/get/${this.kvKey}`, {
        headers: { Authorization: `Bearer ${this.kvToken}` },
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (!res.ok) return;
      const data = (await res.json()) as { result?: string | null };
      if (!data.result) return;
      const parsed = JSON.parse(data.result) as Partial<AppState>;
      this.applyParsedState(parsed);
      this.hydrateFromEnv();
      this.lastCloudSyncAt = Date.now();
    } catch {
      // Keep current local state if Redis is momentarily unreachable
    }
  }

  // Serialized read-modify-write so concurrent requests & slow LLM calls never overwrite each other
  async mutateAndSave<T>(mutator: () => T | Promise<T>): Promise<T> {
    let result!: T;
    const run = this.writeQueue
      .catch(() => {})
      .then(async () => {
        // Avoid redundant immediate re-download if middleware already synced within the last 1.5s
        if (Date.now() - this.lastCloudSyncAt > 1500) {
          await this.syncFromCloudRaw();
        }
        result = await mutator();
        this.saveLocal();
        if (this.hasCloudDb) {
          await this.saveCloud();
        }
      });
    this.writeQueue = run.then(
      () => undefined,
      () => undefined,
    );
    await run;
    return result;
  }

  private hydrateFromEnv(): void {
    const clean = (v: string | undefined): string =>
      (v ?? '').trim().replace(/^["'](.*)["']$/, '$1').trim();

    const envKeys: Record<string, string | undefined> = {
      'prov-groq': process.env.GROQ_API_KEY,
      'prov-gemini': process.env.GEMINI_API_KEY,
      'prov-openrouter': process.env.OPENROUTER_API_KEY,
      'prov-nvidia-glm': process.env.NVIDIA_API_KEY,
    };
    for (const p of this.state.providers) {
      const k = clean(envKeys[p.id]);
      if (k && !p.apiKey) p.apiKey = k;
      if (p.baseUrl.includes('api.openai.com') && clean(process.env.OPENAI_API_KEY) && !p.apiKey) {
        p.apiKey = clean(process.env.OPENAI_API_KEY);
      }
    }

    const ec = this.state.emailConfig;
    const envProvider = clean(process.env.EMAIL_PROVIDER).toLowerCase();
    if (envProvider === 'smtp' || envProvider === 'resend') {
      ec.provider = envProvider;
    } else if (clean(process.env.SMTP_USER) && clean(process.env.SMTP_PASS) && !clean(process.env.RESEND_API_KEY)) {
      ec.provider = 'smtp';
    }
    if (clean(process.env.EMAIL_FROM)) ec.fromEmail = clean(process.env.EMAIL_FROM);
    if (clean(process.env.RESEND_API_KEY) && !ec.resendApiKey) ec.resendApiKey = clean(process.env.RESEND_API_KEY);
    if (clean(process.env.SMTP_HOST)) ec.smtpHost = clean(process.env.SMTP_HOST);
    if (clean(process.env.SMTP_PORT)) ec.smtpPort = Number(clean(process.env.SMTP_PORT)) || ec.smtpPort;
    if (clean(process.env.SMTP_USER) && !ec.smtpUser) ec.smtpUser = clean(process.env.SMTP_USER);
    if (clean(process.env.SMTP_PASS) && !ec.smtpPass) ec.smtpPass = clean(process.env.SMTP_PASS);
    if (clean(process.env.OWNER_ALERT_EMAIL)) ec.ownerAlertEmail = clean(process.env.OWNER_ALERT_EMAIL);
  }

  private saveLocal(): void {
    try {
      const tmp = `${this.filePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf8');
      fs.renameSync(tmp, this.filePath);
    } catch {
      // Ignore ephemeral disk write errors when cloud DB is primary
    }
  }

  private serializeForCloud(): string {
    // Avoid duplicating RAG chunks (rebuilt deterministically on load) and legacy agentRoom (derived from room-general)
    const baseState: AppState = {
      ...this.state,
      chunks: [],
      agentRoom: [],
    };
    let serialized = JSON.stringify(baseState);
    if (Buffer.byteLength(serialized, 'utf8') <= 800_000) {
      return serialized;
    }

    const trimRooms = (rooms: AgentRoom[], maxRooms: number, maxMsgs: number): AgentRoom[] => {
      const def = rooms.find((r) => r.id === DEFAULT_ROOM_ID);
      const others = rooms
        .filter((r) => r.id !== DEFAULT_ROOM_ID)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .slice(0, def ? Math.max(0, maxRooms - 1) : maxRooms);
      const kept = def ? [def, ...others] : others.slice(0, maxRooms);
      return kept.map((r) => ({ ...r, messages: r.messages.slice(-maxMsgs) }));
    };

    // Stage 1: strip heavy base64 images & trim history
    let compact: AppState = {
      ...baseState,
      emailLogs: baseState.emailLogs.slice(0, 30),
      sessions: baseState.sessions.slice(0, 50).map((s) => ({
        ...s,
        messages: s.messages.map((m) => (m.images ? { ...m, images: undefined } : m)),
      })),
      agentRooms: trimRooms(baseState.agentRooms, 60, 150),
    };
    serialized = JSON.stringify(compact);
    if (Buffer.byteLength(serialized, 'utf8') <= 850_000) {
      return serialized;
    }

    // Stage 2: tighter per-session / per-room / per-doc caps
    compact = {
      ...compact,
      documents: compact.documents.map((d) =>
        d.content.length > 50_000 ? { ...d, content: d.content.slice(0, 50_000) } : d,
      ),
      sessions: compact.sessions.slice(0, 30).map((s) => ({
        ...s,
        messages: s.messages.slice(-30),
      })),
      agentRooms: trimRooms(compact.agentRooms, 40, 80),
    };
    serialized = JSON.stringify(compact);

    // Stage 3: hard guarantee safely under Upstash 1 MB limit
    while (Buffer.byteLength(serialized, 'utf8') > 920_000 && compact.sessions.length > 0) {
      compact = { ...compact, sessions: compact.sessions.slice(0, -1) };
      serialized = JSON.stringify(compact);
    }
    while (Buffer.byteLength(serialized, 'utf8') > 920_000 && compact.agentRooms.length > 1) {
      const def = compact.agentRooms.find((r) => r.id === DEFAULT_ROOM_ID);
      const others = compact.agentRooms.filter((r) => r.id !== DEFAULT_ROOM_ID).slice(0, -1);
      compact = { ...compact, agentRooms: def ? [def, ...others] : others };
      serialized = JSON.stringify(compact);
    }
    if (Buffer.byteLength(serialized, 'utf8') > 920_000 && compact.emailLogs.length > 0) {
      compact = { ...compact, emailLogs: [] };
      serialized = JSON.stringify(compact);
    }
    while (
      Buffer.byteLength(serialized, 'utf8') > 920_000 &&
      compact.agentRooms.some((r) => r.messages.length > 10)
    ) {
      compact = {
        ...compact,
        agentRooms: compact.agentRooms.map((r) => ({
          ...r,
          messages: r.messages.slice(-Math.max(10, Math.floor(r.messages.length / 2))),
        })),
      };
      serialized = JSON.stringify(compact);
    }
    for (const docCap of [20_000, 10_000, 4_000]) {
      if (Buffer.byteLength(serialized, 'utf8') <= 920_000) break;
      compact = {
        ...compact,
        documents: compact.documents.map((d) =>
          d.content.length > docCap ? { ...d, content: d.content.slice(0, docCap) } : d,
        ),
      };
      serialized = JSON.stringify(compact);
    }
    while (Buffer.byteLength(serialized, 'utf8') > 920_000 && compact.documents.length > 0) {
      compact = { ...compact, documents: compact.documents.slice(0, -1) };
      serialized = JSON.stringify(compact);
    }
    return serialized;
  }

  save(): void {
    this.saveLocal();
    if (this.hasCloudDb) {
      void this.saveCloud();
    }
  }

  async saveAsync(): Promise<void> {
    this.saveLocal();
    if (this.hasCloudDb) {
      await this.saveCloud();
    }
  }

  private async saveCloud(): Promise<void> {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const payload = this.serializeForCloud();
      const res = await fetch(`${this.kvUrl}/set/${this.kvKey}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.kvToken}`,
          'Content-Type': 'text/plain',
        },
        body: payload,
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (!res.ok) {
        const errBody = await res.text().catch(() => '');
        console.error(
          `[Store] Cloud KV save failed (HTTP ${res.status}, ${Buffer.byteLength(payload, 'utf8')} bytes): ${errBody.slice(0, 200)}`,
        );
      }
    } catch (err) {
      console.error(
        `[Store] Cloud KV save error: ${err instanceof Error ? err.message : 'unknown error'}`,
      );
    }
  }
}
