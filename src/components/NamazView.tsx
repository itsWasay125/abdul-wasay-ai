import { useEffect, useState } from 'react';
import { BellRing, Clock, ExternalLink, PhoneCall } from 'lucide-react';
import { apiRequest } from '../api';
import type { KarachiNamazResponse, PrayerScheduleItem } from '../types';

interface NamazViewProps {
  isOwner: boolean;
  onTriggerTestCall: (prayer: PrayerScheduleItem) => void;
}

function format12h(hhmm: string): string {
  const [hStr, mStr] = hhmm.split(':');
  const h24 = Number(hStr) || 0;
  const period = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${mStr || '00'} ${period}`;
}

function getLiveKarachiClock(): string {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Karachi',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  }).format(new Date());
}

export function NamazView({ isOwner, onTriggerTestCall }: NamazViewProps) {
  const [data, setData] = useState<KarachiNamazResponse | null>(null);
  const [clock, setClock] = useState(getLiveKarachiClock);
  const [ringingId, setRingingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    apiRequest<KarachiNamazResponse>('/api/namaz/karachi', { skipAuth: true })
      .then(setData)
      .catch((err) => setError(err instanceof Error ? err.message : 'Failed to load prayer times'));

    const id = window.setInterval(() => setClock(getLiveKarachiClock()), 1000);
    return () => window.clearInterval(id);
  }, []);

  async function handleBroadcastPrayer(prayer: PrayerScheduleItem) {
    setRingingId(prayer.id);
    setError(null);
    setNotice(null);
    try {
      await apiRequest('/api/agent-room/broadcast-call', {
        method: 'POST',
        body: JSON.stringify({
          message: `${prayer.name} ki namaz ka time ho gaya hai (${format12h(prayer.namaz)} Karachi)`,
          imageUrl: prayer.imageUrl,
          hadith: prayer.hadith,
        }),
      });
      onTriggerTestCall(prayer);
      setNotice(`Rang everyone for ${prayer.name} Namaz with Hadith!`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to ring everyone');
    } finally {
      setRingingId(null);
    }
  }

  return (
    <div className="p-6 sm:p-8 max-w-[1100px] mx-auto space-y-7">
      {/* Header Banner */}
      <div className="rounded-2xl overflow-hidden border border-[var(--border-strong)] bg-[var(--surface)]">
        <div className="relative h-40 sm:h-48 bg-[#0b1915]">
          <img
            src="/namaz-card.svg"
            alt="Karachi Prayer Times"
            className="w-full h-full object-cover"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-black/75 via-black/30 to-transparent flex flex-col justify-end p-6">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <div className="text-[12.5px] font-mono text-[#e8d5a3]">
                  {data?.city || 'Karachi, Pakistan'} · Hanafi (Karachi Method)
                </div>
                <h1 className="text-[26px] sm:text-[30px] font-semibold text-white tracking-[-0.02em]">
                  Daily Namaz Times & Hadith
                </h1>
                {data?.hijriDate ? (
                  <div className="text-[13.5px] text-white/80 mt-0.5">
                    {data.date} · {data.hijriDate}
                  </div>
                ) : null}
              </div>
              <div className="px-4 py-2 rounded-xl bg-black/45 backdrop-blur-md border border-white/15 text-right">
                <div className="text-[11px] font-mono text-white/70 uppercase">Karachi Live</div>
                <div className="text-[18px] font-mono font-semibold text-white tabular-nums">
                  {clock}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {error ? (
        <div className="text-[14px] text-red-400 bg-red-500/10 border border-red-500/25 rounded-xl px-4 py-3">
          {error}
        </div>
      ) : null}

      {notice ? (
        <div className="text-[14px] text-[var(--text)] bg-[var(--accent-soft)] border border-[var(--border-strong)] rounded-xl px-4 py-3">
          {notice}
        </div>
      ) : null}

      {/* Daily Hadith Card */}
      {data?.dailyHadith ? (
        <div className="rounded-2xl bg-[var(--surface)] border border-[var(--border-strong)] p-6 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[13px] font-mono font-medium text-[var(--muted)]">
              Daily Hadith · {data.date}
            </span>
            <a
              href={data.dailyHadith.sourceUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 text-[13px] font-medium text-[var(--text)] underline underline-offset-4 hover:opacity-80"
            >
              <span>Islam360</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          </div>
          <p
            dir="rtl"
            className="text-[22px] sm:text-[24px] leading-loose text-[var(--text)] font-medium text-right"
          >
            {data.dailyHadith.arabic}
          </p>
          <p className="text-[16px] text-[var(--text)] leading-relaxed">
            “{data.dailyHadith.english}”
          </p>
          <p className="text-[14.5px] text-[var(--muted)] leading-relaxed">
            {data.dailyHadith.urdu}
          </p>
          <div className="text-[12.5px] font-mono text-[var(--muted)] pt-1">
            — {data.dailyHadith.reference}
          </div>
        </div>
      ) : null}

      {/* 5 Daily Namaz Times */}
      <div className="rounded-2xl bg-[var(--surface)] border border-[var(--border)] overflow-hidden">
        <div className="px-6 py-4 border-b border-[var(--border)] flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Clock className="w-4 h-4 text-[var(--muted)]" />
            <h2 className="text-[18px] font-semibold text-[var(--text)]">
              5 Daily Prayers (Karachi Time)
            </h2>
          </div>
          <span className="text-[12.5px] font-mono text-emerald-500">
            Auto-Call at Namaz Time: Asr · Maghrib · Isha
          </span>
        </div>

        <div className="divide-y divide-[var(--border)]">
          {(data?.prayers ?? []).map((p) => (
            <div
              key={p.id}
              className="px-6 py-4 flex flex-wrap items-center justify-between gap-4 hover:bg-[var(--surface-2)]/40 transition-colors"
            >
              <div className="space-y-1 min-w-[200px]">
                <div className="flex items-center gap-2.5">
                  <span className="text-[17px] font-semibold text-[var(--text)]">{p.name}</span>
                  {p.autoCall ? (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-500 text-[11.5px] font-mono font-medium">
                      <BellRing className="w-3 h-3" />
                      <span>Auto-Call ON</span>
                    </span>
                  ) : null}
                </div>
                <div className="text-[13px] text-[var(--muted)] max-w-[520px]">
                  {p.hadith.urdu} <span className="font-mono text-[11.5px]">({p.hadith.reference})</span>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-4">
                <div className="text-right">
                  <div className="text-[11px] font-mono text-[var(--muted)] uppercase">Azaan</div>
                  <div className="text-[14.5px] font-mono text-[var(--muted)] tabular-nums">
                    {format12h(p.azaan)}
                  </div>
                </div>
                <div className="text-right px-3 py-1.5 rounded-xl bg-[var(--surface-2)] border border-[var(--border-strong)]">
                  <div className="text-[11px] font-mono text-[var(--muted)] uppercase">Namaz</div>
                  <div className="text-[15.5px] font-mono font-semibold text-[var(--text)] tabular-nums">
                    {format12h(p.namaz)}
                  </div>
                </div>
                {isOwner && p.autoCall ? (
                  <button
                    type="button"
                    disabled={ringingId === p.id}
                    onClick={() => void handleBroadcastPrayer(p)}
                    className="h-9 px-3.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-[13px] font-medium flex items-center gap-1.5 disabled:opacity-40 cursor-pointer"
                  >
                    <PhoneCall className="w-3.5 h-3.5" />
                    <span>{ringingId === p.id ? 'Ringing...' : 'Ring All'}</span>
                  </button>
                ) : null}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
