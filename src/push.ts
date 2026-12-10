import { apiRequest } from './api';

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = window.atob(base64);
  const buffer = new ArrayBuffer(raw.length);
  const output = new Uint8Array(buffer);
  for (let i = 0; i < raw.length; i++) {
    output[i] = raw.charCodeAt(i);
  }
  return output;
}

export function isIosSafariNotStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const isIos = /iPad|iPhone|iPod/.test(ua);
  const isStandalone =
    window.matchMedia?.('(display-mode: standalone)').matches ||
    (navigator as unknown as { standalone?: boolean }).standalone === true;
  return isIos && !isStandalone;
}

export function isPushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

export async function subscribeToWebPush(params: {
  userName: string;
  inviteToken?: string;
  skipAuth?: boolean;
}): Promise<{ ok: boolean; reason?: string }> {
  if (!isPushSupported()) {
    if (isIosSafariNotStandalone()) {
      return {
        ok: false,
        reason: 'On iPhone/iPad: tap Share -> Add to Home Screen, open the app, then tap Enable Push.',
      };
    }
    return { ok: false, reason: 'Push notifications are not supported in this browser.' };
  }

  const perm = await Notification.requestPermission();
  if (perm !== 'granted') {
    return { ok: false, reason: 'Notification permission was denied in browser settings.' };
  }

  const { publicKey } = await apiRequest<{ publicKey: string }>('/api/push/public-key', {
    skipAuth: true,
  });
  if (!publicKey) {
    return { ok: false, reason: 'Push server key unavailable.' };
  }

  const reg = await navigator.serviceWorker.register('/sw.js');
  await navigator.serviceWorker.ready;

  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(publicKey),
    });
  }

  const json = sub.toJSON();
  if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) {
    return { ok: false, reason: 'Browser returned an incomplete push subscription.' };
  }

  await apiRequest('/api/push/subscribe', {
    method: 'POST',
    skipAuth: params.skipAuth,
    body: JSON.stringify({
      userName: params.userName,
      inviteToken: params.inviteToken,
      subscription: {
        endpoint: json.endpoint,
        keys: { p256dh: json.keys.p256dh, auth: json.keys.auth },
      },
    }),
  });

  return { ok: true };
}
