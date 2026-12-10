import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type FormEvent,
  type KeyboardEvent,
} from 'react';
import {
  ArrowUp,
  BookOpen,
  Check,
  ChevronDown,
  CircleUserRound,
  Clock,
  Code2,
  Copy,
  Cpu,
  FileText,
  FileUp,
  GitBranch,
  Image as ImageIcon,
  Layers,
  Lock,
  LogOut,
  Mail,
  Menu,
  MessageSquare,
  Mic,
  MicOff,
  Monitor,
  Moon,
  Palette,
  Paperclip,
  PhoneCall,
  PhoneOff,
  Plus,
  Rocket,
  Sun,
  Trash2,
  Users,
  Volume2,
  VolumeX,
  X,
  Zap,
} from 'lucide-react';
import { apiRequest, getOwnerToken, setOwnerToken } from './api';
import { MarkdownText } from './components/MarkdownText';
import { ThinkingIndicator } from './components/ThinkingIndicator';

const AgentRoomView = lazy(() =>
  import('./components/AgentRoomView').then((m) => ({ default: m.AgentRoomView })),
);
const EmailView = lazy(() =>
  import('./components/EmailView').then((m) => ({ default: m.EmailView })),
);
const FilesRagView = lazy(() =>
  import('./components/FilesRagView').then((m) => ({ default: m.FilesRagView })),
);
const GitHubView = lazy(() =>
  import('./components/GitHubView').then((m) => ({ default: m.GitHubView })),
);
const ModelsView = lazy(() =>
  import('./components/ModelsView').then((m) => ({ default: m.ModelsView })),
);
const NamazView = lazy(() =>
  import('./components/NamazView').then((m) => ({ default: m.NamazView })),
);
const WorkflowsView = lazy(() =>
  import('./components/WorkflowsView').then((m) => ({ default: m.WorkflowsView })),
);
import type {
  AgentRoomMessage,
  AgentRoomSummary,
  BootstrapResponse,
  ChatImage,
  ChatMessage,
  ChatSession,
  EmailLog,
  KarachiNamazResponse,
  KnowledgeDocument,
  Persona,
  PersonalWorkflow,
  PrayerScheduleItem,
  PublicEmailConfig,
  PublicGithubAccount,
  PublicLlmProvider,
  RoomBroadcastCall,
  RoomInvite,
  RoomParticipant,
} from './types';

type ViewId = 'chat' | 'agents' | 'namaz' | 'github' | 'email' | 'files' | 'workflows' | 'models';
type ThemeMode = 'dark' | 'light';

// Minimal Web SpeechRecognition type for voice input without extra dependencies
interface BrowserSpeechRecognition {
  lang: string;
  interimResults: boolean;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onend: (() => void) | null;
  onerror: (() => void) | null;
  start: () => void;
  stop: () => void;
}

// Resize large images client-side so chat sends stay fast and under Vercel's payload limit
async function compressImageFile(file: File): Promise<string> {
  const rawUrl = await new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result || ''));
    r.onerror = () => reject(new Error('Failed to read image'));
    r.readAsDataURL(file);
  });
  if (file.size <= 150_000) return rawUrl;
  return new Promise<string>((resolve) => {
    const img = new Image();
    img.onload = () => {
      const maxDim = 1024;
      const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      const ctx = canvas.getContext('2d');
      if (!ctx) return resolve(rawUrl);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      resolve(canvas.toDataURL('image/jpeg', 0.78));
    };
    img.onerror = () => resolve(rawUrl);
    img.src = rawUrl;
  });
}

// Persist chats in browser localStorage per role so Vercel deploys / cold starts never wipe old chats
function loadSavedSessions(role: 'owner' | 'member'): ChatSession[] {
  try {
    const raw = localStorage.getItem(`aw_ai_sessions_${role}`);
    const parsed = raw ? (JSON.parse(raw) as ChatSession[]) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveSessionsLocal(role: 'owner' | 'member', list: ChatSession[]): void {
  const key = `aw_ai_sessions_${role}`;
  const trimmed = list.slice(0, 50);
  try {
    localStorage.setItem(key, JSON.stringify(trimmed));
  } catch {
    // Strip heavy base64 image payloads if storage quota is tight
    const compact = trimmed.map((s) => ({
      ...s,
      messages: s.messages.map((m) => (m.images ? { ...m, images: undefined } : m)),
    }));
    try {
      localStorage.setItem(key, JSON.stringify(compact));
    } catch {
      // Ignore if storage is disabled
    }
  }
}

function mergeSessions(serverList: ChatSession[], localList: ChatSession[]): ChatSession[] {
  const map = new Map<string, ChatSession>();
  for (const s of localList) map.set(s.id, s);
  for (const s of serverList) {
    const existing = map.get(s.id);
    if (!existing || s.messages.length >= existing.messages.length || s.updatedAt > existing.updatedAt) {
      map.set(s.id, s);
    }
  }
  return Array.from(map.values()).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

// Time-of-day greeting using the user's own browser timezone (works accurately in every country/region)
function getLocalGreeting(rawName: string): { headline: string; subtitle: string } {
  const hour = new Date().getHours();
  const name = rawName.trim();
  const hasRealName = Boolean(name && name.toLowerCase() !== 'member');
  const suffix = hasRealName ? `, ${name}` : '';

  if (hour >= 5 && hour < 12) {
    return {
      headline: `Good morning${suffix}`,
      subtitle: 'Ready for the day — ask anything, drop a PDF/image, or speak below.',
    };
  }
  if (hour >= 12 && hour < 17) {
    return {
      headline: `Good afternoon${suffix}`,
      subtitle: 'What are we working on — ask anything, drop a PDF/image, or speak below.',
    };
  }
  if (hour >= 17 && hour < 22) {
    return {
      headline: `Good evening${suffix}`,
      subtitle: 'Have a question — ask anything, drop a PDF/image, or speak below.',
    };
  }
  return {
    headline: `Good night${suffix}`,
    subtitle: 'Up late — ask anything, drop a PDF/image, or speak below.',
  };
}

const QUICK_ACTIONS = [
  { icon: Code2, label: 'Generate Code', prompt: 'Write a clean TypeScript React component with Tailwind CSS for a modern pricing table.' },
  { icon: Rocket, label: 'Launch App', prompt: 'Give me a step-by-step architecture and launch checklist for an AI SaaS MVP.' },
  { icon: Layers, label: 'UI Components', prompt: 'Design a reusable modal and toast notification system in React + Tailwind.' },
  { icon: Palette, label: 'Theme Ideas', prompt: 'Suggest 3 cohesive dark and light color palettes with hex codes for a developer tool.' },
  { icon: CircleUserRound, label: 'User Dashboard', prompt: 'Outline the layout, metrics, and components for a modern analytics dashboard.' },
  { icon: Monitor, label: 'Landing Page', prompt: 'Write high-converting hero copy and section layout for an AI developer workspace.' },
  { icon: FileUp, label: 'Upload Docs', action: 'upload-doc' as const },
  { icon: ImageIcon, label: 'Image Assets', action: 'upload-img' as const },
];

export function App() {
  const [theme, setTheme] = useState<ThemeMode>(() => {
    const saved = localStorage.getItem('aw_ai_theme');
    return saved === 'light' ? 'light' : 'dark';
  });
  const [view, setView] = useState<ViewId>('chat');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [ownerAuthed, setOwnerAuthed] = useState(false);
  const [authRole, setAuthRole] = useState<'owner' | 'member'>('owner');
  const [authUserName, setAuthUserName] = useState('Abdul Wasay');
  const [loginTab, setLoginTab] = useState<'user' | 'owner'>('user');
  const [loginName, setLoginName] = useState('');
  const [ownerPass, setOwnerPass] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [memberSessions, setMemberSessions] = useState<ChatSession[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [documents, setDocuments] = useState<KnowledgeDocument[]>([]);
  const [personas, setPersonas] = useState<Persona[]>([]);
  const [workflows, setWorkflows] = useState<PersonalWorkflow[]>([]);
  const [providers, setProviders] = useState<PublicLlmProvider[]>([]);
  const [emailConfig, setEmailConfig] = useState<PublicEmailConfig>({
    provider: 'resend',
    fromEmail: 'Abdul Wasay AI <onboarding@resend.dev>',
    smtpHost: 'smtp.gmail.com',
    smtpPort: 465,
    smtpUser: '',
    hasResendKey: false,
    maskedResendKey: '',
    hasSmtpPass: false,
    hasCredentials: false,
    ownerAlertEmail: 'itswasay125@gmail.com',
    alertOnKeyError: true,
  });
  const [emailLogs, setEmailLogs] = useState<EmailLog[]>([]);
  const [agentRoom, setAgentRoom] = useState<AgentRoomMessage[]>([]);
  const [agentRooms, setAgentRooms] = useState<AgentRoomSummary[]>([]);
  const [roomMembers, setRoomMembers] = useState<RoomParticipant[]>([]);
  const [invites, setInvites] = useState<RoomInvite[]>([]);
  const [githubAccount, setGithubAccount] = useState<PublicGithubAccount>({
    connected: false,
    login: '',
    name: '',
    avatarUrl: '',
  });
  const [globalNamazCall, setGlobalNamazCall] = useState<RoomBroadcastCall | null>(null);
  const namazRingRef = useRef<number | null>(null);

  // Guest invite mode (?invite=<token>) — isolates guests strictly to the shared Agent Room
  const [inviteTokenFromUrl, setInviteTokenFromUrl] = useState<string | null>(() =>
    typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('invite') : null,
  );
  const [guestNameDraft, setGuestNameDraft] = useState(() => {
    try {
      return localStorage.getItem('aw_ai_guest_name') || '';
    } catch {
      return '';
    }
  });
  const [guestJoinedName, setGuestJoinedName] = useState<string | null>(() => {
    try {
      return localStorage.getItem('aw_ai_guest_name') || null;
    } catch {
      return null;
    }
  });
  const [guestInviteValid, setGuestInviteValid] = useState<boolean | null>(
    inviteTokenFromUrl ? null : false,
  );

  const [selectedPersonaId, setSelectedPersonaId] = useState('persona-general');
  const [selectedProviderId, setSelectedProviderId] = useState<string>('');
  const [useRag, setUseRag] = useState(true);
  const [input, setInput] = useState('');
  const [attachedImages, setAttachedImages] = useState<ChatImage[]>([]);
  const [attachedFiles, setAttachedFiles] = useState<Array<{ id: string; name: string; chunks: number }>>([]);
  const [uploadingFile, setUploadingFile] = useState(false);
  const [sending, setSending] = useState(false);
  const [pendingUserMsg, setPendingUserMsg] = useState<ChatMessage | null>(null);
  const [thinkingLabel, setThinkingLabel] = useState('Thinking');
  const [error, setError] = useState<string | null>(null);

  // Voice input (STT) + Voice output (TTS) + copy/sources UI
  const [listening, setListening] = useState(false);
  const [speakingMsgId, setSpeakingMsgId] = useState<string | null>(null);
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const [openSourcesId, setOpenSourcesId] = useState<string | null>(null);
  const recognitionRef = useRef<BrowserSpeechRecognition | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const activeSession =
    sessions.find((s) => s.id === activeSessionId) ??
    memberSessions.find((s) => s.id === activeSessionId) ??
    null;
  const viewingMemberChat = Boolean(
    activeSession && authRole === 'owner' && activeSession.ownerRole === 'member',
  );
  const displayedMessages = pendingUserMsg
    ? [...(activeSession?.messages ?? []), pendingUserMsg]
    : (activeSession?.messages ?? []);
  const isEmptyChat = displayedMessages.length === 0;
  const logoSrc = theme === 'dark' ? '/aw-ai-logo-dark.svg' : '/aw-ai-logo-light.svg';

  const isOwner = authRole === 'owner';
  const greeting = getLocalGreeting(authUserName);
  const hasLiveProvider = providers.some(
    (p) =>
      p.enabled &&
      (p.hasApiKey || p.baseUrl.includes('127.0.0.1') || p.baseUrl.includes('localhost')),
  );

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('aw_ai_theme', theme);
  }, [theme]);

  const loadBootstrap = useCallback(async () => {
    const res = await apiRequest<BootstrapResponse>('/api/bootstrap');
    const role = res.role === 'member' ? 'member' : 'owner';
    const userName = res.userName || (role === 'owner' ? 'Abdul Wasay' : 'Member');
    setAuthRole(role);
    setAuthUserName(userName);
    const merged = res.cloudDb
      ? res.sessions
      : mergeSessions(res.sessions, loadSavedSessions(role));
    setSessions(merged);
    saveSessionsLocal(role, merged);
    setMemberSessions(res.memberSessions ?? []);
    setDocuments(res.documents);
    setPersonas(res.personas);
    setWorkflows(res.workflows);
    setProviders(res.providers ?? []);
    if (res.emailConfig) setEmailConfig(res.emailConfig);
    if (res.emailLogs) setEmailLogs(res.emailLogs);
    if (res.agentRoom) setAgentRoom(res.agentRoom);
    if (res.agentRooms) setAgentRooms(res.agentRooms);
    if (res.roomMembers) setRoomMembers(res.roomMembers);
    if (res.invites) setInvites(res.invites);
    if (res.githubAccount) setGithubAccount(res.githubAccount);
  }, []);

  const toggleTheme = useCallback(() => {
    setTheme((t) => (t === 'dark' ? 'light' : 'dark'));
  }, []);

  const handleDirectLoginSuccess = useCallback(
    async (token: string, _role: 'owner' | 'member', _userName: string) => {
      setOwnerToken(token);
      if (typeof window !== 'undefined' && window.location.search.includes('invite=')) {
        window.history.replaceState({}, '', window.location.pathname);
      }
      await loadBootstrap();
      setInviteTokenFromUrl(null);
      setGuestJoinedName(null);
      setOwnerAuthed(true);
      setView('agents');
    },
    [loadBootstrap],
  );

  useEffect(() => {
    if (inviteTokenFromUrl) {
      apiRequest<{
        ok: boolean;
        agentRoom: AgentRoomMessage[];
        agentRooms?: AgentRoomSummary[];
        roomMembers?: RoomParticipant[];
      }>(`/api/invites/verify/${encodeURIComponent(inviteTokenFromUrl)}`, { skipAuth: true })
        .then((res) => {
          setGuestInviteValid(true);
          setAgentRoom(res.agentRoom);
          if (res.agentRooms) setAgentRooms(res.agentRooms);
          if (res.roomMembers) setRoomMembers(res.roomMembers);
        })
        .catch(() => setGuestInviteValid(false))
        .finally(() => setLoading(false));
      return;
    }

    if (!getOwnerToken()) {
      setOwnerAuthed(false);
      setLoading(false);
      return;
    }

    loadBootstrap()
      .then(() => setOwnerAuthed(true))
      .catch(() => {
        setOwnerToken(null);
        setOwnerAuthed(false);
      })
      .finally(() => setLoading(false));
  }, [inviteTokenFromUrl, loadBootstrap]);

  async function handleOwnerLogin(e: FormEvent) {
    e.preventDefault();
    if (loginTab === 'user' && !loginName.trim()) return;
    if (loginTab === 'owner' && !ownerPass.trim()) return;
    setSigningIn(true);
    setAuthError(null);
    try {
      const payload =
        loginTab === 'user'
          ? { mode: 'user', name: loginName.trim() }
          : { mode: 'owner', password: ownerPass };
      const res = await apiRequest<{ token: string; role: 'owner' | 'member'; userName: string }>(
        '/api/auth/login',
        {
          method: 'POST',
          body: JSON.stringify(payload),
        },
      );
      setOwnerToken(res.token);
      setOwnerPass('');
      setLoginName('');
      await loadBootstrap();
      setOwnerAuthed(true);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Sign-in failed');
    } finally {
      setSigningIn(false);
    }
  }

  function handleOwnerLogout() {
    setOwnerToken(null);
    setOwnerAuthed(false);
    setAuthRole('owner');
    setAuthUserName('Abdul Wasay');
    setSessions([]);
    setMemberSessions([]);
    setProviders([]);
    setEmailLogs([]);
    setInvites([]);
    setGithubAccount({ connected: false, login: '', name: '', avatarUrl: '' });
    setActiveSessionId(null);
    setView('chat');
  }

  const stopGlobalNamazCall = useCallback(() => {
    if (namazRingRef.current) {
      window.clearInterval(namazRingRef.current);
      namazRingRef.current = null;
    }
    setGlobalNamazCall(null);
  }, []);

  const triggerGlobalNamazCall = useCallback((prayer: PrayerScheduleItem) => {
    setGlobalNamazCall({
      id: `namaz_${Date.now()}_${prayer.id}`,
      from: `${prayer.name} Namaz Time (Karachi)`,
      message: `${prayer.name} ki namaz ka time ho gaya hai`,
      imageUrl: prayer.imageUrl,
      hadith: prayer.hadith,
      createdAt: new Date().toISOString(),
    });
    const ringOnce = () => {
      try {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtx) return;
        const ctx = new AudioCtx();
        const now = ctx.currentTime;
        for (const start of [0, 0.45]) {
          for (const freq of [440, 480]) {
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.type = 'sine';
            osc.frequency.setValueAtTime(freq, now + start);
            gain.gain.setValueAtTime(0.0001, now + start);
            gain.gain.exponentialRampToValueAtTime(0.11, now + start + 0.02);
            gain.gain.exponentialRampToValueAtTime(0.0001, now + start + 0.35);
            osc.connect(gain);
            gain.connect(ctx.destination);
            osc.start(now + start);
            osc.stop(now + start + 0.37);
          }
        }
        window.setTimeout(() => void ctx.close().catch(() => {}), 1000);
      } catch {
        // ignore audio block
      }
    };
    ringOnce();
    if (namazRingRef.current) window.clearInterval(namazRingRef.current);
    namazRingRef.current = window.setInterval(ringOnce, 2200);
    window.setTimeout(() => {
      if (namazRingRef.current) {
        window.clearInterval(namazRingRef.current);
        namazRingRef.current = null;
      }
    }, 25_000);
  }, []);

  // Deep-link from Namaz Push Notification (/?namaz=asr|maghrib|isha) -> open Namaz tab + Hadith Call modal
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const prayerParam = params.get('namaz')?.trim().toLowerCase();
    if (!prayerParam) return;
    params.delete('namaz');
    const cleanUrl = `${window.location.pathname}${params.toString() ? `?${params.toString()}` : ''}`;
    window.history.replaceState({}, '', cleanUrl);
    setView('namaz');
    apiRequest<KarachiNamazResponse>('/api/namaz/karachi', { skipAuth: true })
      .then((schedule) => {
        const match = schedule.prayers.find((p) => p.id === prayerParam) ?? schedule.prayers[2];
        if (match) {
          setGlobalNamazCall({
            id: `push_${Date.now()}_${match.id}`,
            from: `${match.name} Namaz Time (Karachi)`,
            message: `${match.name} ki namaz ka time ho gaya hai`,
            imageUrl: match.imageUrl,
            hadith: match.hadith,
            createdAt: new Date().toISOString(),
          });
        }
      })
      .catch(() => {});
  }, []);

  // Global Karachi Asr/Maghrib/Isha Namaz Auto-Call watcher for everyone (Owner & Members)
  useEffect(() => {
    if (!ownerAuthed) return;
    let schedule: KarachiNamazResponse | null = null;
    apiRequest<KarachiNamazResponse>('/api/namaz/karachi', { skipAuth: true })
      .then((res) => {
        schedule = res;
      })
      .catch(() => {});

    const id = window.setInterval(() => {
      if (!schedule || view === 'agents') return; // AgentRoomView handles its own call modal
      const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Asia/Karachi',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).formatToParts(new Date());
      const get = (t: string) => parts.find((p) => p.type === t)?.value || '00';
      const todayKey = `${get('year')}-${get('month')}-${get('day')}`;
      const nowHHMM = `${get('hour')}:${get('minute')}`;

      for (const p of schedule.prayers) {
        if (!p.autoCall || p.namaz !== nowHHMM) continue;
        const key = `aw_ai_rang_namaz_${todayKey}_${p.id}`;
        try {
          if (localStorage.getItem(key) === '1') continue;
          localStorage.setItem(key, '1');
        } catch {
          // ignore
        }
        triggerGlobalNamazCall(p);
      }
    }, 20_000);
    return () => {
      window.clearInterval(id);
      if (namazRingRef.current) window.clearInterval(namazRingRef.current);
    };
  }, [ownerAuthed, isOwner, view, triggerGlobalNamazCall]);

  useEffect(() => {
    return () => {
      recognitionRef.current?.stop();
      if ('speechSynthesis' in window) window.speechSynthesis.cancel();
    };
  }, []);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [displayedMessages.length, sending]);

  const adjustHeight = useCallback((reset?: boolean) => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = '52px';
    if (!reset) {
      el.style.height = `${Math.max(52, Math.min(el.scrollHeight, 168))}px`;
    }
  }, []);

  function toggleVoiceInput() {
    if (listening && recognitionRef.current) {
      recognitionRef.current.stop();
      setListening(false);
      return;
    }

    const w = window as unknown as {
      SpeechRecognition?: new () => BrowserSpeechRecognition;
      webkitSpeechRecognition?: new () => BrowserSpeechRecognition;
    };
    const SpeechRec = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!SpeechRec) {
      setError('Voice input is supported in Chrome and Edge browsers.');
      return;
    }

    setError(null);
    const rec = new SpeechRec();
    rec.lang = 'en-US';
    rec.interimResults = false;
    rec.onresult = (e) => {
      const transcript = e.results[0]?.[0]?.transcript?.trim();
      if (transcript) {
        setInput((prev) => (prev ? `${prev} ${transcript}` : transcript));
        setTimeout(() => adjustHeight(), 0);
      }
    };
    rec.onend = () => setListening(false);
    rec.onerror = () => setListening(false);
    recognitionRef.current = rec;
    setListening(true);
    rec.start();
  }

  function toggleSpeak(msg: ChatMessage) {
    if (!('speechSynthesis' in window)) return;
    if (speakingMsgId === msg.id) {
      window.speechSynthesis.cancel();
      setSpeakingMsgId(null);
      return;
    }
    window.speechSynthesis.cancel();
    const plain = msg.content.replace(/```[\s\S]*?```/g, ' Code block omitted. ').replace(/[*#`]/g, '');
    const utter = new SpeechSynthesisUtterance(plain);
    utter.onend = () => setSpeakingMsgId(null);
    utter.onerror = () => setSpeakingMsgId(null);
    setSpeakingMsgId(msg.id);
    window.speechSynthesis.speak(utter);
  }

  async function handleAttachFiles(e: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (files.length === 0) return;

    setError(null);

    for (const file of files) {
      if (file.type.startsWith('image/')) {
        try {
          const dataUrl = await compressImageFile(file);
          setAttachedImages((prev) => [...prev.slice(0, 3), { name: file.name, dataUrl }]);
        } catch (err) {
          setError(err instanceof Error ? err.message : 'Failed to read image');
        }
      } else if (file.size > 3_200_000) {
        setError(`"${file.name}" exceeds the 3.2 MB upload limit on Vercel.`);
      } else if (file.name.toLowerCase().endsWith('.pdf')) {
        setUploadingFile(true);
        try {
          const dataBase64 = await new Promise<string>((resolve, reject) => {
            const r = new FileReader();
            r.onload = () => resolve(String(r.result || ''));
            r.onerror = () => reject(new Error('Failed to read PDF'));
            r.readAsDataURL(file);
          });
          const res = await apiRequest<{ document: KnowledgeDocument }>('/api/documents/pdf', {
            method: 'POST',
            body: JSON.stringify({
              title: file.name.replace(/\.pdf$/i, '').replace(/[-_]+/g, ' '),
              filename: file.name,
              tag: 'PDF',
              dataBase64,
            }),
          });
          setDocuments((prev) => [res.document, ...prev]);
          setUseRag(true);
          setAttachedFiles((prev) => [
            ...prev,
            { id: res.document.id, name: res.document.filename, chunks: res.document.chunkCount },
          ]);
        } catch (err) {
          setError(err instanceof Error ? err.message : 'PDF upload failed');
        } finally {
          setUploadingFile(false);
        }
      } else {
        setUploadingFile(true);
        try {
          const text = await file.text();
          const res = await apiRequest<{ document: KnowledgeDocument }>('/api/documents', {
            method: 'POST',
            body: JSON.stringify({
              title: file.name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' '),
              filename: file.name,
              tag: 'Chat Upload',
              content: text,
            }),
          });
          setDocuments((prev) => [res.document, ...prev]);
          setUseRag(true);
          setAttachedFiles((prev) => [
            ...prev,
            { id: res.document.id, name: res.document.filename, chunks: res.document.chunkCount },
          ]);
        } catch (err) {
          setError(err instanceof Error ? err.message : 'File upload failed');
        } finally {
          setUploadingFile(false);
        }
      }
    }
  }

  async function sendMessage(text: string) {
    const trimmed = text.trim();
    if ((!trimmed && attachedImages.length === 0) || sending || uploadingFile || viewingMemberChat) return;
    setError(null);
    const imagesToSend = [...attachedImages];
    const filesToSend = [...attachedFiles];
    setInput('');
    setAttachedImages([]);
    setAttachedFiles([]);
    adjustHeight(true);
    setThinkingLabel(
      imagesToSend.length > 0
        ? 'Analyzing image'
        : filesToSend.length > 0
          ? 'Reading your files'
          : 'Thinking',
    );
    // Show the user's message immediately so Enter feels instant instead of lagging
    setPendingUserMsg({
      id: `pending-${Date.now()}`,
      role: 'user',
      content: trimmed || 'Analyze the attached image(s).',
      images: imagesToSend.length > 0 ? imagesToSend : undefined,
      createdAt: new Date().toISOString(),
    });
    setSending(true);
    setView('chat');

    try {
      const recentHistory = (activeSession?.messages ?? []).slice(-16).map((m) => ({
        role: m.role,
        content: m.content,
      }));
      const res = await apiRequest<{
        session: ChatSession;
        reply: ChatMessage;
        providers: PublicLlmProvider[];
      }>('/api/chat', {
        method: 'POST',
        body: JSON.stringify({
          sessionId: activeSessionId,
          message: trimmed,
          images: imagesToSend,
          history: recentHistory,
          personaId: selectedPersonaId,
          useRag,
          providerId: selectedProviderId || null,
        }),
      });

      setPendingUserMsg(null);
      setSessions((prev) => {
        const existing = prev.find((s) => s.id === res.session.id);
        let updatedSession = res.session;
        // Preserve full local message history if a Vercel cold start only had the last 16 turns
        if (existing && existing.messages.length + 2 > res.session.messages.length) {
          const newTail = res.session.messages.slice(-2);
          updatedSession = {
            ...res.session,
            title: existing.title,
            messages: [...existing.messages, ...newTail],
          };
        }
        const next = existing
          ? prev.map((s) => (s.id === updatedSession.id ? updatedSession : s))
          : [updatedSession, ...prev];
        next.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
        saveSessionsLocal(authRole, next);
        return next;
      });
      setActiveSessionId(res.session.id);
      setProviders(res.providers);
    } catch (err) {
      setPendingUserMsg(null);
      setInput(trimmed);
      setAttachedImages(imagesToSend);
      setAttachedFiles(filesToSend);
      setError(err instanceof Error ? err.message : 'Message failed');
    } finally {
      setSending(false);
    }
  }

  async function deleteSession(id: string) {
    try {
      await apiRequest(`/api/sessions/${id}`, { method: 'DELETE' });
      setSessions((prev) => {
        const next = prev.filter((s) => s.id !== id);
        saveSessionsLocal(authRole, next);
        return next;
      });
      setMemberSessions((prev) => prev.filter((s) => s.id !== id));
      if (activeSessionId === id) setActiveSessionId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed');
    }
  }

  function handleFormSubmit(e: FormEvent) {
    e.preventDefault();
    void sendMessage(input);
  }

  async function handlePaste(e: ClipboardEvent<HTMLTextAreaElement>) {
    const items = Array.from(e.clipboardData?.items ?? []);
    const imgFiles = items
      .filter((it) => it.kind === 'file' && it.type.startsWith('image/'))
      .map((it) => it.getAsFile())
      .filter((f): f is File => f !== null);
    if (imgFiles.length === 0) return;
    e.preventDefault();
    for (const file of imgFiles) {
      try {
        const dataUrl = await compressImageFile(file);
        setAttachedImages((prev) => [...prev.slice(0, 3), { name: file.name || 'pasted-image.png', dataUrl }]);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to paste image');
      }
    }
  }

  function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void sendMessage(input);
    }
  }

  // Shared modern frosted composer (used both centered in Ruixen Moon hero and docked at bottom)
  const composerBox = (
    <form onSubmit={handleFormSubmit} className="w-full max-w-[820px] mx-auto">
      <div
        className="relative rounded-2xl border border-[var(--border-strong)] backdrop-blur-xl shadow-[0_6px_24px_rgba(0,0,0,0.08)] transition-colors focus-within:border-[var(--muted)]"
        style={{ backgroundColor: 'var(--glass)' }}
      >
        {/* Attached Image Thumbnails & Indexed File Chips (Claude / ChatGPT style) */}
        {attachedImages.length > 0 || attachedFiles.length > 0 ? (
          <div className="flex flex-wrap items-center gap-2 px-4 pt-3.5">
            {attachedImages.map((img, idx) => (
              <div key={`${img.name}-${idx}`} className="relative group">
                <img
                  src={img.dataUrl}
                  alt={img.name}
                  className="h-14 w-14 object-cover rounded-xl border border-[var(--border-strong)]"
                />
                <button
                  type="button"
                  onClick={() => setAttachedImages((prev) => prev.filter((_, i) => i !== idx))}
                  className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-black text-white flex items-center justify-center cursor-pointer"
                  aria-label="Remove image"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            ))}
            {attachedFiles.map((f) => (
              <div
                key={f.id}
                className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-[var(--surface-2)] border border-[var(--border)] text-[13px] text-[var(--text)]"
              >
                <FileText className="w-3.5 h-3.5 text-[var(--muted)] shrink-0" />
                <span className="max-w-[200px] truncate font-medium">{f.name}</span>
                <span className="text-[12px] font-mono text-[var(--muted)]">RAG ready</span>
                <button
                  type="button"
                  onClick={() => setAttachedFiles((prev) => prev.filter((item) => item.id !== f.id))}
                  className="text-[var(--muted)] hover:text-[var(--text)] cursor-pointer"
                  aria-label="Dismiss file chip"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        ) : null}

        <textarea
          ref={textareaRef}
          value={input}
          onChange={(e) => {
            setInput(e.target.value);
            adjustHeight();
          }}
          onKeyDown={handleKeyDown}
          onPaste={(e) => void handlePaste(e)}
          placeholder={
            listening
              ? 'Listening... speak now'
              : 'Type your request, attach a PDF/image, or use voice...'
          }
          className="w-full px-5 pt-4 pb-2 resize-none border-none bg-transparent text-[var(--text)] text-[16px] placeholder:text-[var(--muted)] focus:outline-none min-h-[52px] leading-relaxed"
          style={{ overflowY: 'auto' }}
        />

        {/* Bottom Controls Bar — ChatGPT / Claude / DeepSeek / Gemini Style */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 pb-3 pt-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={uploadingFile}
              title="Attach PDF, Image, or Code/Text file"
              className="h-9 px-2.5 rounded-xl text-[var(--muted)] hover:text-[var(--text)] hover:bg-[var(--surface-2)] flex items-center gap-1.5 text-[14px] transition-colors cursor-pointer"
            >
              <Paperclip className="w-[18px] h-[18px]" strokeWidth={1.75} />
              <span className="hidden sm:inline">{uploadingFile ? 'Uploading...' : 'Attach'}</span>
            </button>

            <button
              type="button"
              onClick={toggleVoiceInput}
              title={listening ? 'Stop voice input' : 'Voice input (Mic)'}
              className={`h-9 w-9 rounded-xl flex items-center justify-center transition-colors cursor-pointer ${
                listening
                  ? 'bg-red-500/20 text-red-400 border border-red-500/40'
                  : 'text-[var(--muted)] hover:text-[var(--text)] hover:bg-[var(--surface-2)]'
              }`}
            >
              {listening ? <MicOff className="w-[18px] h-[18px]" /> : <Mic className="w-[18px] h-[18px]" />}
            </button>

            {isOwner ? (
              <select
                aria-label="LLM Model"
                value={selectedProviderId}
                onChange={(e) => setSelectedProviderId(e.target.value)}
                className="h-9 px-2.5 rounded-xl bg-[var(--surface-2)] border border-[var(--border)] text-[13px] font-medium text-[var(--text)] focus:outline-none cursor-pointer max-w-[190px]"
              >
                <option value="">Auto Failover</option>
                {providers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            ) : null}

            <select
              aria-label="AI Mode"
              value={selectedPersonaId}
              onChange={(e) => setSelectedPersonaId(e.target.value)}
              className="h-9 px-2.5 rounded-xl bg-[var(--surface-2)] border border-[var(--border)] text-[13px] font-medium text-[var(--muted)] hover:text-[var(--text)] focus:outline-none cursor-pointer max-w-[170px]"
            >
              {personas.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={() => setUseRag((prev) => !prev)}
              className={`h-9 px-3 rounded-xl border text-[13px] font-medium flex items-center gap-1.5 transition-colors cursor-pointer ${
                useRag
                  ? 'bg-[var(--accent-soft)] border-[var(--border-strong)] text-[var(--text)]'
                  : 'bg-transparent border-[var(--border)] text-[var(--muted)]'
              }`}
            >
              <BookOpen className="w-3.5 h-3.5" strokeWidth={1.75} />
              <span>RAG {useRag ? `(${documents.length})` : 'Off'}</span>
            </button>
          </div>

          <button
            type="submit"
            disabled={sending || uploadingFile || (!input.trim() && attachedImages.length === 0)}
            aria-label="Send"
            className="h-10 w-10 rounded-xl bg-[var(--accent)] text-[var(--accent-ink)] disabled:opacity-35 hover:opacity-90 flex items-center justify-center shrink-0 transition-opacity cursor-pointer"
          >
            <ArrowUp className="w-5 h-5" strokeWidth={2} />
          </button>
        </div>
      </div>
    </form>
  );

  if (loading) {
    return (
      <div className="min-h-screen bg-[var(--bg)] flex items-center justify-center text-[16px] text-[var(--muted)]">
        Loading Abdul Wasay AI...
      </div>
    );
  }

  // Guest Invite Flow: isolated strictly to the shared Agent Room
  if (inviteTokenFromUrl) {
    if (!guestInviteValid) {
      return (
        <div className="min-h-screen bg-[var(--bg)] text-[var(--text)] flex items-center justify-center p-6">
          <div className="max-w-[420px] w-full bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-8 text-center space-y-3">
            <img src={logoSrc} alt="AW AI" className="h-14 mx-auto rounded-xl border border-[var(--border)]" />
            <h1 className="text-[22px] font-semibold">Invite link expired or invalid</h1>
            <p className="text-[15px] text-[var(--muted)]">Ask Abdul Wasay for a fresh invite link.</p>
          </div>
        </div>
      );
    }

    if (!guestJoinedName) {
      return (
        <div className="min-h-screen bg-[var(--bg)] text-[var(--text)] flex items-center justify-center p-6">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const clean = guestNameDraft.trim();
              if (clean) {
                try {
                  localStorage.setItem('aw_ai_guest_name', clean);
                } catch {
                  // ignore
                }
                setGuestJoinedName(clean);
              }
            }}
            className="max-w-[420px] w-full bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-8 space-y-5"
          >
            <div className="flex items-center justify-between gap-2">
              <img src={logoSrc} alt="AW AI" className="h-14 rounded-xl border border-[var(--border)]" />
              <button
                type="button"
                onClick={toggleTheme}
                className="h-9 px-3 rounded-lg bg-[var(--surface-2)] border border-[var(--border)] text-[13px] font-medium text-[var(--text)] flex items-center gap-1.5 cursor-pointer"
                aria-label="Toggle theme"
              >
                {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
                <span>{theme === 'dark' ? 'Light' : 'Dark'}</span>
              </button>
            </div>
            <div>
              <h1 className="text-[24px] font-semibold">Join Abdul Wasay’s AI Agent Room</h1>
              <p className="text-[15px] text-[var(--muted)] mt-1">
                Enter your name to collaborate live with Abdul Wasay and his AI agents.
              </p>
            </div>
            <input
              type="text"
              required
              value={guestNameDraft}
              onChange={(e) => setGuestNameDraft(e.target.value)}
              placeholder="Your name"
              className="w-full h-12 px-4 rounded-xl bg-[var(--bg)] border border-[var(--border-strong)] text-[16px] text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
            />
            <button
              type="submit"
              disabled={!guestNameDraft.trim()}
              className="w-full h-12 rounded-xl bg-[var(--accent)] text-[var(--accent-ink)] text-[16px] font-semibold hover:opacity-90 cursor-pointer disabled:opacity-40"
            >
              Join Agent Room
            </button>
            <button
              type="button"
              onClick={() => {
                if (typeof window !== 'undefined' && window.location.search.includes('invite=')) {
                  window.history.replaceState({}, '', window.location.pathname);
                }
                setInviteTokenFromUrl(null);
              }}
              className="w-full text-[13.5px] text-[var(--muted)] hover:text-[var(--text)] cursor-pointer text-center"
            >
              Have a member or owner password? Sign in directly
            </button>
          </form>
        </div>
      );
    }

    return (
      <div className="h-screen bg-[var(--bg)] text-[var(--text)] flex flex-col">
        <Suspense fallback={<div className="p-8 text-[15px] text-[var(--muted)]">Loading...</div>}>
          <AgentRoomView
            messages={agentRoom}
            initialRooms={agentRooms}
            initialParticipants={roomMembers}
            docCount={documents.length}
            theme={theme}
            onToggleTheme={toggleTheme}
            guestMode={{ token: inviteTokenFromUrl, name: guestJoinedName }}
            onMessagesChange={setAgentRoom}
            onDirectLoginSuccess={handleDirectLoginSuccess}
          />
        </Suspense>
      </div>
    );
  }

  // Owner Sign-In Gate (keeps API keys, private chats, and email locked on Vercel)
  if (!ownerAuthed) {
    return (
      <div className="min-h-screen moon-hero-bg text-[var(--text)] flex items-center justify-center p-6">
        <form
          onSubmit={handleOwnerLogin}
          className="max-w-[420px] w-full rounded-2xl border border-[var(--border-strong)] backdrop-blur-xl p-8 space-y-6 shadow-[0_12px_40px_rgba(0,0,0,0.22)]"
          style={{ backgroundColor: 'var(--glass)' }}
        >
          <div className="flex items-center justify-between">
            <img src={logoSrc} alt="AW AI" className="h-14 rounded-xl border border-[var(--border)]" />
            <button
              type="button"
              onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
              className="h-10 w-10 rounded-xl bg-[var(--surface-2)] border border-[var(--border)] flex items-center justify-center cursor-pointer"
              aria-label="Toggle theme"
            >
              {theme === 'dark' ? <Sun className="w-[18px] h-[18px]" /> : <Moon className="w-[18px] h-[18px]" />}
            </button>
          </div>
          <div>
            <h1 className="text-[26px] font-semibold tracking-[-0.02em]">Abdul Wasay AI</h1>
            <p className="text-[15px] text-[var(--muted)] mt-1">
              {loginTab === 'user'
                ? 'Enter your name to open chat, Agent Room, Namaz times & GitHub.'
                : 'Enter your owner password to unlock API keys, email & admin controls.'}
            </p>
          </div>

          <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-[var(--surface-2)] border border-[var(--border)]">
            <button
              type="button"
              onClick={() => {
                setLoginTab('user');
                setAuthError(null);
              }}
              className={`h-9 rounded-lg text-[14px] font-medium transition-colors cursor-pointer ${
                loginTab === 'user'
                  ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                  : 'text-[var(--muted)] hover:text-[var(--text)]'
              }`}
            >
              Continue as User
            </button>
            <button
              type="button"
              onClick={() => {
                setLoginTab('owner');
                setAuthError(null);
              }}
              className={`h-9 rounded-lg text-[14px] font-medium transition-colors cursor-pointer ${
                loginTab === 'owner'
                  ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                  : 'text-[var(--muted)] hover:text-[var(--text)]'
              }`}
            >
              Owner Login
            </button>
          </div>

          <div className="space-y-3">
            {loginTab === 'user' ? (
              <input
                type="text"
                required
                autoFocus
                value={loginName}
                onChange={(e) => setLoginName(e.target.value)}
                placeholder="Enter your name"
                className="w-full h-12 px-4 rounded-xl bg-[var(--bg)] border border-[var(--border-strong)] text-[16px] text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
              />
            ) : (
              <input
                type="password"
                required
                autoFocus
                value={ownerPass}
                onChange={(e) => setOwnerPass(e.target.value)}
                placeholder="Owner password"
                className="w-full h-12 px-4 rounded-xl bg-[var(--bg)] border border-[var(--border-strong)] text-[16px] text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
              />
            )}
            {authError ? (
              <div className="text-[14px] text-red-400 bg-red-500/10 border border-red-500/25 rounded-xl px-3.5 py-2">
                {authError}
              </div>
            ) : null}
          </div>
          <button
            type="submit"
            disabled={signingIn || (loginTab === 'user' ? !loginName.trim() : !ownerPass.trim())}
            className="w-full h-12 rounded-xl bg-[var(--accent)] text-[var(--accent-ink)] text-[16px] font-semibold hover:opacity-90 disabled:opacity-40 flex items-center justify-center gap-2 cursor-pointer"
          >
            {loginTab === 'owner' ? <Lock className="w-4 h-4" /> : null}
            <span>
              {signingIn
                ? 'Entering...'
                : loginTab === 'user'
                  ? 'Enter Workspace'
                  : 'Unlock Owner Workspace'}
            </span>
          </button>
        </form>
      </div>
    );
  }

  return (
    <div className="h-screen bg-[var(--bg)] text-[var(--text)] flex overflow-hidden">
      {/* Hidden global file/image pickers */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept=".pdf,image/*,.txt,.md,.ts,.tsx,.js,.jsx,.py,.json,.csv,.html,.css"
        onChange={(e) => void handleAttachFiles(e)}
        className="hidden"
      />
      <input
        ref={imageInputRef}
        type="file"
        multiple
        accept="image/*"
        onChange={(e) => void handleAttachFiles(e)}
        className="hidden"
      />

      {/* Mobile Sidebar Backdrop */}
      {mobileMenuOpen ? (
        <div
          onClick={() => setMobileMenuOpen(false)}
          className="fixed inset-0 z-30 bg-black/50 md:hidden"
        />
      ) : null}

      {/* Sidebar */}
      <aside
        className={`fixed md:static inset-y-0 left-0 z-40 w-[272px] shrink-0 border-r border-[var(--border)] bg-[var(--surface)] flex flex-col transition-transform duration-200 md:translate-x-0 ${
          mobileMenuOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="p-4 border-b border-[var(--border)] flex items-center justify-between gap-2 shrink-0">
          <button
            type="button"
            onClick={() => {
              setActiveSessionId(null);
              setView('chat');
            }}
            className="flex items-center gap-2.5 min-w-0 cursor-pointer text-left"
          >
            <img
              src={logoSrc}
              alt="AW AI Logo"
              className="h-11 w-auto rounded-lg border border-[var(--border)] shrink-0"
            />
          </button>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
              title={theme === 'dark' ? 'Switch to Light theme' : 'Switch to Dark theme'}
              className="h-10 w-10 rounded-xl bg-[var(--surface-2)] border border-[var(--border)] text-[var(--text)] flex items-center justify-center hover:opacity-90 cursor-pointer"
            >
              {theme === 'dark' ? <Sun className="w-[18px] h-[18px]" /> : <Moon className="w-[18px] h-[18px]" />}
            </button>
            <button
              type="button"
              onClick={handleOwnerLogout}
              title="Lock workspace (Sign out)"
              className="h-10 w-10 rounded-xl bg-[var(--surface-2)] border border-[var(--border)] text-[var(--muted)] hover:text-red-400 flex items-center justify-center cursor-pointer"
            >
              <LogOut className="w-[17px] h-[17px]" />
            </button>
          </div>
        </div>

        <div className="p-4 shrink-0">
          <button
            type="button"
            onClick={() => {
              setActiveSessionId(null);
              setView('chat');
              setMobileMenuOpen(false);
            }}
            className="w-full h-11 px-4 rounded-xl bg-[var(--accent)] text-[var(--accent-ink)] text-[15px] font-semibold hover:opacity-90 flex items-center justify-center gap-2 transition-opacity cursor-pointer"
          >
            <Plus className="w-[18px] h-[18px]" strokeWidth={2} />
            <span>New chat</span>
          </button>
        </div>

        {/* Chat History */}
        <div className="flex-1 overflow-y-auto px-3 pb-3 space-y-1">
          <div className="px-3 py-1.5 text-[13px] font-medium text-[var(--muted)]">Recent chats</div>
          {sessions.length === 0 ? (
            <div className="px-3 py-3 text-[14px] text-[var(--muted)] opacity-70">No chats yet</div>
          ) : (
            sessions.map((s) => {
              const selected = view === 'chat' && s.id === activeSessionId;
              return (
                <div
                  key={s.id}
                  onClick={() => {
                    setActiveSessionId(s.id);
                    setSelectedPersonaId(s.personaId);
                    setUseRag(s.useRag);
                    setView('chat');
                    setMobileMenuOpen(false);
                  }}
                  className={`group flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl text-[15px] transition-colors cursor-pointer ${
                    selected
                      ? 'bg-[var(--surface-2)] text-[var(--text)] font-medium border border-[var(--border-strong)]'
                      : 'text-[var(--muted)] hover:bg-[var(--surface-2)]/60 hover:text-[var(--text)] border border-transparent'
                  }`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <MessageSquare className="w-4 h-4 shrink-0 opacity-70" strokeWidth={1.75} />
                    <span className="truncate">{s.title}</span>
                  </span>
                  <button
                    type="button"
                    aria-label="Delete chat"
                    onClick={(e) => {
                      e.stopPropagation();
                      void deleteSession(s.id);
                    }}
                    className="opacity-0 group-hover:opacity-100 text-[var(--muted)] hover:text-red-400 cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" strokeWidth={1.75} />
                  </button>
                </div>
              );
            })
          )}

          {isOwner && memberSessions.length > 0 ? (
            <div className="pt-4 space-y-1">
              <div className="px-3 py-1.5 text-[13px] font-medium text-[var(--muted)] flex items-center justify-between">
                <span>Member chats</span>
                <span className="font-mono text-[12px] tabular-nums">{memberSessions.length}</span>
              </div>
              {memberSessions.map((s) => {
                const selected = view === 'chat' && s.id === activeSessionId;
                return (
                  <div
                    key={s.id}
                    onClick={() => {
                      setActiveSessionId(s.id);
                      setView('chat');
                      setMobileMenuOpen(false);
                    }}
                    className={`group flex items-center justify-between gap-2 px-3 py-2 rounded-xl text-[14px] transition-colors cursor-pointer ${
                      selected
                        ? 'bg-[var(--surface-2)] text-[var(--text)] font-medium border border-[var(--border-strong)]'
                        : 'text-[var(--muted)] hover:bg-[var(--surface-2)]/60 hover:text-[var(--text)] border border-transparent'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="text-[11px] font-mono px-1.5 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--text)] shrink-0">
                          {s.memberName || 'Member'}
                        </span>
                        <span className="truncate">{s.title}</span>
                      </div>
                    </div>
                    <button
                      type="button"
                      aria-label="Delete member chat"
                      onClick={(e) => {
                        e.stopPropagation();
                        void deleteSession(s.id);
                      }}
                      className="opacity-0 group-hover:opacity-100 text-[var(--muted)] hover:text-red-400 cursor-pointer shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" strokeWidth={1.75} />
                    </button>
                  </div>
                );
              })}
            </div>
          ) : null}
        </div>

        {/* Workspace Navigation */}
        <div className="p-3 border-t border-[var(--border)] space-y-1 shrink-0" onClick={() => setMobileMenuOpen(false)}>
          <button
            type="button"
            onClick={() => setView('agents')}
            className={`w-full h-11 px-3.5 rounded-xl flex items-center justify-between text-[15px] font-medium transition-colors cursor-pointer ${
              view === 'agents'
                ? 'bg-[var(--surface-2)] text-[var(--text)]'
                : 'text-[var(--muted)] hover:bg-[var(--surface-2)]/60 hover:text-[var(--text)]'
            }`}
          >
            <span className="flex items-center gap-3">
              <Users className="w-[18px] h-[18px]" strokeWidth={1.75} />
              <span>Agent Room</span>
            </span>
            <span className="text-[13px] font-mono tabular-nums">3</span>
          </button>

          <button
            type="button"
            onClick={() => setView('namaz')}
            className={`w-full h-11 px-3.5 rounded-xl flex items-center justify-between text-[15px] font-medium transition-colors cursor-pointer ${
              view === 'namaz'
                ? 'bg-[var(--surface-2)] text-[var(--text)]'
                : 'text-[var(--muted)] hover:bg-[var(--surface-2)]/60 hover:text-[var(--text)]'
            }`}
          >
            <span className="flex items-center gap-3">
              <Clock className="w-[18px] h-[18px]" strokeWidth={1.75} />
              <span>Namaz & Hadith</span>
            </span>
            <span className="text-[12px] font-mono text-emerald-500">KHI</span>
          </button>

          <button
            type="button"
            onClick={() => setView('github')}
            className={`w-full h-11 px-3.5 rounded-xl flex items-center justify-between text-[15px] font-medium transition-colors cursor-pointer ${
              view === 'github'
                ? 'bg-[var(--surface-2)] text-[var(--text)]'
                : 'text-[var(--muted)] hover:bg-[var(--surface-2)]/60 hover:text-[var(--text)]'
            }`}
          >
            <span className="flex items-center gap-3">
              <GitBranch className="w-[18px] h-[18px]" strokeWidth={1.75} />
              <span>GitHub & Repos</span>
            </span>
            <span
              className={`w-2.5 h-2.5 rounded-full ${
                githubAccount.connected ? 'bg-emerald-500' : 'bg-[var(--border-strong)]'
              }`}
            />
          </button>

          {isOwner ? (
            <button
              type="button"
              onClick={() => setView('email')}
              className={`w-full h-11 px-3.5 rounded-xl flex items-center justify-between text-[15px] font-medium transition-colors cursor-pointer ${
                view === 'email'
                  ? 'bg-[var(--surface-2)] text-[var(--text)]'
                  : 'text-[var(--muted)] hover:bg-[var(--surface-2)]/60 hover:text-[var(--text)]'
              }`}
            >
              <span className="flex items-center gap-3">
                <Mail className="w-[18px] h-[18px]" strokeWidth={1.75} />
                <span>AI Email</span>
              </span>
              <span
                className={`w-2.5 h-2.5 rounded-full ${
                  emailConfig.hasCredentials ? 'bg-emerald-500' : 'bg-amber-500'
                }`}
              />
            </button>
          ) : null}

          <button
            type="button"
            onClick={() => setView('files')}
            className={`w-full h-11 px-3.5 rounded-xl flex items-center justify-between text-[15px] font-medium transition-colors cursor-pointer ${
              view === 'files'
                ? 'bg-[var(--surface-2)] text-[var(--text)]'
                : 'text-[var(--muted)] hover:bg-[var(--surface-2)]/60 hover:text-[var(--text)]'
            }`}
          >
            <span className="flex items-center gap-3">
              <FileText className="w-[18px] h-[18px]" strokeWidth={1.75} />
              <span>My Files (PDF / RAG)</span>
            </span>
            <span className="text-[13px] font-mono tabular-nums">{documents.length}</span>
          </button>

          <button
            type="button"
            onClick={() => setView('workflows')}
            className={`w-full h-11 px-3.5 rounded-xl flex items-center justify-between text-[15px] font-medium transition-colors cursor-pointer ${
              view === 'workflows'
                ? 'bg-[var(--surface-2)] text-[var(--text)]'
                : 'text-[var(--muted)] hover:bg-[var(--surface-2)]/60 hover:text-[var(--text)]'
            }`}
          >
            <span className="flex items-center gap-3">
              <Zap className="w-[18px] h-[18px]" strokeWidth={1.75} />
              <span>Automations</span>
            </span>
            <span className="text-[13px] font-mono tabular-nums">{workflows.length}</span>
          </button>

          {isOwner ? (
            <button
              type="button"
              onClick={() => setView('models')}
              className={`w-full h-11 px-3.5 rounded-xl flex items-center justify-between text-[15px] font-medium transition-colors cursor-pointer ${
                view === 'models'
                  ? 'bg-[var(--surface-2)] text-[var(--text)]'
                  : 'text-[var(--muted)] hover:bg-[var(--surface-2)]/60 hover:text-[var(--text)]'
              }`}
            >
              <span className="flex items-center gap-3">
                <Cpu className="w-[18px] h-[18px]" strokeWidth={1.75} />
                <span>Models & API Keys</span>
              </span>
              <span
                className={`w-2.5 h-2.5 rounded-full ${
                  hasLiveProvider ? 'bg-emerald-500' : 'bg-amber-500'
                }`}
              />
            </button>
          ) : null}
        </div>
      </aside>

      {/* Main Stage */}
      <main className="flex-1 min-w-0 flex flex-col overflow-hidden">
        {/* Mobile Top Bar */}
        <div className="md:hidden h-14 px-4 border-b border-[var(--border)] bg-[var(--surface)] flex items-center justify-between shrink-0">
          <button
            type="button"
            onClick={() => setMobileMenuOpen(true)}
            aria-label="Open menu"
            className="h-9 w-9 rounded-xl bg-[var(--surface-2)] border border-[var(--border)] flex items-center justify-center cursor-pointer"
          >
            <Menu className="w-5 h-5" />
          </button>
          <img src={logoSrc} alt="AW AI" className="h-8 w-auto rounded-lg" />
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={toggleTheme}
              aria-label="Toggle theme"
              className="h-9 w-9 rounded-xl bg-[var(--surface-2)] border border-[var(--border)] flex items-center justify-center cursor-pointer"
            >
              {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveSessionId(null);
                setView('chat');
              }}
              aria-label="New chat"
              className="h-9 w-9 rounded-xl bg-[var(--accent)] text-[var(--accent-ink)] flex items-center justify-center cursor-pointer"
            >
              <Plus className="w-4 h-4" />
            </button>
          </div>
        </div>
        <Suspense fallback={<div className="p-8 text-[15px] text-[var(--muted)]">Loading...</div>}>
          {view === 'agents' ? (
            <AgentRoomView
              messages={agentRoom}
              initialRooms={agentRooms}
              initialParticipants={roomMembers}
              docCount={documents.length}
              invites={invites}
              isOwner={isOwner}
              currentUserName={authUserName}
              theme={theme}
              onToggleTheme={toggleTheme}
              onMessagesChange={setAgentRoom}
              onInvitesChange={setInvites}
              onDirectLoginSuccess={handleDirectLoginSuccess}
            />
          ) : null}

          {view === 'namaz' ? (
            <div className="flex-1 overflow-y-auto">
              <NamazView isOwner={isOwner} />
            </div>
          ) : null}

          {view === 'github' ? (
            <div className="flex-1 overflow-y-auto">
              <GitHubView
                account={githubAccount}
                onAccountChange={setGithubAccount}
                onDocumentAdded={(doc) => setDocuments((prev) => [doc, ...prev])}
              />
            </div>
          ) : null}

          {isOwner && view === 'email' ? (
            <div className="flex-1 overflow-y-auto">
              <EmailView
                config={emailConfig}
                logs={emailLogs}
                onConfigChange={setEmailConfig}
                onLogsChange={setEmailLogs}
              />
            </div>
          ) : null}

          {view === 'files' ? (
            <div className="flex-1 overflow-y-auto">
              <FilesRagView documents={documents} isOwner={isOwner} onDocumentsChange={setDocuments} />
            </div>
          ) : null}

          {view === 'workflows' ? (
            <div className="flex-1 overflow-y-auto">
              <WorkflowsView workflows={workflows} isOwner={isOwner} onWorkflowsChange={setWorkflows} />
            </div>
          ) : null}

          {isOwner && view === 'models' ? (
            <div className="flex-1 overflow-y-auto">
              <ModelsView providers={providers} onProvidersChange={setProviders} />
            </div>
          ) : null}
        </Suspense>

        {view === 'chat' ? (
          isEmptyChat ? (
            /* Ruixen Moon Centered Hero Empty State */
            <div className="flex-1 moon-hero-bg flex flex-col items-center justify-center px-6 py-10 overflow-y-auto">
              <div className="w-full max-w-[820px] flex flex-col items-center">
                <img
                  src={logoSrc}
                  alt="AW AI"
                  className="h-20 w-auto rounded-2xl border border-[var(--border-strong)] shadow-lg mb-5"
                />
                <h1 className="text-[36px] sm:text-[42px] font-semibold text-[var(--text)] tracking-[-0.03em] text-center">
                  {greeting.headline}
                </h1>
                <p className="mt-2 text-[17px] text-[var(--muted)] text-center mb-8">
                  {greeting.subtitle}
                </p>

                {error ? (
                  <div className="w-full mb-4 text-[14px] text-red-400 bg-red-500/10 border border-red-500/25 rounded-xl px-4 py-2.5">
                    {error}
                  </div>
                ) : null}

                {composerBox}

                {/* Ruixen Moon Quick Action Pills */}
                <div className="flex items-center justify-center flex-wrap gap-2.5 mt-7">
                  {QUICK_ACTIONS.map((item) => {
                    const Icon = item.icon;
                    return (
                      <button
                        key={item.label}
                        type="button"
                        onClick={() => {
                          if (item.action === 'upload-doc') {
                            fileInputRef.current?.click();
                          } else if (item.action === 'upload-img') {
                            imageInputRef.current?.click();
                          } else if (item.prompt) {
                            void sendMessage(item.prompt);
                          }
                        }}
                        className="flex items-center gap-2 px-4 py-2 rounded-full border border-[var(--border-strong)] bg-[var(--glass)] backdrop-blur-md text-[14px] font-medium text-[var(--muted)] hover:text-[var(--text)] hover:border-[var(--accent)] transition-colors cursor-pointer"
                      >
                        <Icon className="w-4 h-4" strokeWidth={1.75} />
                        <span>{item.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          ) : (
            /* Active Conversation Thread */
            <div className="flex-1 flex flex-col min-h-0 bg-[var(--bg)]">
              <div className="flex-1 overflow-y-auto px-6 py-8">
                <div className="max-w-[820px] mx-auto space-y-7">
                  {displayedMessages.map((msg) => (
                    <div
                      key={msg.id}
                      className={`flex flex-col ${msg.role === 'user' ? 'items-end' : 'items-start'}`}
                    >
                      {msg.role === 'user' ? (
                        <div className="max-w-[84%] space-y-2.5 flex flex-col items-end">
                          {msg.images && msg.images.length > 0 ? (
                            <div className="flex flex-wrap gap-2 justify-end">
                              {msg.images.map((img, i) => (
                                <img
                                  key={`${img.name}-${i}`}
                                  src={img.dataUrl}
                                  alt={img.name}
                                  className="max-h-56 rounded-2xl border border-[var(--border-strong)]"
                                />
                              ))}
                            </div>
                          ) : null}
                          <div className="rounded-2xl px-5 py-3.5 bg-[var(--accent)] text-[var(--accent-ink)] text-[16px] leading-[1.6] whitespace-pre-wrap font-medium">
                            {msg.content}
                          </div>
                        </div>
                      ) : (
                        <div className="w-full space-y-3">
                          <div className="px-1 py-1">
                            <MarkdownText content={msg.content} />
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[var(--border)]">
                            <div className="flex flex-wrap items-center gap-2">
                              <button
                                type="button"
                                onClick={() => {
                                  navigator.clipboard?.writeText(msg.content).then(() => {
                                    setCopiedMsgId(msg.id);
                                    setTimeout(() => setCopiedMsgId(null), 1600);
                                  });
                                }}
                                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[13px] text-[var(--muted)] hover:text-[var(--text)] hover:bg-[var(--surface-2)] transition-colors cursor-pointer"
                              >
                                {copiedMsgId === msg.id ? (
                                  <>
                                    <Check className="w-3.5 h-3.5 text-emerald-500" />
                                    <span>Copied</span>
                                  </>
                                ) : (
                                  <>
                                    <Copy className="w-3.5 h-3.5" />
                                    <span>Copy</span>
                                  </>
                                )}
                              </button>

                              <button
                                type="button"
                                onClick={() => toggleSpeak(msg)}
                                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[13px] text-[var(--muted)] hover:text-[var(--text)] hover:bg-[var(--surface-2)] transition-colors cursor-pointer"
                              >
                                {speakingMsgId === msg.id ? (
                                  <>
                                    <VolumeX className="w-3.5 h-3.5" />
                                    <span>Stop</span>
                                  </>
                                ) : (
                                  <>
                                    <Volume2 className="w-3.5 h-3.5" />
                                    <span>Listen</span>
                                  </>
                                )}
                              </button>

                              {msg.citations && msg.citations.length > 0 ? (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setOpenSourcesId((prev) => (prev === msg.id ? null : msg.id))
                                  }
                                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[13px] text-[var(--muted)] hover:text-[var(--text)] hover:bg-[var(--surface-2)] transition-colors cursor-pointer"
                                >
                                  <BookOpen className="w-3.5 h-3.5" />
                                  <span>Sources ({msg.citations.length})</span>
                                  <ChevronDown
                                    className={`w-3.5 h-3.5 transition-transform ${
                                      openSourcesId === msg.id ? 'rotate-180' : ''
                                    }`}
                                  />
                                </button>
                              ) : null}
                            </div>
                          </div>

                          {msg.citations &&
                          msg.citations.length > 0 &&
                          openSourcesId === msg.id ? (
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                              {msg.citations.map((hit, i) => (
                                <div
                                  key={hit.chunkId}
                                  className="p-3.5 rounded-xl bg-[var(--surface)] border border-[var(--border)]"
                                >
                                  <div className="flex items-center justify-between gap-2 text-[14px]">
                                    <span className="font-semibold text-[var(--text)] truncate">
                                      [{i + 1}] {hit.documentTitle}
                                    </span>
                                    <span className="font-mono text-[13px] text-[var(--muted)] shrink-0 tabular-nums">
                                      {Math.round(hit.score * 100)}%
                                    </span>
                                  </div>
                                  <p className="text-[13.5px] text-[var(--muted)] mt-1 line-clamp-2 leading-relaxed">
                                    {hit.snippet}
                                  </p>
                                </div>
                              ))}
                            </div>
                          ) : null}
                        </div>
                      )}
                    </div>
                  ))}

                  {sending ? <ThinkingIndicator label={thinkingLabel} /> : null}

                  {error ? (
                    <div className="text-[14px] text-red-400 bg-red-500/10 border border-red-500/25 rounded-xl px-4 py-2.5">
                      {error}
                    </div>
                  ) : null}

                  <div ref={bottomRef} />
                </div>
              </div>

              <div className="px-6 py-4 border-t border-[var(--border)] bg-[var(--bg)] shrink-0">
                {viewingMemberChat ? (
                  <div className="max-w-[820px] mx-auto flex items-center justify-between gap-3 px-4 py-3 rounded-xl bg-[var(--surface)] border border-[var(--border)] text-[14px] text-[var(--muted)]">
                    <span>
                      Viewing <strong className="text-[var(--text)]">{activeSession?.memberName || 'Member'}</strong>’s saved conversation (read-only)
                    </span>
                    <button
                      type="button"
                      onClick={() => setActiveSessionId(null)}
                      className="px-3 py-1.5 rounded-lg bg-[var(--accent)] text-[var(--accent-ink)] text-[13px] font-medium cursor-pointer"
                    >
                      New chat
                    </button>
                  </div>
                ) : (
                  composerBox
                )}
              </div>
            </div>
          )
        ) : null}
      </main>

      {/* Global Karachi Namaz Auto-Call Modal */}
      {globalNamazCall ? (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div className="w-full max-w-[440px] rounded-2xl bg-[var(--surface)] border border-[var(--border-strong)] overflow-hidden shadow-2xl">
            {globalNamazCall.imageUrl ? (
              <div className="relative h-36 bg-[#0b1915]">
                <img
                  src={globalNamazCall.imageUrl}
                  alt={globalNamazCall.from}
                  className="w-full h-full object-cover"
                />
                <div className="absolute inset-0 bg-gradient-to-t from-black/75 via-black/25 to-transparent flex items-end p-4">
                  <div className="flex items-center gap-2 text-white">
                    <PhoneCall className="w-4 h-4 text-emerald-400" />
                    <span className="text-[12px] font-mono uppercase tracking-wide text-emerald-300">
                      Namaz Call Alert
                    </span>
                  </div>
                </div>
              </div>
            ) : null}
            <div className="p-6 text-center space-y-4">
              <div className="space-y-1">
                <h2 className="text-[20px] font-semibold text-[var(--text)]">
                  {globalNamazCall.from}
                </h2>
                <p className="text-[15.5px] text-[var(--text)] bg-[var(--surface-2)] border border-[var(--border)] rounded-xl px-4 py-2.5 mt-2">
                  {globalNamazCall.message}
                </p>
              </div>
              {globalNamazCall.hadith ? (
                <div className="text-left rounded-xl bg-[var(--bg)] border border-[var(--border)] p-4 space-y-2">
                  <p dir="rtl" className="text-[17px] leading-relaxed text-[var(--text)] text-right font-medium">
                    {globalNamazCall.hadith.arabic}
                  </p>
                  <p className="text-[13.5px] text-[var(--text)] leading-relaxed">
                    “{globalNamazCall.hadith.english}”
                  </p>
                  <p className="text-[13px] text-[var(--muted)] leading-relaxed">
                    {globalNamazCall.hadith.urdu}
                  </p>
                  <div className="flex items-center justify-between pt-1 text-[11.5px] font-mono text-[var(--muted)]">
                    <span>{globalNamazCall.hadith.reference}</span>
                    <a
                      href={globalNamazCall.hadith.sourceUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="underline text-[var(--text)]"
                    >
                      Islam360
                    </a>
                  </div>
                </div>
              ) : null}
              <button
                type="button"
                onClick={stopGlobalNamazCall}
                className="w-full h-11 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-[15px] font-semibold flex items-center justify-center gap-2 cursor-pointer"
              >
                <PhoneOff className="w-4 h-4" />
                <span>Got it · Stop Ringing</span>
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
