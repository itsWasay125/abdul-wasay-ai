import nodemailer from 'nodemailer';
import type { EmailConfig, PublicEmailConfig } from './types.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isValidEmail(value: string): boolean {
  return EMAIL_RE.test(value.trim());
}

function maskSecret(val: string): string {
  const s = val.trim();
  if (!s) return '';
  if (s.length <= 8) return '••••••••';
  return `${s.slice(0, 4)}••••${s.slice(-4)}`;
}

export function toPublicEmailConfig(cfg: EmailConfig): PublicEmailConfig {
  const hasCredentials =
    cfg.provider === 'resend'
      ? Boolean(cfg.resendApiKey.trim())
      : Boolean(cfg.smtpUser.trim() && cfg.smtpPass.trim());

  return {
    provider: cfg.provider,
    fromEmail: cfg.fromEmail,
    smtpHost: cfg.smtpHost,
    smtpPort: cfg.smtpPort,
    smtpUser: cfg.smtpUser,
    hasResendKey: Boolean(cfg.resendApiKey.trim()),
    maskedResendKey: maskSecret(cfg.resendApiKey),
    hasSmtpPass: Boolean(cfg.smtpPass.trim()),
    hasCredentials,
    ownerAlertEmail: cfg.ownerAlertEmail,
    alertOnKeyError: cfg.alertOnKeyError,
  };
}

export async function sendEmailMessage(
  cfg: EmailConfig,
  params: { to: string; subject: string; body: string },
): Promise<{ ok: boolean; id?: string; error?: string }> {
  const to = params.to.trim();
  const subject = params.subject.trim();
  const body = params.body.trim();

  if (!isValidEmail(to)) return { ok: false, error: 'Invalid recipient email address' };
  if (!subject) return { ok: false, error: 'Email subject is required' };
  if (!body) return { ok: false, error: 'Email body is required' };

  if (cfg.provider === 'resend') {
    const apiKey = cfg.resendApiKey.trim();
    if (!apiKey) {
      return { ok: false, error: 'Add your Resend API key in Email Settings first (free at resend.com)' };
    }
    const from = cfg.fromEmail.trim() || 'Abdul Wasay AI <onboarding@resend.dev>';
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        signal: controller.signal,
        body: JSON.stringify({
          from,
          to: [to],
          subject,
          text: body,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { id?: string; message?: string };
      if (!res.ok) {
        return { ok: false, error: data.message || `Resend HTTP ${res.status}` };
      }
      return { ok: true, id: data.id || 'sent' };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Resend request failed' };
    } finally {
      clearTimeout(timer);
    }
  }

  // SMTP (Gmail App Password or custom SMTP)
  const host = cfg.smtpHost.trim() || 'smtp.gmail.com';
  const port = Number(cfg.smtpPort) || 465;
  const user = cfg.smtpUser.trim();
  const pass = cfg.smtpPass.trim();

  if (!user || !pass) {
    return {
      ok: false,
      error: 'Add your Gmail address and 16-character App Password in Email Settings first',
    };
  }

  try {
    const transporter = nodemailer.createTransport({
      host,
      port,
      secure: port === 465,
      auth: { user, pass },
    });

    const info = await transporter.sendMail({
      from: cfg.fromEmail.trim() || user,
      to,
      subject,
      text: body,
    });
    return { ok: true, id: info.messageId };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'SMTP send failed' };
  }
}
