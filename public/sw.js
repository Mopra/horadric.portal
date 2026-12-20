// Keeps the page openable without a network, and always prefers a fresh
// copy when there is one, so an update reaches the phone at once.
const CACHE = 'horadric-portal-v38';
const SHELL = ['/', '/index.html', '/app.js', '/phonekey.js', '/ask.js', '/style.css', '/folio.js', '/folio.css', '/folio-cards.js', '/folio-cards.css', '/hireling.js', '/hireling-cube.js', '/hireling-mic.js', '/manifest.webmanifest', '/apple-touch-icon-v2.png', '/icon-512-v2.png', '/icon-256-v2.png', '/stone.webp', '/geist-mono.woff2'];

self.addEventListener('install', (ev) => {
  ev.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (ev) => {
  ev.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (ev) => {
  const req = ev.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return;
  // The way back from signing in carries a login code, which no cache
  // may keep.
  if (url.searchParams.has('code')) return;
  ev.respondWith(
    fetch(req)
      .then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(req, copy));
        return res;
      })
      .catch(() => caches.match(req, { ignoreSearch: true }).then((r) => r || caches.match('/index.html'))),
  );
});

// A push from a PC before 0.24 carries no body, so it only ever means one
// thing. A newer PC sends {pc, id, project, title, body, waiting},
// encrypted for this browser alone, which the browser has opened by now.
function payload(ev) {
  try {
    const d = ev.data && ev.data.json();
    return d && typeof d.title === 'string' && typeof d.id === 'string' ? d : null;
  } catch {
    return null;
  }
}

// Up to two answers the push offers, {label, keys}, shown as the
// notification's buttons where the browser has them. An older PC sends
// none.
function options(d) {
  const list = Array.isArray(d.options) ? d.options : [];
  return list.filter((o) => o && typeof o.label === 'string' && o.label && typeof o.keys === 'string').slice(0, 2);
}

// A bot's word that a task's turn ended: `kind` is done or failed, `title`
// the task's title, `body` the start of what it said back and `intent`
// the task to open. Null for every other push, which is a wait.
const ENDED = { done: 'Done', failed: 'Failed' };
function ended(d) {
  if (!d || typeof d.kind !== 'string' || !Object.prototype.hasOwnProperty.call(ENDED, d.kind)) return null;
  const word = ENDED[d.kind];
  // The bot may have put the word first already.
  const title = d.title.startsWith(word + ':') ? d.title : `${word}: ${d.title}`;
  const task = typeof d.intent === 'string' ? d.intent : '';
  return {
    title,
    body: typeof d.body === 'string' ? d.body : '',
    // One notification per task, so a later turn takes the place of the
    // one before.
    tag: 'horadric-task-' + (task || d.id),
    data: { id: d.id, pc: typeof d.pc === 'string' ? d.pc : '', task },
  };
}

self.addEventListener('push', (ev) => {
  const d = payload(ev);
  const over = ended(d);
  const answers = d && !over ? options(d) : [];
  const shown = over
    ? self.registration.showNotification(over.title, {
        body: over.body,
        tag: over.tag,
        renotify: true,
        icon: '/icon-512-v2.png',
        badge: '/icon-512-v2.png',
        data: over.data,
      })
    : d
    ? self.registration.showNotification(d.title, {
        body: typeof d.body === 'string' ? d.body : '',
        tag: 'horadric-' + d.id,
        renotify: true,
        icon: '/icon-512-v2.png',
        badge: '/icon-512-v2.png',
        actions: answers.map((o, i) => ({ action: String(i), title: o.label })),
        data: {
          id: d.id,
          pc: typeof d.pc === 'string' ? d.pc : '',
          options: answers,
          since: Number.isFinite(d.since) ? d.since : 0,
        },
      })
    : self.registration.showNotification('Horadric', {
        body: 'A session waits for you',
        tag: 'horadric-wait',
        renotify: true,
        icon: '/icon-512-v2.png',
        badge: '/icon-512-v2.png',
      });
  const badge =
    d && Number.isFinite(d.waiting) && self.navigator.setAppBadge
      ? self.navigator.setAppBadge(d.waiting).catch(() => {})
      : null;
  ev.waitUntil(Promise.all([shown, badge]));
});

// Opens the page on the session the notification is about, with the
// answer when one of its buttons was tapped: `a` the keys to type, `l` the
// label, `w` when the wait began, so the page sends it only to that wait.
// One about a bot's task opens that task, `t` its intent. A page already
// open is told, since navigating it would cost its connection.
self.addEventListener('notificationclick', (ev) => {
  ev.notification.close();
  const d = ev.notification.data || {};
  const picked = ev.action && Array.isArray(d.options) ? d.options[Number(ev.action)] : null;
  const open = d.task ? { t: d.task, pc: d.pc || '' } : { s: d.id, pc: d.pc || '' };
  if (picked) Object.assign(open, { a: picked.keys, l: picked.label, w: String(d.since || 0) });
  const url = d.task || d.id ? '/#' + new URLSearchParams(open) : '/';
  ev.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      const mine = list.find((c) => new URL(c.url).origin === location.origin);
      if (!mine) return self.clients.openWindow(url);
      if (d.task) mine.postMessage({ t: 'open', task: d.task, pc: d.pc || '' });
      else if (d.id) {
        const msg = { t: 'open', id: d.id, pc: d.pc || '' };
        if (picked) msg.answer = { keys: picked.keys, label: picked.label, since: d.since || 0 };
        mine.postMessage(msg);
      }
      return mine.focus();
    }),
  );
});
