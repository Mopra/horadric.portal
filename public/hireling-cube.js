// The Hireling's two faces as the PC draws them, for the phone: the rune
// cube (horadric-core cube.rs, the flat "stone" treatment) and the edge
// band (horadric-core edge.rs). Both are ported value for value, so the
// phone shows the same character: the same facets and light, the same
// easing toward each state, the same colours. Two things are left out on
// purpose: the fog, which is the PC's one soft thing and does not belong
// on a phone's battery, and the ray marched stone, which the PC itself
// drops when it saves power.
// The simulation is pure and exported for the tests; the two draw
// functions need a 2D canvas.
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
  const EMBER = 0.4;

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
      switch (k) {
        case 'hearing':
          spinT = BASE_SPIN + (level * TAU) / 3;
          scaleT = 1 + 0.06 * level;
          brightT = 1;
          litT = level;
          dimT = 0.45;
          break;
        case 'thinking':
          brightT = 1;
          break;
        case 'acting':
          spinT = 0;
          brightT = 0.75;
          break;
        case 'speaking':
          spinT = BASE_SPIN * 0.6;
          pitchT = 0.12 * level;
          brightT = 0.5 + 0.5 * level;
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
          break;
        case 'muted':
          spinT = BASE_SPIN * 0.5;
          brightT = 0;
          break;
        case 'asleep':
          // Comes to rest corner on, the one pose that shows three faces,
          // since it then stands still until it is woken.
          spinT = 0;
          hold = nearestDiag(this.yaw);
          brightT = EMBER;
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
      return { scale: this.scale, faces, facets: shown, outline: hull(all), ink: { col: this.col, bright: this.bright, lit: this.lit, dim: this.dim } };
    }

    // Whether the next frame would look like this one: only asleep, once
    // every part has come to rest, the ink's colour too.
    still() {
      return this.mood === 'asleep' && Math.abs(this.bright - EMBER) < 0.004 && Math.abs(this.yaw - nearestDiag(this.yaw)) < 0.002 && Math.abs(this.roll) < 0.002 && this.tumble >= Math.ceil(this.tumble / TAU - 1e-6) * TAU && Math.abs(this.scale - 1) < 0.001 && this.col.every((c, i) => Math.abs(c - INK.asleep[i]) < 1);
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

  const api = { Cube, Edge, drive, drawCube, drawEdge, tail, ink, taper, css, mix, TALLEST, RIM_FALL, QUARTER, DIAG, BASE_SPIN };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else window.HirelingCube = api;
})();
