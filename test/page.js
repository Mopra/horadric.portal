// The phone page run without a browser, for tests: public/index.html
// parsed into a small stand-in for the DOM, public/app.js run against it,
// and a stand-in PC on the other end of its socket that seals and opens
// frames with the pairing's key as a real one does.
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const PUBLIC = path.join(__dirname, '..', 'public');
const VOID = new Set(['meta', 'link', 'input', 'br', 'img', 'path', 'circle']);

class Node {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.attrs = {};
    this.dataset = {};
    this.listeners = {};
    this.hidden = false;
    this.disabled = false;
    this.value = '';
    this.text = '';
    this.className = '';
    const props = {};
    this.style = { setProperty: (k, v) => (props[k] = v), removeProperty: (k) => delete props[k], props };
    const list = () => this.className.split(/\s+/).filter(Boolean);
    this.classList = {
      contains: (c) => list().includes(c),
      add: (...cs) => (this.className = [...new Set([...list(), ...cs])].join(' ')),
      remove: (...cs) => (this.className = list().filter((c) => !cs.includes(c)).join(' ')),
      toggle: (c, on = !list().includes(c)) => (on ? this.classList.add(c) : this.classList.remove(c), on),
    };
  }
  get id() {
    return this.attrs.id || '';
  }
  set id(v) {
    this.attrs.id = v;
  }
  get type() {
    return this.attrs.type || '';
  }
  set type(v) {
    this.attrs.type = v;
  }
  get childNodes() {
    return this.children;
  }
  get firstChild() {
    return this.children[0] || null;
  }
  get lastChild() {
    return this.children[this.children.length - 1] || null;
  }
  get isConnected() {
    return true;
  }
  get textContent() {
    return this.text + this.children.map((c) => c.textContent).join('');
  }
  set textContent(v) {
    for (const c of this.children) c.parentNode = null;
    this.children = [];
    this.text = String(v);
  }
  setAttribute(k, v) {
    this.attrs[k] = String(v);
    if (k === 'class') this.className = String(v);
    if (k.startsWith('data-')) this.dataset[k.slice(5)] = String(v);
  }
  getAttribute(k) {
    return k in this.attrs ? this.attrs[k] : null;
  }
  append(...nodes) {
    for (const n of nodes) {
      const node = n instanceof Node ? n : Object.assign(new Node('#text'), { text: String(n) });
      node.remove();
      node.parentNode = this;
      this.children.push(node);
    }
  }
  appendChild(n) {
    this.append(n);
    return n;
  }
  insertBefore(n, ref) {
    n.remove();
    n.parentNode = this;
    const at = this.children.indexOf(ref);
    if (at < 0) this.children.push(n);
    else this.children.splice(at, 0, n);
    return n;
  }
  replaceChildren(...nodes) {
    for (const c of this.children) c.parentNode = null;
    this.children = [];
    this.text = '';
    this.append(...nodes);
  }
  remove() {
    const p = this.parentNode;
    if (p) p.children = p.children.filter((c) => c !== this);
    this.parentNode = null;
  }
  addEventListener(t, f) {
    (this.listeners[t] ||= []).push(f);
  }
  removeEventListener() {}
  dispatchEvent(ev) {
    ev.target ||= this;
    for (const f of this.listeners[ev.type] || []) f(ev);
    const on = this['on' + ev.type];
    if (typeof on === 'function') on(ev);
    return true;
  }
  // A tap, or for a form its submit: the handlers run as the browser
  // would run them, a disabled button swallowing it.
  click() {
    if (this.disabled) return;
    this.dispatchEvent({ type: 'click', preventDefault() {}, stopPropagation() {} });
    if (this.type === 'submit') {
      let f = this.parentNode;
      while (f && f.tagName !== 'FORM') f = f.parentNode;
      if (f) f.requestSubmit();
    }
  }
  requestSubmit() {
    this.dispatchEvent({ type: 'submit', preventDefault() {}, stopPropagation() {} });
  }
  reset() {
    for (const n of this.querySelectorAll('input, textarea')) n.value = '';
  }
  focus() {}
  select() {}
  closest() {
    return null;
  }
  getBoundingClientRect() {
    return { top: 0, left: 0, width: 0, height: 0 };
  }
  matches(sel) {
    return sel.split(',').some((one) => {
      const m = /^([a-z0-9]*)((?:\.[\w-]+)*)((?:\[[^\]]+\])*)$/i.exec(one.trim());
      if (!m) return false;
      if (m[1] && this.tagName !== m[1].toUpperCase()) return false;
      for (const c of m[2].split('.').filter(Boolean)) if (!this.classList.contains(c)) return false;
      for (const a of m[3].match(/\[[^\]]+\]/g) || []) {
        const [k, v] = a.slice(1, -1).split('=');
        if (!(k in this.attrs)) return false;
        if (v !== undefined && this.attrs[k] !== v.replace(/^["']|["']$/g, '')) return false;
      }
      return true;
    });
  }
  querySelectorAll(sel) {
    const out = [];
    const walk = (n) => {
      for (const c of n.children) {
        if (c.tagName !== '#TEXT' && c.matches(sel)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel) {
    return this.querySelectorAll(sel)[0] || null;
  }
}
for (const p of ['scrollTop', 'scrollHeight', 'clientHeight', 'clientWidth', 'offsetHeight', 'offsetTop', 'offsetWidth']) {
  Object.defineProperty(Node.prototype, p, { get: () => 0, set() {} });
}

// Enough of a parser for index.html: tags, attributes and text, with
// scripts and styles left out.
function parse(html) {
  const root = new Node('html');
  let at = root;
  const re = /<!--[\s\S]*?-->|<(script|style)\b[\s\S]*?<\/\1>|<!doctype[^>]*>|<\/([a-z0-9]+)>|<([a-z0-9]+)((?:\s+[^\s=>\/]+(?:="[^"]*")?)*)\s*\/?>|([^<]+)/gi;
  for (const m of html.matchAll(re)) {
    if (m[2]) {
      if (at.parentNode) at = at.parentNode;
    } else if (m[3]) {
      const n = new Node(m[3]);
      for (const a of (m[4] || '').matchAll(/([^\s=]+)(?:="([^"]*)")?/g)) {
        if (a[1] === 'hidden') n.hidden = true;
        else n.setAttribute(a[1], a[2] || '');
      }
      at.append(n);
      if (!VOID.has(m[3].toLowerCase())) at = n;
    } else if (m[5] && m[5].trim()) {
      at.append(m[5].replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d))));
    }
  }
  return root;
}

// Whether the human would see it: neither it nor anything around it hidden.
function visible(n) {
  for (let x = n; x; x = x.parentNode) if (x.hidden) return false;
  return !!n;
}

const KEY = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8';
const PC_ID = 'ab'.repeat(16);

// Opens the page already paired with one PC. `folio` loads folio.js too,
// for the markdown a reply is drawn with, and `hash` is the fragment the
// page is opened at, as a notification's link has one. `globals` adds to
// what the browser has, such as WebCodecs.
function openPage({ folio = false, hash = '', globals = {} } = {}) {
  const root = parse(fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8'));
  const byId = (id) => root.querySelector(`[id=${id}]`);
  const sockets = [];
  const store = new Map([['horadric.pcs', JSON.stringify([{ id: PC_ID, r: 'wss://relay.test', n: 'vps', k: KEY }])]]);
  const key = Buffer.from(KEY, 'base64url');
  const worker = {};

  class Socket {
    constructor(url) {
      this.url = url;
      this.readyState = 1;
      this.got = [];
      sockets.push(this);
      setImmediate(() => this.onopen && this.onopen());
    }
    send(data) {
      if (typeof data === 'string') return;
      const buf = Buffer.from(data);
      const d = crypto.createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12));
      d.setAuthTag(buf.subarray(buf.length - 16));
      this.got.push(JSON.parse(Buffer.concat([d.update(buf.subarray(12, buf.length - 16)), d.final()]).toString('utf8')));
    }
    close() {
      this.readyState = 3;
    }
  }

  const document = {
    getElementById: byId,
    createElement: (tag) => new Node(tag),
    createTextNode: (text) => Object.assign(new Node('#text'), { text: String(text) }),
    querySelectorAll: (sel) => root.querySelectorAll(sel),
    addEventListener() {},
    body: byId('bar').parentNode,
    documentElement: root,
    hidden: false,
    visibilityState: 'visible',
    title: '',
  };
  const window = {
    addEventListener() {},
    document,
    location: { hash, origin: 'https://portal.test', pathname: '/' },
    history: { pushed: [], replaceState() {}, pushState(s) { this.pushed.push(s); }, back() { window.onpop && window.onpop(); } },
    localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) },
    // The page registers its worker, and hears from it as from a real one.
    navigator: { userAgent: 'Test', serviceWorker: { register: async () => {}, addEventListener: (t, f) => (worker[t] = f) } },
    matchMedia: () => ({ matches: true }),
    getComputedStyle: () => ({ fontSize: '13px', fontFamily: 'monospace' }),
    getSelection: () => '',
    confirm: () => true,
    WebSocket: Socket,
    crypto: crypto.webcrypto,
    atob,
    btoa,
    TextEncoder,
    TextDecoder,
    URLSearchParams,
    URL,
    Event: class { constructor(type) { this.type = type; } },
    console,
    // The page's own clocks (pings, ages) would keep a test alive.
    setInterval: () => 0,
    setTimeout: (f, ms) => setTimeout(f, ms).unref(),
    clearTimeout,
    PhoneKey: { current: async () => null, pairOf: async () => null, retire() {} },
    Ask: { begin() {}, yes() {}, no() {}, look() {}, cancel() {}, start() {}, busy: () => false },
  };
  // Back is the page's popstate handler, as the browser would call it.
  window.addEventListener = (t, f) => {
    if (t === 'popstate') window.onpop = f;
  };
  Object.assign(window, globals);
  window.window = window;
  const ctx = vm.createContext(window);
  if (folio) vm.runInContext(fs.readFileSync(path.join(PUBLIC, 'folio.js'), 'utf8'), ctx, { filename: 'folio.js' });
  vm.runInContext(fs.readFileSync(path.join(PUBLIC, 'hireling-cube.js'), 'utf8'), ctx, { filename: 'hireling-cube.js' });
  vm.runInContext(fs.readFileSync(path.join(PUBLIC, 'hireling.js'), 'utf8'), ctx, { filename: 'hireling.js' });
  vm.runInContext(fs.readFileSync(path.join(PUBLIC, 'app.js'), 'utf8'), ctx, { filename: 'app.js' });

  const until = async (f, what = 'it') => {
    for (let i = 0; i < 400; i++) {
      const v = f();
      if (v) return v;
      await new Promise((ok) => setTimeout(ok, 5));
    }
    throw new Error(`${what} never came`);
  };
  const socket = () => sockets[sockets.length - 1];

  const pc = {
    // What the page sent on the socket now open, oldest first.
    got: () => socket().got,
    sent: (t) => socket().got.filter((m) => m.t === t),
    next: (t, n = 1) => until(() => pc.sent(t)[n - 1], `a ${t} from the page`),
    // A sealed message from the PC, handled before this resolves.
    async say(obj) {
      const nonce = crypto.randomBytes(12);
      const c = crypto.createCipheriv('aes-256-gcm', key, nonce);
      const buf = Buffer.concat([nonce, c.update(JSON.stringify(obj), 'utf8'), c.final(), c.getAuthTag()]);
      await socket().onmessage({ data: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length) });
    },
    // The relay says the PC is there, the page says hello and the PC
    // answers it with `hello` on top of the usual.
    async greet(hello = {}) {
      await until(() => socket() && socket().onmessage, 'the socket');
      const s = socket();
      const before = pc.sent('hello').length;
      await s.onmessage({ data: '{"relay":"online"}' });
      await pc.next('hello', before + 1);
      await pc.say({ t: 'hello', v: 2, pc: 'vps', s: 'c' + sockets.length, ...hello });
    },
    // Long enough for anything the page was about to send to have left.
    quiet: () => new Promise((ok) => setTimeout(ok, 40)),
    // The connection drops and the page dials again at once.
    async drop() {
      const s = socket();
      s.readyState = 3;
      vm.runInContext('connect(state.links[0])', ctx);
      await until(() => socket() !== s && socket().onmessage, 'a new socket');
    },
  };
  return { $: byId, root, pc, until, visible, run: (code) => vm.runInContext(code, ctx), store, fromWorker: (data) => worker.message({ data }) };
}

module.exports = { openPage, visible, PC_ID };
