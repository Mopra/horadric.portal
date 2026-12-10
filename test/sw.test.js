// The service worker's push and click handlers, run in a stand-in for the
// worker's global scope: what a push shows, the badge, and where a click
// goes.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'sw.js'), 'utf8');

function worker({ clients = [], badge = true } = {}) {
  const handlers = {};
  const seen = { shown: [], badges: [], opened: [], posted: [], focused: 0 };
  // Objects made inside the worker's context have its prototypes.
  const plain = (o) => JSON.parse(JSON.stringify(o));
  const self = {
    addEventListener: (t, f) => (handlers[t] = f),
    registration: {
      showNotification: async (title, opts) => seen.shown.push(plain({ title, ...opts })),
    },
    navigator: badge ? { setAppBadge: async (n) => seen.badges.push(n) } : {},
    clients: {
      matchAll: async () =>
        clients.map((url) => ({
          url,
          postMessage: (m) => seen.posted.push(plain(m)),
          focus: async () => seen.focused++,
        })),
      openWindow: async (url) => seen.opened.push(url),
    },
  };
  vm.runInNewContext(source, { self, location: new URL('https://portal.horadric.dev/sw.js'), URL, URLSearchParams, caches: {}, fetch });
  const fire = async (type, ev) => {
    let wait;
    handlers[type]({ ...ev, waitUntil: (p) => (wait = p) });
    await wait;
  };
  return { seen, fire };
}

const push = (body) => ({
  data: body === undefined ? null : { json: () => (typeof body === 'string' ? JSON.parse(body) : body) },
});

test('a push with a payload says what waits, tagged by session, and sets the badge', async () => {
  const w = worker();
  await w.fire('push', push({ pc: 'p1', id: 's9', project: 'horadric', title: 'Allow Bash?', body: 'horadric · ui', waiting: 3 }));
  assert.strictEqual(w.seen.shown.length, 1);
  const n = w.seen.shown[0];
  assert.strictEqual(n.title, 'Allow Bash?');
  assert.strictEqual(n.body, 'horadric · ui');
  assert.strictEqual(n.tag, 'horadric-s9');
  assert.deepStrictEqual(n.data, { id: 's9', pc: 'p1', options: [], since: 0 });
  assert.deepStrictEqual(n.actions, []);
  assert.deepStrictEqual(w.seen.badges, [3]);
});

test('a push without a body, or one not understood, shows the old text', async () => {
  for (const body of [undefined, 'not json', { hello: 1 }]) {
    const w = worker();
    await w.fire('push', push(body));
    assert.strictEqual(w.seen.shown[0].title, 'Horadric');
    assert.strictEqual(w.seen.shown[0].body, 'A session waits for you');
    assert.strictEqual(w.seen.shown[0].tag, 'horadric-wait');
    assert.deepStrictEqual(w.seen.badges, []);
  }
});

test('a browser without badges still shows the push', async () => {
  const w = worker({ badge: false });
  await w.fire('push', push({ id: 's1', title: 'Waiting for you', waiting: 1 }));
  assert.strictEqual(w.seen.shown.length, 1);
});

const click = (data, action = '') => ({ action, notification: { data, close() {} } });

test('a click with no page open opens it on the session', async () => {
  const w = worker();
  await w.fire('notificationclick', click({ id: 's9', pc: 'p1' }));
  assert.deepStrictEqual(w.seen.opened, ['/#s=s9&pc=p1']);
});

test('a click with the page open tells it and focuses it', async () => {
  const w = worker({ clients: ['https://portal.horadric.dev/'] });
  await w.fire('notificationclick', click({ id: 's9', pc: 'p1' }));
  assert.deepStrictEqual(w.seen.opened, []);
  assert.deepStrictEqual(w.seen.posted, [{ t: 'open', id: 's9', pc: 'p1' }]);
  assert.strictEqual(w.seen.focused, 1);
});

test('a click on an old push opens the page as before', async () => {
  const w = worker();
  await w.fire('notificationclick', click(undefined));
  assert.deepStrictEqual(w.seen.opened, ['/']);
});

test('a push with options shows up to two as buttons, keeping their keys', async () => {
  const w = worker();
  const options = [
    { label: 'Yes', keys: '1' },
    { label: 'No', keys: '\u001b' },
    { label: 'Third', keys: '3' },
  ];
  await w.fire('push', push({ pc: 'p1', id: 's9', title: 'Allow Bash?', waiting: 1, options, since: 1760000000 }));
  const n = w.seen.shown[0];
  assert.deepStrictEqual(n.actions, [
    { action: '0', title: 'Yes' },
    { action: '1', title: 'No' },
  ]);
  assert.deepStrictEqual(n.data.options, options.slice(0, 2));
  assert.strictEqual(n.data.since, 1760000000);
});

test('a push without options, or with broken ones, has no buttons', async () => {
  for (const options of [undefined, 'x', [null, { label: '' , keys: '1' }, { label: 'Yes' }]]) {
    const w = worker();
    await w.fire('push', push({ id: 's1', title: 'Waiting for you', options }));
    assert.deepStrictEqual(w.seen.shown[0].actions, []);
  }
});

const offered = { id: 's9', pc: 'p1', since: 1760000000, options: [{ label: 'Yes', keys: '1' }, { label: 'No', keys: '\u001b' }] };

test('a button with no page open opens the page with the answer in the fragment', async () => {
  const w = worker();
  await w.fire('notificationclick', click(offered, '1'));
  assert.strictEqual(w.seen.opened.length, 1);
  const p = new URLSearchParams(w.seen.opened[0].slice(2));
  assert.deepStrictEqual(Object.fromEntries(p), { s: 's9', pc: 'p1', a: '\u001b', l: 'No', w: '1760000000' });
});

test('a button with the page open tells it the answer', async () => {
  const w = worker({ clients: ['https://portal.horadric.dev/'] });
  await w.fire('notificationclick', click(offered, '0'));
  assert.deepStrictEqual(w.seen.posted, [{ t: 'open', id: 's9', pc: 'p1', answer: { keys: '1', label: 'Yes', since: 1760000000 } }]);
});

test('a click on the body of a push with buttons only opens the session', async () => {
  const w = worker();
  await w.fire('notificationclick', click(offered));
  assert.deepStrictEqual(w.seen.opened, ['/#s=s9&pc=p1']);
});

// The bot's word that a task's turn ended (docs/PORTAL.md, "Protocol v3:
// the bot").

const ended = { pc: 'p1', id: 's9', intent: 'i7', project: '', title: 'Book the dentist', body: 'Booked for Friday at nine.', waiting: 0 };

test('a done push shows the task and the start of its reply, with no buttons', async () => {
  const w = worker();
  await w.fire('push', push({ ...ended, kind: 'done', options: [{ label: 'Yes', keys: '1' }] }));
  assert.strictEqual(w.seen.shown.length, 1);
  const n = w.seen.shown[0];
  assert.strictEqual(n.title, 'Done: Book the dentist');
  assert.strictEqual(n.body, 'Booked for Friday at nine.');
  assert.strictEqual(n.tag, 'horadric-task-i7');
  assert.strictEqual(n.actions, undefined);
  assert.deepStrictEqual(n.data, { id: 's9', pc: 'p1', task: 'i7' });
  assert.deepStrictEqual(w.seen.badges, [0]);
});

test('a failed push says so, and a later turn of the task takes its place', async () => {
  const w = worker();
  await w.fire('push', push({ ...ended, kind: 'failed', body: 'The push was refused.' }));
  await w.fire('push', push({ ...ended, kind: 'done', title: 'Done: Book the dentist' }));
  assert.deepStrictEqual(w.seen.shown.map((n) => n.title), ['Failed: Book the dentist', 'Done: Book the dentist']);
  assert.strictEqual(w.seen.shown[0].body, 'The push was refused.');
  assert.strictEqual(w.seen.shown[0].tag, w.seen.shown[1].tag);
});

test('a waiting push about a task, or a kind not known, is shown as a wait with its buttons', async () => {
  for (const kind of ['waiting', 'later', undefined]) {
    const w = worker();
    await w.fire('push', push({ ...ended, kind, title: 'Allow Bash?', options: [{ label: 'Yes', keys: '1' }], since: 5 }));
    const n = w.seen.shown[0];
    assert.strictEqual(n.title, 'Allow Bash?');
    assert.strictEqual(n.tag, 'horadric-s9');
    assert.deepStrictEqual(n.actions, [{ action: '0', title: 'Yes' }]);
    assert.deepStrictEqual(n.data, { id: 's9', pc: 'p1', options: [{ label: 'Yes', keys: '1' }], since: 5 });
  }
});

test('a tap on a done or failed push opens that task', async () => {
  const shut = worker();
  await shut.fire('notificationclick', click({ id: 's9', pc: 'p1', task: 'i7' }));
  assert.deepStrictEqual(shut.seen.opened, ['/#t=i7&pc=p1']);
  const up = worker({ clients: ['https://portal.horadric.dev/'] });
  await up.fire('notificationclick', click({ id: 's9', pc: 'p1', task: 'i7' }));
  assert.deepStrictEqual(up.seen.posted, [{ t: 'open', task: 'i7', pc: 'p1' }]);
  assert.strictEqual(up.seen.focused, 1);
});

test('a done push that names no task opens its session, and one with neither the page', async () => {
  const w = worker();
  await w.fire('push', push({ pc: 'p1', id: 's9', title: 'Book the dentist', kind: 'done' }));
  assert.strictEqual(w.seen.shown[0].tag, 'horadric-task-s9');
  await w.fire('notificationclick', click(w.seen.shown[0].data));
  await w.fire('notificationclick', click({ id: '', pc: 'p1', task: '' }));
  assert.deepStrictEqual(w.seen.opened, ['/#s=s9&pc=p1', '/']);
});
