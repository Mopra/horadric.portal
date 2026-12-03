// The cards of a Folio that wait on the human: a permission (`ask`), a
// question (`question`) and a plan (`plan`), drawn as the desktop draws
// them in crates/horadric-ui/src/folio/cards.rs and answered with the
// Folio's own commands of docs/PORTAL.md, "Added in 0.45". folio.js
// draws the other blocks and calls `render` and `update` for these.
'use strict';
(function (root) {
  // An option's label without the "(Recommended)" Claude marks its pick
  // with, and whether it had it: the card shows a badge in its place, and
  // the answer sent back keeps the label whole. As `look::recommended`.
  function recommended(label) {
    const s = String(label || '');
    const t = s.trimEnd();
    const mark = '(recommended)';
    if (t.length > mark.length && t.slice(-mark.length).toLowerCase() === mark) {
      const rest = t.slice(0, -mark.length).trimEnd();
      if (rest.trim()) return { label: rest, rec: true };
    }
    return { label: s, rec: false };
  }

  const answerShown = (said) =>
    String(said)
      .split(', ')
      .map((p) => recommended(p).label)
      .join(', ');

  function progress(answered, total, multi) {
    if (total <= 1) return multi ? 'Pick any that apply' : 'Pick one, or type your own';
    return `${answered} of ${total} answered`;
  }

  // Per question, the labels picked, or the human's own words when typed.
  // Own words replace the picks of a question with one pick.
  function picksOf(questions, picks, others) {
    return questions.map((q, i) => {
      const opts = Array.isArray(q.options) ? q.options : [];
      const out = [...(picks[i] || [])].sort((a, b) => a - b).filter((o) => opts[o]).map((o) => String(opts[o].label));
      const own = String(others[i] || '').trim();
      if (own) {
        if (!q.multi) out.length = 0;
        out.push(own);
      }
      return out;
    });
  }

  // The one option whose preview shows: the one picked, else the one
  // Claude recommends, else the first that has one. All of them inline
  // buried the options they belong to.
  function previewed(has, rec, picked) {
    if (picked != null) return has[picked] ? picked : null;
    if (rec != null && has[rec]) return rec;
    const first = has.indexOf(true);
    return first < 0 ? null : first;
  }

  const pure = { recommended, answerShown, progress, picksOf, previewed };
  if (typeof document === 'undefined') {
    if (typeof module !== 'undefined') module.exports = pure;
    return;
  }

  const SAID = { allowed: 'Allowed', denied: 'Denied', not_needed: 'Not needed' };
  // What the PC's error words mean to the one holding the phone.
  const ERRORS = {
    'not waiting': 'This no longer waits. It was answered elsewhere or withdrawn.',
    'not running': 'The session is not running on the PC.',
    'view only': 'This link is view only.',
  };
  // The height an ask's input shows before "Show all".
  const SHOWN_MAX = 220;

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  function button(label, primary, onclick) {
    const b = el('button', primary ? 'fc-btn fc-primary' : 'fc-btn', label);
    b.type = 'button';
    b.onclick = onclick;
    return b;
  }

  function field(c, key, hint) {
    const t = el('textarea', 'fc-field');
    t.rows = 2;
    t.placeholder = hint;
    t.value = c.text[key] || '';
    t.dataset.fcField = key;
    t.oninput = () => {
      c.text[key] = t.value;
      if (key.startsWith('other:')) refresh(c, true);
    };
    return t;
  }

  // A settled card's last line: a tick for yes, a cross for no, a dash for
  // one that lapsed or was answered elsewhere.
  function outcome(state, said, cls) {
    const row = el('div', 'fc-outcome' + (cls ? ' ' + cls : ''));
    const mark = state === 'allowed' ? '✓' : state === 'denied' ? '✕' : '−';
    row.append(el('span', 'fc-mark fc-' + (state === 'allowed' ? 'yes' : 'no'), mark), el('span', 'fc-said', said));
    return row;
  }

  // Whether this card can be answered from here now.
  const live = (c) => c.block.state === 'waiting' && c.canControl && !!c.block.req;

  function send(c, msg) {
    if (c.pending) return;
    c.error = '';
    const pending = { state: c.block.state };
    c.pending = pending;
    // The page's send says false when nothing went (no link, view only),
    // and the card must not wait on an answer that cannot come.
    const unsent = () => {
      if (c.pending !== pending) return;
      c.pending = null;
      c.error = 'This could not be sent.';
      refresh(c);
    };
    let sent;
    try {
      sent = c.send(Object.assign({ id: c.id, req: c.block.req }, msg));
    } catch {
      sent = false;
    }
    refresh(c);
    Promise.resolve(sent).then((ok) => {
      if (ok === false) unsent();
    }, unsent);
  }

  function rows(c) {
    const out = [];
    if (c.block.state === 'waiting' && !c.canControl) out.push(el('div', 'fc-note', 'View only'));
    if (c.pending) out.push(el('div', 'fc-note', 'Sending…'));
    if (c.error) out.push(el('div', 'fc-error', c.error));
    return out;
  }

  function actions(...buttons) {
    const row = el('div', 'fc-actions');
    row.append(...buttons);
    return row;
  }

  // Allow, always, deny: what Claude wants to do, with the buttons.
  function ask(c) {
    const b = c.block;
    const out = [el('div', 'fc-title', b.title || 'Allow this?')];
    if (b.summary) out.push(el('div', 'fc-summary', b.summary));
    if (b.shown) {
      const pre = el('pre', 'fc-shown', b.shown);
      out.push(pre);
      const lines = String(b.shown).split('\n').length;
      if (lines > 10) {
        const more = el('button', 'fc-link', c.all ? 'Show less' : `Show all ${lines} lines`);
        more.type = 'button';
        if (!c.all) pre.style.maxHeight = SHOWN_MAX + 'px';
        more.onclick = () => {
          c.all = !c.all;
          refresh(c);
        };
        out.push(more);
      }
    }
    if (b.state !== 'waiting') {
      out.push(outcome(b.state, SAID[b.state] || ''));
      return out;
    }
    if (!live(c)) return out;
    if (c.mode === 'deny') {
      out.push(field(c, 'deny', 'What should be done instead? (optional)'));
      out.push(
        actions(
          button('Cancel', false, () => {
            c.mode = null;
            refresh(c);
          }),
          button('Deny', true, () => send(c, { t: 'folio_answer', reply: 'deny', text: (c.text.deny || '').trim() })),
        ),
      );
      return out;
    }
    if (typeof b.always === 'string' && b.always) out.push(el('div', 'fc-note', `Always allow: ${b.always}`));
    const btns = [
      button('Deny', false, () => {
        c.mode = 'deny';
        refresh(c, false, 'deny');
      }),
    ];
    if (b.always) btns.push(button('Always allow', false, () => send(c, { t: 'folio_answer', reply: 'always', text: '' })));
    btns.push(button('Allow', true, () => send(c, { t: 'folio_answer', reply: 'allow', text: '' })));
    out.push(actions(...btns));
    return out;
  }

  // A question card: each question with its options as rows (boxes to
  // tick when several may be picked), a field for words of one's own, and
  // Submit. A single question with one pick and no previews answers on
  // the tap, as the desktop's click does.
  function question(c) {
    const b = c.block;
    const qs = Array.isArray(b.questions) ? b.questions : [];
    const answers = Array.isArray(b.answers) ? b.answers : [];
    const waiting = b.state === 'waiting';
    const can = live(c);
    const out = [];
    qs.forEach((q, qi) => {
      const sec = el('section', 'fc-q');
      const opts = Array.isArray(q.options) ? q.options : [];
      if (q.header || qs.length > 1) {
        const head = el('div', 'fc-qhead');
        if (q.header) head.append(el('span', 'fc-chip' + (waiting ? ' fc-on' : ''), q.header));
        if (qs.length > 1) head.append(el('span', 'fc-step', `${qi + 1} of ${qs.length}`));
        sec.append(head);
      }
      sec.append(el('div', waiting ? 'fc-title' : 'fc-asked', q.q || ''));
      out.push(sec);
      if (!waiting) {
        const said = String(answers[qi] || '');
        // A lapsed ask says so once below, not "No answer" per question.
        if (!said && b.state !== 'allowed') return;
        sec.append(said ? outcome('allowed', answerShown(said), 'fc-strong') : outcome('not_needed', 'No answer'));
        return;
      }
      const picks = c.picks[qi] || new Set();
      const has = opts.map((o) => !!(o && o.preview));
      const rec = opts.findIndex((o) => o && recommended(o.label).rec);
      const first = [...picks].sort((x, y) => x - y)[0];
      const shown = previewed(has, rec < 0 ? null : rec, first == null ? null : first);
      const direct = qs.length === 1 && !q.multi && !has.some(Boolean);
      const list = el('div', 'fc-opts');
      list.setAttribute('role', q.multi ? 'group' : 'radiogroup');
      opts.forEach((o, oi) => {
        if (!o) return;
        const on = picks.has(oi);
        const row = el('button', 'fc-opt' + (on ? ' fc-on' : ''));
        row.type = 'button';
        row.setAttribute('role', q.multi ? 'checkbox' : 'radio');
        row.setAttribute('aria-checked', on ? 'true' : 'false');
        row.disabled = !can || !!c.pending;
        const { label, rec: isRec } = recommended(o.label);
        const top = el('span', 'fc-optop');
        top.append(el('span', 'fc-box' + (q.multi ? ' fc-multi' : '')), el('span', 'fc-label', label));
        if (isRec) top.append(el('span', 'fc-badge', 'Recommended'));
        row.append(top);
        if (o.desc) row.append(el('span', 'fc-desc', o.desc));
        if (shown === oi && o.preview) row.append(el('pre', 'fc-preview', o.preview));
        row.onclick = () => {
          const set = c.picks[qi] || (c.picks[qi] = new Set());
          if (q.multi) {
            if (set.has(oi)) set.delete(oi);
            else set.add(oi);
          } else {
            // A second tap on the picked one answers, as the desktop's does.
            const again = set.has(oi) && qs.length === 1;
            set.clear();
            set.add(oi);
            c.text['other:' + qi] = '';
            if (direct || again) return submit(c);
          }
          refresh(c);
        };
        list.append(row);
      });
      sec.append(list);
      if (can) sec.append(field(c, 'other:' + qi, 'Something else? Type your own answer'));
    });
    if (waiting && can) {
      const got = picksOf(qs, c.picks, others(c, qs.length));
      const ready = got.length > 0 && got.every((p) => p.length);
      const done = got.filter((p) => p.length).length;
      const foot = el('div', 'fc-qfoot');
      foot.append(el('span', 'fc-progress', progress(done, qs.length, !!(qs[0] && qs[0].multi))));
      const go = button('Submit', true, () => submit(c));
      go.disabled = !ready;
      go.dataset.fcSubmit = '1';
      out.push(foot, actions(button('Decline', false, () => send(c, { t: 'folio_pick', answers: [], decline: true })), go));
    } else if (waiting && !b.req) {
      out.push(el('div', 'fc-note', 'This cannot be answered from here.'));
    } else if (!waiting && b.state !== 'allowed') {
      // A question is not denied, it goes unanswered.
      out.push(outcome(b.state, b.state === 'denied' ? 'Declined' : SAID[b.state] || ''));
    }
    return out;
  }

  const others = (c, n) => Array.from({ length: n }, (_, i) => c.text['other:' + i] || '');

  function submit(c) {
    const qs = c.block.questions || [];
    const got = picksOf(qs, c.picks, others(c, qs.length));
    if (!got.length || got.some((p) => !p.length)) return refresh(c);
    send(c, { t: 'folio_pick', answers: got, decline: false });
  }

  function markdown(md) {
    const F = root.Folio;
    if (F && typeof F.markdown === 'function') {
      try {
        const r = F.markdown(md);
        if (r instanceof Node) {
          const box = el('div', 'fc-md');
          box.append(r);
          return box;
        }
      } catch {}
    }
    return el('div', 'fc-md fc-plain', md || '');
  }

  // A plan as a page: approve, approve with edits accepted, or keep
  // planning with what to change.
  function plan(c) {
    const b = c.block;
    const head = el('div', 'fc-title fc-plantitle');
    head.append(el('span', 'fc-planmark', '☰'), el('span', null, 'The plan'));
    const out = [head, markdown(b.md)];
    if (b.state !== 'waiting') {
      const fb = String(b.feedback || '').trim();
      const said = b.state === 'allowed' ? 'Approved' : b.state === 'denied' ? (fb ? `Sent back: ${fb}` : 'Sent back') : SAID[b.state] || '';
      out.push(outcome(b.state, said));
      return out;
    }
    if (!live(c)) return out;
    if (c.mode === 'keep') {
      out.push(field(c, 'keep', 'What should change?'));
      out.push(
        actions(
          button('Cancel', false, () => {
            c.mode = null;
            refresh(c);
          }),
          button('Send back', true, () => send(c, { t: 'folio_plan', do: 'keep', text: (c.text.keep || '').trim() })),
        ),
      );
      return out;
    }
    out.push(
      actions(
        button('Keep planning', false, () => {
          c.mode = 'keep';
          refresh(c, false, 'keep');
        }),
        button('Approve, accept edits', false, () => send(c, { t: 'folio_plan', do: 'approve_edits', text: '' })),
        button('Approve', true, () => send(c, { t: 'folio_plan', do: 'approve', text: '' })),
      ),
    );
    return out;
  }

  const DRAW = { ask, question, plan };

  // Draws the card again. Typing in an own words field only needs Submit
  // and the progress line to follow, and a whole redraw would take the
  // keyboard away, so `light` touches just those.
  function refresh(c, light, focus) {
    const e = c.el;
    if (light) {
      const qs = c.block.questions || [];
      const got = picksOf(qs, c.picks, others(c, qs.length));
      const go = e.querySelector('[data-fc-submit]');
      if (go) go.disabled = !(got.length && got.every((p) => p.length)) || !!c.pending;
      const p = e.querySelector('.fc-progress');
      if (p) p.textContent = progress(got.filter((x) => x.length).length, qs.length, !!(qs[0] && qs[0].multi));
      return;
    }
    const a = document.activeElement;
    const had = a && e.contains(a) && a.dataset ? a.dataset.fcField : null;
    const sel = had ? [a.selectionStart, a.selectionEnd] : null;
    const draw = DRAW[c.block.type];
    const parts = draw ? draw(c) : [el('div', 'fc-note', 'Shown on the PC')];
    e.className = 'fc-card fc-' + c.block.type + (c.block.state === 'waiting' ? ' fc-waiting' : '');
    e.replaceChildren(...parts, ...rows(c));
    if (c.pending) for (const b of e.querySelectorAll('button:not(.fc-link), textarea')) b.disabled = true;
    const want = focus || had;
    if (want) {
      const f = e.querySelector(`[data-fc-field="${want}"]`);
      if (f) {
        f.focus({ preventScroll: !focus });
        if (sel) f.setSelectionRange(sel[0], sel[1]);
      }
    }
  }

  function render(block, opts) {
    const o = opts || {};
    const e = el('article', 'fc-card');
    e._fc = {
      el: e,
      block: block || {},
      seen: JSON.stringify(block || {}),
      send: typeof o.send === 'function' ? o.send : () => {},
      id: o.id,
      canControl: !!o.canControl,
      pending: null,
      error: '',
      mode: null,
      all: false,
      picks: [],
      text: {},
    };
    refresh(e._fc);
    return e;
  }

  // The block came again. Nothing is drawn when it did not change, so a
  // field being typed in keeps the keyboard; a new state lets go of a tap
  // that was waiting on it, and a new request starts the card afresh.
  function update(e, block) {
    const c = e && e._fc;
    if (!c || !block) return;
    const seen = JSON.stringify(block);
    if (seen === c.seen) return;
    const old = c.block;
    c.block = block;
    c.seen = seen;
    if (old.req !== block.req || old.type !== block.type) Object.assign(c, { picks: [], text: {}, mode: null, all: false, pending: null, error: '' });
    if (c.pending && c.pending.state !== block.state) c.pending = null;
    if (block.state !== 'waiting') c.mode = null;
    refresh(c);
  }

  // The PC said no to what this card sent: say why and let it be tried
  // again.
  function error(e, text) {
    const c = e && e._fc;
    if (!c) return;
    c.pending = null;
    c.error = ERRORS[text] || String(text || 'The PC could not do that.');
    refresh(c);
  }

  // Whether control came or went, as the link's hello says.
  function control(e, can) {
    const c = e && e._fc;
    if (!c || c.canControl === !!can) return;
    c.canControl = !!can;
    refresh(c);
  }

  root.FolioCards = Object.assign({ render, update, error, control, types: Object.keys(DRAW) }, pure);
})(typeof window !== 'undefined' ? window : globalThis);
