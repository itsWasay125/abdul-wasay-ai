import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowUp, BookOpen, Check, Copy, Link2, Trash2, UserPlus, Users, X } from 'lucide-react';
import { apiRequest } from '../api';
import { MarkdownText } from './MarkdownText';
import { ThinkingIndicator } from './ThinkingIndicator';
import type { AgentRoomMessage, RoomInvite } from '../types';

interface AgentRoomViewProps {
  messages: AgentRoomMessage[];
  docCount: number;
  invites?: RoomInvite[];
  isOwner?: boolean;
  currentUserName?: string;
  guestMode?: { token: string; name: string };
  onMessagesChange: (msgs: AgentRoomMessage[]) => void;
  onInvitesChange?: (invites: RoomInvite[]) => void;
}

const AGENT_TAGS = ['@planner', '@coder', '@reviewer'] as const;

export function AgentRoomView({
  messages,
  docCount,
  invites = [],
  isOwner = true,
  currentUserName,
  guestMode,
  onMessagesChange,
  onInvitesChange,
}: AgentRoomViewProps) {
  const [input, setInput] = useState('');
  const [useRag, setUseRag] = useState(true);
  const [sending, setSending] = useState(false);
  const [pendingMsg, setPendingMsg] = useState<AgentRoomMessage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showInvite, setShowInvite] = useState(false);
  const [inviteEmail, setInviteEmail] = useState('');
  const [creatingInvite, setCreatingInvite] = useState(false);
  const [latestLink, setLatestLink] = useState<string | null>(null);
  const [inviteNotice, setInviteNotice] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const currentName = guestMode ? guestMode.name : currentUserName || (isOwner ? 'Abdul Wasay' : 'Member');
  const guestToken = guestMode?.token;
  const msgCountRef = useRef(messages.length);
  msgCountRef.current = messages.length;
  const onMessagesChangeRef = useRef(onMessagesChange);
  onMessagesChangeRef.current = onMessagesChange;

  // Live 2.5s sync (pauses when tab is hidden; primitive deps avoid interval churn)
  useEffect(() => {
    const pollUrl = guestToken
      ? `/api/agent-room?invite=${encodeURIComponent(guestToken)}`
      : '/api/agent-room';
    const id = setInterval(() => {
      if (document.hidden) return;
      apiRequest<{ agentRoom: AgentRoomMessage[] }>(pollUrl)
        .then((res) => {
          if (res.agentRoom.length !== msgCountRef.current) {
            onMessagesChangeRef.current(res.agentRoom);
          }
        })
        .catch(() => {});
    }, 2500);
    return () => clearInterval(id);
  }, [guestToken]);

  const displayedMessages = pendingMsg ? [...messages, pendingMsg] : messages;

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [displayedMessages.length, sending]);

  async function handleSend(e: FormEvent) {
    e.preventDefault();
    const text = input.trim();
    if (!text || sending) return;
    setError(null);
    setInput('');
    setPendingMsg({
      id: `pending-${Date.now()}`,
      senderName: currentName,
      senderType: 'user',
      content: text,
      createdAt: new Date().toISOString(),
    });
    setSending(true);
    try {
      const res = await apiRequest<{ agentRoom: AgentRoomMessage[] }>('/api/agent-room/message', {
        method: 'POST',
        body: JSON.stringify({
          message: text,
          useRag,
          senderName: currentName,
          inviteToken: guestMode?.token,
        }),
      });
      setPendingMsg(null);
      onMessagesChange(res.agentRoom);
    } catch (err) {
      setPendingMsg(null);
      setInput(text);
      setError(err instanceof Error ? err.message : 'Agent room request failed');
    } finally {
      setSending(false);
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
      setInviteNotice(res.emailStatus || 'Invite link created & copied to clipboard!');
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

  async function handleClear() {
    await apiRequest('/api/agent-room', { method: 'DELETE' });
    onMessagesChange([]);
  }

  function copyUrl(url: string) {
    navigator.clipboard?.writeText(url).then(() => {
      setCopiedLink(url);
      setTimeout(() => setCopiedLink(null), 1600);
    });
  }

  return (
    <div className="h-full flex flex-col bg-[var(--bg)]">
      <div className="px-7 py-4 border-b border-[var(--border)] bg-[var(--surface)] flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div>
          <h1 className="text-[20px] font-semibold text-[var(--text)] flex items-center gap-2.5">
            <Users className="w-5 h-5" />
            <span>AI Agent Room</span>
            {guestMode ? (
              <span className="text-[13px] font-mono px-2.5 py-0.5 rounded-md bg-[var(--surface-2)] text-[var(--muted)]">
                Guest: {guestMode.name}
              </span>
            ) : null}
          </h1>
          <p className="text-[14px] text-[var(--muted)]">
            Live group chat with teammates + @Planner, @Coder, and @Reviewer
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!guestMode && isOwner ? (
            <button
              type="button"
              onClick={() => setShowInvite((v) => !v)}
              className="h-9 px-3.5 rounded-xl bg-[var(--accent)] text-[var(--accent-ink)] text-[13.5px] font-semibold flex items-center gap-1.5 cursor-pointer hover:opacity-90"
            >
              <UserPlus className="w-4 h-4" />
              <span>Invite</span>
            </button>
          ) : null}

          <button
            type="button"
            onClick={() => setUseRag((prev) => !prev)}
            className={`h-9 px-3 rounded-xl border text-[13px] font-medium flex items-center gap-1.5 cursor-pointer ${
              useRag
                ? 'bg-[var(--accent-soft)] border-[var(--border-strong)] text-[var(--text)]'
                : 'border-[var(--border)] text-[var(--muted)]'
            }`}
          >
            <BookOpen className="w-3.5 h-3.5" />
            <span>RAG ({docCount})</span>
          </button>

          {!guestMode && isOwner && messages.length > 0 ? (
            <button
              type="button"
              onClick={() => void handleClear()}
              className="h-9 px-3 rounded-xl border border-[var(--border)] text-[13px] text-[var(--muted)] hover:text-red-400 flex items-center gap-1.5 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Clear</span>
            </button>
          ) : null}
        </div>
      </div>

      {/* Invite Drawer (Owner Only) */}
      {!guestMode && showInvite ? (
        <div className="px-7 py-5 border-b border-[var(--border)] bg-[var(--surface-2)]/60 shrink-0">
          <div className="max-w-[840px] mx-auto space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-[16px] font-semibold text-[var(--text)]">
                  Invite a teammate or friend to this Agent Room
                </h2>
                <p className="text-[13.5px] text-[var(--muted)]">
                  Guests only see this room — your private chats, API keys, and settings stay hidden.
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

            <form onSubmit={handleCreateInvite} className="flex flex-wrap gap-2.5">
              <input
                type="email"
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
                placeholder="Optional: teammate email to auto-send invite (or leave blank for link)"
                className="flex-1 min-w-[260px] h-10 px-3.5 rounded-xl bg-[var(--bg)] border border-[var(--border-strong)] text-[14px] text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
              />
              <button
                type="submit"
                disabled={creatingInvite}
                className="h-10 px-4 rounded-xl bg-[var(--accent)] text-[var(--accent-ink)] text-[14px] font-semibold flex items-center gap-2 cursor-pointer"
              >
                <Link2 className="w-4 h-4" />
                <span>{creatingInvite ? 'Creating...' : inviteEmail.trim() ? 'Send & Copy Link' : 'Generate Invite Link'}</span>
              </button>
            </form>

            {inviteNotice ? (
              <div className="text-[13.5px] text-[var(--text)]">{inviteNotice}</div>
            ) : null}

            {latestLink ? (
              <div className="flex items-center gap-2 p-2.5 rounded-xl bg-[var(--bg)] border border-[var(--border-strong)]">
                <code className="flex-1 text-[13px] font-mono text-[var(--text)] truncate px-1">
                  {latestLink}
                </code>
                <button
                  type="button"
                  onClick={() => copyUrl(latestLink)}
                  className="h-8 px-3 rounded-lg bg-[var(--surface-2)] text-[13px] text-[var(--text)] flex items-center gap-1.5 cursor-pointer shrink-0"
                >
                  {copiedLink === latestLink ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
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
                      className="flex items-center justify-between gap-2 text-[13px] px-3 py-2 rounded-lg bg-[var(--surface)] border border-[var(--border)]"
                    >
                      <span className="truncate font-mono text-[var(--muted)]">
                        {inv.email || 'Shareable link'} {inv.acceptedBy ? `· joined by ${inv.acceptedBy}` : '· pending'}
                      </span>
                      <div className="flex items-center gap-2 shrink-0">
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

      <div className="flex-1 overflow-y-auto px-6 py-7">
        <div className="max-w-[840px] mx-auto space-y-6">
          {displayedMessages.length === 0 ? (
            <div className="pt-10 text-center space-y-4">
              <h2 className="text-[24px] font-semibold text-[var(--text)]">
                Talk to your team and AI agents in one thread
              </h2>
              <p className="text-[15px] text-[var(--muted)] max-w-[560px] mx-auto">
                Click <strong>Invite</strong> above to bring a friend or teammate into this room. Tag <code className="font-mono">@planner</code>, <code className="font-mono">@coder</code>, or <code className="font-mono">@reviewer</code> anytime.
              </p>
            </div>
          ) : (
            displayedMessages.map((m) => {
              const isMe = m.senderType === 'user' && m.senderName === currentName;
              return (
                <div
                  key={m.id}
                  className={`flex flex-col ${isMe ? 'items-end' : 'items-start'}`}
                >
                  {m.senderType === 'user' ? (
                    <div className="max-w-[82%] space-y-1">
                      <div className={`text-[12.5px] font-mono text-[var(--muted)] ${isMe ? 'text-right' : 'text-left'}`}>
                        {m.senderName}
                      </div>
                      <div
                        className={`rounded-2xl px-5 py-3.5 text-[16px] font-medium whitespace-pre-wrap ${
                          isMe
                            ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                            : 'bg-[var(--surface)] border border-[var(--border-strong)] text-[var(--text)]'
                        }`}
                      >
                        {m.content}
                      </div>
                    </div>
                  ) : (
                    <div className="w-full space-y-2">
                      <div className="flex items-center gap-2.5 text-[13px] font-mono">
                        <span className="px-2.5 py-0.5 rounded-md bg-[var(--surface-2)] border border-[var(--border-strong)] text-[var(--text)] font-semibold">
                          @{m.senderName}
                        </span>
                      </div>
                      <div className="pl-1">
                        <MarkdownText content={m.content} />
                      </div>
                    </div>
                  )}
                </div>
              );
            })
          )}

          {sending ? <ThinkingIndicator label="Agents collaborating" /> : null}

          {error ? (
            <div className="text-[14px] text-red-400 bg-red-500/10 border border-red-500/25 rounded-xl px-4 py-2.5">
              {error}
            </div>
          ) : null}

          <div ref={bottomRef} />
        </div>
      </div>

      <form onSubmit={handleSend} className="px-6 py-4 border-t border-[var(--border)] bg-[var(--surface)] shrink-0">
        <div className="max-w-[840px] mx-auto space-y-2.5">
          <div className="flex flex-wrap items-center gap-2">
            {AGENT_TAGS.map((tag) => (
              <button
                key={tag}
                type="button"
                onClick={() => setInput((prev) => (prev ? `${prev} ${tag} ` : `${tag} `))}
                className="px-3 py-1 rounded-full bg-[var(--surface-2)] border border-[var(--border)] text-[13px] font-mono text-[var(--muted)] hover:text-[var(--text)] cursor-pointer"
              >
                {tag}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-2.5">
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Message the room or tag @planner, @coder, @reviewer..."
              className="flex-1 h-12 px-4 rounded-xl bg-[var(--bg)] border border-[var(--border-strong)] text-[16px] text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
            />
            <button
              type="submit"
              disabled={sending || !input.trim()}
              className="h-12 w-12 rounded-xl bg-[var(--accent)] text-[var(--accent-ink)] disabled:opacity-40 flex items-center justify-center shrink-0 cursor-pointer"
              aria-label="Send to agent room"
            >
              <ArrowUp className="w-5 h-5" strokeWidth={2} />
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
