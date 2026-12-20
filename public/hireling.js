// Talking to the Hireling, the PC's voice helper, from the phone: its rune
// cube over every view (hireling-cube.js draws it as the PC does), which
// opens a voice session with the PC of the tab in front. The phone's microphone goes up as 16 kHz s16le frames of 40 ms
// (hireling-mic.js makes them), the Hireling's voice comes down as 24 kHz
// s16le and plays through the same AudioContext, so the browser's echo
// cancellation hears what it has to take out of the microphone.
// The pure parts (base64url PCM, the jitter buffer) are exported for the
// tests; the rest needs a browser.
(function () {
  'use strict';

  const FRAME_MS = 40;
  const START_MS = 120; // buffered before the voice starts, so a late frame does not cut it
  const LEAD_S = 0.05; // less than this left to play and a missing frame is given up on
  const RESET_BACK = 50; // a seq this far below the last one means the PC counted from 0 again
  
  // PCM

  // base64url without padding, as every binary in the portal goes.
  function toB64u(bytes) {
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function fromB64u(str) {
    const b = String(str).replace(/-/g, '+').replace(/_/g, '/');
    const s = atob(b + '='.repeat((4 - (b.length % 4)) % 4));
    const out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  }
  // Little endian spelled out, so the wire format does not hang on the
  // phone's own byte order.
  function pcmToB64u(samples) {
    const bytes = new Uint8Array(samples.length * 2);
    const v = new DataView(bytes.buffer);
    for (let i = 0; i < samples.length; i++) v.setInt16(i * 2, samples[i], true);
    return toB64u(bytes);
  }
  function b64uToPcm(str) {
    const bytes = fromB64u(str);
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const out = new Int16Array(bytes.length >> 1);
    for (let i = 0; i < out.length; i++) out[i] = v.getInt16(i * 2, true);
    return out;
  }
  function pcmToFloat(samples) {
    const out = new Float32Array(samples.length);
    for (let i = 0; i < samples.length; i++) out[i] = samples[i] / 0x8000;
    return out;
  }

  // The jitter buffer: frames come decrypted one at a time and may land
  // out of order, so they wait here by seq and leave in order. A frame
  // older than one already played is late and dropped; a gap is waited
  // for until the player is about to run dry, then skipped.
  class Jitter {
    constructor() {
      this.frames = new Map(); // seq -> Int16Array
      this.next = null; // the seq to play next, null until playing starts
      this.floor = 0; // anything below has been played or cut
      this.top = -1; // the highest seq seen
      this.samples = 0;
    }
    push(seq, pcm) {
      if (!Number.isInteger(seq) || seq < 0 || !pcm || !pcm.length) return false;
      if (seq < this.floor) {
        // Late, or from a voice that was cut. Far below with nothing
        // waiting is a PC that started counting again.
        if (this.floor - seq <= RESET_BACK || this.frames.size || this.next !== null) return false;
        this.floor = 0;
        this.top = -1;
      }
      if (this.frames.has(seq)) return false;
      this.frames.set(seq, pcm);
      this.samples += pcm.length;
      if (seq > this.top) this.top = seq;
      return true;
    }
    ms(rate) {
      return (this.samples / rate) * 1000;
    }
    // The next frame in order, or null. `skip` gives up on a missing one
    // and goes on from the lowest that is there.
    take(skip = false) {
      if (!this.frames.size) return null;
      if (this.next === null || (skip && !this.frames.has(this.next))) this.next = Math.min(...this.frames.keys());
      const f = this.frames.get(this.next);
      if (!f) return null;
      this.frames.delete(this.next);
      this.samples -= f.length;
      this.next++;
      this.floor = this.next;
      return f;
    }
    // Everything waiting is dropped, and anything up to the last seq seen
    // that still comes is late.
    cut() {
      this.floor = Math.max(this.floor, this.top + 1, this.next || 0);
      this.frames.clear();
      this.samples = 0;
      this.next = null;
    }
  }

  // Plays the Hireling's voice on the page's AudioContext, each frame a
  // buffer scheduled right after the one before.
  class Player {
    constructor(ctx) {
      this.ctx = ctx;
      this.jit = new Jitter();
      this.rate = 24000;
      this.playing = false;
      this.ending = false;
      this.at = 0; // when the next frame starts, on the context's clock
      this.live = new Set();
      this.marks = []; // [from, to, level] of what is scheduled, for the cube
    }
    // Whether the voice is heard now or about to be: frames are out.
    speaking() {
      return this.live.size > 0;
    }
    // How loud the voice is this moment, 0 to 1: what plays now, not
    // what was scheduled last, which is up to a buffer ahead.
    level() {
      const t = this.ctx.currentTime;
      while (this.marks.length && this.marks[0][1] <= t) this.marks.shift();
      const m = this.marks[0];
      return m && m[0] <= t ? m[2] : 0;
    }
    push(seq, rate, pcm) {
      if (Number.isInteger(rate) && rate >= 8000 && rate <= 96000) this.rate = rate;
      if (this.jit.push(seq, pcm)) this.pump();
    }
    end() {
      this.ending = true;
      this.pump();
    }
    stop() {
      for (const s of this.live) {
        s.onended = null;
        try {
          s.stop();
        } catch {}
      }
      this.live.clear();
      this.marks.length = 0;
      this.jit.cut();
      this.playing = false;
      this.ending = false;
    }
    pump() {
      const ctx = this.ctx;
      if (!this.playing) {
        if (!this.jit.samples) {
          if (this.ending) this.finish();
          return;
        }
        if (this.jit.ms(this.rate) < START_MS && !this.ending) return;
        this.playing = true;
        this.at = ctx.currentTime + 0.02;
      }
      for (;;) {
        const f = this.jit.take(this.ending || this.at - ctx.currentTime < LEAD_S);
        if (!f) break;
        this.schedule(f);
      }
      if (!this.live.size) {
        // Ran dry: wait for a fresh start's worth again, or it is over.
        this.playing = false;
        if (this.ending && !this.jit.samples) this.finish();
      }
    }
    schedule(pcm) {
      const ctx = this.ctx;
      const buf = ctx.createBuffer(1, pcm.length, this.rate);
      buf.getChannelData(0).set(pcmToFloat(pcm));
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(ctx.destination);
      const when = Math.max(this.at, ctx.currentTime);
      src.start(when);
      this.at = when + pcm.length / this.rate;
      this.marks.push([when, this.at, loudness(pcm, 5)]);
      this.live.add(src);
      src.onended = () => {
        this.live.delete(src);
        this.pump();
      };
    }
    finish() {
      this.ending = false;
      this.playing = false;
      this.jit.cut();
    }
  }

  // The overlay

  // What a screen reader is told; the eye is told by the cube.
  const WORDS = {
    opening: 'Opening',
    idle: 'Ready',
    listening: 'Listening',
    thinking: 'Thinking',
    acting: 'Working on the PC',
    speaking: 'Speaking',
    paused: 'Paused',
    asking: 'Asking you',
    error: 'Something went wrong',
  };

  // How long a line stays under the cube, in seconds: what was heard, an
  // error, and what the Hireling said. The PC gives a said line 5 s of
  // its 24 characters; here the whole sentence shows, so a long one gets
  // the time it takes to read.
  const HEARD_S = 3;
  const NOTE_S = 8;
  const SAID_S = 5;
  const SAID_CHAR_S = 0.07;
  // The microphone's level above which the cube takes it for a voice,
  // and how long it keeps hearing after the last loud frame, so the
  // gaps between words do not flicker it.
  const HEAR_LEVEL = 0.3;
  const HEAR_HOLD_S = 0.45;

  const clock = () => (typeof performance === 'object' && performance ? performance.now() : Date.now()) / 1000;

  // The loudness of a frame, 0 to 1, as the PC measures its own two
  // levels: `gain` 8 for the microphone, 5 for the voice.
  function loudness(pcm, gain) {
    if (!pcm.length) return 0;
    let sum = 0;
    for (let i = 0; i < pcm.length; i++) sum += (pcm[i] / 0x8000) ** 2;
    return Math.min(1, Math.sqrt(Math.sqrt(sum / pcm.length) * gain));
  }

  // `env` is what app.js lends: send(obj, L), current() for the PC in
  // front, and tell(L, text) for a note on the page.
  function create(env) {
    const $ = (id) => document.getElementById(id);
    const C = typeof window === 'object' ? window.HirelingCube : null;
    let hs = null; // the open session, see begin

    const canTalk = (L) => !!(L && L.hireling && L.control !== false && L.link === 'online' && L.greeted);

    // What the cube shows, as the PC's orb works it out: the question
    // over the typing over the work, speaking exactly while the voice is
    // heard, and at rest listening, hearing or muted by the microphone.
    function moodNow(t) {
      if (!hs) return 'asleep';
      if (hs.ask) return 'asking';
      if (hs.typing) return 'typing';
      const voice = !!hs.player && hs.player.speaking();
      switch (hs.state) {
        case 'opening':
          return 'muted';
        case 'idle':
        case 'listening':
          if (voice) return 'speaking';
          if (!hs.micOn) return 'muted';
          return t < hs.hearUntil ? 'hearing' : 'listening';
        case 'thinking':
        case 'acting':
          return voice ? 'speaking' : hs.state;
        case 'speaking':
          // Done speaking with the turn still out: it works on.
          return voice ? 'speaking' : 'thinking';
        case 'paused':
        case 'asking':
        case 'error':
          return hs.state;
        default:
          return 'listening';
      }
    }

    // The level that moves the cube now: the microphone's while it
    // hears, the voice's while it speaks. A frame is 40 ms, so a level
    // older than a few of them is a microphone that went quiet.
    function levelNow(mood, t) {
      if (!hs) return 0;
      if (mood === 'hearing') return t - hs.micAt < 0.2 ? hs.micLevel : 0;
      if (mood === 'speaking') return hs.player ? hs.player.level() : 0;
      return 0;
    }

    // The drawing: the cube in its canvas and the band along the top of
    // the stage. It runs only while something moves: closed, the cube
    // comes to rest and the loop ends.
    const look = (() => {
      const cv = $('hcube');
      const bv = $('hband');
      if (!C || !cv || !bv || typeof cv.getContext !== 'function' || typeof requestAnimationFrame !== 'function') return null;
      const g = cv.getContext('2d');
      const bg = bv.getContext('2d');
      if (!g || !bg) return null;
      const SIDE = 128; // the flat cube's canvas, in CSS pixels, as style.css sizes it
      const MID = [64, 62];
      const HALF = 31;
      // The stone's canvas is the PC's crop at this half edge: room for
      // the fog round the cube, more of it under than over.
      const CROP = { w: 226, h: 189, cx: 113, cy: 81, half: HALF };
      // The stone is drawn at two texels to a CSS pixel, as the PC draws
      // it below 175 percent and no finer on a sharper screen; a phone
      // that cannot keep up gets fewer, down to one.
      const RES_MOST = 2;
      const RES_LEAST = 1;
      const SLOW_MS = 30;
      const SLOW_FRAMES = 20;
      const sv = $('hstone');
      let stone = null;
      let res = RES_MOST;
      let slow = 0;
      let last = 0;
      let real = null;
      const BAND_H = Math.ceil(C.TALLEST + C.RIM_FALL + 1);
      // These moods move slowly enough that thirty frames a second are
      // smooth; a tumble, a snap or a voice draws at the screen's rate.
      const CALM = new Set(['asleep', 'muted', 'listening', 'paused', 'typing', 'asking']);
      const cube = new C.Cube(clock(), 'asleep');
      let edge = new C.Edge(clock());
      let raf = 0;
      let drawn = 0;
      let acts = 0;
      let open = false;
      let bandW = 0;
      const dpr = () => Math.min(3, window.devicePixelRatio || 1);
      // The closed cube is its canvas shrunk, so on a screen of one pixel
      // to the point it is drawn at two, or its runes break up.
      const cubeDpr = () => Math.max(2, dpr());

      // The stone where it can be drawn, else the flat cube: no WebGL2,
      // the shader still compiling or failed, or the context lost.
      function paintCube() {
        if (!stone && sv && C.Stone && typeof sv.getContext === 'function') {
          try {
            stone = new C.Stone(sv, CROP);
          } catch {
            stone = { ready: () => false, state: 'failed' };
          }
        }
        const ok = !!stone && stone.ready();
        if (ok !== real) {
          real = ok;
          $('hireling').classList.toggle('real', ok);
        }
        if (ok) return stone.draw(cube.frame(), clock(), res);
        const d = cubeDpr();
        if (cv.width !== Math.round(SIDE * d)) cv.width = cv.height = Math.round(SIDE * d);
        g.setTransform(d, 0, 0, d, 0, 0);
        g.clearRect(0, 0, SIDE, SIDE);
        C.drawCube(g, cube.frame(), MID[0], MID[1], HALF, 1 / d);
      }

      function paintBand() {
        const d = dpr();
        const w = bv.clientWidth;
        if (!w) return;
        if (w !== bandW || bv.width !== Math.round(w * d)) {
          bandW = w;
          bv.width = Math.round(w * d);
          bv.height = Math.round(BAND_H * d);
        }
        bg.setTransform(d, 0, 0, d, 0, 0);
        C.drawEdge(bg, edge, w, BAND_H);
      }

      function tick() {
        raf = 0;
        // Nothing is drawn for a page nobody sees; coming back wakes it.
        if (document.hidden) return;
        const t = clock();
        const mood = moodNow(t);
        // A voice starting or the human falling silent changes the mood
        // with no message to say so.
        if (mood !== shown) render();
        cube.setMood(mood, t);
        if (mood === 'acting') for (; acts > 0; acts--) cube.act(t);
        acts = 0;
        const level = levelNow(mood, t);
        cube.advance(t, level);
        // Sixty at most: a faster screen would only march the stone more.
        if (t - drawn >= 1 / (CALM.has(mood) ? 30 : 60) - 0.002) {
          drawn = t;
          paintCube();
        }
        // Frames that come late, one after the other while every frame
        // is drawn, are a graphics card the stone is too much for.
        const late = real && !CALM.has(mood) && last && (t - last) * 1000 > SLOW_MS;
        slow = late ? slow + 1 : 0;
        last = t;
        if (slow >= SLOW_FRAMES && res > RES_LEAST) {
          res = Math.max(RES_LEAST, res * 0.75);
          slow = 0;
        }
        // The shader compiles in the background: look again until it is in.
        const compiling = !!stone && stone.state === 'pending';
        if (hs) {
          if (!open) {
            // A band from the last time would start where that one ended.
            edge = new C.Edge(t);
            open = true;
          }
          edge.advance(t, C.drive(mood, level));
          if (edge.moving() || bv.clientWidth !== bandW) paintBand();
        } else open = false;
        if (hs || !cube.still() || compiling) raf = requestAnimationFrame(tick);
        else {
          paintCube();
          last = 0;
        }
      }

      $('hireling').classList.add('drawn');
      return {
        wake() {
          if (!raf) raf = requestAnimationFrame(tick);
        },
        act() {
          acts++;
        },
      };
    })();

    let shown = ''; // the mood the page last showed, see tick

    // As many characters as one line of the stage holds, about.
    const fits = () => Math.max(24, Math.min(64, Math.floor(((typeof innerWidth === 'number' ? innerWidth : 360) - 40) / 7.9)));
    const tail = (text) => (C ? C.tail(text, fits()) : String(text));

    function render() {
      const root = $('hireling');
      if (!root) return;
      root.hidden = !(hs || canTalk(env.current()));
      $('horb').classList.toggle('on', !!hs);
      $('horb').setAttribute('aria-label', hs ? 'Stop talking to the Hireling' : 'Talk to the Hireling');
      $('hpanel').hidden = !hs;
      $('hplate').hidden = !hs;
      const now = clock();
      shown = moodNow(now);
      root.dataset.mood = shown;
      // The words and the keys take their colour from the runes'.
      if (C) root.style.setProperty('--hire-ink', C.css(C.ink(shown)));
      if (look) look.wake();
      if (!hs) return;
      const st = hs.state;
      $('hstate').textContent = WORDS[st] || st;
      $('hmic').classList.toggle('off', !hs.micOn);
      $('hmic').disabled = !hs.stream;
      $('hmic').setAttribute('aria-label', hs.micOn ? 'Mute the microphone' : 'Open the microphone');
      $('htype').classList.toggle('on', hs.typing);
      const voice = !!hs.player && hs.player.speaking();
      $('hhush').hidden = !(voice || st === 'speaking');
      $('hstop').hidden = !(voice || st === 'thinking' || st === 'acting' || st === 'speaking');
      // One thing under the cube at a time, as on the PC: the question,
      // else what is typed, else the words being heard, else the last
      // line while its time lasts.
      const asking = !!hs.ask;
      const typing = !asking && hs.typing;
      $('hask').hidden = !asking;
      $('hasktext').textContent = asking ? hs.ask.text : '';
      $('hsay').hidden = !typing;
      const draft = !asking && !typing && hs.heard ? hs.heard : '';
      $('hheard').hidden = !draft;
      $('hheard').textContent = draft ? tail(draft) : '';
      const l = !asking && !typing && !draft && hs.line && hs.line.until > now ? hs.line : null;
      $('hline').hidden = !l;
      $('hline').className = 'hline' + (l ? ' ' + l.who : '');
      $('hline').textContent = l ? l.text : '';
      $('hlocked').hidden = !hs.locked || asking;
    }

    // Puts a line under the cube for its time: `who` is "own" for what
    // the Hireling says, "heard" for what it heard, "wrong" for what
    // went wrong.
    function line(who, text) {
      if (!hs || !text) return;
      const my = hs;
      const s = String(text);
      const secs = who === 'heard' ? HEARD_S : who === 'wrong' ? NOTE_S : Math.max(SAID_S, s.length * SAID_CHAR_S);
      my.line = { who, text: who === 'heard' ? tail(s) : s, until: clock() + secs };
      clearTimeout(my.lineTimer);
      my.lineTimer = setTimeout(() => hs === my && render(), secs * 1000 + 30);
    }

    // Everything that needs a tap on iOS (the AudioContext) is made here,
    // inside the tap, before the first await.
    function begin() {
      const L = env.current();
      if (hs || !canTalk(L)) return;
      let ctx = null;
      const AC = window.AudioContext || window.webkitAudioContext;
      try {
        ctx = AC ? new AC() : null;
        wake(ctx);
      } catch {
        ctx = null;
      }
      const my = { L, ctx, player: ctx ? new Player(ctx) : null, state: 'opening', locked: false, micOn: false, stream: null, node: null, src: null, seq: 0, line: null, lineTimer: 0, heard: '', ask: null, typing: false, micLevel: 0, micAt: 0, hearUntil: 0 };
      hs = my;
      // iOS interrupts the context when the microphone opens, a call comes
      // in or another app takes the audio, and does not start it again.
      if (ctx) {
        ctx.onstatechange = () => {
          if (hs === my && document.visibilityState !== 'hidden' && (ctx.state === 'interrupted' || ctx.state === 'suspended')) wake(ctx);
        };
      }
      env.send({ t: 'hireling_open' }, L);
      render();
      startMic(hs);
    }

    function wake(ctx) {
      if (!ctx || typeof ctx.resume !== 'function') return;
      const r = ctx.resume();
      if (r && typeof r.catch === 'function') r.catch(() => {});
    }

    async function startMic(my) {
      const md = navigator.mediaDevices;
      const fail = (why) => {
        if (hs !== my) return;
        line('wrong', why);
        env.send({ t: 'hireling_event', e: 'mic_off' }, my.L);
        render();
      };
      if (!md || typeof md.getUserMedia !== 'function' || !my.ctx || !my.ctx.audioWorklet || typeof AudioWorkletNode !== 'function') {
        return fail('This browser lends no microphone here. Type instead.');
      }
      let stream;
      try {
        stream = await md.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      } catch {
        return fail('No microphone: it was not allowed. Type instead.');
      }
      if (hs !== my) return stream.getTracks().forEach((t) => t.stop());
      my.stream = stream;
      try {
        await my.ctx.audioWorklet.addModule('/hireling-mic.js');
        if (hs !== my) return;
        my.src = my.ctx.createMediaStreamSource(stream);
        my.node = new AudioWorkletNode(my.ctx, 'hireling-mic');
        my.node.port.onmessage = (ev) => frame(my, ev.data);
        my.src.connect(my.node);
        // Its output is silence, but a node nothing pulls on may not run.
        my.node.connect(my.ctx.destination);
      } catch {
        release(my);
        my.stream = null;
        return fail('The microphone would not start. Type instead.');
      }
      // Opening the microphone on iOS can stop the context the tap
      // started, so it is started again once the microphone runs.
      wake(my.ctx);
      my.micOn = true;
      render();
    }

    function frame(my, buf) {
      if (hs !== my || !my.micOn || document.visibilityState === 'hidden') return;
      const pcm = new Int16Array(buf);
      // The cube hears with the frames that are sent, so what it shows
      // is what the PC gets.
      my.micLevel = loudness(pcm, 8);
      my.micAt = clock();
      if (my.micLevel >= HEAR_LEVEL) my.hearUntil = my.micAt + HEAR_HOLD_S;
      env.send({ t: 'hireling_audio', seq: my.seq++, pcm: pcmToB64u(pcm) }, my.L);
    }

    function release(my) {
      clearTimeout(my.lineTimer);
      if (my.stream) my.stream.getTracks().forEach((t) => t.stop());
      try {
        if (my.src) my.src.disconnect();
        if (my.node) {
          my.node.port.onmessage = null;
          my.node.disconnect();
        }
      } catch {}
      if (my.player) my.player.stop();
      if (my.ctx) my.ctx.onstatechange = null;
      if (my.ctx && typeof my.ctx.close === 'function') my.ctx.close().catch(() => {});
    }

    // `tellPc` is false when the PC is gone or ended it itself.
    function end(tellPc = true) {
      const my = hs;
      if (!my) return;
      hs = null;
      if (tellPc) env.send({ t: 'hireling_close' }, my.L);
      release(my);
      render();
    }

    function event(e) {
      if (!hs) return;
      env.send({ t: 'hireling_event', e }, hs.L);
    }

    function setMic(on) {
      if (!hs || !hs.stream || hs.micOn === on) return;
      hs.micOn = on;
      hs.hearUntil = 0;
      hs.stream.getAudioTracks().forEach((t) => (t.enabled = on));
      event(on ? 'mic_on' : 'mic_off');
      render();
    }

    function onMessage(L, msg) {
      if (!hs || hs.L !== L) return;
      switch (msg.t) {
        case 'hireling_state': {
          const was = hs.state;
          if (typeof msg.state === 'string') hs.state = msg.state;
          hs.locked = msg.locked === true;
          if (was === 'asking' && hs.state !== 'asking') hs.ask = null;
          // Each one that says acting is an action: a quarter turn.
          if (hs.state === 'acting' && look) look.act();
          break;
        }
        case 'hireling_heard':
          if (msg.final) {
            line('heard', msg.text);
            hs.heard = '';
          } else hs.heard = typeof msg.text === 'string' ? msg.text : '';
          break;
        case 'hireling_line':
          line('own', msg.text);
          break;
        case 'hireling_ask':
          if (msg.id === undefined || typeof msg.text !== 'string') break;
          hs.ask = { id: msg.id, text: msg.text };
          break;
        case 'hireling_voice':
          if (hs.player && typeof msg.pcm === 'string') hs.player.push(msg.seq, msg.rate, b64uToPcm(msg.pcm));
          if (look) look.wake();
          return;
        case 'hireling_voice_end':
          if (hs.player) hs.player.end();
          return;
        case 'hireling_voice_stop':
          if (hs.player) hs.player.stop();
          return;
        case 'hireling_closed':
          end(false);
          if (msg.why) env.tell(L, String(msg.why));
          return;
        default:
          return;
      }
      render();
    }

    // A refusal from the PC (an error with "for" naming a hireling message).
    function refused(L, msg) {
      if (!hs || hs.L !== L) return;
      line('wrong', msg.text || 'The PC could not do that.');
      if (msg.for === 'hireling_open') hs.state = 'error';
      render();
    }

    // A new connection's hello: a PC that no longer offers the Hireling
    // ends it, one that does is asked again, from the first frame.
    function hello(L) {
      if (hs && hs.L === L) {
        if (!canTalk(L)) end(false);
        else {
          hs.seq = 0;
          // The PC counts its voice from 0 again on every open, so the
          // old voice's seqs must not make the new one's first frames late.
          if (hs.player) {
            hs.player.stop();
            hs.player = new Player(hs.ctx);
          }
          env.send({ t: 'hireling_open' }, L);
        }
      }
      render();
    }

    function lost(L) {
      if (hs && hs.L === L) end(false);
      render();
    }

    $('horb').onclick = () => (hs ? end() : begin());
    $('hclose').onclick = () => end();
    $('hmic').onclick = () => hs && setMic(!hs.micOn);
    $('hhush').onclick = () => {
      if (!hs) return;
      if (hs.player) hs.player.stop();
      event('hush');
      render();
    };
    $('hstop').onclick = () => {
      if (!hs) return;
      if (hs.player) hs.player.stop();
      event('stop');
      render();
    };
    const answer = (yes) => {
      if (!hs || !hs.ask) return;
      env.send({ t: 'hireling_answer', id: hs.ask.id, yes }, hs.L);
      hs.ask = null;
      render();
    };
    $('hyes').onclick = () => answer(true);
    $('hno').onclick = () => answer(false);
    // Typing is asked for, as on the PC: the field shows in the line's
    // place and takes the keyboard inside the tap, which iOS wants.
    const typing = (on) => {
      if (!hs || hs.typing === on) return;
      hs.typing = on;
      render();
      const field = $('hsaytext');
      if (on) field.focus();
      else if (typeof field.blur === 'function') field.blur();
    };
    $('htype').onclick = () => hs && typing(!hs.typing);
    $('hsaytext').addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') typing(false);
    });
    $('hsay').addEventListener('submit', (ev) => {
      ev.preventDefault();
      const text = $('hsaytext').value.trim();
      if (!hs || !text) return;
      // No line of its own: the PC echoes it as heard, and that adds it.
      env.send({ t: 'hireling_say', text }, hs.L);
      $('hsaytext').value = '';
      render();
    });

    // A phone in a pocket stops listening at once; iOS takes the
    // microphone away in the background anyway.
    const away = () => {
      if (document.visibilityState === 'hidden') end();
      else if (look) look.wake();
    };
    document.addEventListener('visibilitychange', away);
    window.addEventListener('pagehide', () => end());

    return { render, onMessage, refused, hello, lost, away, isOpen: () => !!hs, link: () => (hs ? hs.L : null), mood: () => shown };
  }

  const api = { create, Jitter, Player, loudness, toB64u, fromB64u, pcmToB64u, b64uToPcm, pcmToFloat, FRAME_MS, START_MS };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else window.Hireling = api;
})();
