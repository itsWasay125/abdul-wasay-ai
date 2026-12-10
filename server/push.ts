import type webPushType from 'web-push';
import type { PushSubscriptionRecord, VapidKeyPair } from './types.js';

let cachedWebPush: typeof webPushType | null = null;

// Lazy-load web-push via dynamic import so Vercel serverless never crashes at boot and static tracing includes it
async function loadWebPush(): Promise<typeof webPushType> {
  if (cachedWebPush) return cachedWebPush;
  const mod = (await import('web-push')) as unknown as { default?: typeof webPushType } & typeof webPushType;
  cachedWebPush = mod.default ?? mod;
  return cachedWebPush;
}

export async function ensureVapidKeys(
  existing?: VapidKeyPair | null,
): Promise<{ keys: VapidKeyPair; created: boolean }> {
  const envPub = (process.env.VAPID_PUBLIC_KEY || '').trim();
  const envPriv = (process.env.VAPID_PRIVATE_KEY || '').trim();
  if (envPub && envPriv) {
    return { keys: { publicKey: envPub, privateKey: envPriv }, created: false };
  }
  if (existing?.publicKey && existing?.privateKey) {
    return { keys: existing, created: false };
  }
  const webpush = await loadWebPush();
  const generated = webpush.generateVAPIDKeys();
  return {
    keys: { publicKey: generated.publicKey, privateKey: generated.privateKey },
    created: true,
  };
}

export async function sendWebPushBatch(
  vapid: VapidKeyPair,
  subscriptions: PushSubscriptionRecord[],
  payload: {
    title: string;
    body: string;
    url?: string;
    tag?: string;
    image?: string;
    requireInteraction?: boolean;
  },
): Promise<{ sent: number; expiredEndpoints: string[] }> {
  if (subscriptions.length === 0) return { sent: 0, expiredEndpoints: [] };

  const webpush = await loadWebPush();
  webpush.setVapidDetails(
    'mailto:itswasay125@gmail.com',
    vapid.publicKey,
    vapid.privateKey,
  );

  const json = JSON.stringify(payload);
  const expiredEndpoints: string[] = [];
  let sent = 0;

  await Promise.all(
    subscriptions.map(async (sub) => {
      try {
        await webpush.sendNotification(
          {
            endpoint: sub.endpoint,
            keys: sub.keys,
          },
          json,
          { TTL: 120, urgency: 'high' },
        );
        sent += 1;
      } catch (err: unknown) {
        const status = (err as { statusCode?: number })?.statusCode;
        if (status === 404 || status === 410) {
          expiredEndpoints.push(sub.endpoint);
        }
      }
    }),
  );

  return { sent, expiredEndpoints };
}
