/* Notifications when someone hearts or comments on what you logged, and
   (if this device opts in) when someone posts. Web push from the
   Brewlog server (server/push.mjs). On an iPhone only the Home Screen app
   can get them. */

const api = (p, body) => fetch(new URL(`./functions/v1/push/${p}`, location.href), body === undefined
  ? { redirect: 'manual' }
  : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), redirect: 'manual' })
  .then(async (r) => { if (!r.ok) throw new Error(`Server said ${r.status}`); return r.json(); });

const b64ToBytes = (s) => {
  const b = atob((s + '='.repeat((4 - (s.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
};

export const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
export const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

async function currentSub() {
  if (!pushSupported()) return null;
  const reg = await navigator.serviceWorker.ready;
  return reg.pushManager.getSubscription();
}

/** 'unsupported' | 'denied' | 'on' | 'off' */
export async function pushState() {
  if (!pushSupported()) return 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  const sub = Notification.permission === 'granted' ? await currentSub() : null;
  if (sub) { api('subscribe', { sub: sub.toJSON() }).catch(() => {}); return 'on'; }   // in case the server forgot it
  return 'off';
}

/** { posts, brews }: whether this device also hears about new posts, and brews among them (null when push is off). */
export async function postsPref() {
  const sub = Notification.permission === 'granted' ? await currentSub() : null;
  if (!sub) return null;
  const r = await api('subscribe', { sub: sub.toJSON() });
  return { posts: !!r.posts, brews: !!r.brews };
}
export async function setPostsPref(change) {
  const sub = await currentSub();
  if (!sub) throw new Error('Notifications are off on this device');
  const r = await api('subscribe', { sub: sub.toJSON(), ...change });
  return { posts: !!r.posts, brews: !!r.brews };
}

/** Must run straight from a tap: iOS asks for permission only then. */
export async function enablePush({ posts } = {}) {
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') return pushState();
  const { key } = await api('key');
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(key) });
  await api('subscribe', typeof posts === 'boolean' ? { sub: sub.toJSON(), posts } : { sub: sub.toJSON() });
  return 'on';
}

export async function disablePush() {
  const sub = await currentSub();
  if (sub) {
    await api('unsubscribe', { endpoint: sub.endpoint }).catch(() => {});
    await sub.unsubscribe();
  }
  return 'off';
}

export async function testPush() {
  const sub = await currentSub();
  if (!sub) throw new Error('Not on for this device');
  return api('test', { endpoint: sub.endpoint });
}
