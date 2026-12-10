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

export interface PublicLlmProvider {
  id: string;
  name: string;
  baseUrl: string;
  model: string;
  enabled: boolean;
  priority: number;
  signupUrl: string;
  lastStatus: 'untested' | 'ok' | 'error';
  lastLatencyMs: number | null;
  lastError: string | null;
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
}

export interface AgentRoomSummary {
  id: string;
  name: string;
  type: 'group' | 'dm';
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  shareHistory?: boolean;
  allowedUsers?: string[];
  dmParticipants?: [string, string];
  participantCount: number;
  messageCount: number;
}

export interface RoomInvite {
  id: string;
  token: string;
  email: string;
  createdAt: string;
  acceptedBy?: string;
  acceptedAt?: string;
}

export interface HadithEntry {
  arabic: string;
  english: string;
  urdu: string;
  reference: string;
  sourceUrl: string;
}

export interface PrayerScheduleItem {
  id: 'fajr' | 'dhuhr' | 'asr' | 'maghrib' | 'isha';
  name: string;
  azaan: string;
  namaz: string;
  offsetMinutes: number;
  autoCall: boolean;
  imageUrl: string;
  hadith: HadithEntry;
}

export interface KarachiNamazResponse {
  city: string;
  timezone: string;
  date: string;
  hijriDate: string;
  currentKarachiTime: string;
  prayers: PrayerScheduleItem[];
  dailyHadith: HadithEntry;
}

export interface RoomBroadcastCall {
  id: string;
  from: string;
  message: string;
  imageUrl?: string;
  hadith?: HadithEntry;
  createdAt: string;
}

export interface PublicGithubAccount {
  connected: boolean;
  login: string;
  name: string;
  avatarUrl: string;
  shared?: boolean;
  connectedBy?: string;
}

export interface BootstrapResponse {
  role?: 'owner' | 'member';
  userName?: string;
  cloudDb?: boolean;
  sessions: ChatSession[];
  memberSessions?: ChatSession[];
  documents: KnowledgeDocument[];
  personas: Persona[];
  workflows: PersonalWorkflow[];
  providers: PublicLlmProvider[];
  emailConfig: PublicEmailConfig | null;
  emailLogs: EmailLog[];
  agentRoom: AgentRoomMessage[];
  agentRooms?: AgentRoomSummary[];
  roomMembers?: RoomParticipant[];
  invites: RoomInvite[];
  githubAccount?: PublicGithubAccount;
}
