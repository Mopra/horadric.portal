// The PC's screen on the phone page (docs/PORTAL.md, display): the page run
// against a stand-in PC, see page.js, with a stand-in for WebCodecs that
// keeps what it was told.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { openPage, visible } = require('./page');

function codecs() {
  const made = [];
  class VideoDecoder {
    constructor({ output, error }) {
      Object.assign(this, { output, error, state: 'unconfigured', config: null, chunks: [], decodeQueueSize: 0 });
      made.push(this);
    }
    configure(config) {
      this.config = config;
      this.state = 'configured';
    }
    decode(chunk) {
      this.chunks.push(chunk);
    }
    close() {
      this.state = 'closed';
    }
  }
  class EncodedVideoChunk {
    constructor({ type, timestamp, data }) {
      Object.assign(this, { type, timestamp, data });
    }
  }
  return { made, globals: { VideoDecoder, EncodedVideoChunk } };
}

const frame = (seq, key, bytes = [0, 0, 0, 1, key ? 0x65 : 0x41]) => ({
  t: 'display_frame',
  seq,
  key,
  ts: seq * 66667,
  b64: Buffer.from(bytes).toString('base64url'),
});
const on = { t: 'display', state: 'on', w: 960, h: 540, codec: 'avc1.42E01F' };

async function screen(hello = { display: true }) {
  const c = codecs();
  const p = openPage({ globals: c.globals });
  await p.pc.greet(hello);
  await p.pc.say({ t: 'sessions', list: [] });
  return { ...p, made: c.made, dec: () => c.made[c.made.length - 1] };
}

test('no Screen without the PC offering it or the phone able to decode it', async () => {
  const p = await screen({});
  assert.ok(!visible(p.$('opendisplay')));
  const q = openPage();
  await q.pc.greet({ display: true });
  await q.pc.say({ t: 'sessions', list: [] });
  assert.ok(!visible(q.$('opendisplay')));
  // A frame nobody asked for is ignored.
  await q.pc.say(on);
  await q.pc.say(frame(1, true));
  assert.deepStrictEqual(q.pc.got().map((m) => m.t), ['hello']);
});

test('Screen asks for the stream at the viewer size, and back stops it', async () => {
  const p = await screen();
  assert.ok(visible(p.$('opendisplay')));
  p.$('opendisplay').click();
  assert.ok(visible(p.$('display')));
  assert.strictEqual(p.$('title').textContent, 'Screen');
  const w = await p.pc.next('display_watch');
  assert.ok(Number.isInteger(w.w) && Number.isInteger(w.h) && w.w > 0 && w.h > 0);
  assert.ok(Math.max(w.w, w.h) <= 1920);
  assert.ok(w.s && w.n, 'sent sealed with the connection and a count');
  p.run('history.back()');
  await p.pc.next('display_unwatch');
  assert.ok(visible(p.$('list')));
});

test('the decoder follows "on", waits for a keyframe, and draws', async () => {
  const p = await screen();
  p.$('opendisplay').click();
  await p.pc.next('display_watch');
  await p.pc.say(on);
  const dec = p.dec();
  assert.deepStrictEqual(
    { codec: dec.config.codec, w: dec.config.codedWidth, h: dec.config.codedHeight, description: dec.config.description },
    { codec: 'avc1.42E01F', w: 960, h: 540, description: undefined },
  );
  // A delta before any keyframe cannot be decoded: dropped, and a key asked for.
  await p.pc.say(frame(1, false));
  assert.strictEqual(dec.chunks.length, 0);
  await p.pc.next('display_key');
  await p.pc.say(frame(2, true));
  await p.pc.say(frame(3, false));
  assert.deepStrictEqual(dec.chunks.map((c) => [c.type, c.timestamp]), [['key', 133334], ['delta', 200001]]);
  assert.deepStrictEqual([...dec.chunks[0].data], [0, 0, 0, 1, 0x65]);
  // A decoded frame is drawn and closed, and the waiting word goes.
  const drawn = [];
  p.$('displaycanvas').getContext = () => ({ drawImage: (f, x, y, w, h) => drawn.push([w, h]) });
  let closed = false;
  dec.output({ close: () => (closed = true) });
  assert.deepStrictEqual(drawn, [[960, 540]]);
  assert.ok(closed);
  assert.ok(visible(p.$('displaycanvas')));
  assert.ok(!visible(p.$('displaynote')));
});

test('a phone falling behind drops deltas and asks for a keyframe', async () => {
  const p = await screen();
  p.$('opendisplay').click();
  await p.pc.say(on);
  const dec = p.dec();
  await p.pc.say(frame(1, true));
  dec.decodeQueueSize = 10;
  await p.pc.say(frame(2, false));
  assert.strictEqual(dec.chunks.length, 1);
  await p.pc.next('display_key');
  // The keyframe goes to a fresh decoder, leaving the old queue behind.
  await p.pc.say(frame(3, true));
  assert.strictEqual(dec.state, 'closed');
  assert.deepStrictEqual(p.dec().chunks.map((c) => c.type), ['key']);
});

test('a missed frame or a decoder error asks for a keyframe', async () => {
  const p = await screen();
  p.$('opendisplay').click();
  await p.pc.say(on);
  await p.pc.say(frame(1, true));
  await p.pc.say(frame(3, false));
  assert.strictEqual(p.dec().chunks.length, 1);
  await p.pc.next('display_key');
  const first = p.dec();
  first.error(new Error('broken'));
  assert.notStrictEqual(p.dec(), first);
  assert.strictEqual(p.dec().config.codec, 'avc1.42E01F');
  // A keyframe was asked for a moment ago, so the next ask waits.
  await p.pc.say(frame(4, false));
  assert.strictEqual(p.dec().chunks.length, 0);
});

test('"off" says why, and a new connection asks for the screen again', async () => {
  const p = await screen();
  p.$('opendisplay').click();
  await p.pc.next('display_watch');
  await p.pc.say({ t: 'display', state: 'off', why: 'Showing the screen is turned off on this PC.' });
  assert.ok(visible(p.$('displaynote')));
  assert.strictEqual(p.$('displaynote').textContent, 'Showing the screen is turned off on this PC.');
  assert.ok(!visible(p.$('displaycanvas')));
  await p.pc.drop();
  await p.pc.greet({ display: true });
  await p.pc.next('display_watch');
});

test('opening a session leaves the screen and stops it', async () => {
  const p = await screen();
  await p.pc.say({ t: 'sessions', list: [{ id: 's1', name: 'relay', project: 'x', phase: 'idle', line: '' }] });
  p.$('opendisplay').click();
  await p.pc.next('display_watch');
  // The terminal measures its font on a canvas, which this DOM has not.
  p.run("cellWidth.canvas = { getContext: () => ({ measureText: () => ({ width: 160 }) }) }");
  p.run("watch('s1')");
  await p.pc.next('display_unwatch');
  assert.ok(visible(p.$('session')));
  // Frames still on their way go nowhere.
  await p.pc.say(on);
  assert.strictEqual(p.made.length, 0);
});
