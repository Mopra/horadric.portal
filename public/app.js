// The Town Portal page: the phone's side of docs/PORTAL.md. It talks to
// the PC through the relay, and everything it says is encrypted with this
// phone's own key, which lives only on the PC and in this browser. A PC
// on Horadric 0.21 shares one key with every phone instead. A brotherhood
// (v3) serves the phone from every brother, each with a key derived from
// the phone's key pair and its own, see phonekey.js.
'use strict';

const VERSION = 2;
// The PC versions this page speaks: 1 is Horadric 0.21, 3 a brotherhood.
const SPEAKS = [1, 2, 3];
const helloV = (pc) => (pc.v === 3 ? 3 : VERSION);
// The newest Folio block format this page draws (PORTAL.md, "Added in
// 0.45"). Claimed only when folio.js loaded, since a PC that agrees stops
// sending the screen for a Folio.
const FOLIO = 1;
const drawsFolios = () => !!(window.Folio && typeof window.Folio.create === 'function');
const $ = (id) => document.getElementById(id);

// Pairing

function loadPcs() {
  try {
    return JSON.parse(localStorage.getItem('horadric.pcs') || '[]');
  } catch {
    return [];
  }
}
function savePcs(list) {
  localStorage.setItem('horadric.pcs', JSON.stringify(list));
}

// A pairing link carries everything in its fragment, which no server ever
// sees. Returns whether `fragment` held a pairing. From Horadric 0.22 the
// PC's link holds a one-time code (p, good until x) that the page trades
// for a key of this phone's own (k); a link from 0.21 holds the PC's one
// key as k.
function pairWith(fragment) {
  const p = new URLSearchParams(fragment.replace(/^[^#]*#/, ''));
  const id = p.get('id');
  const k = p.get('k');
  const pk = p.get('p');
  const r = p.get('r');
  if (!id || !(k || pk) || !r || !/^[0-9a-f]{32}$/.test(id)) return false;
  const before = loadPcs().find((pc) => pc.id === id);
  const pcs = loadPcs().filter((pc) => pc.id !== id);
  const pc = { id, r: r.replace(/\/+$/, ''), n: p.get('n') || 'PC' };
  if (k) pc.k = k;
  else {
    pc.pk = pk;
    pc.x = Number(p.get('x')) || 0;
    // An old link opened again must not cost the key this phone has: it
    // stays until the new code pays off, and is used if the code fails.
    if (before && before.k) {
      pc.k = before.k;
      pc.phone = before.phone;
    }
  }
  pcs.push(pc);
  savePcs(pcs);
  try {
    localStorage.setItem('horadric.tab', id);
  } catch {}
  return true;
}

// Take the link from the address bar, then wipe it from there, so a
// reload does not answer twice. A notification's link,
// #s=<session>&pc=<pc>, is kept in `state.open` for the page to show that
// session, and a button's answer on it (&a=<keys>&l=<label>&w=<since>) in
// `state.answer` until the PC lists that session. One about a bot's task
// is #t=<intent>&pc=<pc>, and the page shows that task.
function takeFragment() {
  if (location.hash.length < 2) return;
  const p = new URLSearchParams(location.hash.slice(1));
  if (p.get('t')) {
    state.open = { task: p.get('t'), pc: p.get('pc') || '' };
  } else if (p.get('s')) {
    state.open = { id: p.get('s'), pc: p.get('pc') || '' };
    if (p.has('a')) holdAnswer(state.open, { keys: p.get('a'), label: p.get('l'), since: p.get('w') });
  } else pairWith(location.hash);
  history.replaceState(null, '', location.pathname);
}

// An answer from a notification's button waits for the first session list
// from its PC, and is dropped after a few minutes unsent.
const ANSWER_FOR = 5 * 60 * 1000;
function holdAnswer(open, a) {
  if (!a || typeof a.keys !== 'string' || !a.keys) return;
  const since = Number(a.since) || 0;
  state.answer = { id: open.id, pc: open.pc, keys: a.keys, label: a.label || a.keys, since, at: Date.now() };
}

// Sends the held answer once, if the session still waits on the same
// thing: the wait that began at `since` when the push said so, and one of
// its options when the PC lists them. A wait that moved on keeps its keys.
function sendHeldAnswer(L) {
  const a = state.answer;
  if (!a || (a.pc && a.pc !== L.pc.id)) return;
  const s = L.sessions.find((x) => x.id === a.id);
  // A push from a PC that names none is for whichever PC lists the session.
  if (!s && !a.pc && many()) return;
  state.answer = null;
  if (Date.now() - a.at > ANSWER_FOR) return;
  if (!s || phaseOf(s) !== 'waiting' || s.paused) return;
  const at = askSince(s);
  if (a.since && at && at !== (a.since < 1e12 ? a.since * 1000 : a.since)) return;
  const options = s.ask && Array.isArray(s.ask.options) ? s.ask.options : null;
  const opt = options ? options.find((o) => o && o.keys === a.keys) : { label: a.label, keys: a.keys };
  if (opt) answer(s, { label: opt.label || a.label, keys: opt.keys });
}

// A link that carries this pairing somewhere this browser's storage does
// not reach: this phone's key once it has one, else the code not yet used.
function linkFor(pc) {
  const q = pc.k ? { r: pc.r, id: pc.id, k: pc.k, n: pc.n } : { r: pc.r, id: pc.id, p: pc.pk, x: pc.x, n: pc.n };
  return `${location.origin}/#${new URLSearchParams(q)}`;
}

function savePc(pc) {
  savePcs(loadPcs().map((p) => (p.id === pc.id ? pc : p)));
}

// What the PC lists this phone as, in `horadric portal phones`.
function deviceName() {
  const ua = navigator.userAgent;
  const device =
    [
      [/iPhone/, 'iPhone'],
      [/iPad/, 'iPad'],
      [/Android/, 'Android'],
      [/Mac OS X/, 'Mac'],
      [/Windows/, 'Windows'],
    ].find(([re]) => re.test(ua))?.[1] || 'Phone';
  const browser =
    [
      [/EdgA?\//, 'Edge'],
      [/Firefox|FxiOS/, 'Firefox'],
      [/CriOS|Chrome/, 'Chrome'],
      [/Safari/, 'Safari'],
    ].find(([re]) => re.test(ua))?.[1] || '';
  return browser ? `${device}, ${browser}` : device;
}

// Encryption: AES-256-GCM, 12 byte nonce first.

function b64url(s) {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
}
async function importKey(k) {
  return crypto.subtle.importKey('raw', b64url(k), { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}
async function seal(key, obj) {
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const body = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, new TextEncoder().encode(JSON.stringify(obj))),
  );
  const out = new Uint8Array(12 + body.length);
  out.set(nonce);
  out.set(body, 12);
  return out;
}
async function open(key, buf) {
  const all = new Uint8Array(buf);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: all.subarray(0, 12) }, key, all.subarray(12));
  return JSON.parse(new TextDecoder().decode(plain));
}

// State

// Every paired PC has a link of its own, all open at once: its socket,
// its key, its replay count, and what it last said.
function newLink(pc) {
  return {
    pc,
    key: null,
    ws: null,
    link: 'connecting', // connecting | offline (relay down) | pcoff | online
    greeted: false, // the PC answered this connection's hello
    s: null, // this connection's id from the PC's hello, sent back on every message
    n: 0, // the count on the last message sent
    inq: Promise.resolve(), // the frames from the PC, handled in the order they came
    outq: Promise.resolve(), // the messages to the PC, sent in the order of n
    answered: null, // the timer that gives up on a PC that never answers hello
    heard: 0, // when the relay last said anything, ms
    backoff: 1000,
    timer: null,
    tooOld: false,
    warning: null, // a note that stays: another phone took this phone's pairing code
    vapid: null,
    sessions: [],
    projects: [],
    take: [], // a silent brother's sessions this PC can take over
    taking: null,
    listed: false, // a sessions answer came from this PC, so the list is real
    starting: null, // { project, at }
    folders: null, // the PC's folders answer, null until it comes
    quests: null, // the PC's quests answer, null until it comes
    added: null, // { project, at } while an added quest is on its way
    sent: new Map(), // session id -> { label, since }: an inbox answer sent, until the phase moves
    kp: null, // the key pair a pairing code is traded with
    alt: null, // the derived key while a v2 PC upgrades, tried when the key in use opens nothing
    brotherhood: false, // a v2 PC that said it could serve every brother's sessions
    upgrade: null, // { kp, bkey, k } from "See every brother" until the PC switched
    unreached: false, // a brother whose relay is up but that never answered hello
    folio: 0, // the Folio block format the PC agreed to in hello, 0 for the screen
    control: true, // the PC's hello said this phone may act, not only watch
    display: false, // the PC's hello said "display":true: it shows its screen
    hireling: false, // the PC's hello said "hireling":true: its Hireling takes a voice from here
    bot: false, // the machine's hello said "bot":1: it takes tasks
    tasks: [], // the bot's tasks as its last tasks message listed them, oldest first
    tasksListed: false, // a tasks message came since the hello, so a task not in it is gone
    hold: false, // a controller holds the bot
    usage: false, // a usage limit holds the bot
    tasking: null, // { intent, prompt, project, at, stuck }: a task sent and not yet answered
    cowork: false, // the hello said "cowork":1 too: it takes bot_project and task_close
    closing: new Set(), // intents of tasks a close went out for, dimmed until the next tasks
    repos: [], // the projects registered with the bot, as its last tasks message listed them
    schedules: false, // the hello said "schedules":1 too: it keeps recurring tasks
    scheds: [], // the bot's schedules as its last tasks message listed them
    dropping: new Set(), // ids of schedules a remove went out for, dimmed until the next tasks
    sensing: false, // the hello said "sensors":1 too: it runs the bot's sensors
    sensors: [], // the bot's sensors as its last tasks message listed them
    unsensing: new Set(), // ids of sensors a remove went out for, dimmed until the next tasks
    probing: null, // the id of a sensor a run now went out for
    sensorOpen: null, // the id of the sensor whose Run now and Remove are shown
    projecting: null, // { name, url, at, stuck }: a project sent and not yet answered
  };
}

// The link that listed a session, so a row tapped in "All" opens it on
// the PC it lives on.
const owner = new WeakMap();

const state = {
  links: [], // one per paired PC, in the order they were paired
  tab: 'all', // 'all' or a PC's id
  open: null, // the session a notification asked to show, {id, pc}
  answer: null, // a notification button's answer, until its PC lists sessions, see holdAnswer
  wlink: null, // the link of the watched session
  paused: false, // the watched session answered watch with paused
  watching: null,
  screen: null,
  view: 'list', // unpaired | list | projects | quests | session
  changes: null, // the watched session's changed files, null until the PC answers
  changesOpen: false, // whether the list of them is open
  watchedPhase: null, // the watched session's phase, to ask again when it moves
  diffPath: null, // the file whose diff is shown
  diff: null, // the PC's diff answer for it
  diffError: null,
  fview: null, // the Folio view from folio.js, made once and reset per session
  fseen: false, // a folio message came for the watched session
  fbusy: false, // the watched Folio runs a turn, from its last folio message
  fimages: [], // pictures picked for the next folio_send, { file, blob, url }
  fpending: null, // a folio_send on its way, { id, text, images }, kept until done
  fsending: false, // pictures being encoded for a folio_send
  adding: null, // the project whose add-a-quest form is open
  notesOpen: new Set(), // the quests whose notes show, by project and title
  sheet: null, // the long press menu, see openSheet
  replyWait: null, // { id, L, resolve, reject, timer } while a reply is asked for
  told: new Map(), // brother id -> live | asleep | away, as the last brothers list said
  task: null, // the intent of the task the task view shows
  tlink: null, // the link of that task
  sched: null, // the id of the schedule the schedule view edits, '' for a new one
  slink: null, // the link of that schedule
  saving: null, // { at, stuck }: a schedule saved and not yet answered
  running: null, // the id of a schedule a run now went out for
  full: null, // { key, id, text }: its whole reply, asked for when the entry's is cut
  saying: null, // { intent, text, at }: a follow up sent and not yet answered
};

// The Hireling's orb and panel, from hireling.js, over every view.
const hire = window.Hireling ? window.Hireling.create({ send: (obj, L) => send(obj, L), current: () => here(), tell: (L, text) => tell(L, text) }) : null;

const many = () => state.links.length > 1;
const linkOf = (id) => state.links.find((L) => L.pc.id === id) || null;

// The PC the tab in front is about: the only one, or the one whose tab is
// picked. Null in "All" with several.
function tabLink() {
  return many() ? linkOf(state.tab) : state.links[0] || null;
}

// The PC whatever is done now goes to: the watched session's, else the tab's.
function here() {
  return state.wlink || tabLink();
}

// The PCs the list shows.
function shownLinks() {
  const L = tabLink();
  return L ? [L] : state.links;
}

function setLink(L, link) {
  L.link = link;
  if (link !== 'online') L.greeted = false;
  renderTabs();
  renderStatus();
  renderNote();
  renderList();
  if (state.view === 'quests' && here() === L) renderQuests();
  if (state.tlink === L) renderTask();
  // The stream dies with the connection; the last picture stays under a
  // word on why it stands still.
  if (disp.L === L && link !== 'online') {
    displayClose();
    displayNote(link === 'pcoff' ? 'The PC is offline.' : 'Connecting');
  }
  // A voice session dies with the connection too; the PC forgets it.
  if (hire) hire.lost(L);
}

function renderStatus() {
  const L = here();
  $('status').hidden = !L || state.view === 'unpaired' || state.view === 'asking';
  if (!L) return;
  const lamp = $('status').querySelector('.lamp');
  const label = $('status').querySelector('span');
  const words = { connecting: 'Connecting', offline: 'No relay', pcoff: 'PC offline', online: 'Online' };
  lamp.className = 'lamp ' + (L.link === 'online' ? 'online' : L.link === 'connecting' ? 'connecting' : 'offline');
  label.textContent = words[L.link];
}

// Connection

async function connect(L) {
  clearTimeout(L.timer);
  if (L.ws) {
    L.ws.onclose = null;
    L.ws.close();
    L.ws = null;
  }
  if (!state.links.includes(L)) return;
  L.s = null;
  try {
    L.key = await importKey(L.pc.pk || L.pc.k);
  } catch {
    // A PC that forgot this phone has said so already, in a note that stays.
    L.warning ||= 'This pairing link is broken. Pair again with horadric portal.';
    setLink(L, 'offline');
    return;
  }
  setLink(L, 'connecting');
  const ws = new WebSocket(`${L.pc.r}/phone?id=${L.pc.id}`);
  ws.binaryType = 'arraybuffer';
  L.ws = ws;
  ws.onopen = () => {
    L.backoff = 1000;
    L.heard = Date.now();
  };
  ws.onmessage = async (ev) => {
    if (L.ws !== ws) return;
    L.heard = Date.now();
    if (typeof ev.data === 'string') {
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (msg.pong) return;
      if (msg.relay === 'online') {
        setLink(L, 'online');
        if (L.pc.pk) pairNow(L);
        else greet(L);
      } else if (msg.relay === 'offline') {
        setLink(L, 'pcoff');
      }
      return;
    }
    // Frames are opened side by side but handled one after another in
    // the order they came: a voice stop handled before the frames ahead
    // of it would let them play after it.
    const key = L.key;
    const opening = open(key, ev.data).catch(() => null);
    const turn = L.inq.then(async () => {
      let msg = await opening;
      if (!msg) {
        // An earlier frame may have switched the keys meanwhile, so the
        // retry uses whichever is in use now as well as the other one.
        if (L.key !== key) msg = await open(L.key, ev.data).catch(() => null);
        if (!msg && L.alt && L.alt !== key) {
          msg = await open(L.alt, ev.data).catch(() => null);
          if (!msg) return;
          // The PC sealed with the other key, so it has switched: follow.
          [L.key, L.alt] = [L.alt, L.key];
          if (L.upgrade) upgraded(L);
        }
        if (!msg) return;
      }
      if (L.ws === ws) onMessage(L, msg);
    });
    L.inq = turn.catch(() => {});
    return turn;
  };
  ws.onclose = () => {
    if (L.ws !== ws) return;
    L.ws = null;
    setLink(L, 'offline');
    L.timer = setTimeout(() => connect(L), L.backoff);
    L.backoff = Math.min(L.backoff * 2, 15000);
  };
}

// A forgotten PC's link goes quiet for good.
function drop(L) {
  clearTimeout(L.timer);
  clearTimeout(L.answered);
  if (L.ws) {
    L.ws.onclose = null;
    L.ws.close();
    L.ws = null;
  }
  if (state.sheet && state.sheet.L === L) closeSheet();
  if (state.wlink === L) {
    clearWatch();
    show('list');
  }
  if (state.tlink === L) closeTask();
  if (state.slink === L) closeSched();
  if (disp.L === L) show('list');
  if (hire) hire.lost(L);
}

// The links follow the paired PCs: a new PC gets one, a forgotten one
// loses its own, and a PC paired again (a new code or key) reconnects.
function syncLinks() {
  const old = state.links;
  const fresh = [];
  state.links = loadPcs().map((pc) => {
    const L = old.find((x) => x.pc.id === pc.id);
    if (!L) {
      const made = newLink(pc);
      fresh.push(made);
      return made;
    }
    if (pc.pk !== L.pc.pk || pc.k !== L.pc.k) {
      L.warning = null;
      fresh.push(L);
    }
    L.pc = pc;
    return L;
  });
  for (const L of old) if (!state.links.includes(L)) drop(L);
  for (const L of fresh) connect(L);
}

// A socket can look open long after the network under it died, most of
// all on a phone that slept. A ping every 25 seconds, and a reconnect
// after 70 seconds of silence, find that out.
const PING_MS = 25000;
const SILENCE_MS = 70000;
setInterval(() => {
  for (const L of state.links) {
    const ws = L.ws;
    if (!ws || ws.readyState !== 1) continue;
    if (Date.now() - L.heard > SILENCE_MS) connect(L);
    else ws.send('{"ping":1}');
  }
}, PING_MS);

// Back in front, or back on a network: a socket from before is likely
// dead, so check at once instead of waiting for the next ping.
function wake() {
  for (const L of state.links) {
    if (!L.pc.k && !L.pc.pk) continue;
    const ws = L.ws;
    if (!ws || ws.readyState !== 1 || Date.now() - L.heard > PING_MS) connect(L);
    else ws.send('{"ping":1}');
  }
}

// After hello every message carries the connection's s and a count, so
// the relay cannot play an old one back to the PC.
async function send(obj, L = here()) {
  const ws = L && L.ws;
  if (!ws || ws.readyState !== 1 || !L.key) return false;
  if (L.s && obj.t !== 'hello' && obj.t !== 'pair') obj = { ...obj, s: L.s, n: ++L.n };
  // Sealed side by side, sent in the order of n: the PC drops anything
  // whose n is below one it has seen, so a big frame sealed slowly must
  // not let a later message overtake it.
  const sealing = seal(L.key, obj);
  const turn = L.outq.then(() => sealing).then((buf) => {
    ws.send(buf);
    return true;
  });
  L.outq = turn.catch(() => {});
  return turn;
}

// A note from one PC names it when there are several.
function tell(L, text) {
  say(many() ? `${L.pc.n}: ${text}` : text);
}

function greet(L) {
  L.s = null;
  L.greeted = false;
  const hello = { t: 'hello', v: helloV(L.pc) };
  if (drawsFolios()) hello.folio = FOLIO;
  send(hello, L);
  clearTimeout(L.answered);
  L.answered = setTimeout(() => {
    // A brother another one named may not have heard the word that
    // vouches for this phone yet, which is no reason to pair again.
    if (L.pc.by && L.pc.by !== L.pc.id) {
      L.unreached = true;
      renderTabs();
      renderNote();
    } else tell(L, 'The PC does not answer this phone. It may have forgotten it: run horadric portal on the PC and pair again.');
  }, 10000);
}

// Trades the one-time code for a key of this phone's own.
function pairNow(L) {
  if (L.pc.x && Date.now() / 1000 > L.pc.x) {
    codeFailed(L, 'This pairing code ran out. Run horadric portal on the PC for a new one.');
    return;
  }
  const at = L.pc.pk;
  PhoneKey.current().then((kp) => {
    // The code may have paid off or failed while the key pair was found.
    if (L.pc.pk !== at) return;
    L.kp = kp;
    send(kp ? { t: 'pair', v: 3, name: deviceName(), key: kp.pub } : { t: 'pair', v: VERSION, name: deviceName() }, L);
  });
}

// The code was used or ran out: forget it, and go on with the key this
// phone had before, if any.
function codeFailed(L, text, used) {
  const pc = L.pc;
  if (used) L.warning = text;
  delete pc.pk;
  delete pc.x;
  savePc(pc);
  if (pc.k) connect(L);
  else if (!used) tell(L, text);
  renderNote();
}

async function paired(L, msg) {
  const pc = L.pc;
  let k = msg.key;
  // A brotherhood answers with its public key, and the key is derived
  // from it; an older PC hands over a key of its own making.
  const v3 = typeof msg.bkey === 'string' && typeof msg.brother === 'string' && L.kp;
  try {
    if (v3) k = PhoneKey.toB64url(await PhoneKey.derive(L.kp.privateKey, L.kp.pub, msg.bkey, msg.phone, msg.brother));
    L.key = await importKey(k);
  } catch {
    return;
  }
  pc.k = k;
  pc.phone = msg.phone;
  if (v3) Object.assign(pc, { v: 3, bkey: msg.bkey, kp: L.kp.id, band: pc.band || pc.id, by: pc.id });
  delete pc.pk;
  delete pc.x;
  savePc(pc);
  greet(L);
}

// The key with a brother whose public key is `bkey`, as b64url, or null
// when this page has lost the key pair it paired with.
async function derivedFor(pc, kpId, bkey) {
  const kp = await PhoneKey.pairOf(kpId);
  if (!kp || !pc.phone) return null;
  try {
    return PhoneKey.toB64url(await PhoneKey.derive(kp.privateKey, kp.pub, bkey, pc.phone, pc.id));
  } catch {
    return null;
  }
}

// The brothers a brother names are served from then on, each by a socket
// of its own. The list is trusted because it came sealed from a brother
// this phone paired with, or one such a brother named.
async function brothers(L, msg) {
  if (!Array.isArray(msg.list)) return;
  const list = msg.list.filter((b) => b && typeof b.id === 'string' && /^[0-9a-f]{32}$/.test(b.id));
  for (const b of list) if (typeof b.state === 'string') state.told.set(b.id, b.state);
  const me = list.find((b) => b.id === L.pc.id);
  if (L.upgrade && me && typeof me.key === 'string') await upgradeKey(L, me.key);
  if (L.pc.v !== 3) {
    renderTabs();
    return;
  }
  const band = L.pc.band || L.pc.id;
  const pcs = loadPcs();
  let changed = false;
  for (const b of list) {
    const known = pcs.find((p) => p.id === b.id);
    if (known) {
      // Two pairings that turn out to be one brotherhood are forgotten
      // together.
      if (known.v === 3 && known.band && known.band !== band) {
        const was = known.band;
        for (const p of pcs) if (p.band === was) p.band = band;
        changed = true;
      }
      if (b.mark !== undefined && known.mark !== b.mark) {
        known.mark = b.mark;
        changed = true;
      }
      continue;
    }
    if (typeof b.key !== 'string') continue;
    const name = typeof b.name === 'string' && b.name ? b.name : 'Brother';
    const pc = { id: b.id, r: L.pc.r, n: name, phone: L.pc.phone, v: 3, bkey: b.key, kp: L.pc.kp, band, by: L.pc.id };
    if (b.mark !== undefined) pc.mark = b.mark;
    pc.k = await derivedFor(pc, L.pc.kp, b.key);
    if (!pc.k) continue;
    pcs.push(pc);
    changed = true;
  }
  if (changed) {
    savePcs(pcs);
    refresh();
  }
  // A brother that had not heard of this phone may have by now.
  for (const x of state.links) if (x.unreached && x.link === 'online') greet(x);
  renderTabs();
  renderNote();
}

// "See every brother" on a v2 PC that said it could: the PC vouches for
// this phone's key pair as if it had just paired.
async function upgrade(L) {
  if (!L || L.upgrade || !L.greeted || !L.pc.phone) return;
  const kp = await PhoneKey.current();
  if (!kp) {
    tell(L, 'This browser cannot keep a key pair, so this phone stays with this PC alone.');
    return;
  }
  L.upgrade = { kp };
  send({ t: 'upgrade', key: kp.pub }, L);
  renderUpgrade();
}

// The PC's public key came back, in its answer to upgrade or in a
// brothers list naming it. Both keys open its messages until one sealed
// with the new key shows it switched, or at once when it says so.
async function upgradeKey(L, bkey, now) {
  const u = L.upgrade;
  if (!u || u.bkey) return;
  const k = await derivedFor(L.pc, u.kp.id, bkey);
  if (!k || L.upgrade !== u) return;
  u.bkey = bkey;
  u.k = k;
  L.alt = await importKey(k);
  if (now) {
    [L.key, L.alt] = [L.alt, L.key];
    upgraded(L);
  }
}

function upgraded(L) {
  const u = L.upgrade;
  if (!u || !u.k) return;
  L.upgrade = null;
  L.brotherhood = false;
  Object.assign(L.pc, { k: u.k, v: 3, bkey: u.bkey, kp: u.kp.id, band: L.pc.band || L.pc.id, by: L.pc.id });
  savePc(L.pc);
  renderAll();
}

// Forgetting this phone on one brother forgets it on all: that brother
// signs it for the phone and every brother drops it, so every tab of the
// brotherhood goes here too.
async function forgetPhone(L) {
  const band = L.pc.band || L.pc.id;
  const kin = state.links.filter((x) => x.pc.v === 3 && (x.pc.band || x.pc.id) === band);
  const to = [L, ...kin].find((x) => x.greeted);
  const ask = to
    ? 'Forget this phone on every brother? You will need to pair again.'
    : 'No brother is reached now, so they will know this phone until it is forgotten on a PC. Forget them here?';
  if (!confirm(ask)) return;
  if (to) await send({ t: 'forget' }, to);
  const gone = new Set(kin.map((x) => x.pc.id));
  const left = loadPcs().filter((p) => !gone.has(p.id));
  savePcs(left);
  for (const id of new Set(kin.map((x) => x.pc.kp).filter(Boolean))) PhoneKey.retire(id, left.some((p) => p.kp === id));
  try {
    localStorage.setItem('horadric.tab', 'all');
  } catch {}
  refresh();
}

// The PC forgot this phone, so its key is no good any more.
function unpaired(L) {
  const pc = L.pc;
  delete pc.k;
  savePc(pc);
  if (L.ws) {
    L.ws.onclose = null;
    L.ws.close();
    L.ws = null;
  }
  L.warning = `${pc.n} forgot this phone. To use it again, run horadric portal on the PC and pair again.`;
  setLink(L, 'offline');
}

function onMessage(L, msg) {
  const watched = state.wlink === L;
  switch (msg.t) {
    case 'paired':
      // On a link already paired, the answer to upgrade.
      if (L.upgrade && typeof msg.bkey === 'string') upgradeKey(L, msg.bkey, true);
      else if (L.pc.pk) paired(L, msg);
      break;
    case 'upgraded':
      if (L.upgrade && typeof msg.bkey === 'string') upgradeKey(L, msg.bkey, true);
      break;
    case 'brothers':
      brothers(L, msg);
      break;
    case 'unpaired':
      unpaired(L);
      break;
    case 'hello':
      clearTimeout(L.answered);
      L.s = typeof msg.s === 'string' ? msg.s : null;
      L.n = 0;
      L.greeted = true;
      L.unreached = false;
      L.brotherhood = msg.brotherhood === true && L.pc.v !== 3;
      L.folio = drawsFolios() && Number.isInteger(msg.folio) && msg.folio >= 1 ? Math.min(msg.folio, FOLIO) : 0;
      L.control = msg.control !== false;
      L.display = msg.display === true;
      L.hireling = msg.hireling === true;
      L.bot = msg.bot === 1;
      L.cowork = L.bot && msg.cowork === 1;
      L.schedules = L.bot && msg.schedules === 1;
      L.tasksListed = false;
      L.projecting = null;
      if (!L.bot) Object.assign(L, { tasks: [], hold: false, usage: false, tasking: null, repos: [] });
      if (!L.schedules) L.scheds = [];
      L.sensing = L.bot && msg.sensors === 1;
      if (!L.sensing) L.sensors = [];
      if (watched && state.watching) {
        // The PC streams a Folio from scratch on every watch.
        if (state.fview && typeof state.fview.reset === 'function') state.fview.reset();
        state.fseen = false;
        renderFolioMode();
        send({ t: 'watch', id: state.watching }, L);
        askChanges();
        if (state.diffPath) send({ t: 'diff', id: state.watching, path: state.diffPath }, L);
      }
      L.tooOld = !SPEAKS.includes(msg.v);
      if (msg.pc && msg.pc !== L.pc.n) {
        L.pc.n = msg.pc;
        savePc(L.pc);
      }
      L.vapid = typeof msg.vapid === 'string' ? msg.vapid : null;
      renderTabs();
      renderNote();
      renderTitle();
      renderPush();
      renderUpgrade();
      resendPush(L);
      renderBot();
      // A task sent into a connection that dropped goes again, as the
      // same intent, so the bot starts it once.
      postTask(L);
      if (state.tlink === L) renderTask();
      if (state.slink === L) renderSched();
      if (here() === L && state.view === 'projects') askFolders();
      if (here() === L && state.view === 'quests') askQuests();
      renderDisplayButton();
      if (hire) hire.hello(L);
      if (disp.L === L) {
        // A new connection: the PC has forgotten the stream of the old one.
        displayClose();
        if (L.display) {
          if (!$('displaynote').hidden) displayNote('Asking the PC for its screen');
          displayWatch(true);
        } else displayNote('This PC does not show its screen now.');
      }
      break;
    case 'hireling_state':
    case 'hireling_heard':
    case 'hireling_line':
    case 'hireling_ask':
    case 'hireling_voice':
    case 'hireling_voice_end':
    case 'hireling_voice_stop':
    case 'hireling_closed':
      if (hire) hire.onMessage(L, msg);
      break;
    case 'quests':
      L.quests = Array.isArray(msg.list) ? msg.list : [];
      if (here() === L) renderQuests();
      break;
    case 'quest_added':
      // The text stays in the form until the PC has it, so an error
      // costs nothing typed.
      if (addForm.el) addForm.el.reset();
      L.added = null;
      state.adding = null;
      if (here() === L) renderQuests();
      break;
    case 'projects':
      L.projects = Array.isArray(msg.list) ? msg.list : [];
      renderList();
      break;
    case 'started':
      L.starting = null;
      renderList();
      if (here() === L) renderFolders();
      if (msg.id) watch(msg.id, null, L);
      break;
    case 'folders':
      L.folders = Array.isArray(msg.roots) ? msg.roots : [];
      if (here() === L) renderFolders();
      break;
    case 'sessions':
      L.listed = true;
      L.sessions = Array.isArray(msg.list) ? msg.list.filter((s) => s && typeof s === 'object') : [];
      for (const s of L.sessions) owner.set(s, L);
      // A silent brother's sessions this PC can take over, apart from its
      // own so nothing else treats them as the PC's.
      L.take = Array.isArray(msg.take) ? msg.take : [];
      // The budget the PC's usage window shows; an older PC sends none.
      L.limits = Array.isArray(msg.limits) ? msg.limits.filter((x) => x && typeof x.name === 'string') : [];
      // The Claude login and the model new sessions start on; an older PC
      // sends neither.
      L.account = msg.account && Array.isArray(msg.account.list) ? msg.account : null;
      L.model = msg.model && typeof msg.model === 'object' && Array.isArray(msg.model.choices) ? msg.model : null;
      if (L.taking && !L.take.some((x) => x.id === L.taking)) L.taking = null;
      pruneSent(L);
      sendHeldAnswer(L);
      renderList();
      if (state.view === 'quests' && here() === L) renderQuests();
      renderTitle();
      renderBadge();
      // A rename being typed must not be reset by an update.
      if (state.sheet && state.sheet.L === L && (state.sheet.mode !== 'rename' || !L.sessions.some((s) => s.id === state.sheet.id))) renderSheet();
      // A turn that ends or starts waiting has likely changed files.
      if (watched && state.watching) {
        const s = L.sessions.find((x) => x.id === state.watching);
        const phase = s ? s.phase : null;
        if (phase !== state.watchedPhase) askChanges();
        state.watchedPhase = phase;
        renderFolioMode();
      }
      break;
    case 'reply':
      gotReply(L, msg);
      fullReply(L, msg);
      break;
    case 'tasks':
      if (L.bot) gotTasks(L, msg);
      break;
    case 'tasked':
      // The answer to a task, a follow up or a stop, told apart by what
      // this page waits on for that intent.
      if (L.tasking && msg.intent === L.tasking.intent) taskTaken(L);
      else if (state.tlink === L && state.saying && msg.intent === state.saying.intent) saidTaken();
      break;
    case 'bot_projected':
      if (L.projecting && msg.name === L.projecting.name) projected(L);
      break;
    case 'changes':
      if (watched && msg.id === state.watching) {
        state.changes = Array.isArray(msg.files) ? msg.files.filter((f) => f && typeof f.path === 'string') : [];
        renderChanges();
        if (state.view === 'diff') renderDiff();
      }
      break;
    case 'diff':
      if (watched && msg.id === state.watching && msg.path === state.diffPath) {
        state.diff = msg;
        renderDiff();
      }
      break;
    case 'screen':
      if (watched && msg.id === state.watching) {
        state.paused = false;
        state.screen = msg;
        renderScreen();
      }
      break;
    case 'folio':
      if (watched && msg.id === state.watching) {
        state.paused = msg.status === 'paused';
        $('resumebar').hidden = !state.paused;
        state.fseen = true;
        state.fbusy = msg.busy === true;
        renderFolioMode();
        const v = folioView();
        if (v && typeof v.apply === 'function') v.apply(msg);
      }
      break;
    case 'folio_done':
      if (watched && state.watching && (!msg.id || msg.id === state.watching)) {
        if (msg.for === 'folio_send') folioSent();
        const v = folioView();
        if (v && typeof v.done === 'function') v.done(msg);
      }
      break;
    case 'attached':
      if (watched) attached(msg);
      break;
    case 'display':
      displayState(L, msg);
      break;
    case 'display_frame':
      displayFrame(L, msg);
      break;
    case 'error':
      if (typeof msg.for === 'string' && msg.for.startsWith('folio_')) {
        if (!watched || (msg.id && msg.id !== state.watching)) break;
        if (msg.for === 'folio_send') folioUnsent();
        const v = folioView();
        if (v && typeof v.error === 'function') v.error(msg);
        else tell(L, msg.text || 'The PC could not do that.');
        break;
      }
      if (msg.for === 'task') {
        // An answer about a task this page is not waiting on is an old one.
        if (!L.tasking || (typeof msg.intent === 'string' && msg.intent !== L.tasking.intent)) break;
        L.tasking = null;
        renderBot();
        tell(L, msg.text || 'The bot did not take the task.');
        break;
      }
      if (msg.for === 'task_close') {
        if (typeof msg.intent === 'string' && msg.intent) L.closing.delete(msg.intent);
        else L.closing.clear();
        renderTasks();
        tell(L, msg.text || 'The bot did not close the task.');
        break;
      }
      if (typeof msg.for === 'string' && msg.for.startsWith('hireling_') && hire && hire.link() === L) {
        hire.refused(L, msg);
        break;
      }
      if (typeof msg.for === 'string' && msg.for.startsWith('bot_sensor')) {
        sensorRefused(L, msg);
        break;
      }
      if (typeof msg.for === 'string' && msg.for.startsWith('bot_schedule')) {
        schedRefused(L, msg);
        break;
      }
      if (msg.for === 'bot_project') {
        // A copy that failed comes long after the press, and says so as well.
        if (L.projecting && (!msg.name || msg.name === L.projecting.name)) L.projecting = null;
        renderBot();
        const text = msg.text || 'The bot did not take the project.';
        if (botLink() === L && !$('repoform').hidden) repoHint(text, true);
        else tell(L, text);
        break;
      }
      // A follow up refused stays in its field, for the human to send
      // again; the reason shows as any error does, below.
      if (msg.for === 'task_say' && state.tlink === L && state.saying) {
        state.saying = null;
        renderTask();
      }
      if (watched && state.attaching) attachDone();
      if (msg.code === 'used' || msg.code === 'expired') {
        codeFailed(L, msg.text, msg.code === 'used');
        break;
      }
      if (watched && state.watching && /paused/i.test(msg.text || '')) {
        state.paused = true;
        renderScreen();
        // A Folio shows it too, so its last "Working" does not stay.
        if (folioOn() && state.fview && typeof state.fview.paused === 'function') state.fview.paused();
        break;
      }
      if (watched && state.view === 'diff' && !state.diff) {
        state.diffError = msg.text || 'The PC could not show this file.';
        renderDiff();
        break;
      }
      if (L.starting) {
        L.starting = null;
        renderList();
        if (here() === L) renderFolders();
      }
      if (L.taking) {
        L.taking = null;
        renderList();
      }
      if (L.added) {
        L.added = null;
        if (here() === L) renderQuests();
      }
      tell(L, msg.text || 'The PC reported an error.');
      break;
  }
}

// Rendering

const PHASES = ['working', 'waiting', 'idle', 'ended'];
const phaseOf = (s) => (PHASES.includes(s.phase) ? s.phase : 'idle');

function noteOf(L) {
  if (L.warning) return L.warning;
  if (L.tooOld) return 'This PC runs a Horadric this page does not speak. Update Horadric on the PC.';
  if (L.unreached) return `${L.pc.n} has not heard of this phone yet. It will once word from the brother this phone paired with reaches it.`;
  if (L.link === 'pcoff') return `${L.pc.n} is not connected. Is Horadric running, with horadric portal on?`;
  if (L.link === 'offline') return 'Cannot reach the relay. Retrying.';
  return '';
}

// In "All" a PC that is merely off shows as its tab's grey dot, so only
// what needs the human is said there, by the PC's name.
function renderNote() {
  const links = shownLinks();
  let text = '';
  if (links.length === 1) text = noteOf(links[0]);
  else if (links.length) {
    const lines = links.filter((L) => L.warning || L.tooOld).map((L) => `${L.pc.n}: ${noteOf(L)}`);
    if (links.every((L) => L.link === 'offline' && !L.warning)) lines.push('Cannot reach the relay. Retrying.');
    text = lines.join(' ');
  }
  const note = $('note');
  note.hidden = !text;
  note.textContent = text;
}

// Sessions waiting on the human, longest wait first, and the count in the
// tab title and the page's title bar.
const waitingList = (links = shownLinks()) =>
  links
    .flatMap((L) => L.sessions)
    .filter((s) => phaseOf(s) === 'waiting' && !s.paused)
    .sort((a, b) => (askSince(a) || Infinity) - (askSince(b) || Infinity));

// `since` as seconds or milliseconds since the epoch, whichever the PC sent.
function askSince(s) {
  const t = Number(s.ask && s.ask.since);
  if (!t) return 0;
  return t < 1e12 ? t * 1000 : t;
}

// Esc, Ctrl+C, arrows and Tab always fit. y, n and the digits answer a
// prompt, so they show only while the session waits, and the digits only as
// many as its `ask` has options (1 to 3 when an older PC sends no `ask`).
function renderKeys(s) {
  const waiting = !!s && phaseOf(s) === 'waiting';
  const options = s && s.ask && Array.isArray(s.ask.options) ? s.ask.options.length : 3;
  for (const b of $('keys').querySelectorAll('[data-answer]')) {
    const k = b.dataset.k;
    b.hidden = !waiting || (/^[0-9]$/.test(k) && Number(k) > options);
  }
}

function renderTitle() {
  renderDots();
  const total = waitingList(state.links).length;
  document.title = total ? `(${total}) Horadric` : 'Horadric';
  if (state.view === 'diff') {
    $('title').textContent = baseName(state.diffPath || '') || 'Changes';
  } else if (state.watching) {
    const s = state.wlink && state.wlink.sessions.find((x) => x.id === state.watching);
    renderKeys(s);
    renderMeter(s, state.wlink);
    $('title').textContent = s ? s.name : 'Session';
  } else if (state.view === 'projects') {
    $('title').textContent = 'Open project';
  } else if (state.view === 'quests') {
    $('title').textContent = 'Quests';
  } else if (state.view === 'display') {
    $('title').textContent = many() && disp.L ? `${disp.L.pc.n}'s screen` : 'Screen';
  } else if (state.view === 'task') {
    const t = shownTask();
    $('title').textContent = t ? taskTitle(t) : 'Task';
  } else if (state.view === 'sched') {
    const c = shownSched();
    $('title').textContent = state.sched ? (c && c.name) || 'Schedule' : 'New schedule';
  } else if (state.view === 'asking') {
    $('title').textContent = 'Horadric';
  } else {
    const L = tabLink();
    const n = waitingList().length;
    $('title').textContent = (L ? L.pc.n : 'Horadric') + (n ? ` (${n} waiting)` : '');
  }
}

// "40 min", "2 h 05 min", "3 d 4 h": when a limit starts over, worded as
// the PC's usage window words it.
function untilWords(secs) {
  const d = Math.floor(secs / 86400);
  const h = Math.floor((secs % 86400) / 3600);
  const m = Math.floor((secs % 3600) / 60);
  if (d) return `${d} d ${h} h`;
  if (h) return `${h} h ${String(m).padStart(2, '0')} min`;
  return `${Math.max(1, m)} min`;
}

// A limit as used now: one whose reset has passed is empty again, though
// the PC has not said so yet.
function limitNow(l) {
  const at = Number(l.resets_at) || 0;
  const left = at ? at - Date.now() / 1000 : null;
  if (left != null && left <= 0) return { used: 0, left: null };
  return { used: Math.max(0, Math.round(Number(l.used) || 0)), left };
}

// The session's model and the account's budget, as the PC's settings
// panel shows them, in a strip over the session. Tapped, the sheet has
// the whole of it. Seen only: changing them is done on the PC.
function renderMeter(s, L) {
  let m = $('meter');
  if (!m) {
    m = el('button', null);
    m.id = 'meter';
    m.type = 'button';
    m.onclick = () => state.watching && openSheet(state.watching, state.wlink);
    $('session').insertBefore(m, $('changes'));
  }
  const limits = (L && L.limits) || [];
  const model = s && typeof s.model === 'string' ? s.model : '';
  m.hidden = !model && !limits.length;
  if (m.hidden) return;
  const right = el('span', 'mlimits');
  for (const l of limits.slice(0, 2)) {
    const used = limitNow(l).used;
    const one = el('span', 'mlimit' + (used >= 90 ? ' full' : ''));
    const bar = el('i', 'mbar');
    bar.style.setProperty('--used', `${Math.min(100, used)}%`);
    one.append(el('span', null, `${l.name} ${used}%`), bar);
    right.append(one);
  }
  m.replaceChildren(el('span', 'mmodel', model || 'Model not known yet'), right);
}

// The sheet's lines on the model and the budget, empty when the PC told
// neither.
function settingsLines(s, L) {
  const lines = [];
  const row = (k, v) => {
    const r = el('div', 'sheetrow');
    r.append(el('span', 'k', k), el('span', 'v', v));
    lines.push(r);
  };
  if (typeof s.model === 'string' && s.model) row('Model', s.model);
  for (const l of L.limits || []) {
    const { used, left } = limitNow(l);
    row(l.name, left != null ? `${used}% used, resets in ${untilWords(left)}` : `${used}% used`);
  }
  if (!lines.length) return [];
  const box = el('div', 'sheetinfo');
  box.append(...lines, el('p', 'dim', 'Change the model on the PC, in its usage window.'));
  return [box];
}

// The app icon's count of sessions waiting, as the pushes set it while the
// page is shut. Where the browser has no badge, nothing.
function renderBadge() {
  if (!navigator.setAppBadge) return;
  const n = state.links.reduce((t, L) => t + L.sessions.filter((s) => s.phase === 'waiting').length, 0);
  (n ? navigator.setAppBadge(n) : navigator.clearAppBadge()).catch(() => {});
}

// "All", then a tab per PC with a dot: lit once the relay has the PC and
// it answered hello. One PC needs no tabs, and only the list shows them.
// The buttons are kept and only changed, since a status that comes
// between a finger's down and up would otherwise lose the tap.
function renderTabs() {
  const bar = $('tabs');
  bar.hidden = !many() || state.view !== 'list';
  if (bar.hidden) return;
  const tabs = [{ id: 'all', label: 'All' }, ...state.links.map((L) => ({ id: L.pc.id, label: L.pc.n, L }))];
  if (bar.children.length !== tabs.length || tabs.some((t, i) => bar.children[i].dataset.id !== t.id)) {
    bar.replaceChildren(
      ...tabs.map((t) => {
        const b = el('button', 'tab');
        b.type = 'button';
        b.dataset.id = t.id;
        b.setAttribute('role', 'tab');
        if (t.L) b.append(el('i', 'lamp'), el('b', 'mark'));
        b.append(el('span'));
        if (t.L) b.append(el('small'));
        b.onclick = () => pickTab(t.id);
        return b;
      }),
    );
  }
  tabs.forEach((t, i) => {
    const b = bar.children[i];
    const on = state.tab === t.id;
    b.classList.toggle('on', on);
    b.setAttribute('aria-selected', String(on));
    b.querySelector('span').textContent = t.label;
    if (t.L) {
      const [dot, words] = tabState(t.L);
      b.querySelector('.lamp').className = 'lamp' + (dot ? ' ' + dot : '');
      b.title = `${t.label}: ${words}`;
      b.querySelector('small').textContent = t.L.unreached ? 'not reached yet' : '';
      markOn(b.querySelector('.mark'), t.L.pc.mark);
    }
  });
}

// Green once this phone is answered, else what the brothers last said of
// it: amber asleep, grey out of reach. A brother whose relay is up but
// that never answers has not heard of this phone yet.
function tabState(L) {
  if (L.link === 'online' && L.greeted) return ['online', 'online'];
  if (L.unreached) return ['', 'has not heard of this phone yet'];
  if (state.told.get(L.pc.id) === 'asleep') return ['asleep', 'asleep'];
  return ['', 'not reached'];
}

// A brother's mark as the PC draws it on its tiles: a colour, or a short
// sign. Anything else is left out rather than guessed at.
function markOn(m, mark) {
  const colour = typeof mark === 'number' ? hex(mark) : typeof mark === 'string' && /^#[0-9a-f]{6}$/i.test(mark) ? mark : null;
  const sign = !colour && typeof mark === 'string' && mark.length <= 2 ? mark : '';
  m.hidden = !colour && !sign;
  m.style.background = colour || '';
  m.classList.toggle('swatch', !!colour);
  m.textContent = sign;
}

function pickTab(id) {
  if (id !== 'all' && !linkOf(id)) id = 'all';
  if (state.tab !== id) state.adding = null;
  state.tab = id;
  try {
    localStorage.setItem('horadric.tab', id);
  } catch {}
  renderAll();
}

function storedTab() {
  try {
    return localStorage.getItem('horadric.tab') || 'all';
  } catch {
    return 'all';
  }
}

// What is about one PC (its tools, its pairing, its notifications) shows
// in its own tab, not in "All".
function renderAll() {
  const L = tabLink();
  $('listtools').hidden = !L;
  renderDisplayButton();
  if (hire) hire.render();
  $('copylink').hidden = !L;
  $('forget').hidden = !L;
  $('forget').textContent = L && L.pc.v === 3 ? 'Forget this phone' : 'Forget this PC';
  $('empty').textContent = L ? 'No sessions on this PC.' : 'No sessions.';
  renderTabs();
  renderStatus();
  renderNote();
  renderTitle();
  renderList();
  renderPush();
  renderUpgrade();
}

const baseName = (p) => String(p).split(/[\\/]/).filter(Boolean).pop() || String(p);

// Every project the PCs know, each with its sessions, so a project with
// none can still get one. A session names its project by name or path.
// Over several PCs a project is one group by its name, as the stage
// shows it, and `starts` says which PCs can start a session in it.
function grouped(links = shownLinks()) {
  const groups = new Map();
  const merge = links.length > 1;
  const group = (key, name) => {
    if (!groups.has(key)) groups.set(key, { name, starts: [], list: [], order: Infinity });
    return groups.get(key);
  };
  for (const L of links) {
    const keyOf = new Map();
    L.projects.forEach((p, i) => {
      if (!p || !p.path) return;
      const name = p.name || baseName(p.path);
      const key = merge ? name.toLowerCase() : p.path;
      const g = group(key, name);
      g.starts.push({ L, path: p.path });
      if (!g.accent) g.accent = accentOf(p);
      g.order = Math.min(g.order, i);
      keyOf.set(p.path, key);
      if (p.name && !keyOf.has(p.name)) keyOf.set(p.name, key);
    });
    for (const s of L.sessions) {
      const raw = s.project || 'Other';
      const key = keyOf.get(raw) || (merge ? baseName(raw).toLowerCase() : raw);
      group(key, baseName(raw)).list.push(s);
    }
  }
  const rank = (s) => (s.paused ? 2.5 : { waiting: 0, working: 1, idle: 2, ended: 3 }[phaseOf(s)]);
  const best = (g) => (g.list.length ? Math.min(...g.list.map(rank)) : 9);
  for (const g of groups.values()) g.list.sort((a, b) => rank(a) - rank(b) || String(a.name).localeCompare(b.name));
  return [...groups.values()].sort((a, b) => {
    const r = best(a) - best(b);
    if (r) return r;
    if (a.order !== b.order) return a.order - b.order;
    return a.name.localeCompare(b.name);
  });
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

// Grey rows in the shape of the list, while the first answer is on its way,
// so connecting looks like loading and not like a PC with nothing on it.
function skeleton() {
  const out = [];
  for (const rows of [2, 1]) {
    const sec = el('section', 'group skeleton');
    sec.setAttribute('aria-hidden', 'true');
    sec.append(el('div', 'bone head'));
    for (let i = 0; i < rows; i++) {
      const row = el('div', 'sess');
      const what = el('div', 'what');
      what.append(el('div', 'bone name'), el('div', 'bone line'));
      row.append(el('i', 'lamp'), what);
      sec.append(row);
    }
    out.push(sec);
  }
  return out;
}

// "5s", "3m", "2h": how long a card has waited.
function ago(since) {
  const sec = Math.max(0, Math.floor((Date.now() - since) / 1000));
  if (sec < 60) return sec + 's';
  if (sec < 3600) return Math.floor(sec / 60) + 'm';
  return Math.floor(sec / 3600) + 'h';
}

// An answer is "Sent" until the session leaves that wait: its phase moves, or
// a new ask replaces the one answered.
function pruneSent(L) {
  for (const [id, sent] of L.sent) {
    const s = L.sessions.find((x) => x.id === id);
    if (!s || phaseOf(s) !== 'waiting' || askSince(s) !== sent.since) L.sent.delete(id);
  }
}

function answer(s, opt) {
  const L = owner.get(s);
  if (!L) return;
  haptic('answer');
  L.sent.set(s.id, { label: opt.label, since: askSince(s) });
  send({ t: 'input', id: s.id, data: opt.keys }, L);
  renderInbox();
  renderTask();
}

function card(s) {
  const L = owner.get(s);
  const ask = s.ask && typeof s.ask === 'object' ? s.ask : null;
  const c = el('article', 'card');
  const top = el('div', 'ctop');
  top.append(el('span', 'cproj', s.project ? baseName(s.project) : s.name || s.id));
  if (many() && !tabLink()) top.append(el('span', 'cpc', L.pc.n));
  const since = askSince(s);
  if (since) top.append(el('span', 'cage', ago(since)));
  c.append(top);
  const what = ask ? [ask.tool, ask.detail].filter(Boolean).join(': ') : '';
  c.append(el('div', 'cwhat', what || s.line || 'Waiting for you'));
  const row = el('div', 'cbtns');
  const sent = L.sent.get(s.id);
  const options = ask && Array.isArray(ask.options) ? ask.options.filter((o) => o && o.label && typeof o.keys === 'string') : [];
  if (sent) {
    row.append(el('span', 'csent', `Sent: ${sent.label}`));
  } else {
    for (const o of options) {
      const b = el('button', 'pill', o.label);
      b.onclick = () => answer(s, o);
      row.append(b);
    }
  }
  const open = el('button', 'link', 'Open');
  open.onclick = () => watch(s.id, null, L);
  row.append(open);
  c.append(row);
  return c;
}

function renderInbox() {
  const list = waitingList();
  $('inbox').hidden = !list.length;
  $('inbox').replaceChildren(...list.map(card));
  renderTitle();
}

// The ages move on their own.
setInterval(() => {
  if (state.view === 'list' && !document.hidden) {
    renderInbox();
    renderTasks();
  }
}, 15000);

function renderList() {
  renderInbox();
  renderBot();
  const links = shownLinks();
  const all = links.length > 1;
  if (!links.some((L) => L.listed) && links.some((L) => L.link === 'connecting' || L.link === 'online')) {
    $('groups').replaceChildren(...skeleton());
    $('empty').hidden = true;
    return;
  }
  const out = [];
  if (!all && links.length && links[0].take.length) out.push(takeSection(links[0]));
  for (const g of grouped(links)) {
    const sec = el('section', 'group');
    setAccent(sec, g.accent || g.list.map(accentOf).find(Boolean));
    const head = el('div', 'ghead');
    head.append(el('h2', null, g.name));
    // A project on several PCs is started from the tab of the one meant.
    const start = g.starts.length === 1 ? g.starts[0] : null;
    if (start) {
      const plus = el('button', 'plus', '+');
      plus.setAttribute('aria-label', `New session in ${g.name}`);
      plus.disabled = !!start.L.starting || start.L.link !== 'online';
      plus.onclick = () => startIn(start.path, undefined, start.L);
      head.append(plus);
    }
    sec.append(head);
    const startingHere = g.starts.some(({ L, path }) => L.starting && L.starting.project === path);
    if (startingHere) {
      const row = el('div', 'sess starting');
      row.append(el('div', 'what', 'Starting a session...'));
      sec.append(row);
    }
    for (const s of g.list) {
      const L = owner.get(s);
      const ph = phaseOf(s);
      const b = el('div', 'sess ' + ph + (s.paused ? ' paused' : ''));
      setAccent(b, accentOf(s));
      b.setAttribute('role', 'button');
      b.tabIndex = 0;
      const what = el('div', 'what');
      what.append(el('div', 'name', s.name || s.id), el('div', 'line', s.paused ? 'paused' : s.line || ph));
      b.append(el('i', 'lamp ' + (s.paused ? 'paused' : ph)), what);
      if (all) b.append(el('span', 'where', L.pc.n));
      if (s.paused) {
        const r = el('button', 'resume', 'Resume');
        r.onclick = (ev) => {
          ev.stopPropagation();
          resume(s.id, L);
        };
        b.append(r);
      }
      b.onclick = () => watch(s.id, null, L);
      holdable(b, () => openSheet(s.id, L));
      sec.append(b);
    }
    if (!g.list.length && !startingHere) sec.append(el('div', 'dim none', 'No sessions'));
    out.push(sec);
  }
  if (!all && links.length && (links[0].account || links[0].model)) out.push(claudeSection(links[0]));
  $('groups').replaceChildren(...out);
  $('empty').hidden = out.length > 0 || !links.some((L) => L.link === 'online');
}

// What chose the model new sessions start on, as the PC said it.
const MODEL_FROM = {
  horadric: 'picked in Horadric',
  env: 'from ANTHROPIC_MODEL',
  settings: "from Claude Code's settings",
  claude: "Claude's own pick for the plan",
};

// The Claude account the PC's sessions run on, the others it keeps to
// switch to, and the model new sessions start on (docs/PORTAL.md, "the
// Claude account and model"). Switching is the PC's usage window's own.
function claudeSection(L) {
  const sec = el('section', 'group claude');
  const head = el('div', 'ghead');
  head.append(el('h2', null, 'Claude'));
  sec.append(head);
  const may = L.control && L.link === 'online';
  const acc = L.account;
  if (acc) {
    const switching = acc.switching && typeof acc.switching.to === 'string' ? acc.switching : null;
    for (const a of acc.list) {
      if (!a || typeof a.email !== 'string') continue;
      const b = el('div', 'sess' + (a.live ? '' : ' paused'));
      const what = el('div', 'what');
      const about = [a.plan, a.org].filter((x) => typeof x === 'string' && x).join(' · ');
      what.append(el('div', 'name', a.email), el('div', 'line', about || 'Claude account'));
      b.append(what);
      if (a.live) {
        b.append(el('span', 'where', 'In use'));
      } else if (switching && switching.to === a.id) {
        const n = Number(switching.waits) || 0;
        b.append(el('span', 'where', n ? `Switching, waits for ${n}` : 'Switching...'));
      } else if (may) {
        const r = el('button', 'resume', 'Switch');
        r.disabled = !!switching;
        r.onclick = () => {
          send({ t: 'account_switch', id: a.id }, L);
          r.disabled = true;
          r.textContent = 'Switching...';
        };
        b.append(r);
      }
      sec.append(b);
    }
  }
  const m = L.model;
  if (m) {
    const b = el('div', 'sess');
    const what = el('div', 'what');
    const name = typeof m.name === 'string' ? m.name : 'Not known';
    what.append(el('div', 'name', 'Model'), el('div', 'line', `${name}, ${MODEL_FROM[m.from] || 'new sessions'}`));
    b.append(what);
    if (may) {
      const pick = el('select', 'modelpick');
      pick.setAttribute('aria-label', 'Model for new sessions');
      const opt = (value, text) => {
        const o = el('option', null, text);
        o.value = value;
        return o;
      };
      pick.append(opt('', 'Default'));
      for (const c of m.choices) if (c && typeof c.value === 'string') pick.append(opt(c.value, c.name || c.value));
      pick.value = typeof m.value === 'string' ? m.value : '';
      pick.onchange = () => send({ t: 'model_set', value: pick.value || null }, L);
      b.append(pick);
    }
    sec.append(b);
  }
  sec.append(el('p', 'dim note', 'A switch of account moves every running session once its turn ends. A model applies to new sessions, and to running ones that did not pick their own.'));
  return sec;
}

// A silent brother's sessions, each with "Take over": the PC asks to
// have it handed to itself, which for a brother that does not answer is
// taking it over from what the PC keeps of it.
function takeSection(L) {
  const sec = el('section', 'group');
  const head = el('div', 'ghead');
  head.append(el('h2', null, 'Silent brothers'));
  sec.append(head);
  for (const s of L.take) {
    const b = el('div', 'sess paused');
    const what = el('div', 'what');
    const where = s.project ? `${s.project} · ` : '';
    what.append(el('div', 'name', s.name || s.id), el('div', 'line', where + (s.line || 'silent')));
    b.append(el('i', 'lamp paused'), what);
    const r = el('button', 'resume', L.taking === s.id ? 'Taking over...' : 'Take over');
    r.disabled = !!L.taking || L.link !== 'online';
    r.onclick = () => {
      L.taking = s.id;
      send({ t: 'handoff', id: s.id, to: s.to }, L);
      renderList();
    };
    b.append(r);
    sec.append(b);
  }
  return sec;
}

// The bot (PORTAL.md, "Protocol v3: the bot"). A machine whose hello said
// "bot":1 takes tasks: its list gains a composer, its tasks and a hold
// switch, and a task opens in a view of its own. Nothing of this is sent
// to a machine that did not say so, and nothing of it shows for one.

// What a task's state reads as, its lamp and its row's class, in the
// words and colours the sessions and quests have already.
const TASK = {
  queued: ['Queued', 'idle', 'queued'],
  starting: ['Starting', 'working', 'working'],
  working: ['Working', 'working', 'working'],
  waiting: ['Waiting', 'waiting', 'waiting'],
  done: ['Done', 'review', 'done'],
  failed: ['Failed', 'blocked', 'failed'],
  stopped: ['Stopped', 'ended', 'stopped'],
};
const TASK_ENDED = new Set(['done', 'failed', 'stopped']);
// More can be said to a task whose turn ended, while its session lives.
const taskHears = (t) => (t.state === 'done' || t.state === 'failed') && t.ended !== true;
// Closing a task and adding a project go only to a bot that said
// "cowork":1, and only from a phone that may act.
const coworks = (L) => !!L && L.bot && L.cowork && L.control;

// The bot the list shows: the tab's machine, or in "All" the first one.
function botLink() {
  return shownLinks().find((L) => L.bot) || null;
}

function newIntent() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (x) => x.toString(16).padStart(2, '0')).join('');
}

const taskTitle = (t) => (typeof t.title === 'string' && t.title.trim()) || 'Task';
const taskSaid = (t) => (typeof t.reply === 'string' ? t.reply : '');
// `at` as seconds or milliseconds since the epoch, whichever the bot sent.
const taskAt = (t) => {
  const at = Number(t.at) || 0;
  return at && at < 1e12 ? at * 1000 : at;
};

// One press is one intent: the same words sent again while the first
// send is unanswered are the same task to the bot, which starts it once.
function giveTask(L, prompt, project) {
  const p = L.tasking;
  if (!p || p.prompt !== prompt || p.project !== project) L.tasking = { intent: newIntent(), prompt, project };
  postTask(L);
}

function postTask(L) {
  const p = L.tasking;
  if (!p || !L.bot || !L.greeted) return;
  const at = (p.at = Date.now());
  p.stuck = false;
  const msg = { t: 'task', intent: p.intent, prompt: p.prompt };
  if (p.project) msg.project = p.project;
  send(msg, L);
  renderBot();
  // A bot that never answers must not leave "Sending" forever. The intent
  // is kept, so pressing Send again is still the one task.
  setTimeout(() => {
    if (L.tasking !== p || p.at !== at || !L.greeted) return;
    p.stuck = true;
    renderBot();
    tell(L, 'The bot did not answer. Send again: it is still one task.');
  }, 20000);
}

// The bot has it: the words leave the field, unless the human has typed
// others meanwhile.
function taskTaken(L) {
  const p = L.tasking;
  L.tasking = null;
  const field = $('tasktext');
  if (p && field.value.trim() === p.prompt) {
    field.value = '';
    field.style.height = '';
  }
  renderBot();
}

function gotTasks(L, msg) {
  L.tasks = Array.isArray(msg.list) ? msg.list.filter((t) => t && typeof t === 'object' && typeof t.intent === 'string') : [];
  L.tasksListed = true;
  L.hold = msg.hold === true;
  L.usage = msg.usage === true;
  L.repos = Array.isArray(msg.projects) ? msg.projects.filter((r) => r && typeof r.name === 'string') : [];
  // The list is what the bot says: a closed task is gone from it, one it
  // did not close is shown as it is again.
  L.closing.clear();
  if (L.projecting && L.repos.some((r) => r.name === L.projecting.name)) projected(L);
  // A task in the list was taken, whether or not its answer got through,
  // and so was a follow up to one that is at work again.
  if (L.tasking && L.tasks.some((t) => t.intent === L.tasking.intent)) taskTaken(L);
  if (state.tlink === L && state.saying) {
    const t = L.tasks.find((x) => x.intent === state.saying.intent);
    if (!t || !taskHears(t)) saidTaken();
  }
  pruneTurns(L);
  gotScheds(L, msg);
  gotSensors(L, msg);
  renderBot();
  if (state.tlink === L) {
    renderTask();
    renderTitle();
  }
}

// The turn of each task whose reply the human has opened, by intent, so a
// reply that came since shows as new. Kept across reloads.
function turnsOf(L) {
  if (L.turns) return L.turns;
  try {
    L.turns = JSON.parse(localStorage.getItem('horadric.turns.' + L.pc.id) || '{}') || {};
  } catch {
    L.turns = {};
  }
  return L.turns;
}
function saveTurns(L) {
  try {
    localStorage.setItem('horadric.turns.' + L.pc.id, JSON.stringify(L.turns));
  } catch {}
}
const turnOf = (t) => (Number.isFinite(t.turn) ? t.turn : 0);
const isNew = (L, t) => turnOf(t) > (turnsOf(L)[t.intent] || 0);
function seeTurn(L, t) {
  if (!isNew(L, t)) return;
  turnsOf(L)[t.intent] = turnOf(t);
  saveTurns(L);
}
function pruneTurns(L) {
  const turns = turnsOf(L);
  const gone = Object.keys(turns).filter((k) => !L.tasks.some((t) => t.intent === k));
  if (!gone.length) return;
  for (const k of gone) delete turns[k];
  saveTurns(L);
}

// The projects a task or a schedule may run in, "Me" first, kept on the
// one picked while it is still there.
function fillProjects(sel, L, keep = sel.value) {
  const projects = L.projects.filter((p) => p && p.path).map((p) => ({ path: p.path, name: p.name || baseName(p.path) }));
  // A project registered with the bot, with its copy's state until it is ready.
  for (const r of L.repos) {
    if (!r.project) continue;
    let p = projects.find((x) => x.path === r.project);
    if (!p) projects.push((p = { path: r.project, name: r.name }));
    const word = MIRROR[r.mirror];
    if (word) p.name += ` · ${word}`;
    if (r.mirror === 'failed' && r.why) p.why = r.why;
  }
  sel.replaceChildren(
    ...[{ path: '', name: 'Me' }, ...projects].map((p) => {
      const o = document.createElement('option');
      o.value = p.path;
      o.textContent = p.name || baseName(p.path);
      if (p.why) o.title = p.why;
      return o;
    }),
  );
  sel.value = projects.some((p) => p.path === keep) ? keep : '';
}

// The buttons and the field are kept and only changed, so what is typed
// survives every update from the bot.
function renderBot() {
  const L = botLink();
  $('bot').hidden = !L;
  $('tasks').hidden = !L;
  $('scheds').hidden = !L || !L.schedules;
  $('sensors').hidden = !sensing(L);
  if (!L) return;
  const online = L.link === 'online';
  $('taskform').hidden = !L.control;
  fillProjects($('taskproject'), L);
  const sending = !!L.tasking && !L.tasking.stuck;
  const b = $('taskform').querySelector('button[type=submit]');
  b.disabled = !online || sending;
  b.textContent = sending ? 'Sending...' : 'Send';
  const adds = coworks(L);
  $('addrepo').hidden = !adds;
  if (!adds) $('repoform').hidden = true;
  const adding = !!L.projecting && !L.projecting.stuck;
  const rb = $('repoform').querySelector('button[type=submit]');
  rb.disabled = !online || adding;
  rb.textContent = adding ? 'Adding...' : 'Add a project';
  const held = L.hold || L.usage;
  $('hold').hidden = !held && !L.control;
  $('hold').classList.toggle('on', held);
  $('holdtext').textContent = L.usage ? 'Held by a usage limit' : L.hold ? 'On hold' : '';
  $('holdbtn').hidden = !L.control;
  $('holdbtn').disabled = !online;
  $('holdbtn').textContent = held ? 'Release' : 'Hold';
  renderTasks();
  renderScheds();
  renderSensors();
}

function renderTasks() {
  const L = botLink();
  if (!L) return;
  const sec = el('section', 'group');
  const head = el('div', 'ghead');
  head.append(el('h2', null, many() && !tabLink() ? `Tasks · ${L.pc.n}` : 'Tasks'));
  const finished = L.tasks.filter((t) => TASK_ENDED.has(t.state));
  if (coworks(L) && finished.length) {
    const b = el('button', 'resume', 'Close finished');
    b.type = 'button';
    b.disabled = L.link !== 'online';
    b.onclick = () => {
      if (!coworks(L) || L.link !== 'online' || !confirm('Close all finished tasks?')) return;
      closeTasks(L, { t: 'task_close', finished: true }, finished.map((t) => t.intent));
    };
    head.append(b);
  }
  sec.append(head);
  // The bot lists them oldest first.
  for (const t of L.tasks.slice().reverse()) sec.append(taskRow(t, L));
  if (!L.tasks.length) sec.append(el('div', 'dim none', 'No tasks'));
  $('tasks').replaceChildren(sec);
}

const firstLine = (text) => String(text).split('\n').map((l) => l.trim()).find(Boolean) || '';

function taskRow(t, L) {
  const [word, lamp, cls] = TASK[t.state] || [String(t.state || ''), '', ''];
  const row = el('div', 'sess task ' + cls + (L.closing.has(t.intent) ? ' closing' : ''));
  row.setAttribute('role', 'button');
  row.tabIndex = 0;
  const what = el('div', 'what');
  const at = taskAt(t);
  what.append(el('div', 'name', taskTitle(t)), el('div', 'line', at ? `${word} · ${ago(at)}` : word));
  const said = TASK_ENDED.has(t.state) ? firstLine(taskSaid(t)) : '';
  if (said) what.append(el('div', 'line said', said));
  row.append(el('i', 'lamp ' + lamp), what);
  if (isNew(L, t)) row.append(el('span', 'new', 'new'));
  row.append(el('span', 'where', t.project ? baseName(t.project) : 'Me'));
  if (coworks(L) && TASK_ENDED.has(t.state)) {
    const x = el('button', 'tclose', '\u00d7');
    x.type = 'button';
    x.setAttribute('aria-label', 'Close');
    x.disabled = L.link !== 'online';
    x.onclick = (ev) => {
      ev.stopPropagation();
      if (coworks(L) && L.link === 'online') closeTasks(L, { t: 'task_close', intent: t.intent }, [t.intent]);
    };
    row.append(x);
  }
  row.onclick = () => openTask(t.intent, L);
  return row;
}

// One task

function shownTask() {
  const L = state.tlink;
  return (L && state.task && L.tasks.find((t) => t.intent === state.task)) || null;
}

function openTask(intent, L, replace) {
  // A task opened from its schedule takes the schedule's place in history.
  const again = replace || state.view === 'task' || state.view === 'sched';
  if (state.task !== intent || state.tlink !== L) {
    state.full = null;
    state.saying = null;
    $('saytext').value = '';
    $('saytext').style.height = '';
  }
  state.task = intent;
  state.tlink = L;
  $('tnote').hidden = true;
  show('task');
  renderTitle();
  renderTask();
  $('taskbody').scrollTop = 0;
  if (again) history.replaceState({ task: intent }, '');
  else history.pushState({ task: intent }, '');
}

function closeTask() {
  state.task = null;
  state.tlink = null;
  state.full = null;
  state.saying = null;
  if (state.view !== 'task') return;
  show('list');
  renderTitle();
  renderList();
}

// "12 KB": a produced file's size.
function sizeWords(n) {
  if (!Number.isFinite(n) || n < 0) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

// A reply as the Folio view draws one, markdown and all; without
// folio.js, as written.
function replyNode(text) {
  if (drawsFolios() && typeof window.Folio.markdown === 'function') {
    try {
      return window.Folio.markdown(text);
    } catch {}
  }
  return el('pre', 'reply', text);
}

function renderTask() {
  if (state.view !== 'task') return;
  const L = state.tlink;
  const t = shownTask();
  const body = $('taskbody');
  if (!t) {
    $('say').hidden = true;
    const gone = L && L.link === 'online' && L.greeted && (!L.bot || L.tasksListed);
    body.replaceChildren(el('p', 'dim center', gone ? 'The bot does not list this task.' : 'Waiting for the bot...'));
    return;
  }
  // Opened is read: the reply of this turn is no longer new.
  const fresh = isNew(L, t);
  seeTurn(L, t);
  const [word, lamp, cls] = TASK[t.state] || [String(t.state || ''), '', ''];
  const out = [];
  const head = el('div', 'thead ' + cls);
  const at = taskAt(t);
  head.append(el('i', 'lamp ' + lamp), el('span', 'tstate', at ? `${word} · ${ago(at)}` : word));
  if (fresh && taskSaid(t)) head.append(el('span', 'new', 'new'));
  head.append(el('span', 'where', t.project ? baseName(t.project) : 'Me'));
  out.push(head);
  if (typeof t.branch === 'string' && t.branch) out.push(el('div', 'tbranch', t.branch));
  // What it waits for is its session's card, the one the inbox shows.
  const s = t.id && L.sessions.find((x) => x.id === t.id);
  if (t.state === 'waiting' && s && phaseOf(s) === 'waiting' && !s.paused) out.push(card(s));
  const said = fullOf(L, t) || taskSaid(t);
  if (said) {
    const reply = el('div', 'treply');
    reply.append(replyNode(said));
    out.push(reply);
  }
  const files = Array.isArray(t.files) ? t.files.filter((f) => f && typeof f.name === 'string') : [];
  if (files.length) {
    const box = el('div', 'tfiles');
    for (const f of files) {
      const row = el('div', 'file');
      const name = el('span', 'fname');
      name.append(el('b', null, f.name));
      row.append(name, el('span', 'counts dim', sizeWords(f.size)));
      box.append(row);
    }
    out.push(box);
  }
  body.replaceChildren(...out);
  // The follow up for a task whose turn ended, Stop for one that has not
  // got that far. A link that only watches has neither.
  const online = L.link === 'online';
  const hears = taskHears(t);
  const stops = !TASK_ENDED.has(t.state);
  const sending = !!state.saying;
  const go = $('say').querySelector('button[type=submit]');
  const closes = coworks(L);
  $('say').hidden = !L.control || !(hears || stops || closes);
  $('saytext').hidden = !hears;
  go.hidden = !hears;
  go.disabled = !online || sending;
  go.textContent = sending ? 'Sending...' : 'Send';
  $('taskstop').hidden = !stops;
  $('taskstop').disabled = !online;
  $('taskclose').hidden = !closes;
  $('taskclose').disabled = !online;
}

// The row dims until the next tasks says what became of it.
function closeTasks(L, msg, intents) {
  haptic('send');
  send(msg, L);
  for (const i of intents) L.closing.add(i);
  renderTasks();
}

// The bot has the follow up: the words leave the field, unless the human
// has typed others meanwhile.
function saidTaken() {
  const p = state.saying;
  state.saying = null;
  const field = $('saytext');
  if (p && field.value.trim() === p.text) {
    field.value = '';
    field.style.height = '';
  }
  renderTask();
}

// A tasks entry may carry only the start of a long reply and says so. The
// whole of it is the session's last reply, which the bot answers as any
// PC does.
function fullOf(L, t) {
  if (t.reply_cut !== true || !t.id) return null;
  const key = `${t.id}\n${turnOf(t)}\n${t.state}`;
  if (!state.full || state.full.key !== key) {
    state.full = { key, id: t.id, text: null };
    send({ t: 'reply', id: t.id }, L);
  }
  return state.full.text;
}

function fullReply(L, msg) {
  const f = state.full;
  if (!f || state.tlink !== L || msg.id !== f.id || typeof msg.text !== 'string' || !msg.text) return;
  f.text = msg.text;
  renderTask();
}

$('tasktext').addEventListener('input', () => {
  const t = $('tasktext');
  t.style.height = '';
  t.style.height = t.scrollHeight + 'px';
});
$('taskform').onsubmit = (ev) => {
  ev.preventDefault();
  const L = botLink();
  const prompt = $('tasktext').value.trim();
  if (!L || !L.control || L.link !== 'online' || !prompt) return;
  if (L.tasking && !L.tasking.stuck) return;
  haptic('send');
  giveTask(L, prompt, $('taskproject').value);
};
$('holdbtn').onclick = () => {
  const L = botLink();
  if (!L || !L.control) return;
  haptic('send');
  send({ t: 'bot_hold', on: !(L.hold || L.usage) }, L);
};
$('say').onsubmit = (ev) => {
  ev.preventDefault();
  const L = state.tlink;
  const t = shownTask();
  const text = $('saytext').value.trim();
  if (!L || !t || !L.control || L.link !== 'online' || !text || !taskHears(t) || state.saying) return;
  haptic('send');
  const p = (state.saying = { intent: t.intent, text, at: Date.now() });
  send({ t: 'task_say', intent: t.intent, text }, L);
  renderTask();
  // The words stay in the field until the bot has them. They are not
  // sent again by themselves: the task's own state says whether they
  // arrived.
  setTimeout(() => {
    if (state.saying !== p) return;
    state.saying = null;
    renderTask();
    tell(L, 'The bot did not answer.');
  }, 20000);
};
$('saytext').addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter' && !ev.shiftKey) {
    ev.preventDefault();
    $('say').requestSubmit();
  }
});
$('saytext').addEventListener('input', () => {
  const t = $('saytext');
  t.style.height = '';
  t.style.height = t.scrollHeight + 'px';
});
$('taskstop').onclick = () => {
  const L = state.tlink;
  const t = shownTask();
  if (!L || !t || !L.control || TASK_ENDED.has(t.state) || !confirm('Stop this task?')) return;
  haptic('send');
  send({ t: 'task_stop', intent: t.intent }, L);
};
$('taskclose').onclick = () => {
  const L = state.tlink;
  const t = shownTask();
  if (!t || !coworks(L) || L.link !== 'online') return;
  if (!TASK_ENDED.has(t.state) && !confirm('Stop and close this task?')) return;
  closeTasks(L, { t: 'task_close', intent: t.intent }, [t.intent]);
  history.back();
};

// Adding a project (PORTAL.md, "Projects and cowork"): the bot copies a
// GitHub repository with its own token, which may not reach every one.

// A copy's state in the picker; a ready one says nothing.
const MIRROR = { none: 'new', cloning: 'cloning', failed: 'failed' };

// `owner/name`, or a GitHub https or ssh URL, as the bot's https remote
// and the folder name it is kept under. Null for anything else.
function repoOf(text) {
  const m = /^(?:https?:\/\/(?:www\.)?github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)?([a-z0-9-]+)\/([a-z0-9._-]+?)(?:\.git)?\/?$/i.exec(String(text).trim());
  if (!m || !/^[a-z0-9][a-z0-9._-]{0,99}$/i.test(m[2])) return null;
  return { name: m[2], url: `https://github.com/${m[1]}/${m[2]}.git` };
}

function repoHint(text, bad) {
  $('repohint').className = bad ? 'dim bad' : 'dim';
  $('repohint').textContent = text;
}

// The bot has it, or lists it: the field empties and closes.
function projected(L) {
  const p = L.projecting;
  L.projecting = null;
  if (p && repoOf($('repourl').value)?.name === p.name) {
    $('repourl').value = '';
    $('repoform').hidden = true;
    repoHint('');
  }
  renderBot();
}

$('addrepo').onclick = () => {
  $('repoform').hidden = !$('repoform').hidden;
  if (!$('repoform').hidden) $('repourl').focus();
};
$('repourl').addEventListener('input', () => repoHint(''));
$('repoform').onsubmit = (ev) => {
  ev.preventDefault();
  const L = botLink();
  if (!coworks(L) || L.link !== 'online' || (L.projecting && !L.projecting.stuck)) return;
  const repo = repoOf($('repourl').value);
  if (!repo) return repoHint('A GitHub repository: owner/name or its URL.', true);
  haptic('send');
  repoHint('');
  const p = (L.projecting = { ...repo, at: Date.now(), stuck: false });
  send({ t: 'bot_project', name: repo.name, url: repo.url }, L);
  renderBot();
  setTimeout(() => {
    if (L.projecting !== p) return;
    p.stuck = true;
    renderBot();
  }, 20000);
};

// Schedules (PORTAL.md, "Protocol v3: the bot"): tasks the bot gives
// itself on a rhythm. Only a bot whose hello said "schedules":1 has them;
// changing one goes only from a phone that may act, and the answer is
// the next tasks message.

const DAYS = { mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday', sun: 'Sunday' };
const SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const phoneTz = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  } catch {
    return '';
  }
};
const scheduling = (L) => !!L && L.bot && L.schedules;

// "Weekdays at 07:30", "Every 4 hours": a rhythm in plain words. A time
// kept in another zone than the phone's names that zone.
function rhythmWords(when, tz) {
  if (!when || typeof when !== 'object') return '';
  const at = HHMM.test(when.at) ? when.at : '';
  const zone = at && tz && tz !== phoneTz() ? ` (${tz})` : '';
  if (when.every === 'hours') {
    const n = Number(when.hours);
    return n === 1 ? 'Every hour' : Number.isInteger(n) && n > 1 ? `Every ${n} hours` : '';
  }
  if (!at) return '';
  if (when.every === 'day') return `Every day at ${at}${zone}`;
  if (when.every === 'weekdays') return `Weekdays at ${at}${zone}`;
  if (when.every === 'week' && DAYS[when.day]) return `${DAYS[when.day]}s at ${at}${zone}`;
  return '';
}

// When it runs next, in the phone's own time: "today 07:30", "tomorrow
// 07:30", "Mon 07:30", or the date once it is a week away.
function nextWords(sec, now = Date.now()) {
  if (!Number.isFinite(sec) || sec <= 0) return '';
  const d = new Date(sec * 1000);
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((day(d) - day(new Date(now))) / 86400000);
  if (days <= 0) return `today ${hm}`;
  if (days === 1) return `tomorrow ${hm}`;
  if (days < 7) return `${SHORT[d.getDay()]} ${hm}`;
  return `${d.getDate()} ${d.toLocaleString('en', { month: 'short' })} ${hm}`;
}

const madeByBot = (c) => typeof c.by === 'string' && c.by.startsWith('bot:');

function gotScheds(L, msg) {
  L.scheds = scheduling(L) && Array.isArray(msg.schedules) ? msg.schedules.filter((c) => c && typeof c === 'object' && typeof c.id === 'string' && c.id) : [];
  L.dropping.clear();
  if (state.slink !== L) return;
  if (state.running) state.running = null;
  // Saved: the bot lists what it kept, and the form has done its job.
  if (state.saving) {
    state.saving = null;
    if (state.view === 'sched') return history.back();
  }
  renderSched();
  renderTitle();
}

function renderScheds() {
  const L = botLink();
  const box = $('scheds');
  box.hidden = !scheduling(L);
  if (box.hidden) return;
  const sec = el('section', 'group');
  const head = el('div', 'ghead');
  head.append(el('h2', null, 'Schedules'));
  if (L.control) {
    const add = el('button', 'plus', '+');
    add.type = 'button';
    add.setAttribute('aria-label', 'Add a schedule');
    add.onclick = () => openSched('', L);
    head.append(add);
  }
  sec.append(head);
  for (const c of L.scheds) sec.append(schedRow(c, L));
  if (!L.scheds.length) sec.append(el('div', 'dim none', 'No schedules'));
  box.replaceChildren(sec);
}

function schedRow(c, L) {
  const on = c.on !== false;
  const row = el('div', 'sess sched' + (on ? '' : ' off') + (L.dropping.has(c.id) ? ' closing' : ''));
  const what = el('div', 'what');
  const next = on ? nextWords(Number(c.next)) : '';
  const line = [rhythmWords(c.when, c.tz), next && `next ${next}`].filter(Boolean).join(' · ');
  what.append(el('div', 'name', c.name || 'Schedule'), el('div', 'line', line));
  row.append(el('i', 'lamp ' + (on ? 'idle' : 'paused')), what);
  if (madeByBot(c)) row.append(el('span', 'where by', 'bot'));
  row.append(el('span', 'where', c.project ? baseName(c.project) : 'Me'));
  if (!L.control) return row;
  row.setAttribute('role', 'button');
  row.tabIndex = 0;
  const sw = el('button', 'resume toggle' + (on ? ' on' : ''), on ? 'On' : 'Off');
  sw.type = 'button';
  sw.setAttribute('aria-pressed', String(on));
  sw.disabled = L.link !== 'online';
  sw.onclick = (ev) => {
    ev.stopPropagation();
    if (!L.control || L.link !== 'online') return;
    haptic('send');
    send(schedMsg(c, { on: !on, tz: c.tz || phoneTz() }), L);
  };
  row.append(sw);
  row.onclick = () => openSched(c.id, L);
  return row;
}

// The whole of a schedule, as a replace must carry it, with some fields
// changed.
function schedMsg(c, over = {}) {
  const msg = { t: 'bot_schedule', name: c.name, when: c.when, prompt: c.prompt, on: c.on !== false };
  if (c.id) msg.id = c.id;
  if (c.tz) msg.tz = c.tz;
  if (c.project) msg.project = c.project;
  Object.assign(msg, over);
  if (!msg.project) delete msg.project;
  if (!msg.tz) delete msg.tz;
  return msg;
}

function shownSched() {
  const L = state.slink;
  return (L && state.sched && L.scheds.find((c) => c.id === state.sched)) || null;
}

// The form is filled once, when the view opens, so an update from the bot
// never takes what the human is typing.
function openSched(id, L) {
  if (!L || !L.control) return;
  state.sched = id;
  state.slink = L;
  state.saving = null;
  state.running = null;
  const c = shownSched();
  const when = (c && c.when) || {};
  $('schedname').value = (c && c.name) || '';
  $('schedprompt').value = (c && c.prompt) || '';
  fillProjects($('schedproject'), L, '');
  const project = (c && c.project) || '';
  if (project && !Array.from($('schedproject').querySelectorAll('option')).some((o) => o.value === project)) {
    const o = document.createElement('option');
    o.value = project;
    o.textContent = baseName(project);
    $('schedproject').append(o);
  }
  $('schedproject').value = project;
  $('schedevery').value = ['day', 'weekdays', 'week', 'hours'].includes(when.every) ? when.every : 'day';
  $('schedday').value = DAYS[when.day] ? when.day : 'mon';
  $('schedat').value = HHMM.test(when.at) ? when.at : '08:00';
  $('schedhours').value = String(Number.isInteger(when.hours) ? when.hours : 4);
  $('schedhint').textContent = '';
  $('snote').hidden = true;
  show('sched');
  renderTitle();
  renderSched();
  history.pushState({ sched: id }, '');
}

function closeSched() {
  state.sched = null;
  state.slink = null;
  state.saving = null;
  state.running = null;
  if (state.view !== 'sched') return;
  show('list');
  renderTitle();
  renderList();
}

function renderSched() {
  if (state.view !== 'sched') return;
  const L = state.slink;
  const c = shownSched();
  const every = $('schedevery').value;
  $('schedday').hidden = every !== 'week';
  $('schedat').hidden = every === 'hours';
  $('schedhours').hidden = every !== 'hours';
  const online = !!L && L.link === 'online';
  const save = $('schedform').querySelector('button[type=submit]');
  const saving = !!state.saving && !state.saving.stuck;
  save.disabled = !online || saving;
  save.textContent = saving ? 'Saving...' : 'Save';
  const gone = !!state.sched && !c && !!L && L.tasksListed;
  $('schedgone').hidden = !gone;
  $('schedtools').hidden = !c;
  $('schedrun').disabled = !online || state.running === state.sched;
  $('schedrun').textContent = state.running === state.sched ? 'Running...' : 'Run now';
  $('schedremove').disabled = !online;
  // Its last run, opened as any task while the bot still lists it.
  const last = $('schedlast');
  const t = c && typeof c.last_intent === 'string' && c.last_intent && L.tasks.find((x) => x.intent === c.last_intent);
  if (t) last.replaceChildren(el('div', 'dim lastof', 'Last run'), taskRow(t, L));
  else if (c && Number(c.last) > 0) last.replaceChildren(el('div', 'dim lastof', `Last run ${ago(Number(c.last) * 1000)} ago`));
  else last.replaceChildren();
}

function schedRefused(L, msg) {
  if (msg.id) L.dropping.delete(msg.id);
  else L.dropping.clear();
  if (state.slink === L) {
    state.saving = null;
    state.running = null;
  }
  renderScheds();
  renderSched();
  tell(L, msg.text || 'The bot did not take the schedule.');
}

// What the form says, as a bot_schedule, or a reason it cannot be one.
function schedOfForm() {
  const name = $('schedname').value.trim();
  const prompt = $('schedprompt').value.trim();
  if (!name) return 'Give it a name.';
  if (!prompt) return 'Say what the bot should do.';
  const every = $('schedevery').value;
  let when;
  if (every === 'hours') {
    const hours = Number($('schedhours').value);
    if (!Number.isInteger(hours) || hours < 1 || hours > 24) return 'Every 1 to 24 hours.';
    when = { every, hours };
  } else {
    const at = $('schedat').value;
    if (!HHMM.test(at)) return 'A time, as 07:30.';
    when = every === 'week' ? { every, day: $('schedday').value, at } : { every, at };
  }
  const c = shownSched();
  return schedMsg({ id: state.sched || '', name, when, prompt, project: $('schedproject').value, on: c ? c.on !== false : true }, { tz: phoneTz() });
}

$('schedevery').addEventListener('change', renderSched);
$('schedprompt').addEventListener('input', () => {
  const t = $('schedprompt');
  t.style.height = '';
  t.style.height = t.scrollHeight + 'px';
});
$('schedform').onsubmit = (ev) => {
  ev.preventDefault();
  const L = state.slink;
  if (!L || !L.control || L.link !== 'online' || (state.saving && !state.saving.stuck)) return;
  const msg = schedOfForm();
  if (typeof msg === 'string') {
    $('schedhint').textContent = msg;
    return;
  }
  $('schedhint').textContent = '';
  haptic('send');
  const p = (state.saving = { at: Date.now(), stuck: false });
  send(msg, L);
  renderSched();
  setTimeout(() => {
    if (state.saving !== p) return;
    p.stuck = true;
    renderSched();
    tell(L, 'The bot did not answer.');
  }, 20000);
};
$('schedrun').onclick = () => {
  const L = state.slink;
  const c = shownSched();
  if (!c || !L || !L.control || L.link !== 'online' || state.running) return;
  haptic('send');
  const id = (state.running = c.id);
  send({ t: 'bot_schedule_run', id }, L);
  renderSched();
  setTimeout(() => {
    if (state.running !== id) return;
    state.running = null;
    renderSched();
  }, 20000);
};
$('schedremove').onclick = () => {
  const L = state.slink;
  const c = shownSched();
  if (!c || !L || !L.control || L.link !== 'online' || !confirm('Remove this schedule?')) return;
  haptic('send');
  send({ t: 'bot_schedule_remove', id: c.id }, L);
  L.dropping.add(c.id);
  history.back();
};

// Sensors (PORTAL.md, "Protocol v3: the bot", "Sensors"): cheap checks
// the bot writes and registers itself, which start a task when something
// is off. The human only watches them and switches, runs or removes them,
// so there is no form. Only a bot whose hello said "sensors":1 has them.

const sensing = (L) => !!L && L.bot && L.sensing;

function gotSensors(L, msg) {
  L.sensors = sensing(L) && Array.isArray(msg.sensors) ? msg.sensors.filter((c) => c && typeof c === 'object' && typeof c.id === 'string' && c.id) : [];
  L.unsensing.clear();
  L.probing = null;
  if (L.sensorOpen && !L.sensors.some((c) => c.id === L.sensorOpen)) L.sensorOpen = null;
}

// "Every 5 min", "Every hour", "Every 3 h": how often it looks.
function everyWords(min) {
  const n = Number(min);
  if (!Number.isInteger(n) || n < 1) return '';
  if (n === 60) return 'Every hour';
  if (n % 60 === 0) return `Every ${n / 60} h`;
  return `Every ${n} min`;
}

// What its last run said, and when: { word, why, cls } for the row, the
// reason kept apart since it is the bot's own words and may be long.
function sensorLast(c, now = Date.now()) {
  const at = Number(c.last) > 0 ? ` ${ago(Number(c.last) * 1000)} ago` : '';
  const why = typeof c.last_reason === 'string' ? c.last_reason : '';
  if (c.last_result === 'ok') return { word: `ok${at}`, why: '', cls: 'ok' };
  if (c.last_result === 'error') return { word: `error${at}`, why, cls: 'error' };
  if (c.last_result === 'fired') {
    const fired = Number(c.fired_at) > 0 ? ` ${ago(Number(c.fired_at) * 1000)} ago` : at;
    return { word: `fired${fired}`, why, cls: 'fired' };
  }
  return { word: 'not run yet', why: '', cls: '' };
}

function renderSensors() {
  const L = botLink();
  const box = $('sensors');
  box.hidden = !sensing(L);
  if (box.hidden) return;
  const sec = el('section', 'group');
  const head = el('div', 'ghead');
  head.append(el('h2', null, 'Sensors'));
  sec.append(head);
  for (const c of L.sensors) sec.append(sensorRow(c, L));
  if (!L.sensors.length) sec.append(el('div', 'dim none', 'No sensors'));
  box.replaceChildren(sec);
}

function sensorRow(c, L) {
  const on = c.on !== false;
  const last = sensorLast(c);
  const wrap = el('div', 'sensorwrap');
  const row = el('div', 'sess sched sensor' + (on ? '' : ' off') + (L.unsensing.has(c.id) ? ' closing' : ''));
  const what = el('div', 'what');
  const line = el('div', 'line');
  const every = everyWords(c.every);
  line.append(...[every, every && ' · '].filter(Boolean), el('span', 'last ' + last.cls, last.word));
  what.append(el('div', 'name', c.name || 'Sensor'), line);
  if (last.why) what.append(el('div', 'why ' + last.cls, last.why));
  const lamp = !on ? 'paused' : last.cls === 'fired' ? 'waiting' : last.cls === 'error' ? 'offline' : 'idle';
  row.append(el('i', 'lamp ' + lamp), what);
  if (madeByBot(c)) row.append(el('span', 'where by', 'bot'));
  row.append(el('span', 'where', c.project ? baseName(c.project) : 'Me'));
  wrap.append(row);
  if (!L.control) return wrap;
  const online = L.link === 'online';
  row.setAttribute('role', 'button');
  row.tabIndex = 0;
  const sw = el('button', 'resume toggle' + (on ? ' on' : ''), on ? 'On' : 'Off');
  sw.type = 'button';
  sw.setAttribute('aria-pressed', String(on));
  sw.disabled = !online;
  sw.onclick = (ev) => {
    ev.stopPropagation();
    if (!L.control || L.link !== 'online') return;
    haptic('send');
    send({ t: 'bot_sensor', id: c.id, on: !on }, L);
  };
  row.append(sw);
  row.onclick = () => {
    L.sensorOpen = L.sensorOpen === c.id ? null : c.id;
    renderSensors();
  };
  if (L.sensorOpen !== c.id) return wrap;
  const tools = el('div', 'stools');
  const run = el('button', 'resume srun', L.probing === c.id ? 'Running...' : 'Run now');
  run.type = 'button';
  run.disabled = !online || L.probing === c.id;
  run.onclick = () => runSensor(c, L);
  const remove = el('button', 'resume sremove', 'Remove');
  remove.type = 'button';
  remove.disabled = !online || L.unsensing.has(c.id);
  remove.onclick = () => removeSensor(c, L);
  tools.append(run, remove);
  wrap.append(tools);
  return wrap;
}

function runSensor(c, L) {
  if (!L.control || L.link !== 'online' || L.probing === c.id) return;
  haptic('send');
  const id = (L.probing = c.id);
  send({ t: 'bot_sensor_run', id }, L);
  renderSensors();
  setTimeout(() => {
    if (L.probing !== id) return;
    L.probing = null;
    renderSensors();
  }, 20000);
}

function removeSensor(c, L) {
  if (!L.control || L.link !== 'online' || !confirm('Remove this sensor?')) return;
  haptic('send');
  send({ t: 'bot_sensor_remove', id: c.id }, L);
  L.unsensing.add(c.id);
  L.sensorOpen = null;
  renderSensors();
}

function sensorRefused(L, msg) {
  if (msg.id) L.unsensing.delete(msg.id);
  else L.unsensing.clear();
  if (!msg.id || L.probing === msg.id) L.probing = null;
  renderSensors();
  tell(L, msg.text || 'The bot did not take that.');
}

// Starting and resuming

// A note on whichever view is up, so an error is seen where it happened.
function say(text) {
  const note = { projects: $('pnote'), quests: $('qnote'), task: $('tnote'), sched: $('snote') }[state.view] || $('note');
  note.hidden = false;
  note.textContent = text;
}

// `ask` is the message that starts it: start in a known folder, or
// create a new one. `path` only marks where the starting line goes.
function startIn(path, ask = { t: 'start', project: path }, L = here()) {
  if (!L) return;
  const at = Date.now();
  L.starting = { project: path, at };
  $('pnote').hidden = true;
  renderList();
  renderFolders();
  send(ask, L);
  // A PC that never answers must not leave the starting line forever.
  setTimeout(() => {
    if (!L.starting || L.starting.at !== at) return;
    L.starting = null;
    renderList();
    renderFolders();
    tell(L, 'The PC did not start the session. Is its Horadric up to date?');
  }, 30000);
}

// Opening any project: the folders the PC's projects live in, so one
// that was not open on the PC can still be worked on.

function askFolders() {
  const L = here();
  const at = Date.now();
  askFolders.at = at;
  send({ t: 'folders' }, L);
  setTimeout(() => {
    if (askFolders.at !== at || !L || L.folders || state.view !== 'projects') return;
    say('The PC did not list its projects. Opening projects needs Horadric 0.22 or later on the PC.');
  }, 8000);
}

function openProjects() {
  $('pnote').hidden = true;
  show('projects');
  history.pushState({ projects: true }, '');
  renderTitle();
  renderFolders();
  askFolders();
}

const sepOf = (root) => (String(root).includes('\\') ? '\\' : '/');

// The spec's rule for a new folder's name, so a typo is caught before the
// PC has to refuse it.
function nameProblem(name, root) {
  if (!name) return 'Give it a name.';
  if (name.length > 64) return 'At most 64 characters.';
  if (!/^[A-Za-z0-9 ._-]+$/.test(name)) return 'Letters, digits, space, dot, dash and underscore only.';
  if (name.startsWith('.')) return 'It cannot start with a dot.';
  const L = here();
  const r = ((L && L.folders) || []).find((x) => x.path === root);
  const lower = name.toLowerCase();
  if (r && (r.list || []).some((f) => String(f.name).toLowerCase() === lower)) return 'That folder exists. Open it from the list instead.';
  return '';
}

function renderFolders() {
  const L = here();
  if (!L) return;
  const roots = L.folders || [];
  const sel = $('root');
  const keep = sel.value;
  sel.replaceChildren(
    ...roots.map((r) => {
      const o = document.createElement('option');
      o.value = r.path;
      o.textContent = r.name || baseName(r.path);
      return o;
    }),
  );
  if (roots.some((r) => r.path === keep)) sel.value = keep;
  $('newproject').disabled = !roots.length;

  if (!L.folders) {
    const wait = el('div', 'dim center', L.link === 'online' ? 'Asking the PC for its projects...' : 'Waiting for the PC...');
    $('folders').replaceChildren(wait);
    return;
  }
  const q = $('search').value.trim().toLowerCase();
  const busy = !!L.starting || L.link !== 'online';
  const out = [];
  for (const r of roots) {
    const list = (r.list || []).filter((f) => !q || String(f.name).toLowerCase().includes(q));
    const creating = L.starting && L.starting.root === r.path && !list.some((f) => f.path === L.starting.project);
    if (q && !list.length && !creating) continue;
    const sec = el('section', 'group root');
    sec.append(el('h2', null, r.name || baseName(r.path)), el('div', 'rpath', r.path));
    if (creating) {
      const row = el('div', 'sess starting');
      row.append(el('div', 'what', 'Making the project...'));
      sec.append(row);
    }
    for (const f of list) {
      const busyHere = L.starting && L.starting.project === f.path;
      const row = el('div', 'sess folder' + (busyHere ? ' starting' : ''));
      row.setAttribute('role', 'button');
      row.tabIndex = 0;
      const what = el('div', 'what');
      what.append(el('div', 'name', f.name || baseName(f.path)));
      if (busyHere) what.append(el('div', 'line', 'Starting a session...'));
      row.append(el('i', 'lamp'), what);
      if (f.git) row.append(el('span', 'git', 'git'));
      row.onclick = () => {
        if (!busy) startIn(f.path, undefined, L);
      };
      sec.append(row);
    }
    if (!list.length && !creating) sec.append(el('div', 'dim none', 'No folders'));
    out.push(sec);
  }
  if (!out.length) out.push(el('div', 'dim center', q ? 'No project matches.' : 'The PC knows no project folders yet.'));
  $('folders').replaceChildren(...out);
}

// Quests: each project's quest log and what Warriv does there. The phone
// reads them and adds to them; it does not drive anything yet.

function askQuests() {
  const L = here();
  const at = Date.now();
  askQuests.at = at;
  send({ t: 'quests' }, L);
  setTimeout(() => {
    if (askQuests.at !== at || !L || L.quests || state.view !== 'quests') return;
    say('The PC did not send its quests. Quests on the phone need Horadric 0.24 or later on the PC.');
  }, 8000);
}

function openQuests() {
  $('qnote').hidden = true;
  show('quests');
  history.pushState({ quests: true }, '');
  renderTitle();
  renderQuests();
  askQuests();
}

// What a quest's state reads as, and its lamp.
const QUEST = {
  open: ['Ready', ''],
  after: ['After', 'idle'],
  tangled: ['Tangled', 'blocked'],
  working: ['Working', 'working'],
  review: ['For review', 'review'],
  blocked: ['Blocked', 'blocked'],
};

// What the head of a project's log says about Warriv and the mode.
function warrivWords(log) {
  const w = log.warriv || {};
  const who = w.drives ? 'Warriv drives' : w.on ? 'Warriv is on' : '';
  const mode = { review: 'Review', warriv: 'Warriv reviews', auto: 'Auto' }[log.mode] || '';
  return [who, w.line, !w.drives && mode].filter(Boolean).join(' · ');
}

function renderQuests() {
  const L = here();
  if (!L) return;
  if (!L.quests) {
    const wait = el('div', 'dim center', L.link === 'online' ? 'Asking the PC for its quests...' : 'Waiting for the PC...');
    $('logs').replaceChildren(wait);
    return;
  }
  const out = [];
  for (const log of L.quests) {
    if (!log || !log.project) continue;
    const quests = Array.isArray(log.quests) ? log.quests : [];
    const sec = el('section', 'group log');
    const head = el('div', 'ghead');
    head.append(el('h2', null, log.name || baseName(log.project)));
    const plus = el('button', 'plus', '+');
    plus.setAttribute('aria-label', `New quest in ${log.name}`);
    plus.disabled = L.link !== 'online';
    plus.onclick = () => {
      state.adding = state.adding === log.project ? null : log.project;
      renderQuests();
      if (state.adding) $('qtitle').focus();
    };
    head.append(plus);
    sec.append(head);
    const words = warrivWords(log);
    if (words) sec.append(el('div', 'warriv' + (log.warriv && log.warriv.drives ? ' drives' : ''), words));
    if (state.adding === log.project) sec.append(addForm(log, L));
    for (const q of quests) sec.append(questRow(log, q, L));
    const done = Number(log.done) || 0;
    if (!quests.length) sec.append(el('div', 'dim none', done ? `All ${done} done` : 'No quests'));
    else if (done) sec.append(el('div', 'dim none', `${done} done`));
    out.push(sec);
  }
  if (!out.length) out.push(el('div', 'dim center', 'No projects on the PC.'));
  $('logs').replaceChildren(...out);
}

function questRow(log, q, L) {
  const [word, lamp] = QUEST[q.state] || [q.state || '', ''];
  const id = log.project + '\n' + q.title;
  const notes = Array.isArray(q.notes) ? q.notes : [];
  const row = el('div', 'sess quest ' + (q.state || ''));
  row.setAttribute('role', 'button');
  row.tabIndex = 0;
  const what = el('div', 'what');
  // The PC's why for a quest that waits on another says "after" already.
  const why = String(q.why || '');
  const line = !why ? word : q.state === 'after' ? why[0].toUpperCase() + why.slice(1) : `${word}: ${why}`;
  what.append(el('div', 'name', q.title), el('div', 'line', line));
  if (state.notesOpen.has(id)) what.append(el('div', 'notes' + (notes.length ? '' : ' dim'), notes.length ? notes.join('\n') : 'No notes'));
  row.append(el('i', 'lamp ' + lamp), what);
  // The session on it, which the phone can open like any other.
  const holder = q.session && L.sessions.find((s) => s.id === q.session);
  if (holder) {
    const go = el('button', 'resume', 'Open');
    go.setAttribute('aria-label', `Open ${holder.name}`);
    go.onclick = (ev) => {
      ev.stopPropagation();
      watch(holder.id, null, L);
    };
    row.append(go);
  }
  row.onclick = () => {
    if (!state.notesOpen.delete(id)) state.notesOpen.add(id);
    renderQuests();
  };
  return row;
}

// The form a project's + opens. It is made once and moved, so what is
// typed survives the re-renders an update from the PC causes.
function addForm(log, L) {
  const f = (addForm.el ||= makeAddForm());
  f.dataset.project = log.project;
  const sending = !!L.added;
  const b = f.querySelector('button');
  b.disabled = sending || L.link !== 'online';
  b.textContent = sending ? 'Adding...' : 'Add quest';
  return f;
}

function makeAddForm() {
  const f = el('form', 'create addquest');
  const title = el('input');
  title.id = 'qtitle';
  title.placeholder = 'Quest';
  title.maxLength = 200;
  title.autocomplete = 'off';
  title.setAttribute('enterkeyhint', 'next');
  const notes = el('textarea');
  notes.id = 'qnotes';
  notes.placeholder = 'Notes for the agent (optional)';
  notes.rows = 3;
  const add = el('button', 'pill', 'Add quest');
  add.type = 'submit';
  const hint = el('p', 'dim');
  hint.id = 'qhint';
  f.append(title, notes, add, hint);
  title.addEventListener('input', () => (hint.textContent = ''));
  f.onsubmit = (ev) => {
    ev.preventDefault();
    const t = title.value.trim().replace(/\s+/g, ' ');
    if (!t) {
      hint.className = 'dim bad';
      hint.textContent = 'Say what the quest is.';
      return;
    }
    const L = here();
    if (!L || L.added || L.link !== 'online') return;
    const project = f.dataset.project;
    const at = Date.now();
    L.added = { project, at };
    send({ t: 'quest_add', project, title: t, notes: notes.value }, L);
    haptic('send');
    hint.textContent = '';
    renderQuests();
    setTimeout(() => {
      if (!L.added || L.added.at !== at) return;
      L.added = null;
      renderQuests();
      say('The PC did not add the quest. Adding quests needs Horadric 0.24 or later on the PC.');
    }, 10000);
  };
  return f;
}

function resume(id, L = here()) {
  send({ t: 'resume', id }, L);
  watch(id, null, L);
}

// Push

function pushSupport() {
  if (!('serviceWorker' in navigator)) return 'This browser cannot notify.';
  if (!('PushManager' in window) || !('Notification' in window)) {
    const ios = /iP(hone|ad|od)/.test(navigator.userAgent);
    const installed = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
    if (ios && !installed) return 'For notifications, tap Share, then Add to Home Screen, and open Horadric from there.';
    return 'This browser cannot notify.';
  }
  return null;
}

// Notifications are turned on in a PC's own tab, since each PC signs its
// pushes with a key of its own.
function renderPush() {
  const b = $('notify');
  const hint = $('notifyhint');
  const L = tabLink();
  const vapid = L && L.vapid;
  const why = vapid ? pushSupport() : null;
  let text = why;
  let button = !!vapid && !why;
  if (button && Notification.permission === 'denied') {
    button = false;
    text = 'Notifications are blocked for this page in the browser settings.';
  } else if (button && Notification.permission === 'granted' && localStorage.getItem('horadric.push.' + L.pc.id) === vapid) {
    button = false;
    text = 'You get a notification when a session waits.';
  }
  b.hidden = !button;
  hint.hidden = !text;
  hint.textContent = text || '';
}

// A v2 PC that serves a brotherhood offers every brother, with no new scan.
function renderUpgrade() {
  const L = tabLink();
  const b = $('upgrade');
  b.hidden = !L || !(L.brotherhood || L.upgrade) || !L.pc.phone;
  b.disabled = !!(L && L.upgrade);
  b.textContent = L && L.upgrade ? 'Asking the PC...' : 'See every brother';
}

async function subscription(create, vapid) {
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  const want = b64url(vapid);
  if (sub && sub.options && sub.options.applicationServerKey) {
    const have = new Uint8Array(sub.options.applicationServerKey);
    if (have.length !== want.length || have.some((x, i) => x !== want[i])) {
      // Subscribed for another PC's key. A page holds one subscription, so
      // it moves to the PC in front, and only when the human asks.
      if (!create) return null;
      await sub.unsubscribe();
      sub = null;
    }
  }
  if (!sub && create) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: want });
  return sub;
}

async function enablePush() {
  const L = tabLink();
  if (!L || !L.vapid) return;
  try {
    if ((await Notification.requestPermission()) === 'granted') {
      const sub = await subscription(true, L.vapid);
      if (sub && (await send({ t: 'push', sub: sub.toJSON() }, L))) {
        localStorage.setItem('horadric.push.' + L.pc.id, L.vapid);
      }
      // Every other PC that signs with the same key can push to it too.
      for (const o of state.links) if (o !== L) resendPush(o);
    }
    renderPush();
  } catch (e) {
    renderPush();
    $('notifyhint').hidden = false;
    $('notifyhint').textContent = 'Could not turn notifications on: ' + (e && e.message ? e.message : e);
  }
}

// Every PC is sent the subscription on every hello: the PC dedupes, so it
// costs little and heals a PC that lost it (a rekey, a new install). A PC
// whose key is not the one subscribed with could not push to it.
async function resendPush(L) {
  if (!L.vapid || pushSupport() || Notification.permission !== 'granted') return;
  try {
    const sub = await subscription(false, L.vapid);
    if (sub && (await send({ t: 'push', sub: sub.toJSON() }, L))) localStorage.setItem('horadric.push.' + L.pc.id, L.vapid);
  } catch {}
}

// The screen's text size is kept as an offset from the base size, so a
// size saved before pinching (whole steps from the A buttons) still reads.
const BASE_TEXT = 13;
const MIN_TEXT = 8;
const MAX_TEXT = 28;
let zoom = Number(localStorage.getItem('horadric.textzoom')) || 0;
const textSize = () => Math.max(MIN_TEXT, Math.min(MAX_TEXT, BASE_TEXT + zoom));

// A PC terminal is 150 columns or more and a phone fits about 45 readable
// ones. Shrinking the PC's width to the phone made text too small to read,
// so the phone keeps a readable size and wraps instead. Rules and the gaps
// that right align a status line are drawn for the PC's width, and wrapped
// they turn into rows of dashes, so they are cut to the phone's first.
const RULE = /[─━═╌┄┈\-]{4,}/g;
const GAP = /(?<=\S) {3,}(?=\S)/g;

// A line as cells, one per character, each with the index of its run in
// the PC's styles (-1 for plain), so fitting a line keeps its colours.
function cells(line, runs) {
  const chars = [...line];
  const style = new Array(chars.length).fill(-1);
  let at = 0;
  (runs || []).forEach((r, i) => {
    for (let k = 0; k < r[0] && at < chars.length; k++) style[at++] = i;
  });
  return chars.map((c, i) => [c, style[i]]);
}

// Drops the characters of each match of `re` past its first `keep`.
function squeeze(cs, re, keep) {
  const text = cs.map((c) => c[0]).join('');
  const at = [];
  cs.forEach((c, i) => { for (let k = 0; k < c[0].length; k++) at.push(i); });
  at.push(cs.length);
  const drop = new Set();
  for (const m of text.matchAll(re)) {
    const from = at[m.index];
    const to = at[m.index + m[0].length];
    for (let i = from + keep; i < to; i++) drop.add(i);
  }
  return drop.size ? cs.filter((_, i) => !drop.has(i)) : cs;
}

function fitLine(cs, cols) {
  if (cs.length <= cols) return cs;
  if (/^[─━═╌┄┈\-\s]+$/.test(cs.map((c) => c[0]).join(''))) {
    const first = cs.findIndex((c) => c[0] !== ' ');
    return cs.slice(first).slice(0, cols);
  }
  let out = squeeze(cs, RULE, 3);
  if (out.length > cols) out = squeeze(out, GAP, 2);
  return out;
}

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;' };
const hex = (n) => '#' + n.toString(16).padStart(6, '0');

// The CSS of a run from the PC: [count, fg, bg, flags], colours as
// 0xRRGGBB or null for the terminal's own.
function runCss(r) {
  let css = '';
  if (r[1] != null) css += `color:${hex(r[1])};`;
  if (r[2] != null) css += `background:${hex(r[2])};`;
  if (r[3] & 1) css += 'font-weight:bold;';
  if (r[3] & 2) css += 'font-style:italic;';
  const lines = [r[3] & 4 && 'underline', r[3] & 8 && 'line-through'].filter(Boolean);
  if (lines.length) css += `text-decoration:${lines.join(' ')};`;
  return css;
}

function lineHtml(cs, runs) {
  let html = '';
  let i = 0;
  while (i < cs.length) {
    const s = cs[i][1];
    let text = '';
    while (i < cs.length && cs[i][1] === s) text += cs[i++][0];
    text = text.replace(/[&<>]/g, (c) => ESC[c]);
    const css = s < 0 ? '' : runCss(runs[s]);
    html += css ? `<span style="${css}">${text}</span>` : text;
  }
  return html;
}

// The width of one monospace cell at the screen's font size.
function cellWidth(pre) {
  const ctx = (cellWidth.canvas ||= document.createElement('canvas')).getContext('2d');
  const style = getComputedStyle(pre);
  ctx.font = `${style.fontSize} ${style.fontFamily}`;
  return ctx.measureText('M'.repeat(20)).width / 20 || 8;
}

// How far from the bottom still counts as following the output.
const NEAR = 40;
const atBottom = (wrap) => wrap.scrollHeight - wrap.scrollTop - wrap.clientHeight < NEAR;

// How many lines fell off the top between two frames. Once the PC's 500
// lines of scrollback are full, new output pushes old lines out, and
// matching the new first lines against the old ones finds by how many,
// so the rest keep their nodes instead of every line being redrawn.
function dropped(old, lines) {
  if (!old.length || !lines.length || old[0] === lines[0]) return 0;
  const run = Math.min(8, lines.length);
  for (let k = 1; k < old.length; k++) {
    let m = 0;
    while (m < run && k + m < old.length && old[k + m] === lines[m]) m++;
    if (m === run || (m > 0 && k + m === old.length)) return k;
  }
  return 0;
}

// The screen is one div per line, and a frame changes only the lines
// whose HTML differs, so a selection and the scroll position survive the
// four updates a second. The HTML of each shown line is kept here.
let shown = [];

function renderScreen() {
  const sc = state.screen;
  const pre = $('screen');
  const wrap = $('screenwrap');
  const follow = atBottom(wrap) || !renderScreen.seen;
  pre.style.fontSize = textSize() + 'px';
  // Whole pixel lines, since the browser rounds scrollTop and keeping the
  // view still adds up line heights a frame at a time.
  pre.style.lineHeight = Math.round(textSize() * 1.3) + 'px';
  const cols = Math.max(20, Math.floor((pre.clientWidth - 12) / cellWidth(pre)));
  if (sc) {
    // A PC before colours sends no styles, and its lines draw plain.
    const styles = sc.styles || [];
    const html = (sc.lines || []).map((l, i) => lineHtml(fitLine(cells(l, styles[i]), cols), styles[i]));
    if (!shown.length) pre.textContent = '';
    // Where the reader is looking, to put it back after the change.
    const anchor = follow ? null : firstVisible(pre, wrap);
    const offset = anchor ? anchor.getBoundingClientRect().top : 0;
    let lost = 0;
    const k = dropped(shown, html);
    for (let i = 0; i < k; i++) {
      lost += pre.firstChild.offsetHeight;
      pre.firstChild.remove();
    }
    shown = shown.slice(k);
    const rows = pre.children;
    html.forEach((h, i) => {
      if (i < shown.length) {
        if (shown[i] !== h) rows[i].innerHTML = h;
      } else {
        const div = document.createElement('div');
        div.innerHTML = h;
        pre.appendChild(div);
      }
    });
    while (rows.length > html.length) pre.lastChild.remove();
    shown = html;
    // Measured to the subpixel, since rounded offsets drift a pixel a frame.
    if (anchor && anchor.isConnected) wrap.scrollTop += anchor.getBoundingClientRect().top - offset;
    else if (!follow) wrap.scrollTop -= lost;
  } else {
    shown = [];
    pre.textContent = state.paused ? 'This session is paused.' : 'Waiting for the screen...';
  }
  $('resumebar').hidden = !state.paused;
  if (follow) wrap.scrollTop = wrap.scrollHeight;
  renderScreen.seen = true;
  renderLatest();
}

// What changed

// The watched session's changed files, from the PC's changes answer. A
// PC before 0.24 never answers, and the strip stays hidden.
function askChanges() {
  if (state.watching) send({ t: 'changes', id: state.watching });
}

function countsEl(f) {
  const span = el('span', 'counts');
  if (f.added == null) {
    span.append(el('span', 'dim', 'binary'));
    return span;
  }
  span.append(el('span', 'n-add', `+${f.added}`), ' ', el('span', 'n-del', `−${f.removed}`));
  return span;
}

function renderChanges() {
  const files = state.changes || [];
  $('changes').hidden = !files.length;
  if (!files.length) return;
  const sum = files.reduce((t, f) => ({ added: t.added + (f.added || 0), removed: t.removed + (f.removed || 0) }), { added: 0, removed: 0 });
  $('changecount').textContent = files.length === 1 ? '1 file changed' : `${files.length} files changed`;
  $('changelines').replaceChildren(...countsEl(sum).childNodes);
  $('changesum').setAttribute('aria-expanded', String(state.changesOpen));
  $('changes').classList.toggle('open', state.changesOpen);
  $('changelist').hidden = !state.changesOpen;
  $('changelist').replaceChildren(
    ...files.map((f) => {
      const b = el('button', 'file');
      const cut = f.path.lastIndexOf('/');
      const name = el('span', 'fname');
      if (cut >= 0) name.append(el('span', 'dir', f.path.slice(0, cut + 1)));
      name.append(el('b', null, f.path.slice(cut + 1)));
      b.append(name, countsEl(f));
      b.onclick = () => openDiff(f.path);
      return b;
    }),
  );
}

function openDiff(path) {
  if (!state.watching) return;
  state.diffPath = path;
  state.diff = null;
  state.diffError = null;
  show('diff');
  renderTitle();
  renderDiff();
  $('diff').scrollTop = 0;
  history.pushState({ session: state.watching, diff: path }, '');
  send({ t: 'diff', id: state.watching, path });
}

function closeDiff() {
  state.diffPath = null;
  state.diff = null;
  state.diffError = null;
  show('session');
  renderTitle();
  renderScreen();
  askChanges();
}

// The kind of a line of git's diff, for its colour. The file's own
// header is left out: the title already names the file.
function diffKind(line) {
  if (/^(diff --git|index |--- |\+\+\+ |new file mode|deleted file mode|old mode|new mode|similarity|rename )/.test(line)) return null;
  if (line.startsWith('@@')) return 'hunk';
  if (line.startsWith('+')) return 'add';
  if (line.startsWith('-')) return 'del';
  if (line.startsWith('\\')) return 'meta';
  if (line.startsWith(' ')) return 'ctx';
  // Anything else is git talking, such as "Binary files differ".
  return null;
}

function renderDiff() {
  const path = state.diffPath || '';
  const f = (state.changes || []).find((x) => x.path === path);
  $('diffpath').replaceChildren(el('span', 'dir', path), ...(f ? [countsEl(f)] : []));
  const body = $('diffbody');
  body.style.fontSize = textSize() + 'px';
  const d = state.diff;
  if (!d) {
    body.replaceChildren(el('p', 'dim center', state.diffError || 'Asking the PC...'));
    return;
  }
  const rows = [];
  for (const line of String(d.text || '').split('\n')) {
    const kind = diffKind(line);
    if (!kind) continue;
    if (kind === 'hunk') {
      // `@@ -12,7 +12,9 @@ fn name`: the new side's first line, then
      // the function git found it in.
      const m = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)$/.exec(line);
      rows.push(el('div', 'dl hunk', m ? `Line ${m[1]}${m[2] ? '  ' + m[2] : ''}` : line));
      continue;
    }
    rows.push(el('div', 'dl ' + kind, kind === 'meta' ? line.slice(2) : line.slice(1) || ' '));
  }
  if (!rows.length) rows.push(el('p', 'dim center', /^Binary files/m.test(d.text || '') ? 'A binary file. Nothing to show as text.' : 'No changes in the text.'));
  if (d.cut) rows.push(el('p', 'dim center', 'Cut at 200 KB. The rest is on the PC.'));
  body.replaceChildren(...rows);
}

$('changesum').onclick = () => {
  state.changesOpen = !state.changesOpen;
  renderChanges();
  if (state.changesOpen) askChanges();
};

// The first line at least partly in view, found by halving since a long
// session has hundreds.
function firstVisible(pre, wrap) {
  const rows = pre.children;
  const top = wrap.scrollTop;
  let lo = 0;
  let hi = rows.length - 1;
  if (hi < 0) return null;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const r = rows[mid];
    if (r.offsetTop + r.offsetHeight <= top) lo = mid + 1;
    else hi = mid;
  }
  return rows[lo];
}

function renderLatest() {
  $('latest').hidden = !state.screen || atBottom($('screenwrap'));
}

$('screenwrap').addEventListener('scroll', renderLatest, { passive: true });
$('latest').onclick = () => {
  const wrap = $('screenwrap');
  wrap.scrollTop = wrap.scrollHeight;
  renderLatest();
};

// Long press a session: rename, stop, copy its last reply

const HOLD_MS = 500;
const HOLD_SLOP = 10;

// The click a browser may send when a held finger lifts lands on whatever
// is under it by then, which is the sheet the hold opened. So after a hold
// the next click anywhere is eaten, until shortly after the finger is up.
const swallow = { holding: false, until: 0 };
document.addEventListener(
  'pointerup',
  () => {
    if (!swallow.holding) return;
    swallow.holding = false;
    swallow.until = Date.now() + 400;
  },
  true,
);
document.addEventListener(
  'click',
  (ev) => {
    if (!swallow.holding && Date.now() > swallow.until) return;
    swallow.holding = false;
    swallow.until = 0;
    ev.stopImmediatePropagation();
    ev.preventDefault();
  },
  true,
);

// Calls `fn` when `target` is held still for HOLD_MS. A right click does
// the same on a desktop, and Android's own long press arrives as
// contextmenu too.
function holdable(target, fn) {
  let timer = null;
  let from = null;
  let held = false;
  const cancel = () => {
    clearTimeout(timer);
    timer = null;
  };
  const fire = () => {
    cancel();
    held = true;
    swallow.holding = true;
    if (navigator.vibrate) navigator.vibrate(10);
    fn();
  };
  target.addEventListener('pointerdown', (ev) => {
    if (ev.button > 0) return;
    held = false;
    from = [ev.clientX, ev.clientY];
    cancel();
    timer = setTimeout(fire, HOLD_MS);
  });
  target.addEventListener('pointermove', (ev) => {
    if (timer && Math.hypot(ev.clientX - from[0], ev.clientY - from[1]) > HOLD_SLOP) cancel();
  });
  for (const t of ['pointerup', 'pointercancel', 'pointerleave']) target.addEventListener(t, cancel);
  target.addEventListener('contextmenu', (ev) => {
    ev.preventDefault();
    if (held) return;
    fire();
    // A right click has had its pointerup already, and sends no click.
    if (ev.button === 2 && !ev.sourceCapabilities?.firesTouchEvents) swallow.holding = false;
  });
}

// sheet: { id, L, mode: menu | rename | stop | reply, text, copied }
function openSheet(id, L) {
  if (!L || !L.sessions.some((s) => s.id === id)) return;
  if (state.sheet && state.sheet.id === id && state.sheet.L === L) return;
  state.sheet = { id, L, mode: 'menu' };
  renderSheet();
}

function closeSheet() {
  state.sheet = null;
  if (state.replyWait) {
    clearTimeout(state.replyWait.timer);
    state.replyWait.reject();
    state.replyWait = null;
  }
  $('sheet').hidden = true;
}

function sheetButton(label, cls, onclick) {
  const b = el('button', 'sheetbtn' + (cls ? ' ' + cls : ''), label);
  b.type = 'button';
  b.onclick = onclick;
  return b;
}

function renderSheet() {
  const sh = state.sheet;
  if (!sh) return closeSheet();
  const s = sh.L.sessions.find((x) => x.id === sh.id);
  if (!s) return closeSheet();
  const name = s.name || s.id;
  const online = sh.L.link === 'online';
  $('sheettitle').textContent = name;
  const body = [];
  if (sh.mode === 'menu') {
    const actions = [
      sheetButton('Rename', null, () => {
        sh.mode = 'rename';
        renderSheet();
      }),
      sheetButton('Copy last reply', null, copyReply),
      sheetButton('Stop', 'danger', () => {
        sh.mode = 'stop';
        renderSheet();
      }),
    ];
    for (const a of actions) a.disabled = !online;
    body.push(...settingsLines(s, sh.L), ...actions);
  } else if (sh.mode === 'rename') {
    const form = el('form', 'sheetform');
    const input = el('input');
    input.id = 'rename';
    input.value = name;
    input.maxLength = 80;
    input.autocomplete = 'off';
    input.setAttribute('enterkeyhint', 'done');
    const save = sheetButton('Rename', 'gold');
    save.type = 'submit';
    form.append(input, el('p', 'dim', 'Leave it empty and Claude names it again.'), save);
    form.onsubmit = (ev) => {
      ev.preventDefault();
      rename(s.id, input.value.trim(), sh.L);
    };
    body.push(form);
    setTimeout(() => {
      input.focus();
      input.select();
    }, 50);
  } else if (sh.mode === 'stop') {
    body.push(
      el('p', 'sheettext', 'Stop this session? Its agent is ended on the PC and its tile goes, as closing its pane does.'),
      sheetButton('Stop session', 'danger', () => stopSession(s.id, sh.L)),
    );
  } else if (sh.mode === 'reply') {
    if (sh.none) {
      body.push(el('p', 'sheettext', sh.none));
    } else if (sh.text == null) {
      const row = el('div', 'sheetwait');
      row.append(el('span', null, 'Getting the last reply...'));
      body.push(row);
    } else {
      body.push(el('pre', 'reply', sh.text));
      body.push(
        sheetButton(sh.copied ? 'Copied' : 'Copy', sh.copied ? 'done' : 'gold', async () => {
          sh.copied = await copyText(sh.text);
          renderSheet();
        }),
      );
    }
  }
  body.push(sheetButton(sh.mode === 'reply' ? 'Close' : 'Cancel', 'quiet', closeSheet));
  $('sheetbody').replaceChildren(...body);
  $('sheet').hidden = false;
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

// The reply comes over the network, after the tap's moment has passed,
// and Safari copies only within a tap. A ClipboardItem may hold a promise
// of its text, so the copy starts with the tap and finishes on the
// answer. Where that fails, the reply shows with a Copy button.
function copyReply() {
  const sh = state.sheet;
  sh.mode = 'reply';
  sh.text = null;
  sh.none = null;
  sh.copied = false;
  const { id, L } = sh;
  const answer = new Promise((resolve, reject) => {
    state.replyWait = {
      id,
      L,
      resolve,
      reject,
      timer: setTimeout(() => {
        state.replyWait = null;
        reject();
        if (state.sheet && state.sheet.id === id) {
          state.sheet.none = 'The PC did not answer. Copying a reply needs a newer Horadric on the PC.';
          renderSheet();
        }
      }, 8000),
    };
  });
  answer.catch(() => {});
  if (window.ClipboardItem && navigator.clipboard && navigator.clipboard.write) {
    const blob = answer.then((t) => (t == null ? Promise.reject() : new Blob([t], { type: 'text/plain' })));
    navigator.clipboard
      .write([new ClipboardItem({ 'text/plain': blob })])
      .then(() => {
        if (state.sheet && state.sheet.id === id) {
          state.sheet.copied = true;
          renderSheet();
        }
      })
      .catch(() => {});
  }
  send({ t: 'reply', id }, L);
  renderSheet();
}

function gotReply(L, msg) {
  const w = state.replyWait;
  if (!w || w.id !== msg.id || w.L !== L) return;
  clearTimeout(w.timer);
  state.replyWait = null;
  const text = typeof msg.text === 'string' && msg.text ? msg.text : null;
  w.resolve(text);
  const sh = state.sheet;
  if (!sh || sh.id !== msg.id) return;
  if (text == null) sh.none = 'This session has no reply yet.';
  sh.text = text;
  renderSheet();
}

// An older PC ignores these, so the page says so if nothing comes of them.
function rename(id, name, L) {
  closeSheet();
  send({ t: 'rename', id, name }, L);
  if (!name) return;
  setTimeout(() => {
    const s = L.sessions.find((x) => x.id === id);
    if (s && s.name !== name) say('The PC did not rename it. Renaming from the phone needs a newer Horadric on the PC.');
  }, 6000);
}

function stopSession(id, L) {
  closeSheet();
  send({ t: 'stop', id }, L);
  if (state.watching === id && state.wlink === L) history.back();
  setTimeout(() => {
    if (L.sessions.some((x) => x.id === id)) say('The PC did not stop it. Stopping from the phone needs a newer Horadric on the PC.');
  }, 8000);
}

holdable($('title'), () => state.watching && openSheet(state.watching, state.wlink));
$('sheet').addEventListener('click', (ev) => {
  if (ev.target === $('sheet')) closeSheet();
});
document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape' && state.sheet) closeSheet();
});

// Navigation

// The sessions of the project the open one belongs to, in the list's order.
function siblings() {
  const g = grouped().find((x) => x.list.some((s) => s.id === state.watching && owner.get(s) === state.wlink));
  return g ? g.list : [];
}

// One dot per session of the project, the open one lit. Shown only when
// there is somebody to swipe to.
function renderDots() {
  const list = state.watching ? siblings() : [];
  const box = $('dots');
  box.hidden = list.length < 2;
  box.replaceChildren(...list.map((s) => el('i', s.id === state.watching && owner.get(s) === state.wlink ? 'on' : '')));
}

// The screen slides in from the side the swipe came from.
function swipeIn(way) {
  const box = $('screenbox');
  box.classList.remove('swipe-next', 'swipe-prev');
  if (still.matches) return;
  void box.offsetWidth;
  box.classList.add(way === 'next' ? 'swipe-next' : 'swipe-prev');
}

// A horizontal swipe on the screen goes to the next or previous session of
// the project. Two fingers are the pinch's, and a mostly vertical move is
// scrolling.
const swipe = { x: 0, y: 0, live: false };
$('screenwrap').addEventListener('touchstart', (ev) => {
  swipe.live = ev.touches.length === 1;
  if (swipe.live) [swipe.x, swipe.y] = [ev.touches[0].clientX, ev.touches[0].clientY];
}, { passive: true });
$('screenwrap').addEventListener('touchmove', (ev) => {
  if (ev.touches.length > 1) swipe.live = false;
}, { passive: true });
$('screenwrap').addEventListener('touchend', (ev) => {
  if (!swipe.live || ev.changedTouches.length !== 1) return;
  swipe.live = false;
  const dx = ev.changedTouches[0].clientX - swipe.x;
  const dy = ev.changedTouches[0].clientY - swipe.y;
  if (Math.abs(dx) < 70 || Math.abs(dx) < 2 * Math.abs(dy)) return;
  // Selecting text is not a swipe.
  if (String(getSelection()).length) return;
  const list = siblings();
  const at = list.findIndex((s) => s.id === state.watching && owner.get(s) === state.wlink);
  const to = list[at + (dx < 0 ? 1 : -1)];
  if (to) watch(to.id, dx < 0 ? 'next' : 'prev', owner.get(to));
});

// How deep a view sits, so going deeper slides in from the right and back
// slides the other way.
// Asking has no back: it may be the first page after WorkOS's, and back
// would go there. It has a Cancel of its own.
const DEPTH = { unpaired: 0, asking: 0, list: 0, projects: 1, quests: 1, task: 1, sched: 1, session: 1, display: 1, diff: 2 };
const still = matchMedia('(prefers-reduced-motion: reduce)');

function show(view) {
  const from = state.view;
  state.view = view;
  if (from === 'display' && view !== 'display') displayStop();
  const leaving = from !== view && !$(from).hidden ? $(from) : null;
  // Measured while it still shows, since hidden it has no size.
  const where = leaving && leaving.getBoundingClientRect();
  for (const v of ['unpaired', 'asking', 'list', 'projects', 'quests', 'task', 'sched', 'session', 'display', 'diff']) $(v).hidden = v !== view;
  $('back').hidden = DEPTH[view] === 0;
  renderTabs();
  renderStatus();
  // Opening a session can change which PC is in front.
  if (hire) hire.render();
  if (leaving) slide(leaving, where, $(view), DEPTH[view] < DEPTH[from] ? 'back' : 'fwd');
}

// The view going away is pinned where it was and slides out while the new
// one slides in, so both move together for a moment. A timer ends it, not
// animationend, which a page in the background may never get.
const SLIDE_MS = 280;
function slide(out, where, into, way) {
  clearTimeout(slide.timer);
  settle();
  if (still.matches) return;
  if (where.height) {
    out.hidden = false;
    // The body is the leaving view's frame, since it is moved to where
    // the keyboard left the page, so the top is measured from it.
    out.style.top = where.top - document.body.getBoundingClientRect().top + 'px';
    out.style.height = where.height + 'px';
    out.classList.add('leaving', way);
  }
  void into.offsetWidth;
  into.classList.add('entering', way);
  slide.timer = setTimeout(settle, SLIDE_MS + 60);
}

function settle() {
  for (const v of document.querySelectorAll('.view.leaving, .view.entering')) {
    v.classList.remove('leaving', 'entering', 'fwd', 'back');
    v.style.top = v.style.height = '';
    v.hidden = state.view !== v.id;
  }
}

// Opens a session on the PC that listed it. One session is watched at a
// time over all the PCs, so watching on another PC stops the one before.
function watch(id, way, L = here()) {
  if (!L) return;
  const again = state.watching === id && state.wlink === L;
  // A session started from the projects view takes that view's place in
  // history, so back goes to the session list. One opened from a task
  // takes the task's place the same way.
  const swap = (state.watching && !again) || state.view === 'projects' || state.view === 'quests' || state.view === 'task' || state.view === 'display';
  state.task = null;
  state.tlink = null;
  if (state.wlink && state.wlink !== L) send({ t: 'unwatch' }, state.wlink);
  state.wlink = L;
  state.watching = id;
  state.screen = null;
  state.paused = false;
  state.fseen = false;
  state.fbusy = false;
  if (state.fview && typeof state.fview.reset === 'function') state.fview.reset();
  if (!again) {
    clearFolioImages();
    state.changes = null;
    state.changesOpen = false;
    const s = L.sessions.find((x) => x.id === id);
    state.watchedPhase = s ? s.phase : null;
  }
  renderScreen.seen = false;
  show('session');
  renderTitle();
  renderScreen();
  renderFolioMode();
  send({ t: 'watch', id }, L);
  renderChanges();
  askChanges();
  if (way) swipeIn(way);
  // One history entry for the session view, whichever session it shows.
  if (swap) history.replaceState({ session: id }, '');
  else if (!again) history.pushState({ session: id }, '');
}

function clearWatch() {
  state.wlink = null;
  state.watching = null;
  state.paused = false;
  state.screen = null;
  state.changes = null;
  state.diffPath = null;
  state.diff = null;
  state.fseen = false;
  state.fbusy = false;
  state.fpending = null;
  clearFolioImages();
  if (state.fview && typeof state.fview.reset === 'function') state.fview.reset();
}

function unwatch() {
  if (!state.watching) return;
  send({ t: 'unwatch' }, state.wlink);
  clearWatch();
  show('list');
  renderTitle();
}

// Input

// A short tick where the phone can vibrate: one for a message sent, a
// double one for an answer to what the agent asked. iOS has no vibrate and
// stays silent.
const TICK = { send: 12, answer: [12, 60, 12] };
function haptic(kind) {
  if (navigator.vibrate) navigator.vibrate(TICK[kind]);
}

// The keys that answer a waiting agent: a choice's digit, yes or no.
const isAnswer = (k) => /^[0-9yn]$/.test(k);

function typeInto(data) {
  if (!state.watching) return;
  send({ t: 'input', id: state.watching, data });
}

$('keys').addEventListener('click', (ev) => {
  const b = ev.target.closest('button');
  if (!b || !b.dataset.k) return;
  haptic(isAnswer(b.dataset.k) ? 'answer' : 'send');
  typeInto(b.dataset.k);
});

// Pinching the screen sizes its text. The text rewraps at every size, so
// the anchor is how far down the content the fingers' midpoint sits, which
// rewrapping keeps roughly where it was.
const pinch = { from: 0, size: 0, at: 0, y: 0, frame: 0 };

function fingers(ev) {
  const [a, b] = ev.touches;
  return { gap: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), y: (a.clientY + b.clientY) / 2 };
}

function zoomTo(size, y) {
  const wrap = $('screenwrap');
  const top = y - wrap.getBoundingClientRect().top;
  const at = (wrap.scrollTop + top) / (wrap.scrollHeight || 1);
  zoom = Math.max(MIN_TEXT, Math.min(MAX_TEXT, size)) - BASE_TEXT;
  renderScreen();
  wrap.scrollTop = at * wrap.scrollHeight - top;
}

// Settles on a half pixel, so the size kept is one the page draws again.
function saveZoom(size, y) {
  cancelAnimationFrame(pinch.frame);
  pinch.frame = 0;
  zoomTo(Math.round(size * 2) / 2, y);
  localStorage.setItem('horadric.textzoom', zoom);
}

const screenwrap = $('screenwrap');
screenwrap.addEventListener('touchstart', (ev) => {
  if (ev.touches.length !== 2) return;
  const f = fingers(ev);
  pinch.from = f.gap || 1;
  pinch.size = textSize();
  pinch.at = pinch.size;
  pinch.y = f.y;
}, { passive: true });
screenwrap.addEventListener('touchmove', (ev) => {
  if (ev.touches.length !== 2 || !pinch.from) return;
  ev.preventDefault();
  const f = fingers(ev);
  pinch.at = pinch.size * (f.gap / pinch.from);
  pinch.y = f.y;
  // Rewrapping the whole screen costs a layout, so once a frame at most.
  pinch.frame ||= requestAnimationFrame(() => {
    pinch.frame = 0;
    zoomTo(pinch.at, pinch.y);
  });
}, { passive: false });
screenwrap.addEventListener('touchend', (ev) => {
  if (ev.touches.length >= 2 || !pinch.from) return;
  pinch.from = 0;
  saveZoom(pinch.at, pinch.y);
});
screenwrap.addEventListener('touchcancel', () => {
  if (!pinch.from) return;
  pinch.from = 0;
  saveZoom(pinch.at, pinch.y);
});
// Safari's own pinch gesture would scale the whole page instead.
document.addEventListener('gesturestart', (ev) => ev.preventDefault());
// A trackpad pinch on a computer arrives as a wheel with Ctrl held.
screenwrap.addEventListener('wheel', (ev) => {
  if (!ev.ctrlKey) return;
  ev.preventDefault();
  const size = textSize() * Math.exp(-ev.deltaY / 100);
  zoomTo(size, ev.clientY);
  clearTimeout(pinch.idle);
  pinch.idle = setTimeout(() => saveZoom(size, ev.clientY), 300);
}, { passive: false });

$('send').addEventListener('submit', (ev) => {
  ev.preventDefault();
  if (folioOn()) return folioSubmit();
  const text = $('text').value;
  haptic('send');
  if (!text) return typeInto('\r');
  typeInto(text);
  // Enter apart from the text, so the agent sees typing then a key, not a
  // paste with a newline in it.
  setTimeout(() => typeInto('\r'), 80);
  $('text').value = '';
  $('text').style.height = '';
});
$('text').addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter' && !ev.shiftKey) {
    ev.preventDefault();
    $('send').requestSubmit();
  }
});
$('text').addEventListener('input', () => {
  const t = $('text');
  t.style.height = '';
  t.style.height = t.scrollHeight + 'px';
});

// Photos. The frame is 1 MB and base64 adds a third, so the page shrinks
// the picture until it is well under that before sending it.

const PHOTO_BYTES = 700 * 1024;

async function bitmapOf(file) {
  try {
    return await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      return img;
    } finally {
      URL.revokeObjectURL(url);
    }
  }
}

// A JPEG under `bytes`: the long side at most `most` pixels, smaller and
// rougher until it fits.
async function shrink(file, most = 2048, bytes = PHOTO_BYTES) {
  const img = await bitmapOf(file);
  const w0 = img.width, h0 = img.height;
  let side = Math.min(most, Math.max(w0, h0));
  let quality = 0.85;
  for (;;) {
    const scale = side / Math.max(w0, h0);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(w0 * scale));
    canvas.height = Math.max(1, Math.round(h0 * scale));
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((done) => canvas.toBlob(done, 'image/jpeg', quality));
    if (blob && (blob.size <= bytes || side <= 320)) return blob;
    if (quality > 0.6) quality -= 0.15;
    else side = Math.round(side * 0.75);
  }
}

// Standard base64, as a folio_send's pictures travel.
function toB64(blob) {
  return new Promise((done, fail) => {
    const r = new FileReader();
    r.onload = () => done(r.result.slice(r.result.indexOf(',') + 1));
    r.onerror = () => fail(r.error);
    r.readAsDataURL(blob);
  });
}
async function toB64url(blob) {
  return (await toB64(blob)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function attachDone() {
  clearTimeout(state.attaching && state.attaching.timer);
  state.attaching = null;
  $('attach').classList.remove('busy');
  $('attach').disabled = false;
}

async function attachPhoto(file) {
  const id = state.watching;
  if (!id || state.attaching) return;
  state.attaching = { id };
  $('attach').classList.add('busy');
  $('attach').disabled = true;
  try {
    const blob = await shrink(file);
    const name = (file.name || 'photo').replace(/\.[^.]*$/, '') + '.jpg';
    if (!(await send({ t: 'attach', id, name, data: await toB64url(blob) }))) throw new Error('offline');
    // A PC before the attach message never answers.
    state.attaching.timer = setTimeout(() => {
      attachDone();
      say('The PC did not take the photo. It may need a newer Horadric.');
    }, 30000);
  } catch {
    attachDone();
    say('Could not send that photo.');
  }
}

// The PC saved it: its path goes into the message, for the agent to read.
function attached(msg) {
  if (!state.attaching || msg.id !== state.attaching.id) return;
  attachDone();
  if (typeof msg.path !== 'string' || msg.id !== state.watching) return;
  const t = $('text');
  const sep = t.value && !/\s$/.test(t.value) ? ' ' : '';
  t.value += sep + msg.path + ' ';
  t.dispatchEvent(new Event('input'));
  t.focus();
}

$('attach').onclick = () => $('photo').click();
$('photo').addEventListener('change', () => {
  const files = [...$('photo').files];
  $('photo').value = '';
  if (folioOn()) pickFolioImages(files);
  else if (files[0]) attachPhoto(files[0]);
});
$('stop').onclick = () => {
  haptic('send');
  folioSend({ t: 'folio_stop' });
};

// The Folio view (PORTAL.md, "Added in 0.45"). A Folio session on a PC
// that agreed to blocks is drawn by folio.js in place of the screen and
// its keys, and the composer sends folio_send with the pictures in the
// prompt rather than saving them on the PC.

const FOLIO_BYTES = 700 * 1024; // text and every picture's base64 together
const FOLIO_SIDE = 1568;
const FOLIO_MOST = 4;
// The two a link that only watches may still send.
const FOLIO_WATCH = new Set(['folio_sync', 'folio_more']);

// A colour the PC sent as #rrggbb, else null for the page's own.
function accentOf(x) {
  return x && typeof x.accent === 'string' && /^#[0-9a-f]{6}$/i.test(x.accent) ? x.accent : null;
}

// The dim and faint shades as the desktop derives them (forge/html.rs).
function setAccent(node, hex) {
  const names = ['--hd-accent', '--hd-accent-dim', '--hd-accent-faint'];
  if (!hex) {
    for (const n of names) node.style.removeProperty(n);
    return;
  }
  const v = parseInt(hex.slice(1), 16);
  const rgb = `${(v >> 16) & 255}, ${(v >> 8) & 255}, ${v & 255}`;
  node.style.setProperty(names[0], hex);
  node.style.setProperty(names[1], `rgba(${rgb}, 0.5)`);
  node.style.setProperty(names[2], `rgba(${rgb}, 0.12)`);
}

function watchedEntry() {
  const L = state.wlink;
  return (L && state.watching && L.sessions.find((x) => x.id === state.watching)) || null;
}

function watchedAccent() {
  const s = watchedEntry();
  if (!s) return null;
  const p = state.wlink.projects.find((x) => x && (x.path === s.project || x.name === s.project));
  return accentOf(s) || accentOf(p);
}

// Both sides agreed in hello and the session is a Folio, by its entry or
// by the folio messages already coming for it.
function folioOn() {
  const L = state.wlink;
  if (!L || !state.watching || L.folio < 1 || !drawsFolios()) return false;
  const s = watchedEntry();
  return (s && s.folio === true) || state.fseen;
}

function folioView() {
  if (state.fview || !drawsFolios()) return state.fview;
  try {
    // Cards drawn before the hello's control is known start view only on
    // a link that may only watch, not answerable.
    const canControl = () => !!(state.wlink && state.wlink.control);
    state.fview = window.Folio.create($('folio'), { send: folioSend, cards: window.FolioCards, canControl });
  } catch (e) {
    console.error(e);
    state.fview = null;
  }
  return state.fview;
}

// The view's way to the PC: always about the watched session, and never
// a command that needs control on a link that only watches.
function folioSend(obj) {
  const L = state.wlink;
  if (!L || !state.watching || !obj || typeof obj.t !== 'string') return Promise.resolve(false);
  if (!FOLIO_WATCH.has(obj.t) && !L.control) {
    say('This PC lets this phone only watch.');
    return Promise.resolve(false);
  }
  return send({ id: state.watching, ...obj }, L);
}

function renderFolioMode() {
  const on = folioOn();
  const L = state.wlink;
  const watchOnly = on && !(L && L.control);
  $('folio').hidden = !on;
  if (on && state.fview && typeof state.fview.control === 'function') state.fview.control(!watchOnly);
  $('screenbox').hidden = on;
  $('keys').hidden = on;
  $('fthumbs').hidden = !on || !state.fimages.length;
  $('stop').hidden = !on || !state.fbusy || watchOnly;
  $('photo').multiple = on;
  $('text').disabled = watchOnly;
  $('text').placeholder = watchOnly ? 'View only' : 'Message';
  $('send').querySelector('button[type=submit]').disabled = watchOnly || (on && state.fsending);
  if (on) $('attach').disabled = watchOnly || state.fsending || state.fimages.length >= FOLIO_MOST;
  else if (!state.attaching) $('attach').disabled = false;
  setAccent($('session'), watchedAccent());
  if (on) folioView();
}

function renderFolioThumbs() {
  $('fthumbs').replaceChildren(
    ...state.fimages.map((p) => {
      const f = el('div', 'fthumb');
      const img = document.createElement('img');
      img.src = p.url;
      img.alt = '';
      const x = el('button', 'fthumbx', '\u00d7');
      x.type = 'button';
      x.setAttribute('aria-label', 'Remove picture');
      x.onclick = () => {
        URL.revokeObjectURL(p.url);
        state.fimages = state.fimages.filter((q) => q !== p);
        renderFolioThumbs();
        renderFolioMode();
      };
      f.append(img, x);
      return f;
    }),
  );
}

function clearFolioImages() {
  for (const p of state.fimages) URL.revokeObjectURL(p.url);
  state.fimages = [];
  renderFolioThumbs();
}

// Each picture is shrunk as it is picked, to a JPEG that leaves room for a
// few more; folioImages shrinks them further only if together they do not fit.
async function pickFolioImages(files) {
  const id = state.watching;
  const room = FOLIO_MOST - state.fimages.length;
  if (files.length > room) say(`At most ${FOLIO_MOST} pictures go with one message.`);
  state.fsending = true;
  renderFolioMode();
  try {
    for (const file of files.slice(0, Math.max(0, room))) {
      const blob = await shrink(file, FOLIO_SIDE, Math.floor(FOLIO_BYTES * 0.7));
      if (state.watching !== id) return;
      state.fimages.push({ file, blob, url: URL.createObjectURL(blob) });
      renderFolioThumbs();
    }
  } catch {
    say('Could not read that picture.');
  } finally {
    state.fsending = false;
    renderFolioMode();
  }
}

// The pictures as folio_send carries them, with the text under
// FOLIO_BYTES, or null when even shrunk hard they do not fit.
async function folioImages(picked, textBytes) {
  if (!picked.length) return [];
  const size = (list) => list.reduce((t, x) => t + x.data.length, 0);
  const encode = (blobs) => Promise.all(blobs.map(async (b) => ({ media: 'image/jpeg', data: await toB64(b) })));
  // A margin for the JSON around them.
  const room = FOLIO_BYTES - textBytes - 1024;
  let out = await encode(picked.map((p) => p.blob));
  if (size(out) < room) return out;
  const each = Math.floor(((room / picked.length) * 3) / 4);
  if (each < 8 * 1024) return null;
  out = await encode(await Promise.all(picked.map((p) => shrink(p.file, FOLIO_SIDE, each))));
  return size(out) < room ? out : null;
}

async function folioSubmit() {
  const L = state.wlink;
  const id = state.watching;
  if (!L || !id || state.fsending) return;
  if (!L.control) return say('This PC lets this phone only watch.');
  const text = $('text').value;
  const picked = state.fimages.slice();
  if (!text.trim() && !picked.length) return;
  haptic('send');
  state.fsending = true;
  renderFolioMode();
  try {
    const images = await folioImages(picked, new TextEncoder().encode(text).length);
    if (!images) return say('Those pictures are too large to send together. Send fewer.');
    const msg = { t: 'folio_send', id, text };
    if (images.length) msg.images = images;
    if (!(await send(msg, L))) return say('Not connected to the PC.');
    // Kept until the PC says it went to the CLI, to put back on an error.
    if (state.fpending) for (const p of state.fpending.images) URL.revokeObjectURL(p.url);
    state.fpending = { id, text, images: picked };
    if (state.watching === id) {
      $('text').value = '';
      $('text').style.height = '';
      state.fimages = state.fimages.filter((p) => !picked.includes(p));
      renderFolioThumbs();
    }
  } catch {
    say('Could not send those pictures.');
  } finally {
    state.fsending = false;
    renderFolioMode();
  }
}

function folioSent() {
  const p = state.fpending;
  state.fpending = null;
  if (p) for (const x of p.images) URL.revokeObjectURL(x.url);
}

// The PC refused the prompt: it goes back in the composer, if the human
// has not started another meanwhile.
function folioUnsent() {
  const p = state.fpending;
  state.fpending = null;
  if (!p) return;
  if (p.id !== state.watching || $('text').value || state.fimages.length) {
    for (const x of p.images) URL.revokeObjectURL(x.url);
    return;
  }
  $('text').value = p.text;
  $('text').dispatchEvent(new Event('input'));
  state.fimages = p.images;
  renderFolioThumbs();
  renderFolioMode();
}

// A Folio may have moved on while the page was away; the view knows best
// how to catch up when it says so.
function folioCatchUp() {
  if (!folioOn() || !state.wlink.greeted) return;
  const v = state.fview;
  if (v && typeof v.sync === 'function') return v.sync();
  if (v && typeof v.reset === 'function') v.reset();
  folioSend({ t: 'folio_sync' });
}

// The PC's screen

// The PC's desktop as H.264 that the browser decodes. View only: nothing
// the fingers do here reaches the PC.
const canDecode = () => typeof VideoDecoder === 'function' && typeof EncodedVideoChunk === 'function';
// More frames than this waiting in the decoder means the phone is behind.
// Deltas are dropped then and a keyframe asked for, so what shows jumps to
// now instead of catching up slowly.
const DISPLAY_BEHIND = 3;
// The longest side asked for. Past it a phone shows little more and the
// relay carries a lot more.
const DISPLAY_MOST = 1920;
// A keyframe is the costly frame to send, so asking again waits this long.
const KEY_AGAIN_MS = 1000;
// A decoder that breaks this often in a row will not get better by asking.
const DISPLAY_FAILS = 3;
const DISPLAY_ZOOM = 8;

const disp = {
  L: null, // the link whose screen shows, null when none does
  dec: null, // the VideoDecoder for the last "on"
  on: null, // the last "on": { codec, w, h }
  key: true, // deltas wait for a keyframe, as they mean nothing without one
  seq: null, // the last frame's seq, so a frame missed is noticed
  asked: 0, // when a keyframe was last asked for, ms
  fails: 0, // decoder errors since a frame was last drawn
  size: '', // the size last asked for, so a resize that changes nothing sends nothing
  ctx: null,
  bw: 0, // the canvas's size at scale 1, fitted to the box
  bh: 0,
  pan: { s: 1, x: 0, y: 0 }, // the canvas's scale and offset in the box
};

function renderDisplayButton() {
  const L = tabLink();
  $('opendisplay').hidden = !(L && L.display && canDecode());
}

function displayNote(text) {
  $('displaynote').hidden = !text;
  $('displaynote').textContent = text;
}

function openDisplay() {
  const L = tabLink();
  if (!L || !L.display || !canDecode()) return;
  disp.L = L;
  disp.pan = { s: 1, x: 0, y: 0 };
  $('displaycanvas').hidden = true;
  displayNote("Asking the PC for its screen");
  show('display');
  history.pushState({ display: true }, '');
  renderTitle();
  displayWatch(true);
}

// The box in device pixels, so the PC sends no more than the phone can
// show sharp, and no less.
function displaySize() {
  const box = $('displaybox');
  const dpr = window.devicePixelRatio || 1;
  let w = Math.round((box.clientWidth || window.innerWidth || 390) * dpr);
  let h = Math.round((box.clientHeight || window.innerHeight || 700) * dpr);
  const over = Math.max(w, h) / DISPLAY_MOST;
  if (over > 1) {
    w = Math.round(w / over);
    h = Math.round(h / over);
  }
  return { w, h };
}

function displayWatch(again) {
  const L = disp.L;
  if (!L || state.view !== 'display' || document.visibilityState === 'hidden') return;
  const { w, h } = displaySize();
  if (!again && disp.size === `${w}x${h}`) return;
  disp.size = `${w}x${h}`;
  send({ t: 'display_watch', w, h }, L);
}

function displayClose() {
  const dec = disp.dec;
  disp.dec = null;
  disp.key = true;
  disp.seq = null;
  if (dec && dec.state !== 'closed') {
    try {
      dec.close();
    } catch {}
  }
}

// Leaving the view: the PC stops capturing, which is most of its cost.
function displayStop() {
  if (!disp.L) return;
  send({ t: 'display_unwatch' }, disp.L);
  disp.L = null;
  disp.on = null;
  disp.size = '';
  displayClose();
}

function displayDecoder() {
  displayClose();
  const on = disp.on;
  const dec = new VideoDecoder({
    output: (frame) => displayDraw(dec, frame),
    error: (e) => displayBroke(dec, e),
  });
  try {
    // Annex B carries its parameter sets in the stream, so no description.
    dec.configure({ codec: on.codec, codedWidth: on.w, codedHeight: on.h, optimizeForLatency: true });
  } catch {
    displayNote(`This phone cannot play the PC's screen (${on.codec}).`);
    return;
  }
  disp.dec = dec;
}

function displayBroke(dec, e) {
  if (dec !== disp.dec) return;
  disp.dec = null;
  if (!disp.on) return;
  if ((e && e.name === 'NotSupportedError') || ++disp.fails >= DISPLAY_FAILS) {
    displayNote(`This phone cannot play the PC's screen (${disp.on.codec}).`);
    return;
  }
  displayDecoder();
  askKey();
}

function askKey() {
  if (Date.now() - disp.asked < KEY_AGAIN_MS) return;
  disp.asked = Date.now();
  send({ t: 'display_key' }, disp.L);
}

function displayState(L, msg) {
  if (L !== disp.L) return;
  if (msg.state === 'off') {
    disp.on = null;
    displayClose();
    $('displaycanvas').hidden = true;
    displayNote(typeof msg.why === 'string' && msg.why.trim() ? msg.why.trim() : 'The PC stopped showing its screen.');
    return;
  }
  const ok = (n) => Number.isInteger(n) && n > 0 && n <= 16384;
  if (msg.state !== 'on' || !ok(msg.w) || !ok(msg.h) || typeof msg.codec !== 'string' || !msg.codec) return;
  disp.on = { codec: msg.codec, w: msg.w, h: msg.h };
  disp.fails = 0;
  const c = $('displaycanvas');
  // Setting a canvas's size clears it, so the last picture stays when
  // the size has not changed.
  if (c.width !== msg.w) c.width = msg.w;
  if (c.height !== msg.h) c.height = msg.h;
  displayFit();
  displayDecoder();
}

function displayFrame(L, msg) {
  const dec = disp.dec;
  if (L !== disp.L || !dec || dec.state !== 'configured' || typeof msg.b64 !== 'string') return;
  const key = msg.key === true;
  const seq = Number.isInteger(msg.seq) ? msg.seq : null;
  // A delta after a frame that never came draws on the wrong picture.
  const gap = seq !== null && disp.seq !== null && seq !== disp.seq + 1;
  disp.seq = seq;
  if (!key && (disp.key || gap)) {
    disp.key = true;
    return askKey();
  }
  if (!key && dec.decodeQueueSize > DISPLAY_BEHIND) {
    disp.key = true;
    return askKey();
  }
  if (key && dec.decodeQueueSize > DISPLAY_BEHIND) {
    // A fresh decoder drops what the old one still had queued, so the
    // keyframe shows now rather than after the frames it replaces.
    displayDecoder();
    disp.seq = seq;
    if (!disp.dec) return;
  }
  let data;
  try {
    data = b64url(msg.b64);
  } catch {
    return;
  }
  try {
    disp.dec.decode(new EncodedVideoChunk({ type: key ? 'key' : 'delta', timestamp: Number.isFinite(msg.ts) ? msg.ts : 0, data }));
    if (key) disp.key = false;
  } catch (e) {
    displayBroke(disp.dec, e);
  }
}

function displayDraw(dec, frame) {
  try {
    if (dec !== disp.dec || state.view !== 'display') return;
    const c = $('displaycanvas');
    if (!disp.ctx && typeof c.getContext === 'function') disp.ctx = c.getContext('2d', { alpha: false });
    if (!disp.ctx) return;
    disp.ctx.drawImage(frame, 0, 0, c.width, c.height);
    disp.fails = 0;
    if (c.hidden) c.hidden = false;
    if (!$('displaynote').hidden) displayNote('');
  } finally {
    frame.close();
  }
}

// The canvas fitted whole into the box at scale 1, then the pinch's
// scale and offset on top, kept so the picture never leaves an edge of
// the box empty while it is larger than the box.
function displayFit() {
  const box = $('displaybox');
  const W = box.clientWidth;
  const H = box.clientHeight;
  if (!disp.on || !W || !H) return;
  const r = Math.min(W / disp.on.w, H / disp.on.h);
  disp.bw = disp.on.w * r;
  disp.bh = disp.on.h * r;
  const c = $('displaycanvas');
  c.style.width = disp.bw + 'px';
  c.style.height = disp.bh + 'px';
  displayPan(disp.pan.s, disp.pan.x, disp.pan.y);
}

function displayPan(s, x, y) {
  const box = $('displaybox');
  const W = box.clientWidth;
  const H = box.clientHeight;
  s = Math.max(1, Math.min(DISPLAY_ZOOM, s));
  const w = disp.bw * s;
  const h = disp.bh * s;
  x = w <= W ? (W - w) / 2 : Math.min(0, Math.max(W - w, x));
  y = h <= H ? (H - h) / 2 : Math.min(0, Math.max(H - h, y));
  disp.pan = { s, x, y };
  $('displaycanvas').style.transform = `translate(${x}px, ${y}px) scale(${s})`;
}

// Zooms by `by` about a point of the box, which stays under the finger.
function displayZoomAt(by, px, py) {
  const { s, x, y } = disp.pan;
  const to = Math.max(1, Math.min(DISPLAY_ZOOM, s * by));
  displayPan(to, px - ((px - x) / s) * to, py - ((py - y) / s) * to);
}

// Pinch and pan with any number of fingers, or a mouse: the gesture is
// taken again whenever a finger comes or goes, so lifting one of two
// carries on as a pan instead of jumping.
const held = new Map(); // pointer id -> { x, y } in the box
const grip = { s: 1, x: 0, y: 0, mx: 0, my: 0, gap: 0 };
const tap = { x: 0, y: 0, at: 0, moved: false, many: false, last: 0, lx: 0, ly: 0 };

function heldShape() {
  const pts = [...held.values()];
  const mx = pts.reduce((t, p) => t + p.x, 0) / pts.length;
  const my = pts.reduce((t, p) => t + p.y, 0) / pts.length;
  const gap = pts.length > 1 ? Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) : 0;
  return { mx, my, gap };
}

function regrip() {
  if (!held.size) return;
  Object.assign(grip, disp.pan, heldShape());
}

function inBox(ev) {
  const r = $('displaybox').getBoundingClientRect();
  return { x: ev.clientX - r.left, y: ev.clientY - r.top };
}

const displaybox = $('displaybox');
displaybox.addEventListener('pointerdown', (ev) => {
  if (ev.pointerType === 'mouse' && ev.button !== 0) return;
  const p = inBox(ev);
  if (!held.size) Object.assign(tap, { x: p.x, y: p.y, at: Date.now(), moved: false, many: false });
  else tap.many = true;
  held.set(ev.pointerId, p);
  try {
    displaybox.setPointerCapture(ev.pointerId);
  } catch {}
  regrip();
});
displaybox.addEventListener('pointermove', (ev) => {
  if (!held.has(ev.pointerId)) return;
  const p = inBox(ev);
  held.set(ev.pointerId, p);
  if (Math.hypot(p.x - tap.x, p.y - tap.y) > 10) tap.moved = true;
  const now = heldShape();
  const s = Math.max(1, Math.min(DISPLAY_ZOOM, grip.gap && now.gap ? grip.s * (now.gap / grip.gap) : grip.s));
  displayPan(s, now.mx - ((grip.mx - grip.x) / grip.s) * s, now.my - ((grip.my - grip.y) / grip.s) * s);
});
function letGo(ev) {
  if (!held.delete(ev.pointerId)) return;
  regrip();
  if (held.size || tap.moved || tap.many || Date.now() - tap.at > 300) return;
  // A double tap zooms in on where it fell, or back out to the whole screen.
  if (Date.now() - tap.last < 300 && Math.hypot(tap.x - tap.lx, tap.y - tap.ly) < 30) {
    tap.last = 0;
    if (disp.pan.s > 1) displayPan(1, 0, 0);
    else displayZoomAt(2.5, tap.x, tap.y);
    return;
  }
  Object.assign(tap, { last: Date.now(), lx: tap.x, ly: tap.y });
}
displaybox.addEventListener('pointerup', letGo);
displaybox.addEventListener('pointercancel', letGo);
// A trackpad pinch on a computer arrives as a wheel with Ctrl held, and a
// plain wheel or two finger swipe pans.
displaybox.addEventListener('wheel', (ev) => {
  ev.preventDefault();
  if (ev.ctrlKey) {
    const p = inBox(ev);
    displayZoomAt(Math.exp(-ev.deltaY / 100), p.x, p.y);
  } else {
    displayPan(disp.pan.s, disp.pan.x - ev.deltaX, disp.pan.y - ev.deltaY);
  }
}, { passive: false });

// A turned phone gets a picture fitted to its new shape, asked for once
// the turning has settled.
window.addEventListener('resize', () => {
  if (!disp.L) return;
  displayFit();
  clearTimeout(displayWatch.timer);
  displayWatch.timer = setTimeout(() => displayWatch(false), 300);
});

// A phone in a pocket should not keep the PC capturing.
document.addEventListener('visibilitychange', () => {
  if (!disp.L) return;
  if (document.visibilityState === 'hidden') {
    send({ t: 'display_unwatch' }, disp.L);
    displayClose();
    disp.size = '';
  } else displayWatch(true);
});

$('opendisplay').onclick = openDisplay;

$('back').onclick = () => history.back();
window.addEventListener('popstate', () => {
  if (state.view === 'diff') return closeDiff();
  if (state.watching) return unwatch();
  if (state.view === 'display') {
    show('list');
    renderTitle();
    return;
  }
  if (state.view === 'task') return closeTask();
  if (state.view === 'sched') return closeSched();
  if (state.view === 'projects' || state.view === 'quests') {
    show('list');
    renderTitle();
  }
});

$('openproject').onclick = openProjects;
$('openquests').onclick = openQuests;
$('search').addEventListener('input', renderFolders);
$('newproject').onclick = () => {
  $('create').hidden = !$('create').hidden;
  if (!$('create').hidden) $('pname').focus();
};
$('pname').addEventListener('input', () => {
  $('createhint').className = 'dim';
  $('createhint').textContent = '';
});
$('create').onsubmit = (ev) => {
  ev.preventDefault();
  const root = $('root').value;
  const name = $('pname').value.trim();
  const problem = root ? nameProblem(name, root) : 'The PC listed no place to make it in.';
  if (problem) {
    $('createhint').className = 'dim bad';
    $('createhint').textContent = problem;
    return;
  }
  const L = here();
  if (!L || L.starting || L.link !== 'online') return;
  $('pname').value = '';
  $('create').hidden = true;
  startIn(root + sepOf(root) + name, { t: 'create', root, name }, L);
  L.starting.root = root;
  renderFolders();
};

$('upgrade').onclick = () => upgrade(tabLink());
$('forget').onclick = () => {
  const L = tabLink();
  if (L && L.pc.v === 3) {
    forgetPhone(L);
    return;
  }
  if (!L || !confirm(`Forget ${L.pc.n}? You will need its pairing link again.`)) return;
  savePcs(loadPcs().filter((p) => p.id !== L.pc.id));
  try {
    localStorage.setItem('horadric.tab', 'all');
  } catch {}
  refresh();
};

// On iOS a home screen app keeps storage of its own, and the camera opens
// links only in the browser, so a pairing has to be carried over by hand.
$('copylink').onclick = async () => {
  const L = tabLink();
  if (!L) return;
  try {
    await navigator.clipboard.writeText(linkFor(L.pc));
    $('copylink').textContent = 'Copied. Paste it in the home screen app.';
  } catch {
    prompt('Copy this pairing link:', linkFor(L.pc));
  }
};
$('signin').onclick = Ask.begin;
$('signinmore').onclick = Ask.begin;
$('askyes').onclick = Ask.yes;
$('askno').onclick = Ask.no;
$('asklook').onclick = Ask.look;
$('askagain').onclick = Ask.begin;
$('askcancel').onclick = Ask.cancel;
$('pasteform').onsubmit = (ev) => {
  ev.preventDefault();
  if (!pairWith($('pastelink').value.trim())) {
    $('pastehint').textContent = 'That is not a pairing link.';
    return;
  }
  $('pastelink').value = '';
  $('pastehint').textContent = '';
  pairFromLink();
};

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  wake();
  folioCatchUp();
});
window.addEventListener('online', wake);
$('notify').onclick = enablePush;
$('resume').onclick = () => state.watching && resume(state.watching);
window.addEventListener('resize', () => state.watching && renderScreen());

// iOS lays the keyboard over the page instead of shrinking it, and pans
// the page to bring the input into view, so the keys and the screen's last
// lines end up under the keyboard. The page is sized to the part of the
// screen that is still visible instead, and moved to wherever iOS panned.
// A screen that showed its bottom line before keeps showing it after.
let stuck = true;
$('screenwrap').addEventListener('scroll', () => {
  const w = $('screenwrap');
  stuck = w.scrollHeight - w.scrollTop - w.clientHeight < 40;
}, { passive: true });

function fitViewport() {
  const vv = window.visualViewport;
  if (!vv) return;
  const root = document.documentElement.style;
  // A page the user zoomed in on is left to the browser to pan.
  const zoomed = vv.scale > 1.01;
  // The page is pinned only while a keyboard is up, and a keyboard needs
  // a field with the focus. iOS can keep reporting the keyboard's height
  // after it is gone (it closed while the app was in the background, or
  // no resize came), and a height kept from then left the composer
  // floating a keyboard's height above the bottom. Unpinned, the CSS
  // height rules, which cannot go stale.
  const a = document.activeElement;
  const typing = !!a && (a.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName));
  const up = !zoomed && typing && document.documentElement.clientHeight - vv.height > 120;
  root.setProperty('--vvh', up ? vv.height + 'px' : '');
  root.setProperty('--vvtop', up ? vv.offsetTop + 'px' : '');
  document.body.classList.toggle('kb', up);
  if (stuck) {
    const w = $('screenwrap');
    w.scrollTop = w.scrollHeight;
  }
}

if (window.visualViewport) {
  visualViewport.addEventListener('resize', fitViewport);
  visualViewport.addEventListener('scroll', fitViewport);
  // The focus is read a moment later, so a tap from one field to the
  // next does not unpin the page in between.
  document.addEventListener('focusout', () => setTimeout(fitViewport, 100));
  document.addEventListener('visibilitychange', fitViewport);
  window.addEventListener('pageshow', fitViewport);
  fitViewport();
}

// Start

// The links and the page follow the paired PCs. A PC already connected
// keeps its connection, so a notification's link on a page that is up
// costs nothing.
function refresh() {
  syncLinks();
  // A brothers list may add PCs while the phone signs in; the ask keeps
  // the screen until it is over.
  if (Ask.busy()) return;
  if (!state.links.length) {
    closeSheet();
    clearWatch();
    show('unpaired');
    return;
  }
  // The first time, nothing shows yet.
  if (state.view === 'unpaired' || state.view === 'asking' || !refresh.shown) show('list');
  refresh.shown = true;
  pickTab(storedTab());
}

// A pairing link opened on a page that is already up only changes the
// fragment, so take it then too.
function pairFromLink() {
  takeFragment();
  refresh();
  openFromPush();
}

// Shows the session a notification was about, on its PC when this phone
// knows that PC. The watch goes out once connected, as after any hello,
// and a held answer at once when that PC has listed its sessions already.
function openFromPush() {
  const open = state.open;
  state.open = null;
  if (!open || !state.links.length) return;
  if (open.task) {
    // The task view waits for the bot's list by itself.
    const bot = (open.pc && linkOf(open.pc)) || state.links.find((x) => x.tasks.some((t) => t.intent === open.task)) || state.links.find((x) => x.bot) || here() || state.links[0];
    // Whatever view is up has its place in history already, and the task
    // takes that place.
    const deep = DEPTH[state.view] > 0;
    if (state.watching) {
      send({ t: 'unwatch' }, state.wlink);
      clearWatch();
    }
    openTask(open.task, bot, deep);
    return;
  }
  const L = (open.pc && linkOf(open.pc)) || state.links.find((x) => x.sessions.some((s) => s.id === open.id)) || here() || state.links[0];
  watch(open.id, null, L);
  if (L.listed) sendHeldAnswer(L);
}
window.addEventListener('hashchange', pairFromLink);
pairFromLink();
Ask.start();

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
  // A notification clicked while the page is open.
  navigator.serviceWorker.addEventListener('message', (ev) => {
    const d = ev.data || {};
    if (d.t !== 'open') return;
    const pc = typeof d.pc === 'string' ? d.pc : '';
    if (typeof d.task === 'string' && d.task) state.open = { task: d.task, pc };
    else if (typeof d.id === 'string') {
      state.open = { id: d.id, pc };
      if (d.answer) holdAnswer(state.open, d.answer);
    } else return;
    openFromPush();
  });
}
