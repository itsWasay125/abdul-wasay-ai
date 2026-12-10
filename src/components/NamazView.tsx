import { useEffect, useMemo, useState } from 'react';
import { ExternalLink, PhoneCall } from 'lucide-react';
import { apiRequest } from '../api';
import type { KarachiNamazResponse, PrayerScheduleItem } from '../types';

interface NamazViewProps {
  isOwner: boolean;
}

function format12h(hhmm: string): string {
  const [hStr, mStr] = hhmm.split(':');
  const h24 = Number(hStr) || 0;
  const period = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${mStr || '00'} ${period}`;
}

function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}

function getKarachiNow(): { display: string; minutes: number } {
  const now = new Date();
  const display = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Karachi',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  }).format(now);
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Karachi',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(now);
  const h = Number(parts.find((p) => p.type === 'hour')?.value || 0);
  const m = Number(parts.find((p) => p.type === 'minute')?.value || 0);
  return { display, minutes: h * 60 + m };
}

export function NamazView({ isOwner }: NamazViewProps) {
  const [data, setData] = useState<KarachiNamazResponse | null>(null);
  const [nowKarachi, setNowKarachi] = useState(getKarachiNow);
  const [ringingId, setRingingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    apiRequest<KarachiNamazResponse>('/api/namaz/karachi', { skipAuth: true })
      .then(setData)
      .catch((err) => setError(err instanceof Error ? err.message : 'Failed to load prayer times'));

    const id = window.setInterval(() => setNowKarachi(getKarachiNow()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const nextPrayerId = useMemo(() => {
    if (!data?.prayers.length) return null;
    const upcoming = data.prayers.find((p) => toMinutes(p.namaz) > nowKarachi.minutes);
    return upcoming ? upcoming.id : data.prayers[0].id;
  }, [data, nowKarachi.minutes]);

  async function handleBroadcastPrayer(prayer: PrayerScheduleItem) {
    setRingingId(prayer.id);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ pushed?: number }>('/api/agent-room/broadcast-call', {
        method: 'POST',
        body: JSON.stringify({
          prayerId: prayer.id,
          message: `${prayer.name} ki namaz ka time ho gaya hai (${format12h(prayer.namaz)} Karachi)`,
          imageUrl: prayer.imageUrl,
          hadith: prayer.hadith,
        }),
      });
      const count = res.pushed ?? 0;
      setNotice(
        count > 0
          ? `${prayer.name} alert sent · Push delivered to ${count} device${count === 1 ? '' : 's'}`
          : `${prayer.name} alert sent to active tabs · 0 background push devices (teammates must click "Enable Push" once)`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to ring users');
    } finally {
      setRingingId(null);
    }
  }

  return (
    <div className="p-6 sm:p-8 max-w-[1160px] mx-auto space-y-8">
      {/* Quiet Editorial Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 pb-6 border-b border-[var(--border)]">
        <div className="space-y-1">
          <h1 className="text-[28px] sm:text-[32px] font-semibold text-[var(--text)] tracking-[-0.025em]">
            Karachi prayer times
          </h1>
          <p className="text-[15px] text-[var(--muted)]">
            {data?.date ? `${data.date}` : 'Today'}
            {data?.hijriDate ? ` · ${data.hijriDate}` : ''} · Hanafi, University of Islamic Sciences
          </p>
        </div>
        <div className="text-left sm:text-right">
          <div className="text-[13px] text-[var(--muted)]">Karachi local time</div>
          <div className="text-[22px] font-mono font-medium text-[var(--text)] tabular-nums tracking-[-0.02em]">
            {nowKarachi.display}
          </div>
        </div>
      </div>

      {error ? (
        <div className="text-[14px] text-red-400 bg-red-500/10 border border-red-500/25 rounded-xl px-4 py-3">
          {error}
        </div>
      ) : null}

      {notice ? (
        <div className="text-[14px] text-[var(--text)] bg-[var(--surface)] border border-[var(--border-strong)] rounded-xl px-4 py-3">
          {notice}
        </div>
      ) : null}

      {/* Main 12-Col Editorial Split: Timetable (7) + Daily Hadith (5) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* 5-Prayer Timetable */}
        <section className="lg:col-span-7 bg-[var(--surface)] border border-[var(--border)] rounded-2xl overflow-hidden">
          <div className="px-6 py-4 border-b border-[var(--border)] flex items-center justify-between gap-3">
            <h2 className="text-[16px] font-semibold text-[var(--text)]">Daily schedule</h2>
            <span className="text-[13px] text-[var(--muted)]">
              Auto-call for users at Asr, Maghrib &amp; Isha
            </span>
          </div>

          {/* Column Headers */}
          <div className="grid grid-cols-12 gap-2 px-6 py-2.5 border-b border-[var(--border)] text-[13px] font-medium text-[var(--muted)]">
            <div className="col-span-4">Prayer</div>
            <div className="col-span-3 text-right">Azaan</div>
            <div className="col-span-3 text-right">Namaz</div>
            <div className="col-span-2 text-right">{isOwner ? 'Alert' : 'Call'}</div>
          </div>

          <div className="divide-y divide-[var(--border)]">
            {(data?.prayers ?? []).map((p) => {
              const isNext = p.id === nextPrayerId;
              return (
                <div
                  key={p.id}
                  className={`px-6 py-4 transition-colors ${
                    isNext ? 'bg-[var(--surface-2)]/70' : 'hover:bg-[var(--surface-2)]/35'
                  }`}
                >
                  <div className="grid grid-cols-12 gap-2 items-center">
                    <div className="col-span-4 flex items-center gap-2.5 min-w-0">
                      <span
                        className={`w-2 h-2 rounded-full shrink-0 ${
                          isNext ? 'bg-[var(--text)]' : 'bg-[var(--border-strong)]'
                        }`}
                      />
                      <span className="text-[16px] font-medium text-[var(--text)] truncate">
                        {p.name}
                      </span>
                    </div>

                    <div className="col-span-3 text-right text-[14.5px] font-mono text-[var(--muted)] tabular-nums">
                      {format12h(p.azaan)}
                    </div>

                    <div className="col-span-3 text-right text-[15px] font-mono font-medium text-[var(--text)] tabular-nums">
                      {format12h(p.namaz)}
                    </div>

                    <div className="col-span-2 flex justify-end">
                      {isOwner && p.autoCall ? (
                        <button
                          type="button"
                          disabled={ringingId === p.id}
                          onClick={() => void handleBroadcastPrayer(p)}
                          title={`Send ${p.name} call alert to all users`}
                          className="h-8 px-2.5 rounded-lg bg-[var(--surface-2)] border border-[var(--border-strong)] text-[12.5px] font-medium text-[var(--text)] hover:bg-[var(--accent)] hover:text-[var(--accent-ink)] disabled:opacity-40 inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                        >
                          <PhoneCall className="w-3.5 h-3.5" strokeWidth={1.75} />
                          <span>{ringingId === p.id ? 'Sending' : 'Ring'}</span>
                        </button>
                      ) : (
                        <span className="text-[12.5px] font-mono text-[var(--muted)]">
                          {p.autoCall ? 'Auto' : '—'}
                        </span>
                      )}
                    </div>
                  </div>

                  {p.autoCall ? (
                    <p className="mt-2 pl-4.5 text-[13px] text-[var(--muted)] leading-relaxed">
                      {p.hadith.urdu}{' '}
                      <span className="font-mono text-[12px] opacity-80">({p.hadith.reference})</span>
                    </p>
                  ) : null}
                </div>
              );
            })}
          </div>
        </section>

        {/* Daily Hadith Reading Card */}
        <aside className="lg:col-span-5 bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-6 space-y-5">
          <div className="flex items-center justify-between gap-2 pb-4 border-b border-[var(--border)]">
            <h2 className="text-[16px] font-semibold text-[var(--text)]">Hadith of the day</h2>
            <a
              href={data?.dailyHadith.sourceUrl || 'https://theislam360.com/'}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 text-[13px] text-[var(--muted)] hover:text-[var(--text)] transition-colors"
            >
              <span>Islam360</span>
              <ExternalLink className="w-3.5 h-3.5" strokeWidth={1.75} />
            </a>
          </div>

          {data?.dailyHadith ? (
            <div className="space-y-4">
              <p
                dir="rtl"
                lang="ar"
                className="text-[22px] leading-[1.9] text-[var(--text)] text-right font-medium"
              >
                {data.dailyHadith.arabic}
              </p>

              <p className="text-[16px] text-[var(--text)] leading-[1.65]">
                “{data.dailyHadith.english}”
              </p>

              <p className="text-[14.5px] text-[var(--muted)] leading-[1.65]">
                {data.dailyHadith.urdu}
              </p>

              <div className="pt-4 border-t border-[var(--border)] text-[13px] font-mono text-[var(--muted)]">
                {data.dailyHadith.reference}
              </div>
            </div>
          ) : (
            <div className="py-8 text-[14px] text-[var(--muted)]">Loading today’s hadith...</div>
          )}
        </aside>
      </div>
    </div>
  );
}
