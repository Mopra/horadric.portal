// The Town Portal relay: joins a phone to its PC, and a signed in PC to
// its brothers. They all connect out to it over WebSocket, and it passes
// their encrypted frames along without reading them. On disk it keeps only
// when it first saw each signed in PC id. The protocol is docs/PORTAL.md in
// the Horadric repo.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const R = require('./relay');
const { createVerifiers, AuthError } = require('./auth');

const PUBLIC = path.join(__dirname, 'public');

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

// Close codes for a PC whose token was not accepted. 4401: sign in again.
// 4503: the token could not be checked now, so try again later as is.
const CLOSE_BAD_TOKEN = 4401;
const CLOSE_AUTH_DOWN = 4503;
// The user has as many machines connected as the relay serves one.
const CLOSE_TOO_MANY = 4429;

// A phone signing in on /ask: so long to hand over a code that WorkOS
// takes, and so long in all, whatever it is doing (PORTAL.md, "Pairing v4").
const ASK_SIGN_IN = 30 * 1000;
const ASK_LIFE = 5 * 60 * 1000;
// Sign ins one address may hold open at once, so a host cannot make the
// relay spend WorkOS calls on code after made up code.
const MAX_ASKS_PER_IP = 16;
const WORKOS_AUTHORIZE = 'https://api.workos.com/user_management/authorize';
const WORKOS_AUTHENTICATE = 'https://api.workos.com/user_management/authenticate';

// WorkOS's answer to a code, or an AuthError: retry when it could not be
// asked, else what it said was wrong.
async function postWorkos(url, body) {
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    });
  } catch {
    throw new AuthError('cannot reach WorkOS', true);
  }
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    const why = json && (json.error_description || json.message || json.error);
    throw new AuthError(typeof why === 'string' && why ? why : `WorkOS said ${res.status}`, res.status >= 500);
  }
  return json;
}

// A PKCE challenge or a state as the page makes them: b64url, no padding.
const isB64url = (s, min, max) => typeof s === 'string' && s.length >= min && s.length <= max && /^[A-Za-z0-9_-]+$/.test(s);

const sendText = (ws, obj) => ws && ws.readyState === 1 && ws.send(JSON.stringify(obj));

function reject(socket, code) {
  socket.write(`HTTP/1.1 ${code} ${http.STATUS_CODES[code]}\r\nConnection: close\r\n\r\n`);
  socket.destroy();
}

// How long a change to the first-seen map waits before it is written, so a
// burst of connects costs one write.
const SAVE_AFTER = 5000;

const log = (...a) => console.log(...a);

// How often signed in sockets are checked for a token run out. One sweep
// over them all rather than a timer each: a check is a comparison, and a
// refresh then only moves a number.
const EXPIRY_EVERY = 10000;

// The first-seen map from file, or empty when there is none or it cannot
// be read: a relay that forgot is weaker, never down.
function loadSeen(file) {
  const empty = () => ({ seen: new Map(), last: new Map(), legacyBefore: null });
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    log(err.code === 'ENOENT' ? `no state at ${file}, starting empty` : `cannot read ${file} (${err.code || err.message}), starting empty`);
    return empty();
  }
  try {
    const state = R.seenFromJson(text);
    log(`state from ${file}: ${state.seen.size} users`);
    return state;
  } catch (err) {
    log(`cannot parse ${file} (${err.message}), starting empty`);
    return empty();
  }
}

// Writes text to file so a crash at any point leaves the old file or the
// new one whole: a temp file of our own, flushed to disk, renamed over,
// and the rename itself flushed with the directory.
function writeDurably(file, text) {
  const tmp = `${file}.tmp`;
  // One left by a crash may have been made with a looser mode, which
  // writing over it would keep.
  fs.rmSync(tmp, { force: true });
  const fd = fs.openSync(tmp, 'wx', 0o600);
  try {
    fs.writeSync(fd, text);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
  let dir;
  try {
    dir = fs.openSync(path.dirname(file), 'r');
    fs.fsyncSync(dir);
  } catch {
    // Windows cannot open a directory to flush it; the rename stands.
  } finally {
    if (dir !== undefined) fs.closeSync(dir);
  }
}

// options.verify(token) resolves to the token's claims; tests pass their own.
// options.stateFile is where the first-seen map is kept; without it, memory only.
// options.workosFetch(url, body) posts to WorkOS and resolves to its JSON,
// as auth.js takes fetchJwks, so tests never reach the network.
function createRelay(options = {}) {
  const trustProxy = options.trustProxy ?? process.env.TRUST_PROXY === '1';
  const now = options.now || Date.now;
  const verify =
    options.verify ||
    createVerifiers((process.env.WORKOS_CLIENT_ID || '').split(',').filter(Boolean), {
      issuers: process.env.WORKOS_ISSUER ? process.env.WORKOS_ISSUER.split(',') : undefined,
    });

  const env = process.env;
  const pageClient = options.pageClient ?? (env.WORKOS_PAGE_CLIENT_ID || (env.WORKOS_CLIENT_ID || '').split(',').filter(Boolean)[0] || '');
  const origin = (options.origin ?? (env.PUBLIC_ORIGIN || 'https://portal.horadric.dev')).replace(/\/+$/, '');
  const apiKey = options.apiKey ?? env.WORKOS_API_KEY ?? '';
  const workosFetch = options.workosFetch || postWorkos;
  const askSignIn = options.askSignIn ?? ASK_SIGN_IN;
  const askLife = options.askLife ?? ASK_LIFE;
  // test/fakerelay.js points this at a sign in of its own.
  const authorizeUrl = options.authorizeUrl || WORKOS_AUTHORIZE;

  // id -> { id, pc, phones: Map<ch, ws>, links: Map<ch, { peer, ch }>,
  // asks: Map<ch, ask>, takesAsks, last, user, name, org, teams }
  const rooms = new Map();
  // WorkOS organization -> Set of ids of its connected PCs that know
  // teams (dialled with team=1). Only those are ever told of teammates or
  // told to them: an older Horadric would take a teammate's machine for
  // its human's own and give it every right.
  const orgs = new Map();
  // WorkOS user (sub) -> Set of ids of that user's connected PCs.
  const users = new Map();
  // WorkOS user (sub) -> Map of id -> when the relay first saw it, at most
  // R.MAX_SEEN_PER_USER. Kept in stateFile, so a restart does not make every
  // id new and hand the slots to whoever reconnects first.
  const stateFile = options.stateFile || null;
  const saveAfter = options.saveAfter ?? SAVE_AFTER;
  const loaded = stateFile ? loadSeen(stateFile) : { seen: new Map(), last: new Map(), legacyBefore: null };
  const { seen, last } = loaded;
  // When this relay began asking machines to refresh their token in band:
  // only ids it saw before then may go without (R.exempt). Kept in the
  // state file, so a restart never moves it.
  const legacyBefore = loaded.legacyBefore ?? options.legacyBefore ?? now();
  // WorkOS user -> when the relay last saw it (to LAST_SEEN_STEP), so a
  // user gone for good is forgotten in time.
  const maxUsers = options.maxUsers ?? R.MAX_USERS;
  const expiryEvery = options.expiryEvery ?? EXPIRY_EVERY;
  R.pruneSeen(seen, last, now(), new Set(), maxUsers);
  let saveTimer = null;
  // A cutoff new to the file is written down at once.
  let dirty = loaded.legacyBefore === null;

  function scheduleSave() {
    if (!stateFile || saveTimer) return;
    saveTimer = setTimeout(save, saveAfter);
    saveTimer.unref();
  }
  if (dirty) scheduleSave();

  // Written to a temp file and renamed over, so a crash mid write leaves the
  // old file whole. Synchronous: the file is small, and two writes in flight
  // could rename an older one over a newer.
  function save() {
    clearTimeout(saveTimer);
    saveTimer = null;
    if (!stateFile || !dirty) return;
    dirty = false;
    R.pruneSeen(seen, last, now(), users, maxUsers);
    try {
      writeDurably(stateFile, R.seenToJson(seen, last, legacyBefore));
    } catch (err) {
      log(`cannot write ${stateFile}: ${err.message}`);
    }
  }

  // The user is about now. Written down when it moved a step, and a new
  // user may push the one seen longest ago out past maxUsers.
  function sawUser(user) {
    const t = now();
    const known = seen.has(user);
    if (!known) seen.set(user, new Map());
    if (known && t - (last.get(user) || 0) < R.LAST_SEEN_STEP) return;
    last.set(user, t);
    if (!known) R.pruneSeen(seen, last, t, { has: (sub) => sub === user || users.has(sub) }, maxUsers);
    dirty = true;
    scheduleSave();
  }
  // Address -> PC sockets open from it, counted from the upgrade on.
  const ips = new Map();

  function holdIp(ip) {
    const n = ips.get(ip) || 0;
    if (n >= R.MAX_PCS_PER_IP) return false;
    ips.set(ip, n + 1);
    return true;
  }

  function releaseIp(ip) {
    const n = (ips.get(ip) || 1) - 1;
    if (n > 0) ips.set(ip, n);
    else ips.delete(ip);
  }

  // Whether one more PC, id, may join user's. At the cap the machines the
  // relay has known longest win, so a stolen login opening sockets with
  // fresh secrets cannot shut out the user's real ones: those only lose
  // their place to an id seen before them. Called once the token is
  // accepted, which is when an id is first seen.
  function makeRoomFor(user, id) {
    sawUser(user);
    const connected = users.get(user) || new Set();
    if (!seen.get(user).has(id)) {
      R.firstSeen(seen.get(user), id, now(), connected);
      dirty = true;
      scheduleSave();
    }
    const { ok, evict } = R.admit(seen.get(user), connected, id);
    if (evict) {
      const r = rooms.get(evict);
      const ws = r.pc;
      detach(r);
      ws.close(CLOSE_TOO_MANY, 'too many machines');
    }
    return ok;
  }

  function serveStatic(req, res) {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/signin') return signIn(url, res);
    if (url.pathname === '/health') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      return res.end(`ok ${rooms.size}\n`);
    }
    let rel;
    try {
      rel = decodeURIComponent(url.pathname);
    } catch {
      res.writeHead(400);
      return res.end();
    }
    if (rel.endsWith('/')) rel += 'index.html';
    const file = path.normalize(path.join(PUBLIC, rel));
    if (!file.startsWith(PUBLIC + path.sep)) {
      res.writeHead(403);
      return res.end();
    }
    fs.readFile(file, (err, data) => {
      if (err) {
        res.writeHead(404, { 'content-type': 'text/plain' });
        return res.end('not found\n');
      }
      res.writeHead(200, {
        'content-type': TYPES[path.extname(file)] || 'application/octet-stream',
        // The page must pick up a new version at once, and it is small.
        'cache-control': 'no-cache',
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer',
      });
      res.end(data);
    });
  }

  // The page's way to WorkOS: the relay holds the client id and the
  // origin WorkOS sends the browser back to, the page its own PKCE
  // challenge and state, so nothing secret passes here.
  function signIn(url, res) {
    const challenge = url.searchParams.get('challenge');
    const state = url.searchParams.get('state');
    if (!isB64url(challenge, 43, 128) || !isB64url(state, 16, 128)) {
      res.writeHead(400, { 'content-type': 'text/plain' });
      return res.end('bad challenge or state\n');
    }
    if (!pageClient) {
      res.writeHead(503, { 'content-type': 'text/plain' });
      return res.end('sign in is not set up on this relay\n');
    }
    const q = new URLSearchParams({
      client_id: pageClient,
      redirect_uri: `${origin}/`,
      response_type: 'code',
      provider: 'authkit',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state,
    });
    res.writeHead(302, { location: `${authorizeUrl}?${q}`, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' });
    res.end();
  }

  function room(id) {
    let r = rooms.get(id);
    if (!r) {
      r = { id, pc: null, phones: new Map(), links: new Map(), asks: new Map(), takesAsks: false, last: 0, user: null, name: 'PC', org: null, teams: false };
      rooms.set(id, r);
    }
    return r;
  }

  function dropIfEmpty(id) {
    const r = rooms.get(id);
    if (r && !r.pc && r.phones.size === 0 && r.asks.size === 0) rooms.delete(id);
  }

  // Phone and brother channels share one number space per PC, so a frame's
  // channel always says which of the two it is.
  const taken = (r) => ({ has: (ch) => r.phones.has(ch) || r.links.has(ch) || r.asks.has(ch) });

  const roomsOf = (ids) => [...(ids || [])].map((id) => rooms.get(id)).filter(Boolean);

  // Whether r and t are teammates' machines: both know teams, and are
  // signed in as two people of one organization.
  function mates(r, t) {
    return !!(r.teams && t.teams && r.org && r.org === t.org && r.user && t.user && r.user !== t.user);
  }

  function listOf(r) {
    const own = roomsOf(users.get(r.user));
    const team = r.teams && r.org ? roomsOf(orgs.get(r.org)).filter((t) => mates(r, t)) : [];
    return R.listFor(own, team, r.id);
  }

  // Tells every PC of user sub, and every PC of organization org that
  // knows teams, its list again: one of them came, went or moved.
  function tellBrothers(sub, org = null) {
    const told = new Set(roomsOf(users.get(sub)));
    for (const t of roomsOf(org && orgs.get(org))) told.add(t);
    for (const r of told) if (r.pc && r.user) sendText(r.pc, { brothers: listOf(r) });
  }

  function joinOrg(r, org) {
    r.org = org;
    if (!org || !r.teams) return;
    if (!orgs.has(org)) orgs.set(org, new Set());
    orgs.get(org).add(r.id);
  }

  function leaveOrg(r) {
    const org = r.org;
    r.org = null;
    const ids = org && orgs.get(org);
    if (ids) {
      ids.delete(r.id);
      if (ids.size === 0) orgs.delete(org);
    }
    return org;
  }

  function leaveUser(r) {
    if (!r.user) return;
    const sub = r.user;
    r.user = null;
    const org = leaveOrg(r);
    const ids = users.get(sub);
    if (ids) {
      ids.delete(r.id);
      if (ids.size === 0) users.delete(sub);
    }
    tellBrothers(sub, org);
  }

  // A token refreshed for another organization, or none: the PC's
  // teammates change, and a channel to one it no longer has closes.
  function moveOrg(r, org) {
    if (org === r.org) return;
    const was = leaveOrg(r);
    joinOrg(r, org);
    for (const [ch, l] of [...r.links]) if (l.peer.user !== r.user && !mates(r, l.peer)) closeLink(r, ch);
    tellBrothers(r.user, was);
    if (org) tellBrothers(r.user, org);
  }

  function closeLink(r, ch) {
    const l = r.links.get(ch);
    if (!l) return;
    r.links.delete(ch);
    l.peer.links.delete(l.ch);
    sendText(l.peer.pc, { close: l.ch });
  }

  function closeLinks(r) {
    for (const ch of [...r.links.keys()]) closeLink(r, ch);
  }

  function join(r, to) {
    const fail = (error) => sendText(r.pc, { error, to });
    if (!r.user) return fail('not signed in');
    const t = rooms.get(to);
    const mate = !!t && mates(r, t);
    if (!t || t === r || !t.pc || (t.user !== r.user && !mate)) return fail('no such brother');
    if (r.links.size >= R.MAX_LINKS || t.links.size >= R.MAX_LINKS) return fail('too many links');
    const mine = R.nextChannel(r.last, taken(r));
    r.last = mine;
    const theirs = R.nextChannel(t.last, taken(t));
    t.last = theirs;
    r.links.set(mine, { peer: t, ch: theirs });
    t.links.set(theirs, { peer: r, ch: mine });
    const kin = mate ? { kin: 'team' } : {};
    sendText(t.pc, { join: theirs, id: r.id, name: r.name, ...kin });
    sendText(r.pc, { link: mine, id: t.id, name: t.name, ...kin });
  }

  // Past MAX_FRAME a frame is dropped and the socket kept, so one too large
  // message costs that message, not the machine's link and its phones.
  function fits(payload, from, id) {
    if (!R.tooBig(payload)) return true;
    log(`dropped a ${payload.length} byte frame from ${from} ${id.slice(0, 8)}`);
    return false;
  }

  // A fresh token sent on the open socket. It must be the socket's own
  // user's, and moves when the socket is closed for its token running out.
  // One is checked at a time, so a socket cannot queue up verifications.
  function refresh(ws, r, token) {
    if (ws.checking) return sendText(ws, { token: 'later' });
    ws.checking = true;
    verify(token).then(
      (claims) => {
        ws.checking = false;
        if (r.pc !== ws) return;
        if (claims.sub !== r.user) return sendText(ws, { token: 'refused', why: 'another user' });
        ws.exp = claims.exp;
        sawUser(r.user);
        moveOrg(r, R.orgOf(claims));
        sendText(ws, { token: 'ok', exp: claims.exp });
      },
      (err) => {
        ws.checking = false;
        if (r.pc !== ws) return;
        if (!(err instanceof AuthError) || err.retry) return sendText(ws, { token: 'later' });
        sendText(ws, { token: 'refused', why: err.message });
      },
    );
  }

  // Signed in sockets whose token ran out, past the grace, are closed with
  // 4401 as one presented expired would be refused, so a token taken from a
  // PC holds a socket open minutes, not for as long as it likes.
  function sweepExpired() {
    const t = now();
    for (const r of [...rooms.values()]) {
      const ws = r.pc;
      if (!ws || !r.user || !Number.isFinite(ws.exp)) continue;
      if (t <= R.closeAt(ws.exp, ws.exempt)) continue;
      detach(r);
      ws.close(CLOSE_BAD_TOKEN, 'token expired');
    }
  }

  function onPc(ws, id, user, name, auth, takesAsks = false, team = { org: null, knows: false }) {
    const r = room(id);
    // A second connection with the same id is the PC reconnecting. Its
    // brother channels die with the old socket, as phone sessions would,
    // and so do its asks, whose handshake lived in the old one.
    if (r.pc) {
      closeLinks(r);
      dropAsks(r);
      r.pc.terminate();
    }
    // Leaving first even as the same user, so the organization the old
    // socket was in is left too, and the list goes out once below.
    if (r.user !== user || r.org !== team.org || r.teams !== team.knows) leaveUser(r);
    r.pc = ws;
    r.name = name;
    r.takesAsks = takesAsks;
    alive(ws);
    for (const [ch, phone] of r.phones) {
      sendText(phone, { relay: 'online' });
      sendText(ws, { open: ch });
    }
    if (user) {
      ws.exp = auth.exp;
      ws.exempt = auth.exempt;
      r.user = user;
      if (!users.has(user)) users.set(user, new Set());
      users.get(user).add(id);
      r.teams = team.knows;
      joinOrg(r, team.org);
      tellBrothers(user, r.teams ? r.org : null);
    }
    ws.on('message', (data, isBinary) => {
      if (!isBinary) {
        const m = R.parseControl(data);
        if (!m) return;
        if (m.ping) return sendText(ws, { pong: 1 });
        if (r.pc !== ws) return;
        if (m.join) return join(r, m.join);
        if (m.close && r.asks.has(m.close)) return unlinkAsk(r.asks.get(m.close));
        if (m.close) return closeLink(r, m.close);
        // Never passed on, and only a socket that came signed in has a
        // token to replace.
        if (m.token && r.user) return refresh(ws, r, m.token);
        return;
      }
      const f = R.unframe(data);
      if (!f || !fits(f.payload, 'pc', id)) return;
      if (f.ch === R.BROADCAST) {
        for (const phone of r.phones.values()) if (phone.readyState === 1) phone.send(f.payload);
        return;
      }
      const ask = r.asks.get(f.ch);
      if (ask) {
        if (r.pc === ws && ask.ws.readyState === 1) ask.ws.send(f.payload);
        return;
      }
      const l = r.links.get(f.ch);
      if (l) {
        if (r.pc === ws && l.peer.pc && l.peer.pc.readyState === 1) l.peer.pc.send(R.frame(l.ch, f.payload));
        return;
      }
      const phone = r.phones.get(f.ch);
      if (phone && phone.readyState === 1) phone.send(f.payload);
    });
    ws.on('close', () => {
      if (r.pc === ws) detach(r);
    });
    ws.on('error', () => {});
  }

  // A PC gone, or made to give way: its place is free from now, not from
  // when its socket finishes closing.
  function detach(r) {
    r.pc = null;
    closeLinks(r);
    dropAsks(r);
    leaveUser(r);
    for (const phone of r.phones.values()) sendText(phone, { relay: 'offline' });
    dropIfEmpty(r.id);
  }

  function onPhone(ws, id) {
    const r = room(id);
    if (r.phones.size >= R.MAX_PHONES) return ws.close(1013, 'too many phones');
    const ch = R.nextChannel(r.last, taken(r));
    r.last = ch;
    r.phones.set(ch, ws);
    alive(ws);
    sendText(ws, { relay: r.pc ? 'online' : 'offline' });
    if (r.pc) sendText(r.pc, { open: ch });
    ws.on('message', (data, isBinary) => {
      if (!isBinary) return R.isPing(data) && sendText(ws, { pong: 1 });
      if (!r.pc || r.pc.readyState !== 1 || !fits(data, 'phone of', id)) return;
      r.pc.send(R.frame(ch, data));
    });
    ws.on('close', () => {
      r.phones.delete(ch);
      if (r.pc) sendText(r.pc, { close: ch });
      dropIfEmpty(id);
    });
    ws.on('error', () => {});
  }

  // Signing in: the phone's code is traded with WorkOS, the token it gives
  // is checked as a PC's is, and the phone may then ask one of its user's
  // PCs that take asks. The relay finds the PCs; what the PC trusts is its
  // human's yes after comparing a code, which the relay cannot fake.
  const askIps = new Map();

  function machinesOf(sub) {
    const ids = users.get(sub) || new Set();
    const pcs = [...ids].map((id) => rooms.get(id)).filter((r) => r && r.pc && r.user === sub && r.takesAsks);
    return R.brothersOf(pcs, null);
  }

  // The ask channel goes, and its PC is told, as when a phone leaves.
  function closeAsk(a) {
    const r = a.r;
    if (!r) return;
    const ch = a.ch;
    unlinkAsk(a);
    sendText(r.pc, { close: ch });
  }

  function unlinkAsk(a) {
    const r = a.r;
    if (!r) return;
    r.asks.delete(a.ch);
    a.r = null;
    a.ch = 0;
    dropIfEmpty(r.id);
  }

  // The PC went, so every ask on it is over; the phone may ask another.
  function dropAsks(r) {
    for (const a of [...r.asks.values()]) {
      unlinkAsk(a);
      sendText(a.ws, { relay: 'offline' });
    }
  }

  function openAsk(a, id) {
    const r = rooms.get(id);
    if (!r || !r.pc || r.user !== a.sub || !r.takesAsks) return sendText(a.ws, { error: 'no such machine' });
    closeAsk(a);
    if (r.asks.size >= R.MAX_PHONES) return sendText(a.ws, { error: 'too many asks' });
    const ch = R.nextChannel(r.last, taken(r));
    r.last = ch;
    r.asks.set(ch, a);
    a.r = r;
    a.ch = ch;
    sendText(r.pc, { ask: ch, email: a.email });
  }

  async function exchange(code, verifier) {
    if (!pageClient) throw new AuthError('sign in is not set up on this relay', true);
    const body = { client_id: pageClient, grant_type: 'authorization_code', code, code_verifier: verifier };
    if (apiKey) body.client_secret = apiKey;
    const got = await workosFetch(WORKOS_AUTHENTICATE, body);
    if (!got || typeof got.access_token !== 'string') throw new AuthError('WorkOS gave no token');
    const claims = await verify(got.access_token);
    const email = got.user && typeof got.user.email === 'string' ? got.user.email : '';
    return { sub: claims.sub, email };
  }

  function onAsk(ws, release) {
    const a = { ws, sub: null, email: '', checking: false, r: null, ch: 0 };
    alive(ws);
    const end = (error) => {
      if (ws.readyState !== 1) return;
      sendText(ws, { error });
      ws.close(1000);
    };
    const signInTimer = setTimeout(() => end('no sign in in time'), askSignIn);
    const lifeTimer = setTimeout(() => end('time is up'), askLife);
    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        const r = a.r;
        if (!r || !r.pc || r.pc.readyState !== 1 || !fits(data, 'ask on', r.id)) return;
        r.pc.send(R.frame(a.ch, data));
        return;
      }
      const m = R.parseAsk(data);
      if (!m) return;
      if (m.ping) return sendText(ws, { pong: 1 });
      if (!a.sub) {
        if (!m.code || a.checking) return;
        a.checking = true;
        exchange(m.code, m.verifier).then(
          ({ sub, email }) => {
            if (ws.readyState !== 1) return;
            clearTimeout(signInTimer);
            a.sub = sub;
            a.email = email;
            sendText(ws, { machines: machinesOf(sub), email });
          },
          (err) => end(err instanceof AuthError ? err.message : 'cannot sign in'),
        );
        return;
      }
      if (m.list) return sendText(ws, { machines: machinesOf(a.sub), email: a.email });
      if (m.ask) return openAsk(a, m.ask);
    });
    ws.on('close', () => {
      clearTimeout(signInTimer);
      clearTimeout(lifeTimer);
      closeAsk(a);
      release();
    });
    ws.on('error', () => {});
  }

  // A ping every 30 seconds; a socket that missed the last pong is gone.
  function alive(ws) {
    ws.isAlive = true;
    ws.on('pong', () => (ws.isAlive = true));
  }

  const server = http.createServer(serveStatic);
  const wss = new WebSocketServer({ noServer: true, maxPayload: R.HARD_FRAME });

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/pc') {
      const { secret, token } = R.credentials(req.headers, url.searchParams, now());
      if (!R.isSecret(secret)) return reject(socket, 400);
      const ip = R.clientIp(req.headers, req.socket.remoteAddress, trustProxy);
      if (!holdIp(ip)) return reject(socket, 429);
      // Held from here, so a token being checked counts too; given back
      // when the socket closes, or now when it never becomes one.
      let held = true;
      const release = () => {
        if (held) releaseIp(ip);
        held = false;
      };
      socket.once('close', release);
      const upgrade = (then) =>
        wss.handleUpgrade(req, socket, head, (ws) => {
          ws.once('close', release);
          then(ws);
        });
      const name = R.cleanName(url.searchParams.get('name'));
      const takesAsks = url.searchParams.get('asks') === '1';
      const knowsTeams = url.searchParams.get('team') === '1';
      const canRefresh = req.headers['x-horadric-refresh'] === '1';
      const id = R.pcId(secret);
      if (token === null) return upgrade((ws) => onPc(ws, id, null, name));
      // The token is checked before the PC takes its room, so a refused
      // one never replaces the PC already connected with that secret.
      verify(token).then(
        (claims) => {
          if (socket.destroyed) return release();
          if (!makeRoomFor(claims.sub, id)) return upgrade((ws) => ws.close(CLOSE_TOO_MANY, 'too many machines'));
          const first = seen.get(claims.sub)?.get(id);
          const isExempt = R.exempt(canRefresh, first?.at, legacyBefore);
          const team = { org: R.orgOf(claims), knows: knowsTeams };
          upgrade((ws) => onPc(ws, id, claims.sub, name, { exp: claims.exp, exempt: isExempt }, takesAsks, team));
        },
        (err) => {
          if (socket.destroyed) return release();
          const retry = err instanceof AuthError ? err.retry : true;
          const reason = err instanceof AuthError ? err.message : 'cannot check token';
          upgrade((ws) => ws.close(retry ? CLOSE_AUTH_DOWN : CLOSE_BAD_TOKEN, reason));
        },
      );
    } else if (url.pathname === '/phone') {
      const id = url.searchParams.get('id');
      if (!R.isId(id)) return reject(socket, 400);
      const r = rooms.get(id);
      if (r && r.phones.size >= R.MAX_PHONES) return reject(socket, 429);
      wss.handleUpgrade(req, socket, head, (ws) => onPhone(ws, id));
    } else if (url.pathname === '/ask') {
      const ip = R.clientIp(req.headers, req.socket.remoteAddress, trustProxy);
      const n = askIps.get(ip) || 0;
      if (n >= MAX_ASKS_PER_IP) return reject(socket, 429);
      askIps.set(ip, n + 1);
      let held = true;
      const release = () => {
        if (!held) return;
        held = false;
        const left = (askIps.get(ip) || 1) - 1;
        if (left > 0) askIps.set(ip, left);
        else askIps.delete(ip);
      };
      socket.once('close', release);
      wss.handleUpgrade(req, socket, head, (ws) => onAsk(ws, release));
    } else {
      reject(socket, 404);
    }
  });

  const beat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      ws.ping();
    }
  }, 30000);
  beat.unref();
  const expiry = setInterval(sweepExpired, expiryEvery);
  expiry.unref();
  server.saveState = save;
  server.on('close', () => {
    clearInterval(beat);
    clearInterval(expiry);
    save();
    for (const ws of wss.clients) ws.terminate();
  });

  return server;
}

module.exports = { createRelay, CLOSE_BAD_TOKEN, CLOSE_AUTH_DOWN, CLOSE_TOO_MANY, MAX_ASKS_PER_IP };

if (require.main === module) {
  const PORT = Number(process.env.PORT) || 43200;
  const HOST = process.env.HOST || '127.0.0.1';
  if (!process.env.WORKOS_CLIENT_ID) console.log('WORKOS_CLIENT_ID is not set: signed in PCs are refused');
  const stateDir = process.env.STATE_DIR || path.join(__dirname, 'state');
  try {
    fs.mkdirSync(stateDir, { recursive: true });
  } catch (err) {
    console.log(`cannot make ${stateDir}: ${err.message}`);
  }
  const relay = createRelay({ stateFile: path.join(stateDir, 'first-seen.json') });
  relay.listen(PORT, HOST, () => console.log(`horadric portal relay on http://${HOST}:${PORT}`));
  for (const sig of ['SIGTERM', 'SIGINT']) {
    process.on(sig, () => {
      relay.saveState();
      process.exit(0);
    });
  }
}
