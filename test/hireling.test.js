// The Hireling's pure parts: the PCM on the wire, the jitter buffer the
// voice waits in, and the microphone's resampler.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const H = require('../public/hireling.js');
const { Downsampler, FRAME } = require('../public/hireling-mic.js');

test('pcm goes as s16le in base64url without padding, and back', () => {
  const pcm = new Int16Array([0, 1, -1, 32767, -32768, 1234, -4321, 255, 256]);
  const s = H.pcmToB64u(pcm);
  assert.doesNotMatch(s, /[+/=]/);
  const le = Buffer.alloc(pcm.length * 2);
  pcm.forEach((v, i) => le.writeInt16LE(v, i * 2));
  assert.strictEqual(s, le.toString('base64url'));
  assert.deepStrictEqual([...H.b64uToPcm(s)], [...pcm]);
  // A frame of 640 random samples, every length of padding a frame can need.
  for (const n of [640, 641, 642]) {
    const big = Int16Array.from({ length: n }, () => Math.floor(Math.random() * 65536) - 32768);
    assert.deepStrictEqual([...H.b64uToPcm(H.pcmToB64u(big))], [...big]);
  }
});

const pcm = (v, n = 960) => new Int16Array(n).fill(v);

test('the jitter buffer puts frames back in order and drops what is late', () => {
  const j = new H.Jitter();
  assert.ok(j.push(2, pcm(2)));
  assert.ok(j.push(0, pcm(0)));
  assert.ok(j.push(1, pcm(1)));
  assert.ok(!j.push(1, pcm(1)), 'a frame twice is kept once');
  assert.strictEqual(j.ms(24000), 120);
  assert.deepStrictEqual([j.take()[0], j.take()[0], j.take()[0]], [0, 1, 2]);
  assert.strictEqual(j.take(), null);
  assert.ok(!j.push(1, pcm(1)), 'a frame after its turn is late');
  assert.ok(!j.push(-1, pcm(1)) && !j.push(1.5, pcm(1)) && !j.push(4, new Int16Array(0)));
  assert.strictEqual(j.samples, 0);
});

test('a gap is waited for until the player is about to run dry', () => {
  const j = new H.Jitter();
  j.push(0, pcm(0));
  j.push(2, pcm(2));
  assert.strictEqual(j.take()[0], 0);
  assert.strictEqual(j.take(), null, 'seq 1 may still come');
  assert.strictEqual(j.take(true)[0], 2, 'given up on, the next one plays');
  assert.ok(!j.push(1, pcm(1)), 'and 1 is late now');
});

test('the first frame to play is the lowest that came, not the first to come', () => {
  const j = new H.Jitter();
  j.push(7, pcm(7));
  j.push(5, pcm(5));
  j.push(6, pcm(6));
  assert.deepStrictEqual([j.take()[0], j.take()[0], j.take()[0]], [5, 6, 7]);
});

test('a cut drops what waits and makes the rest of that voice late', () => {
  const j = new H.Jitter();
  for (const s of [10, 11, 12, 13]) j.push(s, pcm(s));
  j.take();
  j.cut();
  assert.strictEqual(j.samples, 0);
  assert.strictEqual(j.take(), null);
  assert.ok(!j.push(12, pcm(12)), 'still on its way when it was cut');
  assert.ok(j.push(14, pcm(14)), 'the next voice goes on counting');
  assert.strictEqual(j.take()[0], 14);
});

test('a PC that counts from 0 again after a long voice is followed', () => {
  const j = new H.Jitter();
  for (let s = 0; s < 80; s++) j.push(s, pcm(1, 10));
  while (j.take());
  j.cut();
  assert.ok(j.push(0, pcm(0)));
  assert.ok(j.push(1, pcm(1)));
  assert.deepStrictEqual([j.take()[0], j.take()[0]], [0, 1]);
});

test('the microphone goes down to 16 kHz in frames of 40 ms', () => {
  const d = new Downsampler(48000);
  const frames = [];
  // One second of a steady half, in the 128 sample blocks a worklet gets.
  for (let i = 0; i < 48000 / 128; i++) frames.push(...d.push(new Float32Array(128).fill(0.5)));
  assert.strictEqual(FRAME, 640);
  assert.strictEqual(frames.length, 25);
  assert.ok(frames.every((f) => f.length === 640 && f.every((v) => v === 16384)));
});

test('the resampler interpolates across block edges', () => {
  // A ramp at 44.1 kHz comes out as the same ramp, sampled 16000 times a second.
  const d = new Downsampler(44100);
  const out = [];
  const total = 44100;
  for (let at = 0; at < total; at += 128) {
    const n = Math.min(128, total - at);
    const block = Float32Array.from({ length: n }, (_, i) => (at + i) / total);
    for (const f of d.push(block)) out.push(...f);
  }
  assert.ok(out.length >= 15360, 'whole frames only');
  for (let k = 0; k < out.length; k += 97) {
    const want = (k * (44100 / 16000)) / total;
    assert.ok(Math.abs(out[k] / 0x7fff - want) < 0.0005, `sample ${k}`);
  }
  // Clipped, not wrapped.
  const loud = new Downsampler(16000).push(new Float32Array(700).fill(2))[0];
  assert.ok(loud.every((v) => v === 32767));
  const low = new Downsampler(16000).push(new Float32Array(700).fill(-2))[0];
  assert.ok(low.every((v) => v === -32768));
});

const C = require('../public/hireling-cube.js');

// Runs a cube from 0 to `to` seconds a sixtieth at a time, as a screen would.
function run(cube, from, to, voice = 0) {
  for (let t = from; t <= to + 1e-9; t += 1 / 60) cube.advance(t, voice);
}

test('the cube eases to each state as the PC orb does, and snaps a quarter turn on an action', () => {
  const c = new C.Cube(0, 'listening');
  run(c, 0, 3);
  assert.ok(Math.abs(c.spin - C.BASE_SPIN) < 1e-6 && Math.abs(c.bright - 0.55) < 0.01, 'at rest it turns once in thirty seconds');
  c.setMood('acting', 3);
  c.act(3);
  const to = c.snap.to;
  assert.ok(Math.abs(((to - C.DIAG) / C.QUARTER) % 1) < 1e-9 && to > c.yaw, 'the first turn ends corner on');
  run(c, 3, 3.3);
  assert.ok(Math.abs(c.yaw - to) < 1e-6, 'done in 260 ms');
  c.act(3.3);
  run(c, 3.3, 3.6);
  assert.ok(Math.abs(c.yaw - (to + C.QUARTER)) < 1e-6, 'each after it a quarter on');
  // The ink goes over to the state's colour.
  run(c, 3.6, 6);
  assert.deepStrictEqual(c.col.map(Math.round), [0x3d, 0xd6, 0x8c]);
  c.setMood('paused', 6);
  run(c, 6, 9);
  assert.ok(Math.abs(c.roll - (16 * Math.PI) / 180) < 0.01, 'paused leans');
  // A voice lights the strokes and swells it; silence lets it fall.
  c.setMood('hearing', 9);
  run(c, 9, 10, 1);
  assert.ok(c.scale > 1.05 && c.lit > 0.95);
  // Asleep it comes to rest corner on and dark, and then stands still.
  c.setMood('asleep', 10);
  assert.ok(!c.still());
  run(c, 10, 14);
  assert.ok(c.still());
  const f = c.frame();
  assert.strictEqual(f.faces.filter((x) => x.z > 0.06).length, 3, 'three faces show');
  assert.ok(f.outline.length >= 6 && f.facets.length > 6);
});

test('the edge band rests flat, ripples with the human and rolls with the Hireling', () => {
  const e = new C.Edge(0);
  const go = (mood, level, from, to) => {
    for (let t = from; t <= to; t += 1 / 60) e.advance(t, C.drive(mood, level));
  };
  go('listening', 0, 0, 3);
  assert.ok(!e.moving(), 'still at rest, so it costs nothing');
  assert.ok(Math.abs(e.depth(195, 390) - 5) < 0.01 && e.depth(0, 390) === 0, 'thin in the middle, nothing at the ends');
  assert.ok(Math.abs(e.rim() - 0.2) < 1e-6);
  go('speaking', 1, 3, 5);
  assert.ok(e.moving() && e.depth(195, 390) > 21 && e.depth(195, 390) <= C.TALLEST);
  assert.ok(e.rim() > 0.7);
  go('muted', 0, 5, 8);
  assert.ok(!e.moving() && e.rim() === 0, 'muted is dark');
});

test('the newest words that fit are the ones shown', () => {
  assert.strictEqual(C.tail('open the quest log', 40), 'open the quest log');
  assert.strictEqual(C.tail('one two three four five', 12), '\u2026four five');
});

test('loudness is the PC\'s: quiet speech already moves the cube, a shout fills it', () => {
  assert.strictEqual(H.loudness(new Int16Array(640), 8), 0);
  assert.ok(Math.abs(H.loudness(new Int16Array(640).fill(1638), 8) - Math.sqrt(0.05 * 8)) < 0.01);
  assert.strictEqual(H.loudness(new Int16Array(640).fill(30000), 8), 1);
});

test('the stone gets the view, the strokes and the fog the PC shader takes', () => {
  const c = new C.Cube(0, 'listening');
  run(c, 0, 2);
  const f = c.frame();
  // The view is a rotation: its rows are unit and square to each other.
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) assert.ok(Math.abs(dot(f.rot[i], f.rot[j]) - (i === j ? 1 : 0)) < 1e-9);
  assert.strictEqual(f.strokes.length, 30);
  assert.ok(Math.abs(f.strokes[0] - 0.55) < 0.01, 'every stroke lit at rest');
  assert.strictEqual(f.strokes[3], f.strokes[4], 'a rune of four repeats its last');
  assert.ok(f.fogT > 1.9 && Math.abs(f.fogAlpha - 1) < 1e-6, 'the fog drifts with the time');
  // Asleep the fog stands still, or a closed cube would draw for ever.
  c.setMood('asleep', 2);
  run(c, 2, 8);
  const at = c.fogT;
  run(c, 8, 9);
  assert.ok(c.still() && c.fogT === at);
  const p = C.place(C.SPRITES[0], 0, 1);
  assert.ok(Math.abs(p.alpha - 0.4 * 1.8 * 0.7) < 1e-9 && Math.abs(p.width - 4.2 * 1.15) < 1e-9);
  const s = C.fogSprite();
  assert.strictEqual(s.length, 128 * 128);
  assert.ok(s.some((v) => v > 100));
  for (let i = 0; i < 128; i++) assert.ok(s[i] === 0 && s[i * 128] === 0, 'nothing at its rim');
});
