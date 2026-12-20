// Talking to the Hireling from the phone page: the page run against a
// stand-in PC, see page.js, with stand-ins for the microphone and Web
// Audio that keep what they were told.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { openPage, visible } = require('./page');

function audio() {
  const seen = { ctx: [], nodes: [], sources: [], module: null, constraints: null };
  const track = { enabled: true, stopped: false, stop: () => (track.stopped = true) };
  class AudioContext {
    constructor() {
      Object.assign(this, { currentTime: 0, sampleRate: 48000, destination: {}, closed: false });
      this.audioWorklet = { addModule: async (url) => (seen.module = url) };
      seen.ctx.push(this);
    }
    resume() {
      seen.resumed = (seen.resumed || 0) + 1;
      return Promise.resolve();
    }
    close() {
      this.closed = true;
      return Promise.resolve();
    }
    createMediaStreamSource() {
      return { connect() {}, disconnect() {} };
    }
    createBuffer(channels, length, sampleRate) {
      const data = new Float32Array(length);
      return { length, sampleRate, getChannelData: () => data };
    }
    createBufferSource() {
      const src = {
        connect() {},
        start: (when) => {
          src.when = when;
          seen.sources.push(src);
        },
        stop: () => (src.stopped = true),
      };
      return src;
    }
  }
  class AudioWorkletNode {
    constructor(ctx, name) {
      Object.assign(this, { ctx, name, port: {} });
      seen.nodes.push(this);
    }
    connect() {}
    disconnect() {}
  }
  const navigator = {
    userAgent: 'Test',
    serviceWorker: { register: async () => {}, addEventListener() {} },
    mediaDevices: {
      getUserMedia: async (c) => {
        seen.constraints = c;
        return { getTracks: () => [track], getAudioTracks: () => [track] };
      },
    },
  };
  return { seen, track, globals: { AudioContext, AudioWorkletNode, navigator } };
}

async function phone(hello = { hireling: true }, more = {}) {
  const a = audio();
  const p = openPage({ globals: { ...a.globals, ...more } });
  await p.pc.greet(hello);
  await p.pc.say({ t: 'sessions', list: [] });
  return { ...p, ...a };
}

// Opened, with the microphone running.
async function talking(more) {
  const p = await phone(undefined, more);
  p.$('horb').click();
  await p.pc.next('hireling_open');
  await p.until(() => p.seen.nodes[0] && p.seen.nodes[0].port.onmessage, 'the microphone');
  return p;
}

const voice = (seq, v, n = 960) => ({ t: 'hireling_voice', seq, rate: 24000, pcm: Buffer.from(new Int16Array(n).fill(v).buffer).toString('base64url') });

test('the orb shows only for a PC whose hello offers the Hireling, to a phone that may act', async () => {
  const none = await phone({});
  assert.ok(!visible(none.$('horb')));
  const watcher = await phone({ hireling: true, control: false });
  assert.ok(!visible(watcher.$('horb')));
  const p = await phone();
  assert.ok(visible(p.$('horb')));
  assert.ok(!visible(p.$('hpanel')));
  // Nothing is sent until it is tapped.
  await p.pc.quiet();
  assert.deepStrictEqual(p.pc.got().map((m) => m.t), ['hello']);
});

test('a tap opens a session, starts the microphone and sends its frames in order', async () => {
  const p = await talking();
  assert.ok(visible(p.$('hpanel')));
  assert.strictEqual(p.$('hstate').textContent, 'Opening');
  assert.deepStrictEqual(JSON.parse(JSON.stringify(p.seen.constraints)), { audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  assert.strictEqual(p.seen.module, '/hireling-mic.js');
  assert.strictEqual(p.seen.nodes[0].name, 'hireling-mic');
  const port = p.seen.nodes[0].port;
  const a = Int16Array.from({ length: 640 }, (_, i) => i * 50 - 16000);
  port.onmessage({ data: a.buffer });
  port.onmessage({ data: new Int16Array(640).fill(7).buffer });
  const first = await p.pc.next('hireling_audio');
  const second = await p.pc.next('hireling_audio', 2);
  assert.strictEqual(first.seq, 0);
  assert.strictEqual(second.seq, 1);
  assert.ok(first.s && first.n, 'sealed with the connection and a count');
  const back = Buffer.from(first.pcm, 'base64url');
  assert.deepStrictEqual([...new Int16Array(back.buffer, back.byteOffset, back.length / 2)], [...a]);
});

test('the mic switch, hush, stop, typing and an answer each tell the PC', async () => {
  const p = await talking();
  const port = p.seen.nodes[0].port;
  assert.strictEqual(p.$('hmic').getAttribute('aria-label'), 'Mute the microphone');
  p.$('hmic').click();
  assert.deepStrictEqual((await p.pc.next('hireling_event')).e, 'mic_off');
  assert.strictEqual(p.track.enabled, false);
  assert.strictEqual(p.$('hmic').getAttribute('aria-label'), 'Open the microphone');
  assert.strictEqual(p.$('hireling').dataset.mood, 'muted');
  port.onmessage({ data: new Int16Array(640).buffer });
  p.$('hmic').click();
  assert.deepStrictEqual((await p.pc.next('hireling_event', 2)).e, 'mic_on');
  // The two keys that cut it short show only while there is something to cut.
  assert.ok(!visible(p.$('hhush')) && !visible(p.$('hstop')));
  await p.pc.say({ t: 'hireling_state', state: 'speaking', locked: false });
  assert.ok(visible(p.$('hhush')) && visible(p.$('hstop')));
  p.$('hhush').click();
  assert.deepStrictEqual((await p.pc.next('hireling_event', 3)).e, 'hush');
  p.$('hstop').click();
  assert.deepStrictEqual((await p.pc.next('hireling_event', 4)).e, 'stop');
  await p.pc.quiet();
  assert.strictEqual(p.pc.sent('hireling_audio').length, 0, 'nothing heard while the mic was off');

  await p.pc.say({ t: 'hireling_state', state: 'listening', locked: false });
  // Typing is asked for: the field takes the line's place.
  assert.ok(!visible(p.$('hsay')));
  p.$('htype').click();
  assert.ok(visible(p.$('hsay')));
  assert.strictEqual(p.$('hireling').dataset.mood, 'typing');
  p.$('hsaytext').value = ' open the quest log ';
  p.$('hsay').requestSubmit();
  assert.strictEqual((await p.pc.next('hireling_say')).text, 'open the quest log');
  assert.strictEqual(p.$('hsaytext').value, '');
  // The PC echoes what was typed as heard, and only that shows it.
  assert.strictEqual(p.$('hline').textContent, '');
  p.$('htype').click();
  assert.ok(!visible(p.$('hsay')));
  await p.pc.say({ t: 'hireling_heard', text: 'open the quest log', final: true });
  assert.ok(visible(p.$('hline')));
  assert.strictEqual(p.$('hline').textContent, 'open the quest log');

  await p.pc.say({ t: 'hireling_ask', id: 'q7', text: 'Close the browser tab?' });
  await p.pc.say({ t: 'hireling_state', state: 'asking', locked: false });
  assert.ok(visible(p.$('hask')));
  assert.strictEqual(p.$('hasktext').textContent, 'Close the browser tab?');
  assert.strictEqual(p.$('hstate').textContent, 'Asking you');
  assert.strictEqual(p.$('hireling').dataset.mood, 'asking');
  assert.ok(!visible(p.$('hline')), 'the question stands alone under the cube');
  p.$('hyes').click();
  assert.deepStrictEqual(await p.pc.next('hireling_answer').then(({ id, yes }) => ({ id, yes })), { id: 'q7', yes: true });
  assert.ok(!visible(p.$('hask')));
});

test('what the PC says shows: state, the lock, what was heard and the lines', async () => {
  const p = await talking();
  await p.pc.say({ t: 'hireling_state', state: 'listening', locked: true });
  assert.strictEqual(p.$('hstate').textContent, 'Listening');
  assert.strictEqual(p.$('hireling').dataset.mood, 'listening');
  assert.ok(visible(p.$('hlocked')));
  await p.pc.say({ t: 'hireling_heard', text: 'what is', final: false });
  assert.ok(visible(p.$('hheard')));
  assert.strictEqual(p.$('hheard').textContent, 'what is');
  await p.pc.say({ t: 'hireling_heard', text: 'what is running', final: true });
  assert.ok(!visible(p.$('hheard')));
  // One line under the cube, as on the PC: what was heard, until it speaks.
  assert.deepStrictEqual([p.$('hline').className, p.$('hline').textContent], ['hline heard', 'what is running']);
  await p.pc.say({ t: 'hireling_line', text: 'Three sessions, one waits on you.' });
  assert.deepStrictEqual([p.$('hline').className, p.$('hline').textContent], ['hline own', 'Three sessions, one waits on you.']);
  // Words being heard stand in the line's place while they come.
  await p.pc.say({ t: 'hireling_heard', text: 'and', final: false });
  assert.ok(visible(p.$('hheard')) && !visible(p.$('hline')));
  await p.pc.say({ t: 'hireling_heard', text: '', final: false });
  assert.ok(visible(p.$('hline')));
  await p.pc.say({ t: 'hireling_state', state: 'thinking', locked: false });
  assert.ok(!visible(p.$('hlocked')));
  assert.strictEqual(p.$('hireling').dataset.mood, 'thinking');
});

test('the cube shows what the PC orb would: asleep closed, speaking while the voice plays, hearing a loud microphone', async () => {
  const idle = await phone();
  assert.strictEqual(idle.$('hireling').dataset.mood, 'asleep');
  const p = await talking();
  assert.strictEqual(p.$('hireling').dataset.mood, 'muted', 'dark until the PC answers');
  await p.pc.say({ t: 'hireling_state', state: 'listening', locked: false });
  assert.strictEqual(p.$('hireling').dataset.mood, 'listening');
  // A loud frame is a voice; the cube hears it at once.
  p.seen.nodes[0].port.onmessage({ data: new Int16Array(640).fill(9000).buffer });
  p.run('hire.render()');
  assert.strictEqual(p.$('hireling').dataset.mood, 'hearing');
  // The voice plays: speaking, whatever the PC says it does.
  await p.pc.say({ t: 'hireling_state', state: 'thinking', locked: false });
  for (const s of [0, 1, 2]) await p.pc.say(voice(s, 4000));
  p.run('hire.render()');
  assert.strictEqual(p.$('hireling').dataset.mood, 'speaking');
  assert.ok(visible(p.$('hhush')));
  await p.pc.say({ t: 'hireling_voice_stop' });
  p.run('hire.render()');
  assert.strictEqual(p.$('hireling').dataset.mood, 'thinking');
  await p.pc.say({ t: 'hireling_state', state: 'paused', locked: false });
  assert.strictEqual(p.$('hireling').dataset.mood, 'paused');
  await p.pc.say({ t: 'error', for: 'hireling_open', text: 'The Hireling is off on this PC.' });
  assert.strictEqual(p.$('hireling').dataset.mood, 'error');
  assert.deepStrictEqual([p.$('hline').className, p.$('hline').textContent], ['hline wrong', 'The Hireling is off on this PC.']);
  p.$('hclose').click();
  await p.pc.next('hireling_close');
  assert.strictEqual(p.$('hireling').dataset.mood, 'asleep');
});

test('a tap on the orb again closes it and lets go of the microphone', async () => {
  const p = await talking();
  p.$('horb').click();
  await p.pc.next('hireling_close');
  assert.ok(p.track.stopped);
  assert.ok(p.seen.ctx[0].closed);
  assert.ok(!visible(p.$('hpanel')));
  assert.ok(visible(p.$('horb')));
  // A frame the worklet still had on its way goes nowhere.
  p.seen.nodes[0].port.onmessage && p.seen.nodes[0].port.onmessage({ data: new Int16Array(640).buffer });
  await p.pc.quiet();
  assert.strictEqual(p.pc.sent('hireling_audio').length, 0);
});

test('the PC ending it, the page hidden or the link lost all stop it', async () => {
  const p = await talking();
  await p.pc.say({ t: 'hireling_closed', why: 'Another phone took the Hireling.' });
  assert.ok(!visible(p.$('hpanel')));
  assert.ok(p.track.stopped);
  assert.strictEqual(p.pc.sent('hireling_close').length, 0, 'the PC knows already');
  assert.strictEqual(p.$('note').textContent, 'Another phone took the Hireling.');

  const q = await talking();
  q.run("document.visibilityState = 'hidden'; hire.away()");
  await q.pc.next('hireling_close');
  assert.ok(q.track.stopped);
  assert.ok(!visible(q.$('hpanel')));

  const r = await talking();
  await r.pc.drop();
  assert.ok(r.track.stopped);
  assert.ok(!visible(r.$('hpanel')));
  await r.pc.greet({ hireling: true });
  assert.ok(visible(r.$('horb')));
  await r.pc.quiet();
  assert.strictEqual(r.pc.sent('hireling_open').length, 0, 'a new connection does not open it again unasked');
  // A PC that stops offering it takes the orb away.
  await r.pc.drop();
  await r.pc.greet({});
  assert.ok(!visible(r.$('horb')));
});

test('the voice waits for 120 ms, plays in seq order, and a stop drops it at once', async () => {
  const p = await talking();
  const first = (src) => src.buffer.getChannelData(0)[0];
  await p.pc.say(voice(1, 1000));
  await p.pc.say(voice(0, 500));
  assert.strictEqual(p.seen.sources.length, 0, '80 ms is not enough to start on');
  await p.pc.say(voice(2, 1500));
  assert.strictEqual(p.seen.sources.length, 3);
  assert.deepStrictEqual(p.seen.sources.map((s) => Math.round(first(s) * 0x8000)), [500, 1000, 1500]);
  const at = p.seen.sources.map((s) => s.when);
  assert.ok(Math.abs(at[1] - at[0] - 0.04) < 1e-9 && Math.abs(at[2] - at[1] - 0.04) < 1e-9, 'back to back');
  // Late: its turn has gone.
  await p.pc.say(voice(1, 1000));
  assert.strictEqual(p.seen.sources.length, 3);
  await p.pc.say({ t: 'hireling_voice_stop' });
  assert.ok(p.seen.sources.every((s) => s.stopped));
  // What was still on its way from the cut voice stays quiet.
  await p.pc.say(voice(2, 1500));
  assert.strictEqual(p.seen.sources.length, 3);
});

test('a short voice that ends plays without waiting for a full buffer', async () => {
  const p = await talking();
  await p.pc.say(voice(0, 300));
  assert.strictEqual(p.seen.sources.length, 0);
  await p.pc.say({ t: 'hireling_voice_end' });
  assert.strictEqual(p.seen.sources.length, 1);
  assert.ok(!p.seen.sources[0].stopped, 'it drains, not cut');
});

test('a new hello starts the voice afresh, as the PC counts from 0 again', async () => {
  const p = await talking();
  for (const s of [0, 1, 2]) await p.pc.say(voice(s, 100 + s));
  assert.strictEqual(p.seen.sources.length, 3);
  await p.pc.say({ t: 'hello', v: 2, pc: 'vps', s: 'c1b', hireling: true });
  await p.pc.next('hireling_open', 2);
  assert.ok(p.seen.sources.every((s) => s.stopped));
  for (const s of [0, 1, 2]) await p.pc.say(voice(s, 200 + s));
  assert.strictEqual(p.seen.sources.length, 6, 'the new voice from its first frame');
  assert.deepStrictEqual(p.seen.sources.slice(3).map((s) => Math.round(s.buffer.getChannelData(0)[0] * 0x8000)), [200, 201, 202]);
});

test('the context is started again once the microphone runs, and after iOS interrupts it', async () => {
  const p = await talking();
  const ctx = p.seen.ctx[0];
  assert.strictEqual(p.seen.resumed, 2, 'in the tap and once the microphone runs');
  ctx.state = 'interrupted';
  ctx.onstatechange();
  assert.strictEqual(p.seen.resumed, 3);
  ctx.state = 'running';
  ctx.onstatechange();
  assert.strictEqual(p.seen.resumed, 3);
});

// Web Crypto whose next open or seal can be held back, to make a frame
// that came first finish last.
function slowCrypto() {
  const real = require('crypto').webcrypto;
  const hold = { decrypt: 0, encrypt: 0 };
  const later = (ms) => new Promise((ok) => setTimeout(ok, ms));
  const subtle = {
    importKey: (...a) => real.subtle.importKey(...a),
    async decrypt(...a) {
      const ms = hold.decrypt;
      hold.decrypt = 0;
      const out = await real.subtle.decrypt(...a);
      if (ms) await later(ms);
      return out;
    },
    async encrypt(...a) {
      const ms = hold.encrypt;
      hold.encrypt = 0;
      const out = await real.subtle.encrypt(...a);
      if (ms) await later(ms);
      return out;
    },
  };
  return { hold, crypto: { subtle, getRandomValues: (b) => real.getRandomValues(b) } };
}

test('frames from the PC are handled in the order they came, however long each takes to open', async () => {
  const c = slowCrypto();
  const p = await talking({ crypto: c.crypto });
  c.hold.decrypt = 30;
  // Not awaited one by one: the voice and its stop are in flight together.
  await Promise.all([p.pc.say(voice(0, 1)), p.pc.say(voice(1, 2)), p.pc.say(voice(2, 3)), p.pc.say({ t: 'hireling_voice_stop' })]);
  assert.strictEqual(p.seen.sources.length, 3);
  assert.ok(p.seen.sources.every((s) => s.stopped), 'the stop came last, so nothing plays on');
});

test('messages go to the PC in the order of their count, however long each takes to seal', async () => {
  const c = slowCrypto();
  const p = await talking({ crypto: c.crypto });
  c.hold.encrypt = 30;
  p.seen.nodes[0].port.onmessage({ data: new Int16Array(640).buffer });
  p.$('horb').click();
  await p.pc.next('hireling_close');
  const ns = p.pc.got().filter((m) => m.n).map((m) => m.n);
  assert.deepStrictEqual(ns, [...ns].sort((a, b) => a - b));
  assert.deepStrictEqual(p.pc.got().slice(-2).map((m) => m.t), ['hireling_audio', 'hireling_close']);
});
