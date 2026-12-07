import { useState, type FormEvent } from 'react';
import { ExternalLink, Mail, Save, Send, Sparkles } from 'lucide-react';
import { apiRequest } from '../api';
import type { EmailLog, PublicEmailConfig } from '../types';

interface EmailViewProps {
  config: PublicEmailConfig;
  logs: EmailLog[];
  onConfigChange: (cfg: PublicEmailConfig) => void;
  onLogsChange: (logs: EmailLog[]) => void;
}

export function EmailView({ config, logs, onConfigChange, onLogsChange }: EmailViewProps) {
  const [provider, setProvider] = useState<'resend' | 'smtp'>(config.provider);
  const [fromEmail, setFromEmail] = useState(config.fromEmail);
  const [resendApiKey, setResendApiKey] = useState('');
  const [smtpHost, setSmtpHost] = useState(config.smtpHost);
  const [smtpPort, setSmtpPort] = useState(String(config.smtpPort || 465));
  const [smtpUser, setSmtpUser] = useState(config.smtpUser);
  const [smtpPass, setSmtpPass] = useState('');
  const [ownerAlertEmail, setOwnerAlertEmail] = useState(
    config.ownerAlertEmail || 'itswasay125@gmail.com',
  );
  const [alertOnKeyError, setAlertOnKeyError] = useState(config.alertOnKeyError ?? true);
  const [savingCfg, setSavingCfg] = useState(false);

  const [to, setTo] = useState('');
  const [prompt, setPrompt] = useState('');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [drafting, setDrafting] = useState(false);
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handleSaveConfig(e: FormEvent) {
    e.preventDefault();
    setSavingCfg(true);
    setError(null);
    setNotice(null);
    try {
      const payload: Record<string, unknown> = {
        provider,
        fromEmail: fromEmail.trim(),
        smtpHost: smtpHost.trim(),
        smtpPort: Number(smtpPort) || 465,
        smtpUser: smtpUser.trim(),
        ownerAlertEmail: ownerAlertEmail.trim(),
        alertOnKeyError,
      };
      if (resendApiKey.trim()) payload.resendApiKey = resendApiKey.trim();
      if (smtpPass.trim()) payload.smtpPass = smtpPass.trim();

      const res = await apiRequest<{ emailConfig: PublicEmailConfig }>('/api/email/config', {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      onConfigChange(res.emailConfig);
      setResendApiKey('');
      setSmtpPass('');
      setNotice('Email provider settings saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save email settings');
    } finally {
      setSavingCfg(false);
    }
  }

  async function handleDraft() {
    if (!prompt.trim()) return;
    setDrafting(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ subject: string; body: string; providerUsed: string }>(
        '/api/email/draft',
        {
          method: 'POST',
          body: JSON.stringify({ to: to.trim(), instructions: prompt.trim() }),
        },
      );
      setSubject(res.subject);
      setBody(res.body);
      setNotice('AI draft ready — review and click Approve & Send.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Draft failed');
    } finally {
      setDrafting(false);
    }
  }

  async function handleSend(e: FormEvent) {
    e.preventDefault();
    if (!to.trim() || !subject.trim() || !body.trim()) return;
    setSending(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ ok: boolean; log: EmailLog }>('/api/email/send', {
        method: 'POST',
        body: JSON.stringify({ to: to.trim(), subject: subject.trim(), body: body.trim() }),
      });
      onLogsChange([res.log, ...logs]);
      setNotice(`Email delivered to ${res.log.to}`);
      setSubject('');
      setBody('');
      setPrompt('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Send failed');
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="p-8 max-w-[1280px] mx-auto space-y-8">
      <div>
        <h1 className="text-[30px] font-semibold text-[var(--text)] tracking-[-0.025em]">
          AI Email & Outbound Automation
        </h1>
        <p className="text-[16px] text-[var(--muted)] mt-1">
          Draft emails with your LLM + RAG, review them, and send via Resend Free API (Vercel-ready) or Gmail SMTP
        </p>
      </div>

      {error ? (
        <div className="text-[15px] text-red-400 bg-red-500/10 border border-red-500/25 rounded-xl px-4 py-3">
          {error}
        </div>
      ) : null}

      {notice ? (
        <div className="text-[15px] text-[var(--text)] bg-[var(--accent-soft)] border border-[var(--border-strong)] rounded-xl px-4 py-3">
          {notice}
        </div>
      ) : null}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Compose + AI Draft */}
        <div className="lg:col-span-7 bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-6 space-y-5">
          <div className="flex items-center justify-between">
            <h2 className="text-[19px] font-semibold text-[var(--text)]">Compose & Approve</h2>
            <span
              className={`text-[13px] font-mono px-2.5 py-1 rounded-md border ${
                config.hasCredentials
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400'
                  : 'border-amber-500/30 bg-amber-500/10 text-amber-400'
              }`}
            >
              {config.hasCredentials ? `${config.provider.toUpperCase()} ready` : 'Add key on right'}
            </span>
          </div>

          <div className="flex gap-2.5">
            <input
              type="text"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="Ask AI to write an email (e.g. follow up with client about our AI demo)"
              className="flex-1 h-11 px-4 rounded-xl bg-[var(--bg)] border border-[var(--border-strong)] text-[15px] text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
            />
            <button
              type="button"
              disabled={drafting || !prompt.trim()}
              onClick={() => void handleDraft()}
              className="h-11 px-4 rounded-xl bg-[var(--surface-2)] hover:opacity-90 border border-[var(--border-strong)] text-[14px] font-medium text-[var(--text)] flex items-center gap-2 shrink-0 cursor-pointer disabled:opacity-40"
            >
              <Sparkles className="w-4 h-4" />
              <span>{drafting ? 'Drafting...' : 'AI Draft'}</span>
            </button>
          </div>

          <form onSubmit={handleSend} className="space-y-4">
            <input
              type="email"
              required
              value={to}
              onChange={(e) => setTo(e.target.value)}
              placeholder="Recipient email (e.g. boss@company.com)"
              className="w-full h-11 px-4 rounded-xl bg-[var(--bg)] border border-[var(--border-strong)] text-[15px] text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
            />
            <input
              type="text"
              required
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              placeholder="Email subject"
              className="w-full h-11 px-4 rounded-xl bg-[var(--bg)] border border-[var(--border-strong)] text-[15px] text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
            />
            <textarea
              rows={7}
              required
              value={body}
              onChange={(e) => setBody(e.target.value)}
              placeholder="Email body..."
              className="w-full p-4 rounded-xl bg-[var(--bg)] border border-[var(--border-strong)] text-[15px] text-[var(--text)] focus:outline-none focus:border-[var(--accent)] resize-y leading-relaxed"
            />
            <button
              type="submit"
              disabled={sending || !to.trim() || !subject.trim() || !body.trim()}
              className="h-11 px-6 rounded-xl bg-[var(--accent)] text-[var(--accent-ink)] text-[15px] font-semibold hover:opacity-90 disabled:opacity-40 flex items-center gap-2 cursor-pointer"
            >
              <Send className="w-4 h-4" />
              <span>{sending ? 'Sending...' : 'Approve & Send Email'}</span>
            </button>
          </form>
        </div>

        {/* Provider Config */}
        <div className="lg:col-span-5 bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-6 space-y-5">
          <div>
            <h2 className="text-[19px] font-semibold text-[var(--text)]">Email Backend Setup</h2>
            <p className="text-[14px] text-[var(--muted)] mt-1">
              Resend works natively on Vercel (3,000 free/mo). Gmail SMTP works with a 16-char App Password.
            </p>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setProvider('resend')}
              className={`h-10 rounded-xl border text-[14px] font-medium cursor-pointer ${
                provider === 'resend'
                  ? 'bg-[var(--accent)] text-[var(--accent-ink)] border-transparent'
                  : 'bg-[var(--bg)] text-[var(--muted)] border-[var(--border-strong)]'
              }`}
            >
              Resend API (Free)
            </button>
            <button
              type="button"
              onClick={() => setProvider('smtp')}
              className={`h-10 rounded-xl border text-[14px] font-medium cursor-pointer ${
                provider === 'smtp'
                  ? 'bg-[var(--accent)] text-[var(--accent-ink)] border-transparent'
                  : 'bg-[var(--bg)] text-[var(--muted)] border-[var(--border-strong)]'
              }`}
            >
              Gmail / SMTP
            </button>
          </div>

          <form onSubmit={handleSaveConfig} className="space-y-4">
            <div>
              <label className="block text-[14px] font-medium text-[var(--muted)] mb-1.5">From</label>
              <input
                type="text"
                value={fromEmail}
                onChange={(e) => setFromEmail(e.target.value)}
                placeholder="Abdul Wasay AI <onboarding@resend.dev>"
                className="w-full h-11 px-3.5 rounded-xl bg-[var(--bg)] border border-[var(--border-strong)] text-[14px] text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
              />
            </div>

            {provider === 'resend' ? (
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-[14px] font-medium text-[var(--muted)]">
                    Resend API Key {config.hasResendKey ? `(${config.maskedResendKey})` : ''}
                  </label>
                  <a
                    href="https://resend.com/api-keys"
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-[13px] text-[var(--muted)] hover:text-[var(--text)] underline"
                  >
                    <span>Get free key</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                </div>
                <input
                  type="password"
                  value={resendApiKey}
                  onChange={(e) => setResendApiKey(e.target.value)}
                  placeholder={config.hasResendKey ? 'Enter new key to replace' : 're_...'}
                  className="w-full h-11 px-3.5 rounded-xl bg-[var(--bg)] border border-[var(--border-strong)] text-[14px] font-mono text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
                />
              </div>
            ) : (
              <>
                <div className="grid grid-cols-3 gap-2.5">
                  <input
                    type="text"
                    value={smtpHost}
                    onChange={(e) => setSmtpHost(e.target.value)}
                    placeholder="smtp.gmail.com"
                    className="col-span-2 h-11 px-3.5 rounded-xl bg-[var(--bg)] border border-[var(--border-strong)] text-[14px] font-mono text-[var(--text)]"
                  />
                  <input
                    type="number"
                    value={smtpPort}
                    onChange={(e) => setSmtpPort(e.target.value)}
                    placeholder="465"
                    className="h-11 px-3.5 rounded-xl bg-[var(--bg)] border border-[var(--border-strong)] text-[14px] font-mono text-[var(--text)]"
                  />
                </div>
                <input
                  type="email"
                  value={smtpUser}
                  onChange={(e) => setSmtpUser(e.target.value)}
                  placeholder="your.email@gmail.com"
                  className="w-full h-11 px-3.5 rounded-xl bg-[var(--bg)] border border-[var(--border-strong)] text-[14px] text-[var(--text)]"
                />
                <input
                  type="password"
                  value={smtpPass}
                  onChange={(e) => setSmtpPass(e.target.value)}
                  placeholder={config.hasSmtpPass ? 'App password saved (enter to replace)' : 'Gmail 16-char App Password'}
                  className="w-full h-11 px-3.5 rounded-xl bg-[var(--bg)] border border-[var(--border-strong)] text-[14px] font-mono text-[var(--text)]"
                />
              </>
            )}

            <div className="pt-3 border-t border-[var(--border)] space-y-3">
              <div>
                <label className="block text-[14px] font-medium text-[var(--muted)] mb-1.5">
                  Owner Key-Expiry Alert Email
                </label>
                <input
                  type="email"
                  value={ownerAlertEmail}
                  onChange={(e) => setOwnerAlertEmail(e.target.value)}
                  placeholder="itswasay125@gmail.com"
                  className="w-full h-11 px-3.5 rounded-xl bg-[var(--bg)] border border-[var(--border-strong)] text-[14px] text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
                />
              </div>
              <label className="flex items-center gap-2.5 text-[14px] text-[var(--text)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={alertOnKeyError}
                  onChange={(e) => setAlertOnKeyError(e.target.checked)}
                  className="w-4 h-4 accent-[#dde2d7]"
                />
                <span>Auto-email me when any AI API key expires or fails (401/402/403/429)</span>
              </label>
            </div>

            <button
              type="submit"
              disabled={savingCfg}
              className="w-full h-11 rounded-xl bg-[var(--accent)] text-[var(--accent-ink)] text-[15px] font-semibold hover:opacity-90 flex items-center justify-center gap-2 cursor-pointer"
            >
              <Save className="w-4 h-4" />
              <span>{savingCfg ? 'Saving...' : 'Save Email Settings'}</span>
            </button>
          </form>
        </div>
      </div>

      {/* Sent Logs */}
      <div className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-[var(--border)] flex items-center justify-between">
          <h2 className="text-[18px] font-semibold text-[var(--text)]">Email Delivery Log</h2>
          <span className="text-[13px] font-mono text-[var(--muted)]">{logs.length} records</span>
        </div>
        {logs.length === 0 ? (
          <div className="p-6 text-[15px] text-[var(--muted)] flex items-center gap-2">
            <Mail className="w-4 h-4" />
            <span>No emails sent yet.</span>
          </div>
        ) : (
          <div className="divide-y divide-[var(--border)]">
            {logs.map((log) => (
              <div key={log.id} className="px-6 py-4 flex items-start justify-between gap-4">
                <div className="min-w-0">
                  <div className="text-[15px] font-medium text-[var(--text)] truncate">
                    {log.subject} → {log.to}
                  </div>
                  <div className="text-[13px] font-mono text-[var(--muted)] mt-0.5">{log.detail}</div>
                </div>
                <span
                  className={`text-[13px] font-mono px-2.5 py-0.5 rounded shrink-0 ${
                    log.status === 'sent'
                      ? 'bg-emerald-500/15 text-emerald-400'
                      : 'bg-red-500/15 text-red-400'
                  }`}
                >
                  {log.status}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
