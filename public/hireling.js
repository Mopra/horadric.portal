// Talking to the Hireling, the PC's voice helper, from the phone: an orb
// over every view that opens a voice session with the PC of the tab in
// front. The phone's microphone goes up as 16 kHz s16le frames of 40 ms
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
  const KEEP_LINES = 30;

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
  const LAMPS = {
    opening: 'connecting',
    idle: 'idle',
    listening: 'working',
    thinking: 'working',
    acting: 'working',
    speaking: 'working',
    paused: 'paused',
    asking: 'waiting',
    error: 'offline',
  };

  // `env` is what app.js lends: send(obj, L), current() for the PC in
  // front, and tell(L, text) for a note on the page.
  function create(env) {
    const $ = (id) => document.getElementById(id);
    let hs = null; // the open session, see begin

    const canTalk = (L) => !!(L && L.hireling && L.control !== false && L.link === 'online' && L.greeted);

    function el(tag, cls, text) {
      const n = document.createElement(tag);
      if (cls) n.className = cls;
      if (text !== undefined) n.textContent = text;
      return n;
    }

    function render() {
      const root = $('hireling');
      if (!root) return;
      root.hidden = !(hs || canTalk(env.current()));
      $('horb').classList.toggle('on', !!hs);
      $('horb').setAttribute('aria-label', hs ? 'Stop talking to the Hireling' : 'Talk to the Hireling');
      $('hpanel').hidden = !hs;
      const st = hs ? hs.state : 'idle';
      $('horb').dataset.state = hs ? st : '';
      $('horblamp').className = 'lamp ' + (hs ? LAMPS[st] || 'idle' : '');
      $('horblamp').hidden = !hs;
      if (!hs) return;
      $('hlamp').className = 'lamp ' + (LAMPS[st] || 'idle');
      $('hstate').textContent = WORDS[st] || st;
      $('hlocked').hidden = !hs.locked;
      $('hmic').textContent = hs.micOn ? 'Mic off' : 'Mic on';
      $('hmic').classList.toggle('off', !hs.micOn);
      $('hmic').disabled = !hs.stream;
      $('hheard').hidden = !hs.heard;
      $('hheard').textContent = hs.heard;
      $('hask').hidden = !hs.ask;
      $('hasktext').textContent = hs.ask ? hs.ask.text : '';
      renderLines();
    }

    function renderLines() {
      const box = $('hlines');
      box.replaceChildren(...hs.lines.map((l) => el('p', 'hline ' + l.who, l.text)));
      box.hidden = !hs.lines.length;
      box.scrollTop = box.scrollHeight;
    }

    function line(who, text) {
      if (!hs || !text) return;
      hs.lines.push({ who, text: String(text) });
      if (hs.lines.length > KEEP_LINES) hs.lines.splice(0, hs.lines.length - KEEP_LINES);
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
      const my = { L, ctx, player: ctx ? new Player(ctx) : null, state: 'opening', locked: false, micOn: false, stream: null, node: null, src: null, seq: 0, lines: [], heard: '', ask: null };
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
        line('note', why);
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
      env.send({ t: 'hireling_audio', seq: my.seq++, pcm: pcmToB64u(new Int16Array(buf)) }, my.L);
    }

    function release(my) {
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
          break;
        }
        case 'hireling_heard':
          if (msg.final) {
            line('you', msg.text);
            hs.heard = '';
          } else hs.heard = typeof msg.text === 'string' ? msg.text : '';
          break;
        case 'hireling_line':
          line('hireling', msg.text);
          break;
        case 'hireling_ask':
          if (msg.id === undefined || typeof msg.text !== 'string') break;
          hs.ask = { id: msg.id, text: msg.text };
          break;
        case 'hireling_voice':
          if (hs.player && typeof msg.pcm === 'string') hs.player.push(msg.seq, msg.rate, b64uToPcm(msg.pcm));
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
      line('note', msg.text || 'The PC could not do that.');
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
    };
    $('hstop').onclick = () => {
      if (!hs) return;
      if (hs.player) hs.player.stop();
      event('stop');
    };
    const answer = (yes) => {
      if (!hs || !hs.ask) return;
      env.send({ t: 'hireling_answer', id: hs.ask.id, yes }, hs.L);
      hs.ask = null;
      render();
    };
    $('hyes').onclick = () => answer(true);
    $('hno').onclick = () => answer(false);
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
    };
    document.addEventListener('visibilitychange', away);
    window.addEventListener('pagehide', () => end());

    return { render, onMessage, refused, hello, lost, away, isOpen: () => !!hs, link: () => (hs ? hs.L : null) };
  }

  const api = { create, Jitter, Player, toB64u, fromB64u, pcmToB64u, b64uToPcm, pcmToFloat, FRAME_MS, START_MS };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else window.Hireling = api;
})();
