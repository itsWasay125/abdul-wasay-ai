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
  azaan: string; // HH:MM (24h, Asia/Karachi)
  namaz: string; // HH:MM (24h, Asia/Karachi — Jama'at time)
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

const ISLAM360_URL = 'https://theislam360.com/';

const PRAYER_HADITHS: Record<PrayerScheduleItem['id'], HadithEntry> = {
  fajr: {
    arabic: 'مَنْ صَلَّى الْبَرْدَيْنِ دَخَلَ الْجَنَّةَ',
    english: 'Whoever prays the two cool prayers (Fajr and Asr) will enter Paradise.',
    urdu: 'Jo shakhs do thandi namazein (Fajr aur Asr) pabandi se parhega, wo Jannat me dakhil hoga.',
    reference: 'Sahih al-Bukhari 574 · Islam360',
    sourceUrl: ISLAM360_URL,
  },
  dhuhr: {
    arabic: 'أَحَبُّ الأَعْمَالِ إِلَى اللَّهِ الصَّلاَةُ لِوَقْتِهَا',
    english: 'The deed most beloved to Allah is offering the prayer at its stated time.',
    urdu: 'Allah ke nazdeek sab se pasandeeda amal namaz ko uske muqarrar waqt par ada karna hai.',
    reference: 'Sahih al-Bukhari 527 · Islam360',
    sourceUrl: ISLAM360_URL,
  },
  asr: {
    arabic: 'مَنْ صَلَّى الْبَرْدَيْنِ دَخَلَ الْجَنَّةَ',
    english: 'Whoever offers the two cool prayers (Fajr and Asr) regularly will enter Paradise.',
    urdu: 'Jo shakhs Fajr aur Asr ki namaz pabandi se ada karega, wo Jannat me dakhil hoga.',
    reference: 'Sahih al-Bukhari 574 · Islam360',
    sourceUrl: ISLAM360_URL,
  },
  maghrib: {
    arabic: 'كَانَ النَّبِيُّ ﷺ يُصَلِّي الْمَغْرِبَ إِذَا وَجَبَتِ الشَّمْسُ',
    english: 'The Prophet (ﷺ) used to offer the Maghrib prayer immediately after sunset without delay.',
    urdu: 'Nabi Kareem (ﷺ) suraj ghuroob hote hi foran Maghrib ki namaz ada farmaya karte the.',
    reference: 'Sahih al-Bukhari 559 · Islam360',
    sourceUrl: ISLAM360_URL,
  },
  isha: {
    arabic: 'مَنْ صَلَّى الْعِشَاءَ فِي جَمَاعَةٍ فَكَأَنَّمَا قَامَ نِصْفَ اللَّيْلِ',
    english: 'Whoever prays Isha in congregation, it is as if he stood in prayer for half the night.',
    urdu: 'Jis ne Isha ki namaz ba-jamaat parhi, goya usne aadhi raat ibadat me guzari.',
    reference: 'Sahih Muslim 656 · Islam360',
    sourceUrl: ISLAM360_URL,
  },
};

const DAILY_HADITHS: readonly HadithEntry[] = [
  {
    arabic: 'إِنَّمَا الأَعْمَالُ بِالنِّيَّاتِ',
    english: 'Actions are judged only by intentions, and every person will get what they intended.',
    urdu: 'Amaal ka daromadar niyaton par hai, aur har shakhs ko wahi milega jis ki usne niyat ki.',
    reference: 'Sahih al-Bukhari 1 · Islam360',
    sourceUrl: ISLAM360_URL,
  },
  {
    arabic: 'خَيْرُكُمْ مَنْ تَعَلَّمَ الْقُرْآنَ وَعَلَّمَهُ',
    english: 'The best among you are those who learn the Quran and teach it.',
    urdu: 'Tum me se behtareen wo hai jo Quran seekhe aur dusron ko sikhaye.',
    reference: 'Sahih al-Bukhari 5027 · Islam360',
    sourceUrl: ISLAM360_URL,
  },
  {
    arabic: 'الْمُسْلِمُ مَنْ سَلِمَ الْمُسْلِمُونَ مِنْ لِسَانِهِ وَيَدِهِ',
    english: 'A Muslim is the one from whose tongue and hands other Muslims are safe.',
    urdu: 'Kamil Musalman wo hai jis ki zuban aur haath se dusre Musalman mehfooz rahein.',
    reference: 'Sahih al-Bukhari 10 · Islam360',
    sourceUrl: ISLAM360_URL,
  },
  {
    arabic: 'يَسِّرُوا وَلاَ تُعَسِّرُوا وَبَشِّرُوا وَلاَ تُنَفِّرُوا',
    english: 'Make things easy and do not make them difficult; give glad tidings and do not drive people away.',
    urdu: 'Aasani paida karo, mushkil na banao; khushkhabri do aur nafrat na phelao.',
    reference: 'Sahih al-Bukhari 69 · Islam360',
    sourceUrl: ISLAM360_URL,
  },
  {
    arabic: 'الطُّهُورُ شَطْرُ الإِيمَانِ',
    english: 'Cleanliness is half of faith, and Alhamdulillah fills the scale.',
    urdu: 'Pakeezgi aadha imaan hai, aur Alhamdulillah meezan ko bhar deta hai.',
    reference: 'Sahih Muslim 223 · Islam360',
    sourceUrl: ISLAM360_URL,
  },
  {
    arabic: 'مَنْ لاَ يَرْحَمُ لاَ يُرْحَمُ',
    english: 'Whoever does not show mercy to others will not be shown mercy.',
    urdu: 'Jo dusron par reham nahi karta, us par bhi reham nahi kiya jata.',
    reference: 'Sahih al-Bukhari 5997 · Islam360',
    sourceUrl: ISLAM360_URL,
  },
  {
    arabic: 'الْكَلِمَةُ الطَّيِّبَةُ صَدَقَةٌ',
    english: 'A good and kind word is charity.',
    urdu: 'Achi aur narm baat kehna bhi sadqa hai.',
    reference: 'Sahih al-Bukhari 2989 · Islam360',
    sourceUrl: ISLAM360_URL,
  },
];

function addMinutes(hhmm: string, offset: number): string {
  const [hStr, mStr] = hhmm.split(':');
  const total = ((Number(hStr) || 0) * 60 + (Number(mStr) || 0) + offset) % (24 * 60);
  const h = Math.floor(total / 60);
  const m = total % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function cleanTime(raw: string | undefined, fallback: string): string {
  const match = /(\d{2}:\d{2})/.exec(raw || '');
  return match ? match[1] : fallback;
}

function getKarachiDateParts(): { dateKey: string; displayDate: string; currentTime: string; dayIndex: number } {
  const now = new Date();
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Karachi',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value || '00';
  const y = get('year');
  const mo = get('month');
  const d = get('day');
  const dayIndex = Math.floor(Date.UTC(Number(y), Number(mo) - 1, Number(d)) / 86_400_000);
  return {
    dateKey: `${d}-${mo}-${y}`,
    displayDate: `${d}/${mo}/${y}`,
    currentTime: `${get('hour')}:${get('minute')}`,
    dayIndex,
  };
}

let cachedTimings: {
  dateKey: string;
  azaan: Record<PrayerScheduleItem['id'], string>;
  hijriDate: string;
  fetchedAt: number;
} | null = null;

// Karachi masjid Jama'at offsets (Namaz time after Azaan)
const JAMAAT_OFFSETS: Record<PrayerScheduleItem['id'], number> = {
  fajr: 20,
  dhuhr: 15,
  asr: 15,
  maghrib: 3,
  isha: 15,
};

const FALLBACK_KARACHI_AZAAN: Record<PrayerScheduleItem['id'], string> = {
  fajr: '05:38',
  dhuhr: '12:24',
  asr: '15:52',
  maghrib: '17:44',
  isha: '19:08',
};

export async function getKarachiNamazSchedule(): Promise<KarachiNamazResponse> {
  const { dateKey, displayDate, currentTime, dayIndex } = getKarachiDateParts();

  if (!cachedTimings || cachedTimings.dateKey !== dateKey || Date.now() - cachedTimings.fetchedAt > 6 * 3600_000) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      // Method 1 = University of Islamic Sciences, Karachi; School 1 = Hanafi
      const res = await fetch(
        `https://api.aladhan.com/v1/timingsByCity/${dateKey}?city=Karachi&country=Pakistan&method=1&school=1`,
        { signal: controller.signal },
      );
      clearTimeout(timer);
      if (res.ok) {
        const json = (await res.json()) as {
          data?: {
            timings?: Record<string, string>;
            date?: { hijri?: { day?: string; month?: { en?: string }; year?: string } };
          };
        };
        const t = json.data?.timings;
        const h = json.data?.date?.hijri;
        if (t) {
          cachedTimings = {
            dateKey,
            azaan: {
              fajr: cleanTime(t.Fajr, FALLBACK_KARACHI_AZAAN.fajr),
              dhuhr: cleanTime(t.Dhuhr, FALLBACK_KARACHI_AZAAN.dhuhr),
              asr: cleanTime(t.Asr, FALLBACK_KARACHI_AZAAN.asr),
              maghrib: cleanTime(t.Maghrib, FALLBACK_KARACHI_AZAAN.maghrib),
              isha: cleanTime(t.Isha, FALLBACK_KARACHI_AZAAN.isha),
            },
            hijriDate: h ? `${h.day || ''} ${h.month?.en || ''} ${h.year || ''} AH`.trim() : '',
            fetchedAt: Date.now(),
          };
        }
      }
    } catch {
      // Fall back smoothly to Karachi seasonal defaults
    }
  }

  const azaan = cachedTimings?.azaan ?? FALLBACK_KARACHI_AZAAN;
  const order: Array<{ id: PrayerScheduleItem['id']; name: string; autoCall: boolean }> = [
    { id: 'fajr', name: 'Fajr', autoCall: false },
    { id: 'dhuhr', name: 'Dhuhr', autoCall: false },
    { id: 'asr', name: 'Asr', autoCall: true },
    { id: 'maghrib', name: 'Maghrib', autoCall: true },
    { id: 'isha', name: 'Isha', autoCall: true },
  ];

  const prayers: PrayerScheduleItem[] = order.map((item) => ({
    id: item.id,
    name: item.name,
    azaan: azaan[item.id],
    namaz: addMinutes(azaan[item.id], JAMAAT_OFFSETS[item.id]),
    offsetMinutes: JAMAAT_OFFSETS[item.id],
    autoCall: item.autoCall,
    imageUrl: '/namaz-card.svg',
    hadith: PRAYER_HADITHS[item.id],
  }));

  const dailyHadith = DAILY_HADITHS[Math.abs(dayIndex) % DAILY_HADITHS.length];

  return {
    city: 'Karachi, Pakistan',
    timezone: 'Asia/Karachi',
    date: displayDate,
    hijriDate: cachedTimings?.hijriDate ?? '',
    currentKarachiTime: currentTime,
    prayers,
    dailyHadith,
  };
}
