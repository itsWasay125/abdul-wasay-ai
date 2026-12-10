import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  ArrowUp,
  Bell,
  BellOff,
  BookOpen,
  Check,
  CheckCheck,
  Copy,
  Eye,
  EyeOff,
  Hash,
  History,
  Link2,
  Lock,
  LogIn,
  MessageCircle,
  Moon,
  PanelLeft,
  PhoneCall,
  PhoneOff,
  Plus,
  Sun,
  Trash2,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { apiRequest } from '../api';
import { isIosSafariNotStandalone, subscribeToWebPush } from '../push';
import { EmojiPicker } from './EmojiPicker';
import { MarkdownText } from './MarkdownText';
import { ThinkingIndicator } from './ThinkingIndicator';
import type {
  AgentRoomMessage,
  AgentRoomSummary,
  KarachiNamazResponse,
  RoomBroadcastCall,
  RoomInvite,
  RoomParticipant,
} from '../types';

export type TargetAgentOption = 'planner' | 'coder' | 'reviewer' | 'none';
type AudienceMode = 'everyone' | 'only' | 'hide';

interface AgentRoomViewProps {
  messages: AgentRoomMessage[];
  initialRooms?: AgentRoomSummary[];
  initialParticipants?: RoomParticipant[];
  docCount: number;
  invites?: RoomInvite[];
  isOwner?: boolean;
  currentUserName?: string;
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  guestMode?: { token: string; name: string };
  onMessagesChange: (msgs: AgentRoomMessage[]) => void;
  onInvitesChange?: (invites: RoomInvite[]) => void;
  onDirectLoginSuccess?: (token: string, role: 'owner' | 'member', userName: string) => Promise<void>;
}

const DEFAULT_ROOM_ID = 'room-general';

const TARGET_TABS: ReadonlyArray<{ id: TargetAgentOption; label: string }> = [
  { id: 'planner', label: '@Planner' },
  { id: 'coder', label: '@Coder' },
  { id: 'reviewer', label: '@Reviewer' },
  { id: 'none', label: 'Team Only' },
];

function normName(s: string): string {
  return s.trim().toLowerCase();
}

function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function isRecentlyActive(lastSeenAt: string): boolean {
  const ts = Date.parse(lastSeenAt);
  if (!Number.isFinite(ts)) return false;
  return Date.now() - ts < 45 * 1000;
}

function messageSignature(list: AgentRoomMessage[]): string {
  if (list.length === 0) return '';
  return list.map((m) => `${m.id}:${m.seenBy?.length ?? 0}:${m.deleted ? 1 : 0}`).join(',');
}

// Soft 2-tone notification chime via Web Audio API (zero external audio files)
let sharedAudioCtx: AudioContext | null = null;
function playNotificationChime(): void {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    if (!sharedAudioCtx) sharedAudioCtx = new AudioCtx();
    if (sharedAudioCtx.state === 'suspended') {
      void sharedAudioCtx.resume();
    }
    const now = sharedAudioCtx.currentTime;
    const tones = [
      { freq: 659.25, start: 0, dur: 0.11 }, // E5
      { freq: 880, start: 0.09, dur: 0.16 }, // A5
    ];
    for (const t of tones) {
      const osc = sharedAudioCtx.createOscillator();
      const gain = sharedAudioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(t.freq, now + t.start);
      gain.gain.setValueAtTime(0.0001, now + t.start);
      gain.gain.exponentialRampToValueAtTime(0.12, now + t.start + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + t.start + t.dur);
      osc.connect(gain);
      gain.connect(sharedAudioCtx.destination);
      osc.start(now + t.start);
      osc.stop(now + t.start + t.dur + 0.02);
    }
  } catch {
    // Ignore if browser blocks audio before first user gesture
  }
}

// Classic dual-tone phone ring burst (440Hz + 480Hz) for Owner Broadcast Calls
function playPhoneRingBurst(): void {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    if (!sharedAudioCtx) sharedAudioCtx = new AudioCtx();
    if (sharedAudioCtx.state === 'suspended') {
      void sharedAudioCtx.resume();
    }
    const now = sharedAudioCtx.currentTime;
    const pulses = [
      { start: 0, dur: 0.35 },
      { start: 0.45, dur: 0.35 },
    ];
    for (const p of pulses) {
      for (const freq of [440, 480]) {
        const osc = sharedAudioCtx.createOscillator();
        const gain = sharedAudioCtx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now + p.start);
        gain.gain.setValueAtTime(0.0001, now + p.start);
        gain.gain.exponentialRampToValueAtTime(0.11, now + p.start + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + p.start + p.dur);
        osc.connect(gain);
        gain.connect(sharedAudioCtx.destination);
        osc.start(now + p.start);
        osc.stop(now + p.start + p.dur + 0.02);
      }
    }
  } catch {
    // Ignore if browser blocks audio before first gesture
  }
}

function showDesktopNotification(title: string, body: string): void {
  try {
    if (typeof window === 'undefined' || !('Notification' in window)) return;
    if (Notification.permission !== 'granted') return;
    const n = new Notification(title, {
      body: body.length > 96 ? `${body.slice(0, 93).trim()}...` : body,
      icon: '/aw-ai-logo-dark.svg',
      silent: true, // We already play our own crisp Web Audio chime
    });
    n.onclick = () => {
      window.focus();
      n.close();
    };
  } catch {
    // Ignore unsupported environments
  }
}

function loadSavedRoomSnapshot(userKey: string): {
  rooms: AgentRoomSummary[];
  messagesByRoom: Record<string, AgentRoomMessage[]>;
} {
  try {
    const raw = localStorage.getItem(`aw_ai_agent_rooms_${userKey}`);
    if (!raw) return { rooms: [], messagesByRoom: {} };
    const parsed = JSON.parse(raw) as {
      rooms?: AgentRoomSummary[];
      messagesByRoom?: Record<string, AgentRoomMessage[]>;
    };
    return {
      rooms: Array.isArray(parsed.rooms) ? parsed.rooms : [],
      messagesByRoom: parsed.messagesByRoom && typeof parsed.messagesByRoom === 'object' ? parsed.messagesByRoom : {},
    };
  } catch {
    return { rooms: [], messagesByRoom: {} };
  }
}

function saveRoomSnapshot(
  userKey: string,
  rooms: AgentRoomSummary[],
  cache: Map<string, AgentRoomMessage[]>,
): void {
  try {
    const messagesByRoom: Record<string, AgentRoomMessage[]> = {};
    for (const [id, list] of cache.entries()) {
      messagesByRoom[id] = list.slice(-150);
    }
    localStorage.setItem(
      `aw_ai_agent_rooms_${userKey}`,
      JSON.stringify({ rooms: rooms.slice(0, 40), messagesByRoom }),
    );
  } catch {
    // Ignore storage quota errors
  }
}

export function AgentRoomView({
  messages,
  initialRooms = [],
  initialParticipants = [],
  docCount,
  invites = [],
  isOwner = true,
  currentUserName,
  theme,
  onToggleTheme,
  guestMode,
  onMessagesChange,
  onInvitesChange,
  onDirectLoginSuccess,
}: AgentRoomViewProps) {
  const currentName = guestMode
    ? guestMode.name
    : currentUserName || (isOwner ? 'Abdul Wasay' : 'Member');
  const guestToken = guestMode?.token;
  const userStorageKey = normName(currentName) || 'guest';
  const savedSnapshot = useMemo(() => loadSavedRoomSnapshot(userStorageKey), [userStorageKey]);

  const [rooms, setRooms] = useState<AgentRoomSummary[]>(() =>
    initialRooms.length > 0
      ? initialRooms
      : savedSnapshot.rooms.length > 0
        ? savedSnapshot.rooms
        : [
            {
              id: DEFAULT_ROOM_ID,
              name: 'General',
              type: 'group',
              createdBy: 'Abdul Wasay',
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
              participantCount: 1,
              messageCount: messages.length,
            },
          ],
  );
  const [participants, setParticipants] = useState<RoomParticipant[]>(initialParticipants);
  const [activeRoomId, setActiveRoomId] = useState<string>(DEFAULT_ROOM_ID);
  const [roomMessages, setRoomMessages] = useState<AgentRoomMessage[]>(() =>
    messages.length > 0 ? messages : (savedSnapshot.messagesByRoom[DEFAULT_ROOM_ID] ?? []),
  );
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [soundEnabled, setSoundEnabled] = useState<boolean>(() => {
    try {
      return localStorage.getItem('aw_ai_room_sound') !== '0';
    } catch {
      return true;
    }
  });
  const [pushActive, setPushActive] = useState(false);
  const [pushHint, setPushHint] = useState<string | null>(null);
  const [liveAlert, setLiveAlert] = useState<{
    id: string;
    title: string;
    body: string;
    roomId?: string;
  } | null>(null);
  const alertTimerRef = useRef<number | null>(null);

  // Owner-only Broadcast Ring Call state + Incoming Call modal for all other users
  const [showRingDrawer, setShowRingDrawer] = useState(false);
  const [ringMessage, setRingMessage] = useState('Namaz ka time ho gaya hai');
  const [sendingRing, setSendingRing] = useState(false);
  const [incomingCall, setIncomingCall] = useState<RoomBroadcastCall | null>(null);
  const handledCallIdsRef = useRef<Set<string>>(new Set());
  const ringIntervalRef = useRef<number | null>(null);
  const ringAutoStopRef = useRef<number | null>(null);

  // Composer state
  const [input, setInput] = useState('');
  const [selectedTarget, setSelectedTarget] = useState<TargetAgentOption | null>(null);
  const [useRag, setUseRag] = useState(true);
  const [sending, setSending] = useState(false);
  const [pendingMsg, setPendingMsg] = useState<AgentRoomMessage | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Audience / visibility controls for group chat
  const [audienceOpen, setAudienceOpen] = useState(false);
  const [audienceMode, setAudienceMode] = useState<AudienceMode>('everyone');
  const [audienceUsers, setAudienceUsers] = useState<string[]>([]);

  // New Room creation state
  const [showNewRoom, setShowNewRoom] = useState(false);
  const [newRoomName, setNewRoomName] = useState('');
  const [newRoomAllowed, setNewRoomAllowed] = useState<string[]>([]);
  const [creatingRoom, setCreatingRoom] = useState(false);

  // Invite drawer (Owner only)
  const [showInvite, setShowInvite] = useState(false);
  const [inviteEmail, setInviteEmail] = useState('');
  const [creatingInvite, setCreatingInvite] = useState(false);
  const [latestLink, setLatestLink] = useState<string | null>(null);
  const [inviteNotice, setInviteNotice] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState<string | null>(null);

  // Direct Member/Owner Login modal inside Agent Room
  const [showLoginModal, setShowLoginModal] = useState(false);
  const [loginName, setLoginName] = useState(currentName);
  const [loginPassword, setLoginPassword] = useState('');
  const [loginError, setLoginError] = useState<string | null>(null);
  const [loggingIn, setLoggingIn] = useState(false);

  const bottomRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const audienceRef = useRef<HTMLDivElement | null>(null);
  const roomCacheRef = useRef<Map<string, AgentRoomMessage[]>>(
    new Map([
      ...Object.entries(savedSnapshot.messagesByRoom),
      ...(messages.length > 0 ? [[DEFAULT_ROOM_ID, messages] as [string, AgentRoomMessage[]]] : []),
    ]),
  );
  const sendingRef = useRef(false);
  sendingRef.current = sending;
  const sigRef = useRef(messageSignature(roomMessages));
  sigRef.current = messageSignature(roomMessages);
  const soundEnabledRef = useRef(soundEnabled);
  soundEnabledRef.current = soundEnabled;
  const knownIdsRef = useRef<Set<string>>(new Set(messages.map((m) => m.id)));
  const knownIdsReadyRef = useRef(false);
  const roomCountsRef = useRef<Map<string, number>>(new Map());
  const onMessagesChangeRef = useRef(onMessagesChange);
  onMessagesChangeRef.current = onMessagesChange;
  const skipAuth = Boolean(guestToken);

  const activeRoom = useMemo(
    () => rooms.find((r) => r.id === activeRoomId) ?? rooms[0] ?? null,
    [rooms, activeRoomId],
  );
  const isDmRoom = activeRoom?.type === 'dm';

  const otherParticipants = useMemo(() => {
    const me = normName(currentName);
    const seen = new Set<string>();
    const list: RoomParticipant[] = [];
    for (const p of participants) {
      const k = normName(p.name);
      if (!k || k === me || k === 'guest' || seen.has(k)) continue;
      seen.add(k);
      list.push(p);
    }
    return list.sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt));
  }, [participants, currentName]);

  const groupRooms = useMemo(() => rooms.filter((r) => r.type === 'group'), [rooms]);
  const dmRooms = useMemo(() => rooms.filter((r) => r.type === 'dm'), [rooms]);

  const activeRoomTitle = useMemo(() => {
    if (!activeRoom) return 'General';
    if (activeRoom.type === 'dm' && activeRoom.dmParticipants) {
      const other = activeRoom.dmParticipants.find((p) => normName(p) !== normName(currentName));
      return other || activeRoom.name;
    }
    return activeRoom.name;
  }, [activeRoom, currentName]);

  // Unlock Web Audio & request browser notification permission on first interaction when sound is ON
  useEffect(() => {
    function unlockAudio() {
      try {
        if (sharedAudioCtx && sharedAudioCtx.state === 'suspended') {
          void sharedAudioCtx.resume();
        }
        if (
          soundEnabledRef.current &&
          typeof window !== 'undefined' &&
          'Notification' in window &&
          Notification.permission === 'default'
        ) {
          void Notification.requestPermission().catch(() => {});
        }
      } catch {
        // ignore
      }
    }
    window.addEventListener('pointerdown', unlockAudio, { once: true });
    return () => {
      window.removeEventListener('pointerdown', unlockAudio);
      if (alertTimerRef.current) window.clearTimeout(alertTimerRef.current);
    };
  }, []);

  // Auto-refresh push subscription if user already granted Notification permission
  useEffect(() => {
    if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
      void subscribeToWebPush({ userName: currentName, inviteToken: guestToken, skipAuth }).then((r) => {
        if (r.ok) setPushActive(true);
      });
    }
  }, [currentName, guestToken, skipAuth]);

  async function handleEnablePush() {
    setPushHint(null);
    const res = await subscribeToWebPush({
      userName: currentName,
      inviteToken: guestToken,
      skipAuth,
    });
    if (res.ok) {
      setPushActive(true);
      playNotificationChime();
    } else if (res.reason) {
      setPushHint(res.reason);
    }
  }

  function toggleSound() {
    setSoundEnabled((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('aw_ai_room_sound', next ? '1' : '0');
      } catch {
        // ignore
      }
      if (next) {
        playNotificationChime();
        if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'default') {
          void Notification.requestPermission().catch(() => {});
        }
      }
      return next;
    });
  }

  function stopIncomingRing() {
    if (ringIntervalRef.current) {
      window.clearInterval(ringIntervalRef.current);
      ringIntervalRef.current = null;
    }
    if (ringAutoStopRef.current) {
      window.clearTimeout(ringAutoStopRef.current);
      ringAutoStopRef.current = null;
    }
    setIncomingCall(null);
  }

  function triggerIncomingCall(call: RoomBroadcastCall) {
    if (handledCallIdsRef.current.has(call.id)) return;
    handledCallIdsRef.current.add(call.id);
    setIncomingCall(call);
    showDesktopNotification(`Incoming Call · ${call.from}`, call.message);
    if (soundEnabledRef.current) {
      playPhoneRingBurst();
      if (ringIntervalRef.current) window.clearInterval(ringIntervalRef.current);
      ringIntervalRef.current = window.setInterval(() => {
        if (soundEnabledRef.current) playPhoneRingBurst();
      }, 2200);
    }
    if (ringAutoStopRef.current) window.clearTimeout(ringAutoStopRef.current);
    ringAutoStopRef.current = window.setTimeout(() => {
      if (ringIntervalRef.current) {
        window.clearInterval(ringIntervalRef.current);
        ringIntervalRef.current = null;
      }
    }, 25_000);
  }

  useEffect(() => {
    return () => {
      if (ringIntervalRef.current) window.clearInterval(ringIntervalRef.current);
      if (ringAutoStopRef.current) window.clearTimeout(ringAutoStopRef.current);
    };
  }, []);

  // Automatic Karachi Namaz-time (Asr, Maghrib, Isha) call alert for everyone (Owner, Members & Guests)
  useEffect(() => {
    let schedule: KarachiNamazResponse | null = null;
    apiRequest<KarachiNamazResponse>('/api/namaz/karachi', { skipAuth: true })
      .then((res) => {
        schedule = res;
      })
      .catch(() => {});

    const checkId = window.setInterval(() => {
      if (!schedule) return;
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
        const callKey = `namaz_${todayKey}_${p.id}`;
        try {
          if (localStorage.getItem(`aw_ai_rang_${callKey}`) === '1') continue;
          localStorage.setItem(`aw_ai_rang_${callKey}`, '1');
        } catch {
          // ignore
        }
        triggerIncomingCall({
          id: callKey,
          from: `${p.name} Namaz Time (Karachi)`,
          message: `${p.name} ki namaz ka time ho gaya hai`,
          imageUrl: p.imageUrl,
          hadith: p.hadith,
          createdAt: new Date().toISOString(),
        });
      }
    }, 20_000);

    return () => window.clearInterval(checkId);
  }, [isOwner]);

  async function handleSendBroadcastRing(e: FormEvent) {
    e.preventDefault();
    if (!isOwner || sendingRing || !ringMessage.trim()) return;
    setSendingRing(true);
    setError(null);
    try {
      const res = await apiRequest<{
        broadcast: RoomBroadcastCall;
        roomId: string;
        messages: AgentRoomMessage[];
        rooms: AgentRoomSummary[];
        pushed?: number;
      }>('/api/agent-room/broadcast-call', {
        method: 'POST',
        body: JSON.stringify({ roomId: activeRoomId, message: ringMessage.trim() }),
      });
      handledCallIdsRef.current.add(res.broadcast.id);
      knownIdsRef.current = new Set(res.messages.map((m) => m.id));
      roomCacheRef.current.set(res.roomId, res.messages);
      setRoomMessages(res.messages);
      setRooms(res.rooms);
      setShowRingDrawer(false);
      const count = res.pushed ?? 0;
      setPushHint(
        count > 0
          ? `Call alert sent · Push delivered to ${count} background device${count === 1 ? '' : 's'}.`
          : 'Call alert sent to open tabs · 0 background push devices subscribed yet (users must click "Enable Push" once).',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Broadcast call failed');
    } finally {
      setSendingRing(false);
    }
  }

  // Close audience popover on outside click or Escape
  useEffect(() => {
    if (!audienceOpen) return;
    function onPointerDown(ev: MouseEvent) {
      if (audienceRef.current && !audienceRef.current.contains(ev.target as Node)) {
        setAudienceOpen(false);
      }
    }
    function onKeyDown(ev: KeyboardEvent) {
      if (ev.key === 'Escape') setAudienceOpen(false);
    }
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [audienceOpen]);

  // Reset audience picker when switching rooms; immediately show cached room messages (no flash of previous room)
  useEffect(() => {
    setAudienceMode('everyone');
    setAudienceUsers([]);
    setAudienceOpen(false);
    setError(null);
    setRoomMessages(roomCacheRef.current.get(activeRoomId) ?? []);
    if (isDmRoom) {
      setSelectedTarget('none');
    } else {
      setSelectedTarget((prev) => (prev === 'none' ? null : prev));
    }
  }, [activeRoomId, isDmRoom]);

  // Announce join & load room state when entering a room
  useEffect(() => {
    let cancelled = false;
    apiRequest<{
      roomId: string;
      messages: AgentRoomMessage[];
      rooms: AgentRoomSummary[];
      participants: RoomParticipant[];
    }>('/api/agent-room/join', {
      method: 'POST',
      skipAuth,
      body: JSON.stringify({
        roomId: activeRoomId,
        senderName: currentName,
        inviteToken: guestToken,
      }),
    })
      .then((res) => {
        if (cancelled) return;
        knownIdsRef.current = new Set(res.messages.map((m) => m.id));
        knownIdsReadyRef.current = true;
        roomCountsRef.current = new Map(res.rooms.map((r) => [r.id, r.messageCount]));
        roomCacheRef.current.set(res.roomId, res.messages);
        saveRoomSnapshot(userStorageKey, res.rooms, roomCacheRef.current);
        if (res.roomId !== activeRoomId) {
          setActiveRoomId(res.roomId);
        }
        setRoomMessages(res.messages);
        setRooms(res.rooms);
        setParticipants(res.participants);
        if (res.roomId === DEFAULT_ROOM_ID) {
          onMessagesChangeRef.current(res.messages);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [activeRoomId, currentName, guestToken, skipAuth]);

  // Live 2.5s sync (5s when tab is hidden so sound & desktop notifications still fire; compares full ID signature)
  useEffect(() => {
    const params = new URLSearchParams({ roomId: activeRoomId, userName: currentName });
    if (guestToken) params.set('invite', guestToken);
    const pollUrl = `/api/agent-room?${params.toString()}`;
    let hiddenTick = 0;

    const id = setInterval(() => {
      if (sendingRef.current) return;
      if (document.hidden) {
        hiddenTick += 1;
        if (hiddenTick % 2 !== 0) return;
      }
      const reqUrl = `${pollUrl}&active=${document.hidden ? '0' : '1'}`;
      apiRequest<{
        roomId: string;
        messages: AgentRoomMessage[];
        rooms: AgentRoomSummary[];
        participants: RoomParticipant[];
        activeBroadcast?: RoomBroadcastCall | null;
      }>(reqUrl, { skipAuth })
        .then((res) => {
          if (sendingRef.current) return;

          if (
            res.activeBroadcast &&
            normName(res.activeBroadcast.from) !== normName(currentName) &&
            !handledCallIdsRef.current.has(res.activeBroadcast.id)
          ) {
            triggerIncomingCall(res.activeBroadcast);
          }

          // Detect incoming messages in current room OR other rooms/DMs
          let shouldNotify = false;
          let notifyTitle = 'AI Agent Room';
          let notifyBody = 'New message';
          let notifyRoomId: string | undefined;

          if (knownIdsReadyRef.current) {
            const incoming = res.messages.filter(
              (m) =>
                !knownIdsRef.current.has(m.id) &&
                normName(m.senderName) !== normName(currentName),
            );
            if (incoming.length > 0) {
              const latest = incoming[incoming.length - 1];
              shouldNotify = true;
              notifyTitle = latest.senderType === 'agent' ? `@${latest.senderName}` : latest.senderName;
              notifyBody = latest.content;
              notifyRoomId = res.roomId;
            } else {
              // Check if another room / DM received a new message
              for (const r of res.rooms) {
                if (r.id === res.roomId) continue;
                const prevCount = roomCountsRef.current.get(r.id);
                if (prevCount !== undefined && r.messageCount > prevCount) {
                  shouldNotify = true;
                  notifyTitle = r.type === 'dm' ? `New DM · ${r.name}` : `#${r.name}`;
                  notifyBody = 'New message received';
                  notifyRoomId = r.id;
                  break;
                }
              }
            }
          }

          knownIdsRef.current = new Set(res.messages.map((m) => m.id));
          knownIdsReadyRef.current = true;
          roomCountsRef.current = new Map(res.rooms.map((r) => [r.id, r.messageCount]));

          if (shouldNotify) {
            setLiveAlert({
              id: `alert-${Date.now()}`,
              title: notifyTitle,
              body: notifyBody.length > 90 ? `${notifyBody.slice(0, 87).trim()}...` : notifyBody,
              roomId: notifyRoomId,
            });
            if (alertTimerRef.current) window.clearTimeout(alertTimerRef.current);
            alertTimerRef.current = window.setTimeout(() => setLiveAlert(null), 4500);

            if (soundEnabledRef.current) {
              playNotificationChime();
              if (document.hidden) {
                showDesktopNotification(notifyTitle, notifyBody);
              }
            }
          }

          setRooms(res.rooms);
          setParticipants(res.participants);
          roomCacheRef.current.set(res.roomId, res.messages);
          saveRoomSnapshot(userStorageKey, res.rooms, roomCacheRef.current);
          if (res.roomId !== activeRoomId) {
            setActiveRoomId(res.roomId);
            setRoomMessages(res.messages);
            return;
          }
          const nextSig = messageSignature(res.messages);
          if (nextSig !== sigRef.current) {
            setRoomMessages(res.messages);
            if (res.roomId === DEFAULT_ROOM_ID) {
              onMessagesChangeRef.current(res.messages);
            }
          }
        })
        .catch(() => {});
    }, 2500);
    return () => clearInterval(id);
  }, [activeRoomId, currentName, guestToken, skipAuth]);

  const displayedMessages = pendingMsg ? [...roomMessages, pendingMsg] : roomMessages;

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [displayedMessages.length, sending]);

  function toggleAudienceUser(name: string) {
    setAudienceUsers((prev) =>
      prev.includes(name) ? prev.filter((u) => u !== name) : [...prev, name],
    );
  }

  async function handleSend(e: FormEvent) {
    e.preventDefault();
    const text = input.trim();
    if (!text || sending) return;
    if (!selectedTarget) {
      setError('Select @Planner, @Coder, @Reviewer, or Team Only before sending.');
      return;
    }
    if (!isDmRoom && audienceMode === 'only' && audienceUsers.length === 0) {
      setError('Select at least one person for private visibility, or switch back to Everyone.');
      return;
    }
    if (!isDmRoom && audienceMode === 'hide' && audienceUsers.length === 0) {
      setError('Select at least one person to hide this message from, or switch back to Everyone.');
      return;
    }

    setError(null);
    setAudienceOpen(false);
    setInput('');

    const visibleTo =
      !isDmRoom && audienceMode === 'only' && audienceUsers.length > 0 ? audienceUsers : undefined;
    const hiddenFrom =
      !isDmRoom && audienceMode === 'hide' && audienceUsers.length > 0 ? audienceUsers : undefined;

    setPendingMsg({
      id: `pending-${Date.now()}`,
      roomId: activeRoomId,
      senderName: currentName,
      senderType: 'user',
      content: text,
      visibleTo: visibleTo ? [...visibleTo, currentName] : undefined,
      hiddenFrom,
      createdAt: new Date().toISOString(),
    });
    setSending(true);
    try {
      const res = await apiRequest<{
        roomId: string;
        messages: AgentRoomMessage[];
        rooms: AgentRoomSummary[];
        participants: RoomParticipant[];
      }>('/api/agent-room/message', {
        method: 'POST',
        skipAuth,
        body: JSON.stringify({
          roomId: activeRoomId,
          message: text,
          targetAgent: selectedTarget,
          useRag,
          senderName: currentName,
          inviteToken: guestToken,
          visibleTo,
          hiddenFrom,
        }),
      });
      setPendingMsg(null);
      knownIdsRef.current = new Set(res.messages.map((m) => m.id));
      knownIdsReadyRef.current = true;
      roomCountsRef.current = new Map(res.rooms.map((r) => [r.id, r.messageCount]));
      roomCacheRef.current.set(res.roomId, res.messages);
      saveRoomSnapshot(userStorageKey, res.rooms, roomCacheRef.current);
      setRoomMessages(res.messages);
      setRooms(res.rooms);
      setParticipants(res.participants);
      if (res.roomId === DEFAULT_ROOM_ID) {
        onMessagesChange(res.messages);
      }
    } catch (err) {
      setPendingMsg(null);
      setInput(text);
      setError(err instanceof Error ? err.message : 'Agent room request failed');
    } finally {
      setSending(false);
    }
  }

  async function handleCreateRoom(e: FormEvent) {
    e.preventDefault();
    const name = newRoomName.trim();
    if (!name || creatingRoom) return;
    setCreatingRoom(true);
    setError(null);
    try {
      const res = await apiRequest<{
        roomId: string;
        messages: AgentRoomMessage[];
        rooms: AgentRoomSummary[];
        participants: RoomParticipant[];
      }>('/api/agent-room/rooms', {
        method: 'POST',
        skipAuth,
        body: JSON.stringify({
          type: 'group',
          name,
          allowedUsers: newRoomAllowed.length > 0 ? newRoomAllowed : undefined,
          senderName: currentName,
          inviteToken: guestToken,
        }),
      });
      roomCacheRef.current.set(res.roomId, res.messages);
      setRooms(res.rooms);
      setParticipants(res.participants);
      setActiveRoomId(res.roomId);
      setRoomMessages(res.messages);
      setNewRoomName('');
      setNewRoomAllowed([]);
      setShowNewRoom(false);
      setSidebarOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create room');
    } finally {
      setCreatingRoom(false);
    }
  }

  async function handleOpenDm(targetUser: string) {
    setError(null);
    try {
      const res = await apiRequest<{
        roomId: string;
        messages: AgentRoomMessage[];
        rooms: AgentRoomSummary[];
        participants: RoomParticipant[];
      }>('/api/agent-room/rooms', {
        method: 'POST',
        skipAuth,
        body: JSON.stringify({
          type: 'dm',
          targetUser,
          senderName: currentName,
          inviteToken: guestToken,
        }),
      });
      roomCacheRef.current.set(res.roomId, res.messages);
      setRooms(res.rooms);
      setParticipants(res.participants);
      setActiveRoomId(res.roomId);
      setRoomMessages(res.messages);
      setSidebarOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to open direct chat');
    }
  }

  async function handleDeleteRoom(roomId: string) {
    try {
      const params = new URLSearchParams({ userName: currentName });
      if (guestToken) params.set('invite', guestToken);
      const res = await apiRequest<{ rooms: AgentRoomSummary[] }>(
        `/api/agent-room/rooms/${encodeURIComponent(roomId)}?${params.toString()}`,
        { method: 'DELETE', skipAuth },
      );
      roomCacheRef.current.delete(roomId);
      saveRoomSnapshot(userStorageKey, res.rooms, roomCacheRef.current);
      setRooms(res.rooms);
      if (activeRoomId === roomId) {
        setActiveRoomId(DEFAULT_ROOM_ID);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete room');
    }
  }

  async function handleCreateInvite(e: FormEvent) {
    e.preventDefault();
    setCreatingInvite(true);
    setError(null);
    setInviteNotice(null);
    try {
      const origin = window.location.origin;
      const res = await apiRequest<{
        invite: RoomInvite;
        link: string;
        emailStatus: string | null;
      }>('/api/invites', {
        method: 'POST',
        body: JSON.stringify({ email: inviteEmail.trim(), origin }),
      });
      onInvitesChange?.([res.invite, ...invites]);
      setLatestLink(res.link);
      setInviteEmail('');
      navigator.clipboard?.writeText(res.link).catch(() => {});
      setInviteNotice(res.emailStatus || 'Invite link created and copied');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create invite');
    } finally {
      setCreatingInvite(false);
    }
  }

  async function handleRevokeInvite(id: string) {
    await apiRequest(`/api/invites/${id}`, { method: 'DELETE' });
    onInvitesChange?.(invites.filter((i) => i.id !== id));
  }

  async function handleDeleteMessage(msgId: string) {
    setError(null);
    const params = new URLSearchParams({ roomId: activeRoomId, userName: currentName });
    if (guestToken) params.set('invite', guestToken);
    try {
      const res = await apiRequest<{
        roomId: string;
        messages: AgentRoomMessage[];
        rooms: AgentRoomSummary[];
      }>(`/api/agent-room/messages/${encodeURIComponent(msgId)}?${params.toString()}`, {
        method: 'DELETE',
        skipAuth,
      });
      knownIdsRef.current = new Set(res.messages.map((m) => m.id));
      roomCountsRef.current = new Map(res.rooms.map((r) => [r.id, r.messageCount]));
      roomCacheRef.current.set(res.roomId, res.messages);
      saveRoomSnapshot(userStorageKey, res.rooms, roomCacheRef.current);
      setRoomMessages(res.messages);
      setRooms(res.rooms);
      if (res.roomId === DEFAULT_ROOM_ID) {
        onMessagesChange(res.messages);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete message');
    }
  }

  async function handleToggleShareHistory() {
    if (!activeRoom || !isOwner || isDmRoom) return;
    const nextValue = activeRoom.shareHistory === false;
    try {
      const res = await apiRequest<{
        roomId: string;
        shareHistory: boolean;
        rooms: AgentRoomSummary[];
      }>(`/api/agent-room/rooms/${encodeURIComponent(activeRoom.id)}/history`, {
        method: 'PATCH',
        body: JSON.stringify({ shareHistory: nextValue }),
      });
      setRooms(res.rooms);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update history visibility');
    }
  }

  async function handleClear() {
    await apiRequest(`/api/agent-room?roomId=${encodeURIComponent(activeRoomId)}`, {
      method: 'DELETE',
    });
    roomCacheRef.current.set(activeRoomId, []);
    knownIdsRef.current = new Set();
    saveRoomSnapshot(userStorageKey, rooms, roomCacheRef.current);
    setRoomMessages([]);
    if (activeRoomId === DEFAULT_ROOM_ID) {
      onMessagesChange([]);
    }
  }

  async function handleDirectLogin(e: FormEvent) {
    e.preventDefault();
    if (!loginPassword.trim() || loggingIn) return;
    setLoggingIn(true);
    setLoginError(null);
    try {
      const res = await apiRequest<{ token: string; role: 'owner' | 'member'; userName: string }>(
        '/api/auth/login',
        {
          method: 'POST',
          skipAuth: true,
          body: JSON.stringify({ password: loginPassword, name: loginName.trim() || currentName }),
        },
      );
      setLoginPassword('');
      setShowLoginModal(false);
      if (onDirectLoginSuccess) {
        await onDirectLoginSuccess(res.token, res.role, res.userName);
      }
    } catch (err) {
      setLoginError(err instanceof Error ? err.message : 'Sign-in failed');
    } finally {
      setLoggingIn(false);
    }
  }

  function copyUrl(url: string) {
    navigator.clipboard?.writeText(url).then(() => {
      setCopiedLink(url);
      setTimeout(() => setCopiedLink(null), 1600);
    });
  }

  const audienceButtonLabel = useMemo(() => {
    if (audienceMode === 'only' && audienceUsers.length > 0) {
      return `Only ${audienceUsers.length}`;
    }
    if (audienceMode === 'hide' && audienceUsers.length > 0) {
      return `Hide from ${audienceUsers.length}`;
    }
    return 'Everyone';
  }, [audienceMode, audienceUsers]);

  const activeCount = useMemo(
    () => participants.filter((p) => isRecentlyActive(p.lastSeenAt)).length,
    [participants],
  );

  return (
    <div className="h-full flex bg-[var(--bg)] text-[var(--text)] relative overflow-hidden">
      {/* Mobile Sidebar Backdrop */}
      {sidebarOpen ? (
        <div
          onClick={() => setSidebarOpen(false)}
          className="fixed inset-0 z-30 bg-black/45 lg:hidden"
        />
      ) : null}

      {/* Left Rooms & Direct Messages Sidebar */}
      <aside
        className={`fixed lg:static inset-y-0 left-0 z-40 w-[260px] shrink-0 border-r border-[var(--border)] bg-[var(--surface)] flex flex-col transition-transform duration-200 lg:translate-x-0 ${
          sidebarOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="px-4 py-3.5 border-b border-[var(--border)] flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <Users className="w-4 h-4 text-[var(--muted)] shrink-0" strokeWidth={1.75} />
            <span className="text-[14px] font-semibold truncate">Agent Rooms</span>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setShowNewRoom((v) => !v)}
              className="h-8 px-2.5 rounded-lg bg-[var(--accent)] text-[var(--accent-ink)] text-[12.5px] font-medium flex items-center gap-1 cursor-pointer hover:opacity-90 transition-opacity"
            >
              <Plus className="w-3.5 h-3.5" strokeWidth={2} />
              <span>New</span>
            </button>
            <button
              type="button"
              onClick={() => setSidebarOpen(false)}
              className="lg:hidden h-8 w-8 rounded-lg text-[var(--muted)] hover:text-[var(--text)] flex items-center justify-center cursor-pointer"
              aria-label="Close rooms panel"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Inline New Room Creator */}
        {showNewRoom ? (
          <form
            onSubmit={handleCreateRoom}
            className="p-3 border-b border-[var(--border)] bg-[var(--surface-2)]/60 space-y-2.5 shrink-0"
          >
            <input
              type="text"
              value={newRoomName}
              onChange={(e) => setNewRoomName(e.target.value)}
              placeholder="Room name"
              autoFocus
              className="w-full h-9 px-3 rounded-lg bg-[var(--bg)] border border-[var(--border-strong)] text-[13.5px] text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
            />
            {otherParticipants.length > 0 ? (
              <div className="space-y-1">
                <div className="text-[12px] text-[var(--muted)]">
                  Limit access (leave unchecked for everyone)
                </div>
                <div className="max-h-24 overflow-y-auto space-y-1">
                  {otherParticipants.map((p) => {
                    const checked = newRoomAllowed.includes(p.name);
                    return (
                      <label
                        key={p.name}
                        className="flex items-center gap-2 text-[13px] text-[var(--text)] cursor-pointer select-none"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setNewRoomAllowed((prev) =>
                              prev.includes(p.name)
                                ? prev.filter((u) => u !== p.name)
                                : [...prev, p.name],
                            )
                          }
                        />
                        <span className="truncate">{p.name}</span>
                      </label>
                    );
                  })}
                </div>
              </div>
            ) : null}
            <div className="flex items-center gap-2">
              <button
                type="submit"
                disabled={!newRoomName.trim() || creatingRoom}
                className="flex-1 h-8 rounded-lg bg-[var(--accent)] text-[var(--accent-ink)] text-[13px] font-medium disabled:opacity-40 cursor-pointer"
              >
                {creatingRoom ? 'Creating...' : 'Create room'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowNewRoom(false);
                  setNewRoomName('');
                  setNewRoomAllowed([]);
                }}
                className="h-8 px-2.5 rounded-lg border border-[var(--border)] text-[12.5px] text-[var(--muted)] hover:text-[var(--text)] cursor-pointer"
              >
                Cancel
              </button>
            </div>
          </form>
        ) : null}

        <div className="flex-1 overflow-y-auto p-3 space-y-5">
          {/* Group Rooms */}
          <div className="space-y-1">
            <div className="px-2 py-1 text-[12px] font-medium text-[var(--muted)] flex items-center justify-between">
              <span>Group rooms</span>
              <span className="font-mono tabular-nums">{groupRooms.length}</span>
            </div>
            {groupRooms.map((room) => {
              const selected = room.id === activeRoomId;
              const isPrivate = Boolean(room.allowedUsers && room.allowedUsers.length > 0);
              const canDel =
                room.id !== DEFAULT_ROOM_ID &&
                (isOwner || normName(room.createdBy) === normName(currentName));
              return (
                <div
                  key={room.id}
                  onClick={() => {
                    setActiveRoomId(room.id);
                    setSidebarOpen(false);
                  }}
                  className={`group flex items-center justify-between gap-2 px-2.5 h-9 rounded-lg text-[13.5px] cursor-pointer transition-colors ${
                    selected
                      ? 'bg-[var(--surface-2)] text-[var(--text)] font-medium border border-[var(--border-strong)]'
                      : 'text-[var(--muted)] hover:bg-[var(--surface-2)]/60 hover:text-[var(--text)] border border-transparent'
                  }`}
                >
                  <span className="flex items-center gap-2 min-w-0">
                    {isPrivate ? (
                      <Lock className="w-3.5 h-3.5 shrink-0 opacity-75" strokeWidth={1.75} />
                    ) : (
                      <Hash className="w-3.5 h-3.5 shrink-0 opacity-75" strokeWidth={1.75} />
                    )}
                    <span className="truncate">{room.name}</span>
                  </span>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <span className="text-[11.5px] font-mono tabular-nums text-[var(--muted)]">
                      {room.messageCount}
                    </span>
                    {canDel ? (
                      <button
                        type="button"
                        aria-label="Delete room"
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleDeleteRoom(room.id);
                        }}
                        className="opacity-0 group-hover:opacity-100 text-[var(--muted)] hover:text-red-400 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Active Direct Messages */}
          {dmRooms.length > 0 ? (
            <div className="space-y-1">
              <div className="px-2 py-1 text-[12px] font-medium text-[var(--muted)] flex items-center justify-between">
                <span>Personal chats</span>
                <span className="font-mono tabular-nums">{dmRooms.length}</span>
              </div>
              {dmRooms.map((dm) => {
                const selected = dm.id === activeRoomId;
                const otherName =
                  dm.dmParticipants?.find((p) => normName(p) !== normName(currentName)) || dm.name;
                return (
                  <div
                    key={dm.id}
                    onClick={() => {
                      setActiveRoomId(dm.id);
                      setSidebarOpen(false);
                    }}
                    className={`group flex items-center justify-between gap-2 px-2.5 h-9 rounded-lg text-[13.5px] cursor-pointer transition-colors ${
                      selected
                        ? 'bg-[var(--surface-2)] text-[var(--text)] font-medium border border-[var(--border-strong)]'
                        : 'text-[var(--muted)] hover:bg-[var(--surface-2)]/60 hover:text-[var(--text)] border border-transparent'
                    }`}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <MessageCircle className="w-3.5 h-3.5 shrink-0 opacity-75" strokeWidth={1.75} />
                      <span className="truncate">{otherName}</span>
                    </span>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <span className="text-[11.5px] font-mono tabular-nums text-[var(--muted)]">
                        {dm.messageCount}
                      </span>
                      <button
                        type="button"
                        aria-label="Close direct chat"
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleDeleteRoom(dm.id);
                        }}
                        className="opacity-0 group-hover:opacity-100 text-[var(--muted)] hover:text-red-400 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : null}

          {/* People Directory (Click to start a Personal Chat) */}
          <div className="space-y-1">
            <div className="px-2 py-1 text-[12px] font-medium text-[var(--muted)] flex items-center justify-between">
              <span>People</span>
              <span className="font-mono tabular-nums">{otherParticipants.length + 1}</span>
            </div>
            <div className="px-2.5 h-8 rounded-lg flex items-center justify-between gap-2 text-[13px] text-[var(--text)]">
              <span className="flex items-center gap-2 min-w-0">
                <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" />
                <span className="truncate font-medium">{currentName} (You)</span>
              </span>
              <span className="text-[11.5px] font-medium text-emerald-500 shrink-0">Online</span>
            </div>
            {otherParticipants.length === 0 ? (
              <div className="px-2.5 py-2 text-[12.5px] text-[var(--muted)]">
                Invite teammates to start direct chats
              </div>
            ) : (
              otherParticipants.map((p) => {
                const online = isRecentlyActive(p.lastSeenAt);
                return (
                  <button
                    key={p.name}
                    type="button"
                    onClick={() => void handleOpenDm(p.name)}
                    title={`Open personal chat with ${p.name}`}
                    className="w-full px-2.5 h-9 rounded-lg flex items-center justify-between gap-2 text-[13px] text-[var(--muted)] hover:bg-[var(--surface-2)]/70 hover:text-[var(--text)] transition-colors cursor-pointer text-left"
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <span
                        className={`w-2 h-2 rounded-full shrink-0 ${
                          online ? 'bg-emerald-500' : 'bg-[var(--border-strong)]'
                        }`}
                      />
                      <span className="truncate">{p.name}</span>
                    </span>
                    <span
                      className={`text-[11.5px] shrink-0 ${
                        online ? 'text-emerald-500 font-medium' : 'text-[var(--muted)]'
                      }`}
                    >
                      {online ? 'Online' : 'Offline'}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      </aside>

      {/* Main Conversation Stage */}
      <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
        {/* Top Header */}
        <header className="px-4 sm:px-6 py-3.5 border-b border-[var(--border)] bg-[var(--surface)] flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => setSidebarOpen(true)}
              className="lg:hidden h-9 w-9 rounded-lg bg-[var(--surface-2)] border border-[var(--border)] flex items-center justify-center cursor-pointer shrink-0"
              aria-label="Open rooms"
            >
              <PanelLeft className="w-4 h-4" />
            </button>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h1 className="text-[17px] font-semibold text-[var(--text)] flex items-center gap-1.5 truncate">
                  {isDmRoom ? (
                    <Lock className="w-4 h-4 text-[var(--muted)] shrink-0" strokeWidth={1.75} />
                  ) : (
                    <Hash className="w-4 h-4 text-[var(--muted)] shrink-0" strokeWidth={1.75} />
                  )}
                  <span className="truncate">{activeRoomTitle}</span>
                </h1>
                {guestMode ? (
                  <span className="text-[12px] font-mono px-2 py-0.5 rounded-md bg-[var(--surface-2)] border border-[var(--border)] text-[var(--muted)]">
                    Guest: {guestMode.name}
                  </span>
                ) : null}
                <span className="inline-flex items-center gap-1.5 text-[12px] font-mono text-[var(--muted)] tabular-nums">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                  {Math.max(1, activeCount)} online
                </span>
              </div>
              <p className="text-[13px] text-[var(--muted)] truncate">
                {isDmRoom
                  ? 'Private direct chat — only visible to you and this person'
                  : 'Select one @Agent tab or Team Only below to reply'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleEnablePush()}
              title={
                pushActive
                  ? 'Background push alerts active (works even when tab is closed)'
                  : isIosSafariNotStandalone()
                    ? 'On iPhone: Add to Home Screen first, then enable Push'
                    : 'Enable background push alerts for Windows, Mac, Android & iOS'
              }
              className={`h-9 px-3 rounded-lg border text-[13px] font-medium flex items-center gap-1.5 transition-colors cursor-pointer ${
                pushActive
                  ? 'bg-[var(--accent-soft)] border-[var(--border-strong)] text-[var(--text)]'
                  : 'bg-[var(--surface-2)] border-[var(--border)] text-[var(--muted)] hover:text-[var(--text)]'
              }`}
            >
              <span
                className={`w-2 h-2 rounded-full ${
                  pushActive ? 'bg-emerald-500' : 'bg-[var(--border-strong)]'
                }`}
              />
              <span className="hidden sm:inline">{pushActive ? 'Push On' : 'Enable Push'}</span>
            </button>

            <button
              type="button"
              onClick={toggleSound}
              title={soundEnabled ? 'Mute message notifications' : 'Unmute message notifications'}
              className={`h-9 px-3 rounded-lg border text-[13px] font-medium flex items-center gap-1.5 transition-colors cursor-pointer ${
                soundEnabled
                  ? 'bg-[var(--surface-2)] border-[var(--border)] text-[var(--text)] hover:opacity-90'
                  : 'bg-transparent border-[var(--border)] text-[var(--muted)] hover:text-[var(--text)]'
              }`}
              aria-label={soundEnabled ? 'Mute notifications' : 'Enable notifications'}
            >
              {soundEnabled ? <Bell className="w-4 h-4" /> : <BellOff className="w-4 h-4" />}
              <span className="hidden sm:inline">{soundEnabled ? 'Sound On' : 'Muted'}</span>
            </button>

            <button
              type="button"
              onClick={onToggleTheme}
              title={theme === 'dark' ? 'Switch to White theme' : 'Switch to Dark theme'}
              className="h-9 px-3 rounded-lg bg-[var(--surface-2)] border border-[var(--border)] text-[13px] font-medium text-[var(--text)] flex items-center gap-1.5 hover:opacity-90 transition-opacity cursor-pointer"
            >
              {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
              <span>{theme === 'dark' ? 'Light' : 'Dark'}</span>
            </button>

            {guestMode && onDirectLoginSuccess ? (
              <button
                type="button"
                onClick={() => {
                  setLoginName(currentName);
                  setLoginError(null);
                  setShowLoginModal(true);
                }}
                className="h-9 px-3 rounded-lg bg-[var(--accent)] text-[var(--accent-ink)] text-[13px] font-medium flex items-center gap-1.5 hover:opacity-90 transition-opacity cursor-pointer"
              >
                <LogIn className="w-3.5 h-3.5" />
                <span>Member Login</span>
              </button>
            ) : null}

            {!guestMode && isOwner && !isDmRoom ? (
              <button
                type="button"
                onClick={() => void handleToggleShareHistory()}
                title={
                  activeRoom?.shareHistory !== false
                    ? 'New users see previous messages — click to hide old history from new joiners'
                    : 'New users only see messages after joining — click to share previous messages'
                }
                className={`h-9 px-3 rounded-lg border text-[13px] font-medium flex items-center gap-1.5 transition-colors cursor-pointer ${
                  activeRoom?.shareHistory !== false
                    ? 'bg-[var(--accent-soft)] border-[var(--border-strong)] text-[var(--text)]'
                    : 'bg-transparent border-[var(--border)] text-[var(--muted)] hover:text-[var(--text)]'
                }`}
              >
                <History className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">
                  {activeRoom?.shareHistory !== false ? 'History: On' : 'History: New only'}
                </span>
              </button>
            ) : null}

            {!guestMode && isOwner ? (
              <button
                type="button"
                onClick={() => setShowRingDrawer((v) => !v)}
                title="Ring everyone in Agent Room with an urgent call alert"
                className="h-9 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[13px] font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <PhoneCall className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Ring All</span>
              </button>
            ) : null}

            {!guestMode && isOwner ? (
              <button
                type="button"
                onClick={() => setShowInvite((v) => !v)}
                className="h-9 px-3 rounded-lg bg-[var(--accent)] text-[var(--accent-ink)] text-[13px] font-medium flex items-center gap-1.5 cursor-pointer hover:opacity-90 transition-opacity"
              >
                <UserPlus className="w-3.5 h-3.5" />
                <span>Invite</span>
              </button>
            ) : null}

            <button
              type="button"
              onClick={() => setUseRag((prev) => !prev)}
              className={`h-9 px-3 rounded-lg border text-[13px] font-medium flex items-center gap-1.5 cursor-pointer transition-colors ${
                useRag
                  ? 'bg-[var(--accent-soft)] border-[var(--border-strong)] text-[var(--text)]'
                  : 'border-[var(--border)] text-[var(--muted)]'
              }`}
            >
              <BookOpen className="w-3.5 h-3.5" />
              <span className="tabular-nums">RAG ({docCount})</span>
            </button>

            {!guestMode && isOwner && roomMessages.length > 0 ? (
              <button
                type="button"
                onClick={() => void handleClear()}
                className="h-9 px-3 rounded-lg border border-[var(--border)] text-[13px] text-[var(--muted)] hover:text-red-400 flex items-center gap-1.5 cursor-pointer transition-colors"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Clear</span>
              </button>
            ) : null}
          </div>
        </header>

        {/* Direct Login Modal (for Guests inside AI Agent Room) */}
        {showLoginModal ? (
          <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
            <form
              onSubmit={handleDirectLogin}
              className="w-full max-w-[400px] rounded-2xl bg-[var(--surface)] border border-[var(--border-strong)] p-6 space-y-4"
            >
              <div className="flex items-center justify-between">
                <h2 className="text-[18px] font-semibold text-[var(--text)]">Sign in to workspace</h2>
                <button
                  type="button"
                  onClick={() => setShowLoginModal(false)}
                  className="p-1 text-[var(--muted)] hover:text-[var(--text)] cursor-pointer"
                  aria-label="Close login"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <p className="text-[13.5px] text-[var(--muted)]">
                Enter your member or owner password to unlock full chat history and tools directly from this room.
              </p>
              <div className="space-y-3">
                <input
                  type="text"
                  value={loginName}
                  onChange={(e) => setLoginName(e.target.value)}
                  placeholder="Your name"
                  className="w-full h-10 px-3.5 rounded-lg bg-[var(--bg)] border border-[var(--border-strong)] text-[14px] text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
                />
                <input
                  type="password"
                  required
                  autoFocus
                  value={loginPassword}
                  onChange={(e) => setLoginPassword(e.target.value)}
                  placeholder="Member or owner password"
                  className="w-full h-10 px-3.5 rounded-lg bg-[var(--bg)] border border-[var(--border-strong)] text-[14px] text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
                />
                {loginError ? (
                  <div className="text-[13px] text-red-400 bg-red-500/10 border border-red-500/25 rounded-lg px-3 py-2">
                    {loginError}
                  </div>
                ) : null}
              </div>
              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setShowLoginModal(false)}
                  className="h-10 px-4 rounded-lg border border-[var(--border)] text-[13.5px] text-[var(--muted)] hover:text-[var(--text)] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={loggingIn || !loginPassword.trim()}
                  className="h-10 px-4 rounded-lg bg-[var(--accent)] text-[var(--accent-ink)] text-[13.5px] font-medium disabled:opacity-40 cursor-pointer"
                >
                  {loggingIn ? 'Signing in...' : 'Sign in'}
                </button>
              </div>
            </form>
          </div>
        ) : null}

        {/* Owner Broadcast Ring Drawer */}
        {!guestMode && isOwner && showRingDrawer ? (
          <form
            onSubmit={handleSendBroadcastRing}
            className="px-4 sm:px-6 py-3.5 border-b border-[var(--border-strong)] bg-[var(--surface-2)]/70 shrink-0"
          >
            <div className="max-w-[820px] mx-auto flex flex-wrap items-center gap-2">
              <PhoneCall className="w-4 h-4 text-emerald-500 shrink-0" />
              <input
                type="text"
                required
                value={ringMessage}
                onChange={(e) => setRingMessage(e.target.value)}
                placeholder="Alert message (e.g. Namaz ka time ho gaya hai)"
                className="flex-1 min-w-[220px] h-9 px-3 rounded-lg bg-[var(--bg)] border border-[var(--border-strong)] text-[14px] text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
              />
              <button
                type="submit"
                disabled={sendingRing || !ringMessage.trim()}
                className="h-9 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[13.5px] font-medium disabled:opacity-40 cursor-pointer"
              >
                {sendingRing ? 'Ringing...' : 'Ring Everyone Now'}
              </button>
              <button
                type="button"
                onClick={() => setShowRingDrawer(false)}
                className="h-9 px-2.5 text-[var(--muted)] hover:text-[var(--text)] cursor-pointer"
                aria-label="Close ring panel"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </form>
        ) : null}

        {/* Invite Drawer (Owner Only) */}
        {!guestMode && showInvite ? (
          <div className="px-6 py-4 border-b border-[var(--border)] bg-[var(--surface-2)]/60 shrink-0">
            <div className="max-w-[820px] mx-auto space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-[15px] font-semibold text-[var(--text)]">
                    Invite a teammate to this Agent Room
                  </h2>
                  <p className="text-[13px] text-[var(--muted)]">
                    Guests only see the Agent Room. Private chats, API keys, and settings stay hidden.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowInvite(false)}
                  className="p-1.5 text-[var(--muted)] hover:text-[var(--text)] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <form onSubmit={handleCreateInvite} className="flex flex-wrap gap-2">
                <input
                  type="email"
                  value={inviteEmail}
                  onChange={(e) => setInviteEmail(e.target.value)}
                  placeholder="Optional teammate email, or leave blank for a link"
                  className="flex-1 min-w-[240px] h-10 px-3.5 rounded-lg bg-[var(--bg)] border border-[var(--border-strong)] text-[14px] text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
                />
                <button
                  type="submit"
                  disabled={creatingInvite}
                  className="h-10 px-4 rounded-lg bg-[var(--accent)] text-[var(--accent-ink)] text-[13.5px] font-medium flex items-center gap-2 cursor-pointer"
                >
                  <Link2 className="w-4 h-4" />
                  <span>
                    {creatingInvite
                      ? 'Creating...'
                      : inviteEmail.trim()
                        ? 'Send and copy link'
                        : 'Generate link'}
                  </span>
                </button>
              </form>

              {inviteNotice ? (
                <div className="text-[13px] text-[var(--text)]">{inviteNotice}</div>
              ) : null}

              {latestLink ? (
                <div className="flex items-center gap-2 p-2 rounded-lg bg-[var(--bg)] border border-[var(--border-strong)]">
                  <code className="flex-1 text-[12.5px] font-mono text-[var(--text)] truncate px-1">
                    {latestLink}
                  </code>
                  <button
                    type="button"
                    onClick={() => copyUrl(latestLink)}
                    className="h-8 px-3 rounded-md bg-[var(--surface-2)] text-[12.5px] text-[var(--text)] flex items-center gap-1.5 cursor-pointer shrink-0"
                  >
                    {copiedLink === latestLink ? (
                      <Check className="w-3.5 h-3.5 text-emerald-500" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    <span>{copiedLink === latestLink ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>
              ) : null}

              {invites.length > 0 ? (
                <div className="space-y-1.5 pt-1">
                  {invites.slice(0, 4).map((inv) => {
                    const url = `${window.location.origin}/?invite=${inv.token}`;
                    return (
                      <div
                        key={inv.id}
                        className="flex items-center justify-between gap-2 text-[12.5px] px-3 py-2 rounded-lg bg-[var(--surface)] border border-[var(--border)]"
                      >
                        <span className="truncate font-mono text-[var(--muted)]">
                          {inv.email || 'Shareable link'}{' '}
                          {inv.acceptedBy ? `· joined by ${inv.acceptedBy}` : '· pending'}
                        </span>
                        <div className="flex items-center gap-2.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => copyUrl(url)}
                            className="text-[var(--text)] hover:underline cursor-pointer"
                          >
                            {copiedLink === url ? 'Copied' : 'Copy'}
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleRevokeInvite(inv.id)}
                            className="text-red-400 hover:underline cursor-pointer"
                          >
                            Revoke
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : null}
            </div>
          </div>
        ) : null}

        {pushHint ? (
          <div className="px-4 sm:px-6 py-2 border-b border-[var(--border)] bg-[var(--surface-2)]/70 flex items-center justify-between gap-2 text-[13px] text-[var(--muted)] shrink-0">
            <span>{pushHint}</span>
            <button
              type="button"
              onClick={() => setPushHint(null)}
              className="text-[var(--muted)] hover:text-[var(--text)] cursor-pointer"
              aria-label="Close push notice"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        ) : null}

        {/* Live Incoming Message Alert Banner */}
        {liveAlert ? (
          <div className="px-4 sm:px-6 py-2.5 border-b border-[var(--border-strong)] bg-[var(--accent-soft)] flex items-center justify-between gap-3 shrink-0">
            <button
              type="button"
              onClick={() => {
                if (liveAlert.roomId && liveAlert.roomId !== activeRoomId) {
                  setActiveRoomId(liveAlert.roomId);
                }
                setLiveAlert(null);
              }}
              className="flex items-center gap-2.5 min-w-0 text-left cursor-pointer"
            >
              <Bell className="w-4 h-4 text-[var(--text)] shrink-0" />
              <span className="text-[13.5px] text-[var(--text)] truncate">
                <strong className="font-semibold">{liveAlert.title}:</strong> {liveAlert.body}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setLiveAlert(null)}
              aria-label="Dismiss alert"
              className="p-1 text-[var(--muted)] hover:text-[var(--text)] cursor-pointer shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        ) : null}

        {/* Message Thread */}
        <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-6">
          <div className="max-w-[820px] mx-auto space-y-5">
            {displayedMessages.length === 0 ? (
              <div className="pt-12 text-center space-y-2.5">
                <h2 className="text-[20px] font-semibold text-[var(--text)]">
                  {isDmRoom ? `Personal chat with ${activeRoomTitle}` : `Start in #${activeRoomTitle}`}
                </h2>
                <p className="text-[14.5px] text-[var(--muted)] max-w-[500px] mx-auto">
                  {isDmRoom
                    ? 'Messages here are private between you and this person. Choose Direct for human chat, or pick an @Agent tab if you want AI help.'
                    : 'Choose one @Agent tab below (@Planner, @Coder, or @Reviewer) so only that agent replies, or select Team Only to message teammates.'}
                </p>
              </div>
            ) : (
              displayedMessages.map((m) => {
                if (m.senderType === 'system') {
                  return (
                    <div key={m.id} className="flex items-center justify-center py-1">
                      <span className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-[var(--surface)] border border-[var(--border)] text-[12px] text-[var(--muted)]">
                        <span>{m.content}</span>
                        <span className="font-mono text-[11px] opacity-75 tabular-nums">
                          {formatTime(m.createdAt)}
                        </span>
                      </span>
                    </div>
                  );
                }

                const isMe = m.senderType === 'user' && normName(m.senderName) === normName(currentName);
                const canDeleteMsg = !m.deleted && !m.id.startsWith('pending-') && (isOwner || isMe);
                const seenList = (m.seenBy ?? []).filter(
                  (u) => normName(u) !== normName(m.senderName),
                );
                const restrictedTo =
                  m.visibleTo && m.visibleTo.length > 0
                    ? m.visibleTo.filter((u) => normName(u) !== normName(m.senderName))
                    : [];
                const hiddenList = m.hiddenFrom && m.hiddenFrom.length > 0 ? m.hiddenFrom : [];

                return (
                  <div
                    key={m.id}
                    className={`group flex flex-col ${isMe ? 'items-end' : 'items-start'}`}
                  >
                    {m.senderType === 'user' ? (
                      <div className="max-w-[84%] space-y-1">
                        <div
                          className={`flex items-center gap-2 text-[12px] font-mono text-[var(--muted)] ${
                            isMe ? 'justify-end' : 'justify-start'
                          }`}
                        >
                          <span>{m.senderName}</span>
                          <span className="opacity-70 tabular-nums">{formatTime(m.createdAt)}</span>
                          {canDeleteMsg ? (
                            <button
                              type="button"
                              onClick={() => void handleDeleteMessage(m.id)}
                              title="Delete message"
                              aria-label="Delete message"
                              className="opacity-0 group-hover:opacity-100 text-[var(--muted)] hover:text-red-400 transition-opacity cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          ) : null}
                        </div>
                        {m.deleted ? (
                          <div className="rounded-2xl px-4 py-2.5 bg-[var(--surface)] border border-dashed border-[var(--border-strong)] text-[14px] text-[var(--muted)] space-y-1.5">
                            <div className="italic">This message was deleted</div>
                            {isOwner && m.content ? (
                              <div className="pt-1.5 border-t border-[var(--border)] text-[13px] not-italic text-[var(--text)] whitespace-pre-wrap">
                                <span className="font-mono text-[11.5px] text-[var(--muted)] block mb-0.5">
                                  Owner audit · deleted by {m.deletedBy || m.senderName}
                                </span>
                                {m.content}
                              </div>
                            ) : null}
                          </div>
                        ) : (
                          <div
                            className={`rounded-2xl px-4 py-3 text-[15px] leading-relaxed whitespace-pre-wrap ${
                              isMe
                                ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                                : 'bg-[var(--surface)] border border-[var(--border-strong)] text-[var(--text)]'
                            }`}
                          >
                            {m.content}
                          </div>
                        )}
                        {isMe && !m.id.startsWith('pending-') ? (
                          <div className="flex items-center justify-end gap-1 text-[11.5px] text-[var(--muted)]">
                            {seenList.length > 0 ? (
                              <>
                                <CheckCheck className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                                <span className="truncate max-w-[260px]">
                                  Seen by {seenList.join(', ')}
                                </span>
                              </>
                            ) : (
                              <>
                                <Check className="w-3.5 h-3.5 opacity-60 shrink-0" />
                                <span>Sent</span>
                              </>
                            )}
                          </div>
                        ) : seenList.length > 0 ? (
                          <div className="flex items-center justify-start gap-1 text-[11.5px] text-[var(--muted)]">
                            <CheckCheck className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                            <span className="truncate max-w-[260px]">
                              Seen by {seenList.join(', ')}
                            </span>
                          </div>
                        ) : null}
                        {restrictedTo.length > 0 ? (
                          <div
                            className={`flex items-center gap-1 text-[11.5px] text-[var(--muted)] ${
                              isMe ? 'justify-end' : 'justify-start'
                            }`}
                          >
                            <Lock className="w-3 h-3" />
                            <span>Only visible to {restrictedTo.join(', ')}</span>
                          </div>
                        ) : null}
                        {hiddenList.length > 0 ? (
                          <div
                            className={`flex items-center gap-1 text-[11.5px] text-[var(--muted)] ${
                              isMe ? 'justify-end' : 'justify-start'
                            }`}
                          >
                            <EyeOff className="w-3 h-3" />
                            <span>Hidden from {hiddenList.join(', ')}</span>
                          </div>
                        ) : null}
                      </div>
                    ) : (
                      <div className="w-full space-y-2">
                        <div className="flex items-center gap-2 text-[12.5px] font-mono">
                          <span className="px-2 py-0.5 rounded-md bg-[var(--surface-2)] border border-[var(--border-strong)] text-[var(--text)] font-medium">
                            @{m.senderName}
                          </span>
                          <span className="px-1.5 py-0.5 rounded bg-[var(--accent-soft)] text-[11px] font-mono text-[var(--muted)]">
                            AI
                          </span>
                          <span className="text-[11.5px] text-[var(--muted)] tabular-nums">
                            {formatTime(m.createdAt)}
                          </span>
                          {canDeleteMsg ? (
                            <button
                              type="button"
                              onClick={() => void handleDeleteMessage(m.id)}
                              title="Delete message"
                              aria-label="Delete message"
                              className="opacity-0 group-hover:opacity-100 text-[var(--muted)] hover:text-red-400 transition-opacity cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          ) : null}
                          {restrictedTo.length > 0 ? (
                            <span className="inline-flex items-center gap-1 text-[11.5px] text-[var(--muted)]">
                              <Lock className="w-3 h-3" />
                              <span>Private reply</span>
                            </span>
                          ) : null}
                          {hiddenList.length > 0 ? (
                            <span className="inline-flex items-center gap-1 text-[11.5px] text-[var(--muted)]">
                              <EyeOff className="w-3 h-3" />
                              <span>Hidden from {hiddenList.join(', ')}</span>
                            </span>
                          ) : null}
                        </div>
                        <div className="pl-1">
                          {m.deleted ? (
                            <div className="rounded-xl px-4 py-2.5 bg-[var(--surface)] border border-dashed border-[var(--border-strong)] text-[14px] text-[var(--muted)] space-y-1.5">
                              <div className="italic">This message was deleted</div>
                              {isOwner && m.content ? (
                                <div className="pt-1.5 border-t border-[var(--border)] not-italic text-[var(--text)]">
                                  <span className="font-mono text-[11.5px] text-[var(--muted)] block mb-1">
                                    Owner audit · deleted by {m.deletedBy || 'Owner'}
                                  </span>
                                  <MarkdownText content={m.content} />
                                </div>
                              ) : null}
                            </div>
                          ) : (
                            <MarkdownText content={m.content} />
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })
            )}

            {sending && selectedTarget && selectedTarget !== 'none' ? (
              <ThinkingIndicator label={`@${selectedTarget[0].toUpperCase()}${selectedTarget.slice(1)} is replying`} />
            ) : null}

            {error ? (
              <div className="text-[13.5px] text-red-400 bg-red-500/10 border border-red-500/25 rounded-lg px-3.5 py-2">
                {error}
              </div>
            ) : null}

            <div ref={bottomRef} />
          </div>
        </div>

        {/* Bottom Composer */}
        <form
          onSubmit={handleSend}
          className="px-4 sm:px-6 py-3.5 border-t border-[var(--border)] bg-[var(--surface)] shrink-0 relative"
        >
          <div className="max-w-[820px] mx-auto space-y-2.5">
            {/* Row 1: Required Single Target Tab + Group Audience Picker */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[12px] text-[var(--muted)] mr-0.5">AI Agents:</span>
                {TARGET_TABS.map((tab) => {
                  const active = selectedTarget === tab.id;
                  const label =
                    tab.id === 'none'
                      ? isDmRoom
                        ? 'Direct (No AI)'
                        : 'Team Only (No AI)'
                      : tab.label;
                  return (
                    <span key={tab.id} className="inline-flex items-center gap-1.5">
                      {tab.id === 'none' ? (
                        <span className="h-4 w-px bg-[var(--border-strong)] mx-0.5" aria-hidden="true" />
                      ) : null}
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedTarget(tab.id);
                          setError(null);
                        }}
                        className={`h-8 px-3 rounded-lg border text-[12.5px] font-mono transition-colors cursor-pointer ${
                          active
                            ? 'bg-[var(--accent)] text-[var(--accent-ink)] border-transparent font-medium'
                            : 'bg-[var(--surface-2)] border-[var(--border)] text-[var(--muted)] hover:text-[var(--text)]'
                        }`}
                      >
                        {label}
                      </button>
                    </span>
                  );
                })}
              </div>

              {/* Group Message Visibility Picker */}
              {!isDmRoom ? (
                <div ref={audienceRef} className="relative">
                  <button
                    type="button"
                    onClick={() => setAudienceOpen((v) => !v)}
                    className={`h-8 px-2.5 rounded-lg border text-[12.5px] flex items-center gap-1.5 cursor-pointer transition-colors ${
                      audienceMode !== 'everyone'
                        ? 'bg-[var(--accent-soft)] border-[var(--border-strong)] text-[var(--text)] font-medium'
                        : 'bg-[var(--surface-2)] border-[var(--border)] text-[var(--muted)] hover:text-[var(--text)]'
                    }`}
                  >
                    {audienceMode === 'hide' ? (
                      <EyeOff className="w-3.5 h-3.5" />
                    ) : audienceMode === 'only' ? (
                      <Lock className="w-3.5 h-3.5" />
                    ) : (
                      <Eye className="w-3.5 h-3.5" />
                    )}
                    <span>{audienceButtonLabel}</span>
                  </button>

                  {audienceOpen ? (
                    <div className="absolute right-0 bottom-10 z-30 w-[264px] max-w-[calc(100vw-2rem)] rounded-xl bg-[var(--surface)] border border-[var(--border-strong)] p-3 shadow-lg space-y-2.5">
                      <div className="flex items-center justify-between">
                        <span className="text-[12.5px] font-semibold text-[var(--text)]">
                          Message visibility
                        </span>
                        <button
                          type="button"
                          onClick={() => setAudienceOpen(false)}
                          className="text-[var(--muted)] hover:text-[var(--text)] cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      <div className="grid grid-cols-3 gap-1">
                        {(
                          [
                            { id: 'everyone', label: 'Everyone' },
                            { id: 'only', label: 'Only' },
                            { id: 'hide', label: 'Hide from' },
                          ] as const
                        ).map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => {
                              setAudienceMode(opt.id);
                              if (opt.id === 'everyone') setAudienceUsers([]);
                            }}
                            className={`h-7 rounded-md text-[12px] font-medium cursor-pointer transition-colors ${
                              audienceMode === opt.id
                                ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                                : 'bg-[var(--surface-2)] text-[var(--muted)] hover:text-[var(--text)]'
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>

                      {audienceMode !== 'everyone' ? (
                        otherParticipants.length === 0 ? (
                          <div className="text-[12px] text-[var(--muted)] py-1">
                            No other people in this room yet
                          </div>
                        ) : (
                          <div className="max-h-36 overflow-y-auto space-y-1 pt-1 border-t border-[var(--border)]">
                            {otherParticipants.map((p) => (
                              <label
                                key={p.name}
                                className="flex items-center gap-2 py-1 text-[13px] text-[var(--text)] cursor-pointer select-none"
                              >
                                <input
                                  type="checkbox"
                                  checked={audienceUsers.includes(p.name)}
                                  onChange={() => toggleAudienceUser(p.name)}
                                />
                                <span className="truncate">{p.name}</span>
                              </label>
                            ))}
                          </div>
                        )
                      ) : (
                        <div className="text-[12px] text-[var(--muted)]">
                          Everyone in #{activeRoomTitle} will see this message
                        </div>
                      )}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>

            {/* Row 2: Emoji + Input + Send */}
            <div className="flex items-center gap-2">
              <EmojiPicker
                onSelect={(emoji) => {
                  setInput((prev) => `${prev}${emoji}`);
                  inputRef.current?.focus();
                }}
              />
              <input
                ref={inputRef}
                type="text"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder={
                  !selectedTarget
                    ? 'Select @Planner, @Coder, @Reviewer, or Team Only above first'
                    : isDmRoom
                      ? `Message ${activeRoomTitle}...`
                      : selectedTarget === 'none'
                        ? `Message #${activeRoomTitle} (no AI reply)...`
                        : `Ask @${selectedTarget[0].toUpperCase()}${selectedTarget.slice(1)} in #${activeRoomTitle}...`
                }
                className="flex-1 h-11 px-4 rounded-xl bg-[var(--bg)] border border-[var(--border-strong)] text-[15px] text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
              />
              <button
                type="submit"
                disabled={sending || !input.trim() || !selectedTarget}
                className="h-11 w-11 rounded-xl bg-[var(--accent)] text-[var(--accent-ink)] disabled:opacity-35 flex items-center justify-center shrink-0 cursor-pointer transition-opacity"
                aria-label="Send message"
              >
                <ArrowUp className="w-5 h-5" strokeWidth={2} />
              </button>
            </div>
          </div>
        </form>
      </div>

      {/* Incoming Owner Broadcast / Automatic Namaz Call Modal */}
      {incomingCall ? (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div className="w-full max-w-[440px] rounded-2xl bg-[var(--surface)] border border-[var(--border-strong)] overflow-hidden shadow-2xl">
            {incomingCall.imageUrl ? (
              <div className="relative h-36 bg-[#0b1915]">
                <img
                  src={incomingCall.imageUrl}
                  alt={incomingCall.from}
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
              {!incomingCall.imageUrl ? (
                <div className="w-16 h-16 rounded-full bg-emerald-500/15 border border-emerald-500/40 text-emerald-500 flex items-center justify-center mx-auto">
                  <PhoneCall className="w-7 h-7" />
                </div>
              ) : null}

              <div className="space-y-1">
                {!incomingCall.imageUrl ? (
                  <div className="text-[12px] font-mono text-emerald-500 uppercase tracking-wide">
                    Incoming Call Alert
                  </div>
                ) : null}
                <h2 className="text-[20px] font-semibold text-[var(--text)]">
                  {incomingCall.from}
                </h2>
                <p className="text-[15.5px] text-[var(--text)] bg-[var(--surface-2)] border border-[var(--border)] rounded-xl px-4 py-2.5 mt-2">
                  {incomingCall.message}
                </p>
              </div>

              {incomingCall.hadith ? (
                <div className="text-left rounded-xl bg-[var(--bg)] border border-[var(--border)] p-4 space-y-2">
                  <p dir="rtl" className="text-[17px] leading-relaxed text-[var(--text)] text-right font-medium">
                    {incomingCall.hadith.arabic}
                  </p>
                  <p className="text-[13.5px] text-[var(--text)] leading-relaxed">
                    “{incomingCall.hadith.english}”
                  </p>
                  <p className="text-[13px] text-[var(--muted)] leading-relaxed">
                    {incomingCall.hadith.urdu}
                  </p>
                  <div className="flex items-center justify-between pt-1 text-[11.5px] font-mono text-[var(--muted)]">
                    <span>{incomingCall.hadith.reference}</span>
                    <a
                      href={incomingCall.hadith.sourceUrl}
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
                onClick={stopIncomingRing}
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
