// The Hireling's two faces as the PC draws them, for the phone: the rune
// cube (horadric-core cube.rs, the flat "stone" treatment) and the edge
// band (horadric-core edge.rs). Both are ported value for value, so the
// phone shows the same character: the same easing toward each state, the
// same colours, the same light. The cube is the PC's real stone, ray
// marched on the graphics card with its fog (orb/stone.hlsl, here as
// GLSL for WebGL2); the flat facets on a 2D canvas stay as the PC keeps
// them, for where the stone cannot be drawn or is not compiled yet.
// The simulation is pure and exported for the tests; drawing needs a
// canvas.
(function () {
  'use strict';

  const TAU = Math.PI * 2;
  const QUARTER = Math.PI / 2;
  const DIAG = Math.PI / 4;

  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  function sstep(a, b, x) {
    const t = clamp((x - a) / (b - a), 0, 1);
    return t * t * (3 - 2 * t);
  }
  // First order, so a part never goes past its target and swings back.
  const ease = (cur, to, dt, k) => cur + (to - cur) * (1 - Math.exp(-dt * k));
  const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  const hex = (h) => [(h >> 16) & 255, (h >> 8) & 255, h & 255];
  const css = (c, a = 1) => `rgba(${Math.round(clamp(c[0], 0, 255))},${Math.round(clamp(c[1], 0, 255))},${Math.round(clamp(c[2], 0, 255))},${a})`;

  // The shape

  // The faces as the website numbers them: the outward normal, the rune's
  // right and up, and which glyph is cut in it.
  const FACES = [
    { n: [1, 0, 0], u: [0, 0, 1], v: [0, 1, 0], g: 0 },
    { n: [-1, 0, 0], u: [0, 0, -1], v: [0, 1, 0], g: 3 },
    { n: [0, 1, 0], u: [1, 0, 0], v: [0, 0, -1], g: 1 },
    { n: [0, -1, 0], u: [1, 0, 0], v: [0, 0, 1], g: 5 },
    { n: [0, 0, 1], u: [-1, 0, 0], v: [0, 1, 0], g: 4 },
    { n: [0, 0, -1], u: [1, 0, 0], v: [0, 1, 0], g: 2 },
  ];

  // The stone's six runes: straight strokes from -1 to 1, y up.
  const GLYPHS = [
    [[0, -1, 0, 1], [0, 0.2, -0.62, 0.82], [0, 0.2, 0.62, 0.82], [-0.42, -0.5, 0.42, -0.5]],
    [[-0.6, 0.9, 0.6, -0.9], [0.6, 0.9, -0.6, -0.9], [-0.6, 0.9, 0.6, 0.9], [-0.6, -0.9, 0.6, -0.9]],
    [[-0.7, 1, -0.7, -1], [-0.7, 0.45, 0.7, 1], [-0.7, -0.15, 0.7, 0.4], [0.7, -1, 0.05, -0.45]],
    [[0, 1, 0.62, 0], [0.62, 0, 0, -1], [0, -1, -0.62, 0], [-0.62, 0, 0, 1], [0, 1, 0, -1]],
    [[-0.8, -0.7, 0, 0.9], [0, 0.9, 0.8, -0.7], [0.8, -0.7, -0.8, -0.7], [0, 0.9, 0, -0.2]],
    [[-0.7, 0.85, 0.7, 0.3], [0.7, 0.3, -0.7, -0.25], [-0.7, -0.25, 0.7, -0.8], [0, 1, 0, -1]],
  ];
  const GLYPH_S = 0.49;
  const BEV = 0.16;

  // The bevelled stone: 6 faces, 12 edge strips, 8 corner triangles.
  function facets() {
    const a = 1 - BEV;
    const pt = (ax, vals) => {
      const p = [0, 0, 0];
      for (let q = 0; q < 3; q++) p[ax[q]] = vals[q];
      return p;
    };
    const out = [];
    for (let i = 0; i < 3; i++) {
      for (const s of [-1, 1]) {
        const ax = [i, (i + 1) % 3, (i + 2) % 3];
        const n = [0, 0, 0];
        n[i] = s;
        out.push({ n, pts: [[a, a], [a, -a], [-a, -a], [-a, a]].map((c) => pt(ax, [s, c[0], c[1]])) });
      }
    }
    const r2 = Math.SQRT1_2;
    for (let i = 0; i < 3; i++) {
      const ax = [i, (i + 1) % 3, (i + 2) % 3];
      for (const si of [-1, 1]) {
        for (const sj of [-1, 1]) {
          const n = [0, 0, 0];
          n[i] = si * r2;
          n[ax[1]] = sj * r2;
          out.push({ n, pts: [pt(ax, [si, sj * a, a]), pt(ax, [si, sj * a, -a]), pt(ax, [si * a, sj, -a]), pt(ax, [si * a, sj, a])] });
        }
      }
    }
    const r3 = 1 / Math.sqrt(3);
    for (const sx of [-1, 1]) {
      for (const sy of [-1, 1]) {
        for (const sz of [-1, 1]) {
          out.push({ n: [sx * r3, sy * r3, sz * r3], pts: [[sx, sy * a, sz * a], [sx * a, sy, sz * a], [sx * a, sy * a, sz]] });
        }
      }
    }
    return out;
  }
  const FACETS = facets();

  // The light, fixed to the viewer: up, to the left and a little in
  // front, so a turning stone's facets brighten as they come round.
  const KEY = (() => {
    const k = [-0.55, 0.85, 0.35];
    const l = Math.sqrt(dot(k, k));
    return [k[0] / l, k[1] / l, k[2] / l];
  })();
  const BASALT_DARK = [8, 9, 11];
  const BASALT_LIGHT = [84, 87, 97];
  const RIM = [0x35, 0x39, 0x43];

  // One flat colour a facet: the faces part by tone alone, no gradient.
  function shade(n) {
    const t = 0.1 + 0.9 * Math.max(0, dot(n, KEY));
    return mix(BASALT_DARK, BASALT_LIGHT, t * t * 0.45 + t * 0.55);
  }

  // The convex hull, Andrew's walk.
  function hull(pts) {
    const p = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const lo = [];
    const hi = [];
    for (const q of p) {
      while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop();
      lo.push(q);
    }
    for (let i = p.length - 1; i >= 0; i--) {
      const q = p[i];
      while (hi.length >= 2 && cross(hi[hi.length - 2], hi[hi.length - 1], q) <= 0) hi.pop();
      hi.push(q);
    }
    hi.pop();
    lo.pop();
    return lo.concat(hi);
  }

  // The state

  // Horadric's lamp colours: blue is working, green doing, amber waiting
  // on you, red wrong, as on the tiles. Asleep is the phone's own: the
  // cube closed, which the PC never shows since its orb is then gone.
  const INK = {
    listening: hex(0x3db4ff),
    hearing: hex(0x3db4ff),
    thinking: hex(0x3db4ff),
    typing: hex(0x3db4ff),
    muted: hex(0x3db4ff),
    asleep: hex(0x3db4ff),
    acting: hex(0x3dd68c),
    speaking: hex(0x9a9cff),
    asking: hex(0xffb224),
    paused: hex(0x6e6882),
    error: hex(0xe5484d),
  };
  const ink = (mood) => INK[mood] || INK.listening;

  const BASE_SPIN = TAU / 30; // once round in thirty seconds: alive, never busy
  const PITCH = (25 * Math.PI) / 180; // seen a little from above, so it reads as a cube
  const PITCH_SWAY = (2 * Math.PI) / 180;
  const PITCH_SWAY_S = 9;
  const TUMBLE = TAU / 2.6;
  const SNAP_DUR = 0.26;
  const PAUSE_ROLL = (16 * Math.PI) / 180;
  // The PC steps at 240 a second to make its shots repeatable; half that
  // looks the same and costs a phone half as much.
  const STEP = 1 / 120;
  // A page that stood still (the loop stops while closed) is not caught
  // up step by step: nothing of it would be seen.
  const CATCH_UP = 0.5;
  // Asleep the runes are embers, under half of listening's light: the PC
  // shows no closed cube at all, and a dead grey die in the corner of a
  // phone would not say it is the Hireling's stone or that it can be woken.
  const EMBER = 0.3;
  // And its fog thin and still, as the PC's is when muted.
  const FOG_ASLEEP = 0.6;

  const diagAbove = (y) => DIAG + Math.ceil((y + 0.15 - DIAG) / QUARTER) * QUARTER;
  const nearestDiag = (y) => DIAG + Math.round((y - DIAG) / QUARTER) * QUARTER;
  // Out past the end and back: the snap's overshoot, a click you can see.
  function backOut(t) {
    const s = 1.4;
    const u = t - 1;
    return u * u * ((s + 1) * u + s) + 1;
  }

  class Cube {
    constructor(t, mood = 'listening') {
      Object.assign(this, {
        mood,
        since: t,
        clock: t,
        yaw: mood === 'asleep' ? DIAG : 0.9,
        spin: mood === 'asleep' ? 0 : BASE_SPIN,
        pitchX: 0,
        pitch: PITCH,
        roll: 0,
        tumble: 0,
        scale: 1,
        snap: null,
        snaps: 0,
        level: 0,
        col: ink(mood),
        bright: mood === 'asleep' ? EMBER : mood === 'muted' ? 0 : 0.55,
        lit: 1,
        dim: 0.4,
        // The fog: how fast it drifts, how thick it is, and its own time.
        fogSpeed: 1,
        fogAlpha: mood === 'asleep' ? FOG_ASLEEP : 1,
        fogT: 0,
      });
    }

    // Goes over to `mood` from `t`; every part eases from where it is.
    setMood(mood, t) {
      if (mood === this.mood) return;
      this.mood = mood;
      this.since = t;
      if (mood !== 'acting') {
        this.snap = null;
        this.snaps = 0;
      }
    }

    // An action just happened: a quarter turn, snapped. The first turns
    // to a corner facing the viewer, each after a quarter on.
    act(t) {
      if (this.mood !== 'acting') return;
      const from = this.snap ? this.snap.to : this.yaw;
      this.snap = { from: this.yaw, to: this.snaps === 0 ? diagAbove(this.yaw) : from + QUARTER, t0: t };
      this.snaps++;
    }

    // Runs the simulation up to `t`, `voice` the level heard or spoken.
    advance(t, voice) {
      if (t - this.clock > CATCH_UP) this.clock = t - CATCH_UP;
      while (this.clock + STEP <= t) {
        this.clock += STEP;
        this.step(STEP, voice);
      }
    }

    step(dt, voice) {
      const now = this.clock;
      const k = this.mood;
      const e = now - this.since;
      const l = k === 'hearing' ? voice : k === 'speaking' ? 0.85 * voice + (voice > 0 ? 0.1 : 0) : 0;
      // Quick to rise, slower to fall.
      this.level = ease(this.level, l, dt, l > this.level ? 30 : 9);
      const level = this.level;

      let spinT = BASE_SPIN;
      let rollT = 0;
      let scaleT = 1;
      let pitchT = 0;
      let hold = null;
      let brightT = 0.55;
      let litT = 1;
      let dimT = 0.4;
      let fogSpeedT = 1;
      let fogAlphaT = 1;
      switch (k) {
        case 'hearing':
          spinT = BASE_SPIN + (level * TAU) / 3;
          scaleT = 1 + 0.06 * level;
          brightT = 1;
          litT = level;
          dimT = 0.45;
          fogSpeedT = 1 + 1.5 * level;
          break;
        case 'thinking':
          brightT = 1;
          fogSpeedT = 2.2;
          fogAlphaT = 1.15;
          break;
        case 'acting':
          spinT = 0;
          brightT = 0.75;
          fogSpeedT = 1.6;
          break;
        case 'speaking':
          spinT = BASE_SPIN * 0.6;
          pitchT = 0.12 * level;
          brightT = 0.5 + 0.5 * level;
          fogSpeedT = 1.3;
          break;
        case 'asking':
          spinT = 0;
          hold = nearestDiag(this.yaw);
          brightT = 0.6 + 0.4 * (0.5 + 0.5 * Math.sin((TAU * e) / 1.6));
          break;
        case 'typing':
          spinT = 0;
          hold = nearestDiag(this.yaw);
          brightT = 0.75;
          break;
        case 'paused':
          spinT = 0;
          rollT = PAUSE_ROLL;
          brightT = 0.7;
          fogSpeedT = 0.25;
          fogAlphaT = 0.8;
          break;
        case 'muted':
          spinT = BASE_SPIN * 0.5;
          brightT = 0;
          fogSpeedT = 0.6;
          fogAlphaT = 0.6;
          break;
        case 'asleep':
          // Comes to rest corner on, the one pose that shows three faces,
          // since it then stands still until it is woken.
          spinT = 0;
          hold = nearestDiag(this.yaw);
          brightT = EMBER;
          fogSpeedT = 0.6;
          fogAlphaT = FOG_ASLEEP;
          break;
        case 'error':
          spinT = 0;
          brightT = 1;
          rollT = e < 1.2 ? 0.12 * Math.exp(-5 * e) * Math.sin(TAU * 7 * e) : 0;
          break;
        default:
      }

      if (k === 'acting') {
        if (this.snap) {
          const since = now - this.snap.t0;
          this.yaw = this.snap.from + (this.snap.to - this.snap.from) * backOut(clamp(since / SNAP_DUR, 0, 1));
          brightT = 0.75 + 0.25 * Math.exp(-5 * since);
        }
        this.spin = 0;
      } else if (hold !== null) {
        this.yaw = ease(this.yaw, hold, dt, 6);
        this.spin = 0;
      } else {
        this.spin = ease(this.spin, spinT, dt, k === 'hearing' ? 10 : 3);
        this.yaw += this.spin * dt;
      }
      // Kept small, so a cube up for hours turns as smoothly as at first.
      if (Math.abs(this.yaw) > 64 * TAU) {
        const wrap = Math.trunc(this.yaw / TAU) * TAU;
        this.yaw -= wrap;
        if (this.snap) {
          this.snap.from -= wrap;
          this.snap.to -= wrap;
        }
      }

      if (k === 'thinking') this.tumble += TUMBLE * dt;
      else {
        // Finishes the turn it is in, then stops upright.
        const tgt = Math.ceil(this.tumble / TAU - 1e-6) * TAU;
        if (this.tumble < tgt) this.tumble = Math.min(tgt, this.tumble + Math.min(TUMBLE, (tgt - this.tumble) * 4 + 0.4) * dt);
      }
      if (this.tumble > 64 * TAU) this.tumble -= Math.trunc(this.tumble / TAU) * TAU;
      this.roll = k === 'error' ? rollT : ease(this.roll, rollT, dt, 6);
      this.scale = ease(this.scale, scaleT, dt, 14);
      this.pitchX = ease(this.pitchX, pitchT, dt, 12);
      // Asleep it is a picture: the breath would move a cube nobody draws.
      const sway = k === 'asleep' ? 0 : Math.sin(((now % PITCH_SWAY_S) * TAU) / PITCH_SWAY_S) * PITCH_SWAY;
      this.pitch = PITCH + this.pitchX + sway;

      this.col = mix(this.col, ink(k), 1 - Math.exp(-dt * 5));
      this.bright = ease(this.bright, brightT, dt, k === 'acting' || k === 'speaking' ? 18 : 5);
      this.lit = k === 'hearing' ? level : ease(this.lit, litT, dt, 6);
      this.dim = ease(this.dim, dimT, dt, 6);

      this.fogSpeed = ease(this.fogSpeed, fogSpeedT, dt, 1.5);
      this.fogAlpha = ease(this.fogAlpha, fogAlphaT, dt, 1.5);
      // Held still while muted, as on the PC, and asleep, where a
      // drifting haze would keep a closed cube drawing for ever.
      if (k !== 'muted' && k !== 'asleep') this.fogT += dt * this.fogSpeed;
    }

    // The view: a point of the cube's space to the eye's (x right, y up,
    // z toward the eye), from the yaw and the pitch, then the tumble
    // about the eye's across axis and the roll about its line of sight.
    view() {
      const cy = Math.cos(this.yaw);
      const sy = Math.sin(this.yaw);
      const cp = Math.cos(this.pitch);
      const sp = Math.sin(this.pitch);
      const ro = [cp * sy, sp, -cp * cy];
      const fw = [-ro[0], -ro[1], -ro[2]];
      const rl = Math.hypot(fw[2], fw[0]);
      const rt = [fw[2] / rl, 0, -fw[0] / rl];
      const up = [fw[1] * rt[2] - fw[2] * rt[1], fw[2] * rt[0] - fw[0] * rt[2], fw[0] * rt[1] - fw[1] * rt[0]];
      const ct = Math.cos(this.tumble);
      const st = Math.sin(this.tumble);
      const cr = Math.cos(this.roll);
      const sr = Math.sin(this.roll);
      return (p) => {
        const x = dot(p, rt);
        const y = dot(p, up);
        const z = dot(p, ro);
        const y1 = y * ct - z * st;
        const z1 = y * st + z * ct;
        return [x * cr - y1 * sr, x * sr + y1 * cr, z1];
      };
    }

    // Everything to draw now, in half edges about the cube's middle, y up.
    frame() {
      const tv = this.view();
      const faces = FACES.map((f) => {
        const n = tv(f.n);
        return { z: n[2], n, u: tv(f.u), v: tv(f.v), g: f.g, col: shade(n) };
      });
      const shown = [];
      const all = [];
      for (const f of FACETS) {
        const n = tv(f.n);
        const pts = f.pts.map((p) => {
          const q = tv(p);
          return [q[0], q[1]];
        });
        for (const p of pts) all.push(p);
        if (n[2] > 1e-4) shown.push({ col: shade(n), pts });
      }
      const k = { col: this.col, bright: this.bright, lit: this.lit, dim: this.dim };
      // The view as a matrix, row by row, which the stone's shader turns
      // its rays by, and every stroke's brightness, five a glyph: a rune
      // of four repeats its last.
      const cols = [tv([1, 0, 0]), tv([0, 1, 0]), tv([0, 0, 1])];
      const rot = [0, 1, 2].map((r) => [cols[0][r], cols[1][r], cols[2][r]]);
      const strokes = new Float32Array(30);
      GLYPHS.forEach((g, gi) => {
        for (let i = 0; i < 5; i++) strokes[gi * 5 + i] = strokeBright(k, Math.min(i, g.length - 1), g.length);
      });
      return { scale: this.scale, faces, facets: shown, outline: hull(all), ink: k, rot, strokes, fogT: this.fogT, fogAlpha: this.fogAlpha };
    }

    // Whether the next frame would look like this one: only asleep, once
    // every part has come to rest, the ink's colour too.
    still() {
      return this.mood === 'asleep' && Math.abs(this.bright - EMBER) < 0.004 && Math.abs(this.yaw - nearestDiag(this.yaw)) < 0.002 && Math.abs(this.roll) < 0.002 && this.tumble >= Math.ceil(this.tumble / TAU - 1e-6) * TAU && Math.abs(this.scale - 1) < 0.001 && this.col.every((c, i) => Math.abs(c - INK.asleep[i]) < 1) && Math.abs(this.fogAlpha - FOG_ASLEEP) < 0.01;
    }
  }

  // The brightness of stroke `i` of `n`: hearing lights a rune's strokes
  // one by one with the voice.
  function strokeBright(k, i, n) {
    const lit = clamp(k.lit * n - i, 0, 1);
    return k.bright * (k.dim + (1 - k.dim) * lit);
  }

  // The dark cut a stroke sits in and its bright core. Unlit, both stay
  // the stone's own dark: a rune cut, not lit.
  function cut(k, face, vis, br) {
    const deadCore = mix(face, [0, 0, 0], 0.35);
    return [mix(mix([4, 4, 5], face, 1 - vis), mix(k.col, [0, 0, 0], 0.5), br), mix(mix(deadCore, face, 1 - vis), mix(k.col, [255, 255, 255], 0.12 * br), br)];
  }

  const CUT_W = 2.4;
  const CORE_W = 1.05;
  const HALF = 23; // the PC's half edge, which the stroke widths are given at

  // The cube on `g`, its middle at (cx, cy), `half` pixels to the half
  // edge; `px` is the thinnest line that does not break up.
  function drawCube(g, frame, cx, cy, half, px = 1) {
    const h = half * frame.scale;
    const k = half / HALF;
    const wide = (w) => Math.max(px, w * k);
    g.lineCap = 'round';
    g.lineJoin = 'round';
    const path = (pts) => {
      g.beginPath();
      pts.forEach((p, i) => (i ? g.lineTo(cx + p[0] * h, cy - p[1] * h) : g.moveTo(cx + p[0] * h, cy - p[1] * h)));
      g.closePath();
    };
    for (const f of frame.facets) {
      path(f.pts);
      // Stroked in its own colour, so no hairline of what is behind
      // shows between two facets.
      g.fillStyle = g.strokeStyle = css(f.col);
      g.lineWidth = wide(0.5);
      g.fill();
      g.stroke();
    }
    path(frame.outline);
    g.strokeStyle = css(RIM);
    g.lineWidth = wide(1);
    g.stroke();
    for (const f of frame.faces) {
      if (f.z < 0.06) continue;
      const vis = sstep(0.06, 0.35, f.z);
      const strokes = GLYPHS[f.g];
      const at = (x, y) => [cx + (x * f.u[0] * GLYPH_S + y * f.v[0] * GLYPH_S + f.n[0]) * h, cy - (x * f.u[1] * GLYPH_S + y * f.v[1] * GLYPH_S + f.n[1]) * h];
      strokes.forEach((s, i) => {
        const br = strokeBright(frame.ink, i, strokes.length) * vis;
        const [dark, core] = cut(frame.ink, f.col, vis, br);
        const a = at(s[0], s[1]);
        const b = at(s[2], s[3]);
        for (const [col, w] of [[dark, CUT_W], [core, CORE_W]]) {
          g.beginPath();
          g.moveTo(a[0], a[1]);
          g.lineTo(b[0], b[1]);
          g.strokeStyle = css(col);
          g.lineWidth = wide(w);
          g.stroke();
        }
      });
    }
  }

  // The edge band

  const TAPER = 0.38; // the share of the width, at each end, the band sinks into the edge over
  const REST = 5;
  const MUTED = 2;
  const SWELL = 16;
  const OWN = 34;
  const HUMAN = 16;
  const BUSY = 9;
  const ASK = 9;
  const TALLEST = REST + SWELL + OWN + BUSY;
  const RIM_REST = 0.2;
  const RIM_VOICE = 0.5;
  const RIM_TURN = 0.08;
  const RIM_BUSY = 0.25;
  const RIM_ASK = 0.3;
  const RIM_MOST = 0.8;
  const RIM_PULSE_S = 2.6;
  const RIM_FALL = 4;
  const RIM_GLOW = 0.45;
  const HUMAN_TURN = 20;
  const OWN_TURN = -40;
  // The Hireling's waves are long and slow, so they roll; the human's are
  // short and quick, so they tremble. That tells the two apart at a glance.
  const OWN_WAVES = [[430, 0.42], [270, -0.27]];
  const HUMAN_WAVES = [[46, 2.3], [29, -3.1]];
  const BUSY_APART = 520;
  const BUSY_SPEED = 70;
  const ASK_S = 1.8;
  const HUMAN_S = 0.07;
  const OWN_S = 0.16;
  const PART_S = 0.3;

  // Smootherstep, so at the tip the value, slope and bend are all
  // nothing and the outline slides out of the edge with no visible start.
  function taper(x, width) {
    if (width <= 0) return 1;
    const u = clamp(x / width, 0, 1);
    const s = (v) => {
      const w = clamp(v / TAPER, 0, 1);
      return w * w * w * (w * (6 * w - 15) + 10);
    };
    return s(u) * s(1 - u);
  }
  const lean = (x, width) => (width > 0 ? 0.35 + 0.65 * Math.sin(Math.PI * clamp(x / width, 0, 1)) : 1);

  // `c` with its hue turned by `degrees`, as CSS's hue-rotate.
  function hueTurn(c, degrees) {
    const r = (degrees * Math.PI) / 180;
    const s = Math.sin(r);
    const k = Math.cos(r);
    const m = [
      [0.299 + 0.701 * k + 0.168 * s, 0.587 - 0.587 * k + 0.33 * s, 0.114 - 0.114 * k - 0.497 * s],
      [0.299 - 0.299 * k - 0.328 * s, 0.587 + 0.413 * k + 0.035 * s, 0.114 - 0.114 * k + 0.292 * s],
      [0.299 - 0.3 * k + 1.25 * s, 0.587 - 0.588 * k - 1.05 * s, 0.114 + 0.886 * k - 0.203 * s],
    ];
    return m.map((row) => clamp(row[0] * c[0] + row[1] * c[1] + row[2] * c[2], 0, 255));
  }

  // What moves the band, from what the cube would show.
  function drive(mood, level) {
    const l = clamp(level, 0, 1);
    return {
      muted: mood === 'muted' || mood === 'asleep',
      human: mood === 'hearing' ? l : 0,
      own: mood === 'speaking' ? l : 0,
      speaking: mood === 'speaking',
      busy: mood === 'thinking' || mood === 'acting',
      asking: mood === 'asking',
      ink: ink(mood),
    };
  }

  class Edge {
    constructor(t) {
      Object.assign(this, { at: t, base: MUTED, human: 0, own: 0, swell: 0, busy: 0, asking: 0, ink: ink('listening'), settled: false });
    }

    advance(t, d) {
      const dt = clamp(t - this.at, 0, 0.1);
      this.at = t;
      let settled = true;
      const go = (v, goal, over, near) => {
        const next = v + (goal - v) * (1 - Math.exp(-dt / over));
        const out = Math.abs(goal - next) < near ? goal : next;
        if (out !== goal) settled = false;
        return out;
      };
      this.base = go(this.base, d.muted ? MUTED : REST, PART_S, 0.01);
      this.human = go(this.human, d.human, HUMAN_S, 0.002);
      this.own = go(this.own, d.own, OWN_S, 0.002);
      this.swell = go(this.swell, d.speaking ? 1 : 0, PART_S, 0.002);
      this.busy = go(this.busy, d.busy && !d.muted ? 1 : 0, PART_S, 0.002);
      this.asking = go(this.asking, d.asking ? 1 : 0, PART_S, 0.002);
      this.ink = this.ink.map((c, i) => go(c, d.ink[i], PART_S, 0.5));
      this.settled = settled;
    }

    // False at rest, so a still band costs nothing.
    moving() {
      return !this.settled || this.human > 0 || this.own > 0 || this.busy > 0 || this.asking > 0;
    }

    voices(x, width) {
      const t = this.at;
      const waves = (set) => {
        const w = (p) => 0.5 + 0.5 * Math.sin(TAU * (x / p[0] - t * p[1]));
        return 0.6 * w(set[0]) + 0.4 * w(set[1]);
      };
      return [this.human * waves(HUMAN_WAVES), lean(x, width) * this.own * waves(OWN_WAVES)];
    }

    breath() {
      return 0.5 - 0.5 * Math.cos((TAU * this.at) / ASK_S);
    }

    // How far the black reaches at `x` along an edge `width` wide.
    depth(x, width) {
      const [human, own] = this.voices(x, width);
      const hump = 0.5 + 0.5 * Math.sin((TAU * (x - this.at * BUSY_SPEED)) / BUSY_APART);
      // The humps squared, so they stand apart with flat edge between.
      const d = this.base + lean(x, width) * this.swell * SWELL + own * OWN + human * HUMAN + this.busy * BUSY * hump * hump + this.asking * ASK * this.breath();
      return clamp(taper(x, width) * d, 0, TALLEST);
    }

    // The rim's colour at `x`: the mood's ink, its hue turned as far as
    // the voices lift the outline there, so the colour rides the sound.
    shade(x, width) {
      const [human, own] = this.voices(x, width);
      const turn = taper(x, width) * (human * HUMAN_TURN + own * OWN_TURN);
      return Math.abs(turn) < 0.05 ? this.ink : hueTurn(this.ink, turn);
    }

    // Faint at rest, up with whichever voice is heard, a slow pulse while
    // working, the breath of a question, dark when muted.
    rim() {
      const awake = clamp((this.base - MUTED) / (REST - MUTED), 0, 1);
      const pulse = 0.5 - 0.5 * Math.cos((TAU * this.at) / RIM_PULSE_S);
      const lit = RIM_REST + RIM_VOICE * Math.max(this.human, this.own) + RIM_TURN * this.swell + RIM_BUSY * this.busy * pulse + RIM_ASK * this.asking * this.breath();
      return awake * Math.min(lit, RIM_MOST);
    }
  }

  // The band on `g`, `width` by `height`. The PC hangs it from the top of
  // the monitor; here it rises from the bottom of the canvas, the top
  // edge of the black the Hireling stands on.
  function drawEdge(g, edge, width, height) {
    const STEP_X = 3;
    g.clearRect(0, 0, width, height);
    const pts = [];
    for (let x = 0; x <= width; x += STEP_X) pts.push([x, height - edge.depth(x, width)]);
    pts.push([width, height - edge.depth(width, width)]);
    g.beginPath();
    g.moveTo(0, height);
    for (const p of pts) g.lineTo(p[0], p[1]);
    g.lineTo(width, height);
    g.closePath();
    g.fillStyle = '#000';
    g.fill();
    const rim = edge.rim();
    if (rim <= 0.004) return;
    g.lineCap = 'butt';
    for (let i = 0; i + 1 < pts.length; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      const mid = (a[0] + b[0]) / 2;
      const alpha = rim * taper(mid, width);
      if (alpha <= 0.004) continue;
      const col = edge.shade(mid, width);
      // The line, and its light falling off within a few pixels: the
      // edge of the dark faintly lit, not a glow over the page.
      for (const [dy, w, part] of [[0, 1, 1], [-1.5, 2, RIM_GLOW * 0.5], [-RIM_FALL + 1, 2, RIM_GLOW * 0.2]]) {
        g.beginPath();
        g.moveTo(a[0], a[1] + dy);
        g.lineTo(b[0] + 0.5, b[1] + dy);
        g.strokeStyle = css(col, alpha * part);
        g.lineWidth = w;
        g.stroke();
      }
    }
  }

  // The end of `text` in at most `most` characters, from a word's start
  // when one is in reach: the newest words are what the human looks for.
  function tail(text, most) {
    const chars = Array.from(String(text).split(/\s+/).filter(Boolean).join(' '));
    if (chars.length <= most) return chars.join('');
    const cut = chars.slice(chars.length - (most - 1)).join('');
    const i = cut.indexOf(' ');
    return '…' + (i >= 0 && i + 1 < cut.length ? cut.slice(i + 1) : cut);
  }

  // The real stone

  // The PC's stone (orb/stone.hlsl), ray marched on the graphics card,
  // translated line for line to GLSL ES 3.00: the same box, roughness,
  // chips and seed, the same raking key light and cold rim, the runes
  // cut in and burning only in their cuts. Only the language differs:
  // lerp is mix, frac is fract, and a smoothstep the PC writes with its
  // edges turned round is written the other way up, which GLSL wants.
  const STONE_FS = `#version 300 es
precision highp float;
precision highp int;
// The view, row by row: a point p of the stone is at eye x, y, z
// dot(R0, p), dot(R1, p), dot(R2, p). Eye z points at the viewer.
uniform vec3 R0;
uniform vec3 R1;
uniform vec3 R2;
// The state's colour, linear.
uniform vec3 Light;
// x: the stone's units a texel; y: texels across; z: time, seconds;
// w: how much more light the stone takes than the website's.
uniform vec4 View;
// x: fog at the foot, 0 to 1; y: the backdrop's brightness, 0 to 1;
// z: fog time; w: the rune cut's half width.
uniform vec4 Look;
// Where the stone's square starts on the canvas, in pixels.
uniform vec2 Origin;
// The brightness of stroke i of glyph g at g * 5 + i, 0 to 1.
uniform float Strokes[30];
out vec4 outColor;

const float ROUGH = 100.0 / 60.0;
const float CHIPS = 40.0 / 55.0;
const float SEED = 11.0 * 3.7;
const vec3 FOG = vec3(70.0, 74.0, 84.0) / 255.0;

const vec4 SEG[30] = vec4[30](
  vec4(0, -1, 0, 1), vec4(0, .2, -.62, .82), vec4(0, .2, .62, .82), vec4(-.42, -.5, .42, -.5), vec4(-.42, -.5, .42, -.5),
  vec4(-.6, .9, .6, -.9), vec4(.6, .9, -.6, -.9), vec4(-.6, .9, .6, .9), vec4(-.6, -.9, .6, -.9), vec4(-.6, -.9, .6, -.9),
  vec4(-.7, 1, -.7, -1), vec4(-.7, .45, .7, 1), vec4(-.7, -.15, .7, .4), vec4(.7, -1, .05, -.45), vec4(.7, -1, .05, -.45),
  vec4(0, 1, .62, 0), vec4(.62, 0, 0, -1), vec4(0, -1, -.62, 0), vec4(-.62, 0, 0, 1), vec4(0, 1, 0, -1),
  vec4(-.8, -.7, 0, .9), vec4(0, .9, .8, -.7), vec4(.8, -.7, -.8, -.7), vec4(0, .9, 0, -.2), vec4(0, .9, 0, -.2),
  vec4(-.7, .85, .7, .3), vec4(.7, .3, -.7, -.25), vec4(-.7, -.25, .7, -.8), vec4(0, 1, 0, -1), vec4(0, 1, 0, -1)
);

float sat(float x) { return clamp(x, 0.0, 1.0); }

float h31(vec3 p) {
  p = fract(p * .3183099 + .1);
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}

float vnoise(vec3 x) {
  vec3 i = floor(x), f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(h31(i), h31(i + vec3(1, 0, 0)), f.x), mix(h31(i + vec3(0, 1, 0)), h31(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(h31(i + vec3(0, 0, 1)), h31(i + vec3(1, 0, 1)), f.x), mix(h31(i + vec3(0, 1, 1)), h31(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}

// How much of an octave of freq to keep: none when its grain is under
// about two texels, where it could only shimmer.
float lod(float freq) {
  return smoothstep(2.0, 4.0, 1.0 / (freq * View.x));
}

float fbm(vec3 p, float freq) {
  float a = .5, s = 0.0;
  for (int i = 0; i < 5; i++) {
    float w = lod(freq);
    if (w > 0.0) s += a * mix(.5, vnoise(p), w);
    else s += a * .5;
    p = p * 2.03 + vec3(1.7, 9.2, 3.1);
    a *= .5;
    freq *= 2.03;
  }
  return s;
}

float ridged(vec3 p, float freq) {
  float a = .5, s = 0.0;
  for (int i = 0; i < 4; i++) {
    float w = lod(freq);
    if (w > 0.0) {
      float n = 1.0 - abs(vnoise(p) * 2.0 - 1.0);
      s += a * mix(.37, n * n, w);
    } else s += a * .37;
    p = p * 2.1 + 3.3;
    a *= .5;
    freq *= 2.1;
  }
  return s;
}

float seg(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a, ba = b - a;
  float h = sat(dot(pa, ba) / dot(ba, ba));
  return length(pa - ba * h);
}

// The face a point is nearest: 0 +x, 1 -x, 2 +y, 3 -y, 4 +z, 5 -z.
int faceOf(vec3 p) {
  vec3 a = abs(p);
  if (a.y >= a.x && a.y >= a.z) return p.y > 0.0 ? 2 : 3;
  if (a.x >= a.z) return p.x > 0.0 ? 0 : 1;
  return p.z > 0.0 ? 4 : 5;
}

// Distance, in the plane of the nearest face, to that face's rune, and
// which stroke is nearest, as g * 5 + i.
vec2 runeD(vec3 p) {
  int f = faceOf(p);
  vec2 uv;
  if (f == 2 || f == 3) uv = vec2(p.x, -p.z * sign(p.y));
  else if (f == 0 || f == 1) uv = vec2(p.z * sign(p.x), p.y);
  else uv = vec2(-p.x * sign(p.z), p.y);
  int g = f == 0 ? 0 : f == 2 ? 1 : f == 5 ? 2 : f == 1 ? 3 : f == 4 ? 4 : 5;
  const float s = .46;
  uv /= s;
  float d = 1e3, at = 0.0;
  for (int i = 0; i < 5; i++) {
    vec4 k = SEG[g * 5 + i];
    float di = seg(uv, k.xy, k.zw);
    if (di < d) { d = di; at = float(g * 5 + i); }
  }
  return vec2(d * s, at);
}

// The stone's distance and the rune's at p.
vec2 map(vec3 p) {
  vec3 q = abs(p) - .8;
  float box = length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0) - .14;
  // Far from the stone its roughness cannot matter: the plain box will do.
  if (box > .3) return vec2(box, 1.0);
  vec3 a = abs(p);
  float mx = max(a.x, max(a.y, a.z)), mn = min(a.x, min(a.y, a.z)), md = a.x + a.y + a.z - mx - mn;
  float edge = smoothstep(.55, .92, md);
  vec3 s = p + SEED;
  float d = box;
  d += (fbm(s * 1.4, 1.4) - .5) * .08 * ROUGH;
  d += (ridged(s * 3.6, 3.6) - .35) * .028 * ROUGH;
  float fine = lod(14.0);
  if (fine > 0.0) d += (vnoise(s * 14.0) - .5) * .006 * ROUGH * fine;
  if (edge > 0.0) d += edge * max(0.0, fbm(s * 2.6 + 11.0, 2.6) - .45) * .45 * CHIPS;
  float r = runeD(p).x;
  float W = Look.w;
  d += (1.0 - smoothstep(W * .5, W, r)) * .085;
  return vec2(d, r);
}

vec3 aces(vec3 x) {
  return clamp((x * (2.51 * x + .03)) / (x * (2.43 * x + .59) + .14), 0.0, 1.0);
}

void main() {
  float u = View.x;
  float mid = View.y * .5;
  vec2 e = (gl_FragCoord.xy - Origin - mid) * u;
  vec3 ro = e.x * R0 + e.y * R1 + 3.0 * R2;
  vec3 rd = -R2;
  // Fixed to the viewer: up and left and a little in front, and a cold
  // rim from behind on the right.
  vec3 key = normalize(-.55 * R0 + .85 * R1 + .35 * R2);
  vec3 rim = normalize(.75 * R0 + .35 * R1 - .7 * R2);

  // Only through the box that holds the stone, and from where it enters.
  vec3 bi = 1.0 / rd;
  vec3 b1 = (-1.1 - ro) * bi, b2 = (1.1 - ro) * bi;
  vec3 blo = min(b1, b2), bhi = max(b1, b2);
  float t = max(max(blo.x, blo.y), blo.z), tEnd = min(min(bhi.x, bhi.y), bhi.z);
  outColor = vec4(0.0);
  if (!(t < tEnd)) return;

  // One loop does it all, a phase at a time: the march (0), then at the
  // hit its normal (1), occlusion (2) and shadow (3).
  float eps = .04 * u;
  float nStep = max(.0024, .7 * u);
  bool hit = false;
  int phase = 0, k = 0;
  vec3 p = vec3(0.0), n = vec3(0.0), ev = vec3(0.0);
  float dMin = 1e3, tMin = t, cover = 1.0;
  float ao = 0.0, aw = 1.0, ah = 0.0, sh = 1.0, st = .02;
  for (int i = 0; i < 240; i++) {
    vec3 q;
    if (phase == 0) q = ro + rd * t;
    else if (phase == 1) {
      ev = .5773 * (2.0 * vec3(float(((k + 3) >> 1) & 1), float((k >> 1) & 1), float(k & 1)) - 1.0);
      q = p + ev * nStep;
    }
    else if (phase == 2) { ah = .025 * float(k); q = p + n * ah; }
    else q = p + n * .004 + key * st;
    vec2 m = map(q);
    float d = m.x;
    if (phase == 0) {
      if (d < dMin) { dMin = d; tMin = t; }
      if (d < eps) { hit = true; p = q; phase = 1; k = 0; }
      else {
        // The rune cuts are steep: step carefully near them.
        t += d * (m.y < .1 ? .25 : .6);
        if (t > tEnd || i >= 160) {
          // Passed within half a texel: the stone covers that part of
          // it, shaded where it came closest.
          cover = sat(.5 - dMin / u);
          if (cover <= 0.0) break;
          hit = true; p = ro + rd * tMin; phase = 1; k = 0;
        }
      }
    }
    else if (phase == 1) {
      n += ev * d;
      k++;
      if (k == 4) { n = normalize(n); phase = 2; k = 1; }
    }
    else if (phase == 2) {
      ao += aw * (ah - d);
      aw *= .6;
      k++;
      if (k > 5) { ao = sat(1.0 - 6.5 * ao); phase = 3; k = 0; }
    }
    else {
      sh = min(sh, 7.0 * d / st);
      st += clamp(d, .01, .15);
      if (sh < .002 || st > 4.0) break;
      k++;
      if (k >= 16) break;
    }
  }
  if (!hit) return;
  if (phase < 3) { n = normalize(n + 1e-6); ao = 1.0; }
  sh = sat(sh);

  vec2 rr = runeD(p);
  float r = rr.x;
  float b = Strokes[int(rr.y)];
  float W = Look.w;
  float inCut = 1.0 - smoothstep(W * .45, W, r);
  float tone = fbm((p + SEED) * 7.0, 7.0);
  // Basalt, near black, with a faint mineral fleck.
  vec3 alb = vec3(.011, .011, .013) * (.55 + .9 * tone) * View.w;
  float fl = lod(60.0);
  float fleck = 0.0;
  if (fl > 0.0) fleck = smoothstep(.74, .92, vnoise((p + SEED) * 60.0)) * fl;
  // A stone in a dark room: a low raking key so every crag throws its
  // shadow, a cold thin rim at the grazing edges to part it from the
  // dark behind, little from below.
  float nk = dot(n, key);
  float dif = mix(max(nk, 0.0), max((nk + .25) / 1.25, 0.0), .3);
  float graze = pow(1.0 - max(dot(n, -rd), 0.0), 3.0);
  float rimL = graze * max(dot(n, rim), 0.0) * (1.0 + .6 * (1.0 - Look.y));
  float sky = .5 + .5 * dot(n, R1);
  vec3 hv = normalize(key - rd);
  float rough = mix(.3, .85, tone);
  float spec = pow(max(dot(n, hv), 0.0), mix(70.0, 14.0, rough)) * mix(.1, .025, rough);
  vec3 col = alb * (vec3(1.0, .93, .84) * 1.8 * dif * sh
                  + vec3(.5, .6, .88) * 2.6 * rimL * ao
                  + vec3(.45, .5, .62) * .1 * sky * ao * ao);
  col += vec3(1.0, .95, .88) * spec * (1.0 + fleck * 5.0) * sh * (1.0 - inCut);

  // The runes: lit only in their cuts, by the stroke's own brightness,
  // hot along the middle, the walls catching the floor's light, the heat
  // crawling slowly along. Unlit, a cut is only a dark groove.
  vec3 L = Light;
  float flick = .65 + .7 * vnoise(p * 9.0 + SEED + vec3(0.0, View.z * .7, View.z * .3));
  float core = 1.0 - smoothstep(0.0, W * .65, r);
  float burn = .02 + .98 * b;
  col += L * alb * ao * 24.0 * exp(-r * 20.0) * b;
  col += L * (inCut * 1.4 + core * core * 4.5) * flick * burn;
  col = mix(col, vec3(1.0, .93, .8) * L * 2.2, core * core * core * .2 * b);

  col = aces(col);
  col = pow(col, vec3(1.0 / 2.2));
  // Its foot sinks into the fog bank, which drifts as the fog does.
  float foot = 1.0 - smoothstep(-1.2, -.25, e.y);
  float drift = vnoise(vec3(e.x * 2.2 + Look.z * .25, e.y * 3.0, Look.z * .15 + 5.0));
  col = mix(col, FOG, Look.x * foot * (.4 + .6 * drift) * .7);
  outColor = vec4(col * cover, cover);
}`;

  // One triangle over the whole viewport, which is the stone's square.
  const STONE_VS = `#version 300 es
void main() {
  vec2 uv = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(uv * 2.0 - 1.0, 0.0, 1.0);
}`;

  // A fog sprite: the one soft bitmap, turned, sized and faded.
  const FOG_VS = `#version 300 es
uniform vec4 Box; // middle x and y, width, turn, in the canvas's own units, y down
uniform vec2 Size;
out vec2 uv;
void main() {
  vec2 q = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)) - .5;
  float c = cos(Box.w), s = sin(Box.w);
  vec2 p = Box.xy + vec2(q.x * c - q.y * s, q.x * s + q.y * c) * Box.z;
  uv = q + .5;
  gl_Position = vec4(p.x / Size.x * 2.0 - 1.0, 1.0 - p.y / Size.y * 2.0, 0.0, 1.0);
}`;
  const FOG_FS = `#version 300 es
precision mediump float;
uniform sampler2D Tex;
uniform float Alpha;
in vec2 uv;
out vec4 outColor;
void main() {
  float a = texture(Tex, uv).r * Alpha;
  outColor = vec4(vec3(70.0, 74.0, 84.0) / 255.0 * a, a);
}`;

  // Four large sprites behind the cube and three fainter ones in front,
  // low at its foot: back, middle x and y in half edges, orbit and its
  // speed, width, turn a unit of fog time, opacity, phase.
  const SPRITES = [
    [true, -0.7, 0.1, 0.5, 0.09, 4.2, 0.06, 0.4, 0],
    [true, 0.8, -0.2, 0.6, -0.07, 3.8, -0.09, 0.36, 1.7],
    [true, 0.1, 0.6, 0.4, 0.11, 3.4, 0.12, 0.3, 3.1],
    [true, -0.2, -0.5, 0.7, -0.05, 4.4, -0.05, 0.34, 4.4],
    [false, -0.9, -1.15, 0.6, 0.08, 3.0, 0.1, 0.16, 0.9],
    [false, 0.7, -1.25, 0.5, -0.1, 2.8, -0.08, 0.14, 2.6],
    [false, 0.0, -1.4, 0.7, 0.06, 3.4, 0.05, 0.12, 5.2],
  ].map(([back, ox, oy, orbit, w, size, rot, a, ph]) => ({ back, ox, oy, orbit, w, size, rot, a, ph }));
  const FOG_STRENGTH = 1.8;
  const FOG_GROW = 1.15;
  const FOG_PX = 128;

  // Where sprite `s` is at fog time `t`, `alpha` the fog's opacity now:
  // its middle and width in half edges (y up), its turn and its opacity.
  // The page behind is always dark, so the PC's thinning over a light
  // window has nothing to do here.
  function place(s, t, alpha) {
    const wave = (k, ph) => Math.sin(t * k + ph);
    const ang = s.ph + t * s.w * 2.4;
    return {
      at: [s.ox + Math.cos(ang) * s.orbit, s.oy + Math.sin(ang * 0.8) * s.orbit * 0.5 + wave(0.2, s.ph) * 0.15],
      width: s.size * FOG_GROW * (1 + 0.08 * wave(0.3, s.ph)),
      angle: (((s.ph + t * s.rot) % TAU) + TAU) % TAU,
      alpha: clamp(s.a * FOG_STRENGTH * alpha * (0.7 + 0.3 * wave(0.45, s.ph * 2)), 0, 1),
    };
  }

  // The sprite's opacity, row by row, 0 to 255: soft noise in a falloff
  // that is nothing at its rim, so no edge shows over any page.
  function fogSprite() {
    const n = FOG_PX;
    const hash = (v) => {
      const x = Math.sin(v * 127.1 + 311.7) * 43758.5453;
      return x - Math.floor(x);
    };
    const hh = (a, b) => hash(a * 57.3 + b * 113.1 + 7);
    const vn = (x, y) => {
      const ix = Math.floor(x);
      const iy = Math.floor(y);
      let fx = x - ix;
      let fy = y - iy;
      fx = fx * fx * (3 - 2 * fx);
      fy = fy * fy * (3 - 2 * fy);
      return (hh(ix, iy) * (1 - fx) + hh(ix + 1, iy) * fx) * (1 - fy) + (hh(ix, iy + 1) * (1 - fx) + hh(ix + 1, iy + 1) * fx) * fy;
    };
    const out = new Uint8Array(n * n);
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const u = (x / n) * 2 - 1;
        const v = (y / n) * 2 - 1;
        let sum = 0;
        let a = 0.5;
        let f = 3;
        for (let o = 0; o < 4; o++) {
          sum += a * vn(u * f + 11, v * f + 3);
          a *= 0.5;
          f *= 2.05;
        }
        const fall = Math.pow(clamp(1 - Math.hypot(u, v), 0, 1), 1.6);
        out[y * n + x] = Math.round(255 * fall * sstep(0.28, 0.78, sum));
      }
    }
    return out;
  }

  const STONE_HALF = 0.94; // a half edge of the cube in the shader's units: its box of 0.8 rounded by 0.14
  const STONE_REACH = 1.9; // how far the stone's picture reaches from its middle, in half edges
  const BRIGHT = 2; // how much more light the stone takes than the website's, or its dark sides vanish
  const CUT = 0.06; // the rune cut's half width, bolder than the website's so a rune reads small
  const BACKDROP = 0.02; // the page behind, 0 to 1: near black, which the cold rim is strongest over
  const linear = (c) => Math.pow(clamp(c / 255, 0, 1), 2.2);

  // The stone and its fog on a WebGL2 canvas. `box` is the canvas in CSS
  // pixels: its width and height, the cube's middle, the half edge.
  // `state` is "pending" while the shader compiles (the flat cube is
  // drawn meanwhile, as the PC does), then "ready" or "failed".
  class Stone {
    constructor(canvas, box) {
      this.canvas = canvas;
      this.box = box;
      this.state = 'failed';
      this.lost = false;
      canvas.addEventListener('webglcontextlost', (ev) => {
        ev.preventDefault();
        this.lost = true;
      });
      canvas.addEventListener('webglcontextrestored', () => {
        this.lost = false;
        this.build();
      });
      this.gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false, powerPreference: 'low-power' });
      if (this.gl) this.build();
    }

    build() {
      const gl = this.gl;
      const make = (vs, fs) => {
        const p = gl.createProgram();
        for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
          const s = gl.createShader(type);
          gl.shaderSource(s, src);
          gl.compileShader(s);
          gl.attachShader(p, s);
        }
        gl.linkProgram(p);
        return p;
      };
      // Asked for before the programs are made: with it the long shader
      // compiles off the main thread, and the page does not stall on it.
      this.par = gl.getExtension('KHR_parallel_shader_compile');
      this.stone = make(STONE_VS, STONE_FS);
      this.fog = make(FOG_VS, FOG_FS);
      this.vao = gl.createVertexArray();
      this.tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.tex);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, FOG_PX, FOG_PX, 0, gl.RED, gl.UNSIGNED_BYTE, fogSprite());
      for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
      this.at = null;
      this.state = 'pending';
    }

    // Whether the stone can be drawn now. Asked before every frame, it
    // also finds out when the compile is over.
    ready() {
      if (this.lost || !this.gl) return false;
      if (this.state === 'pending') {
        const gl = this.gl;
        if (this.par && !(gl.getProgramParameter(this.stone, this.par.COMPLETION_STATUS_KHR) && gl.getProgramParameter(this.fog, this.par.COMPLETION_STATUS_KHR))) return false;
        if (gl.getProgramParameter(this.stone, gl.LINK_STATUS) && gl.getProgramParameter(this.fog, gl.LINK_STATUS)) {
          const names = (p, list) => Object.fromEntries(list.map((n) => [n, gl.getUniformLocation(p, n)]));
          this.at = { stone: names(this.stone, ['R0', 'R1', 'R2', 'Light', 'View', 'Look', 'Origin', 'Strokes']), fog: names(this.fog, ['Box', 'Size', 'Tex', 'Alpha']) };
          this.state = 'ready';
        } else this.state = 'failed';
      }
      return this.state === 'ready';
    }

    // One frame: the fog behind, the stone, the fog in front. `res` is
    // texels to a CSS pixel, `time` seconds for the heat's crawl.
    draw(frame, time, res) {
      const gl = this.gl;
      const { w, h, cx, cy, half } = this.box;
      const cw = Math.round(w * res);
      const ch = Math.round(h * res);
      if (this.canvas.width !== cw || this.canvas.height !== ch) {
        this.canvas.width = cw;
        this.canvas.height = ch;
      }
      gl.bindVertexArray(this.vao);
      gl.disable(gl.DEPTH_TEST);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.viewport(0, 0, cw, ch);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      const fog = (back) => {
        const at = this.at.fog;
        gl.useProgram(this.fog);
        gl.viewport(0, 0, cw, ch);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this.tex);
        gl.uniform1i(at.Tex, 0);
        gl.uniform2f(at.Size, w, h);
        for (const s of SPRITES) {
          if (s.back !== back) continue;
          const p = place(s, frame.fogT, frame.fogAlpha);
          if (p.alpha <= 0.002) continue;
          gl.uniform4f(at.Box, cx + p.at[0] * half, cy - p.at[1] * half, p.width * half, p.angle);
          gl.uniform1f(at.Alpha, p.alpha);
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        }
      };
      fog(true);
      // The stone is marched only in its own square, its middle on a
      // whole pixel, so nothing is paid for the fog's wide empty canvas.
      const side = Math.ceil(STONE_REACH * half * res) * 2;
      const ox = Math.round(cx * res) - side / 2;
      const oy = Math.round((h - cy) * res) - side / 2;
      const at = this.at.stone;
      gl.useProgram(this.stone);
      gl.viewport(ox, oy, side, side);
      gl.uniform3fv(at.R0, frame.rot[0]);
      gl.uniform3fv(at.R1, frame.rot[1]);
      gl.uniform3fv(at.R2, frame.rot[2]);
      gl.uniform3f(at.Light, linear(frame.ink.col[0]), linear(frame.ink.col[1]), linear(frame.ink.col[2]));
      // Times kept small: a float's grain at an hour's seconds would
      // show as the crawl stepping.
      gl.uniform4f(at.View, STONE_HALF / (half * res * frame.scale), side, time % 600, BRIGHT);
      gl.uniform4f(at.Look, clamp(frame.fogAlpha, 0, 1), BACKDROP, frame.fogT % 1000, CUT);
      gl.uniform2f(at.Origin, ox, oy);
      gl.uniform1fv(at.Strokes, frame.strokes);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      fog(false);
    }
  }

  const api = { Cube, Edge, Stone, drive, drawCube, drawEdge, place, fogSprite, SPRITES, STONE_FS, tail, ink, taper, css, mix, TALLEST, RIM_FALL, QUARTER, DIAG, BASE_SPIN };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else window.HirelingCube = api;
})();
