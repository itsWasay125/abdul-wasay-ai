export interface KnowledgeDocument {
  id: string;
  title: string;
  filename: string;
  tag: string;
  content: string;
  chunkCount: number;
  sizeBytes: number;
  createdAt: string;
}

export interface DocumentChunk {
  id: string;
  documentId: string;
  documentTitle: string;
  index: number;
  content: string;
}

export interface RetrievalHit {
  chunkId: string;
  documentId: string;
  documentTitle: string;
  chunkIndex: number;
  score: number;
  snippet: string;
  content: string;
}

export interface Persona {
  id: string;
  name: string;
  description: string;
  systemPrompt: string;
  builtIn?: boolean;
}

export interface PersonalWorkflow {
  id: string;
  name: string;
  description: string;
  promptTemplate: string;
  useRag: boolean;
  webhookUrl: string;
  runCount: number;
  createdAt: string;
}

export interface LlmProvider {
  id: string;
  name: string;
  baseUrl: string;
  model: string;
  apiKey: string;
  enabled: boolean;
  priority: number;
  signupUrl: string;
  lastStatus: 'untested' | 'ok' | 'error';
  lastLatencyMs: number | null;
  lastError: string | null;
}

export interface PublicLlmProvider extends Omit<LlmProvider, 'apiKey'> {
  hasApiKey: boolean;
  maskedKey: string;
}

export interface ChatImage {
  name: string;
  dataUrl: string;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
  images?: ChatImage[];
  providerUsed?: string;
  modelUsed?: string;
  latencyMs?: number;
  fallbackUsed?: boolean;
  citations?: RetrievalHit[];
}

export interface ChatSession {
  id: string;
  title: string;
  personaId: string;
  useRag: boolean;
  messages: ChatMessage[];
  updatedAt: string;
  ownerRole?: 'owner' | 'member';
  memberName?: string;
}

export interface EmailConfig {
  provider: 'resend' | 'smtp';
  fromEmail: string;
  resendApiKey: string;
  smtpHost: string;
  smtpPort: number;
  smtpUser: string;
  smtpPass: string;
  ownerAlertEmail: string;
  alertOnKeyError: boolean;
}

export interface PublicEmailConfig {
  provider: 'resend' | 'smtp';
  fromEmail: string;
  smtpHost: string;
  smtpPort: number;
  smtpUser: string;
  hasResendKey: boolean;
  maskedResendKey: string;
  hasSmtpPass: boolean;
  hasCredentials: boolean;
  ownerAlertEmail: string;
  alertOnKeyError: boolean;
}

export interface EmailLog {
  id: string;
  to: string;
  subject: string;
  body: string;
  provider: 'resend' | 'smtp';
  status: 'sent' | 'failed';
  detail: string;
  createdAt: string;
}

export interface AgentRoomMessage {
  id: string;
  roomId?: string;
  senderType: 'user' | 'agent' | 'system';
  senderName: string;
  agentId?: string;
  content: string;
  providerUsed?: string;
  latencyMs?: number;
  createdAt: string;
  visibleTo?: string[];
  hiddenFrom?: string[];
  seenBy?: string[];
  deleted?: boolean;
  deletedBy?: string;
  deletedAt?: string;
}

export interface RoomParticipant {
  name: string;
  role: 'owner' | 'member' | 'guest';
  lastSeenAt: string;
  joinedAt?: string;
}

export interface AgentRoom {
  id: string;
  name: string;
  type: 'group' | 'dm';
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  shareHistory?: boolean;
  allowedUsers?: string[];
  dmParticipants?: [string, string];
  participants: RoomParticipant[];
  messages: AgentRoomMessage[];
}

export interface RoomInvite {
  id: string;
  token: string;
  email: string;
  createdAt: string;
  acceptedBy?: string;
  acceptedAt?: string;
  revoked?: boolean;
}

export interface GithubAccount {
  token: string;
  login: string;
  name: string;
  avatarUrl: string;
  connectedAt: string;
  connectedBy?: string;
}

export interface RoomBroadcastCall {
  id: string;
  from: string;
  message: string;
  imageUrl?: string;
  hadith?: {
    arabic: string;
    english: string;
    urdu: string;
    reference: string;
    sourceUrl: string;
  };
  createdAt: string;
}

export interface VapidKeyPair {
  publicKey: string;
  privateKey: string;
}

export interface PushSubscriptionRecord {
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
  userName: string;
  role: 'owner' | 'member' | 'guest';
  updatedAt: string;
}

export interface AppState {
  documents: KnowledgeDocument[];
  chunks: DocumentChunk[];
  personas: Persona[];
  workflows: PersonalWorkflow[];
  providers: LlmProvider[];
  sessions: ChatSession[];
  emailConfig: EmailConfig;
  emailLogs: EmailLog[];
  agentRoom: AgentRoomMessage[];
  agentRooms: AgentRoom[];
  roomMembers: RoomParticipant[];
  invites: RoomInvite[];
  githubAccounts?: Record<string, GithubAccount>;
  activeBroadcast?: RoomBroadcastCall | null;
  vapidKeys?: VapidKeyPair | null;
  pushSubscriptions?: PushSubscriptionRecord[];
  namazCronSent?: Record<string, boolean>;
}
