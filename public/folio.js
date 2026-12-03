// A Folio drawn on the phone from the blocks the PC sends (docs/PORTAL.md,
// "Added in 0.45: a Folio as blocks"). This file keeps each watched
// Folio's blocks, applies `folio` messages, notices what it missed and
// asks again, pages older blocks in, and draws every block but the cards
// (ask, question, plan), which are folio-cards.js's.
//
// Nothing the PC sends is ever put in as HTML: every piece of text goes
// in as a text node, markdown included, so a reply cannot carry markup.
'use strict';

(function () {
  // How near the top a scroll must come to page older blocks in, and how
  // near the bottom counts as reading the newest.
  const TOP_PX = 80;
  const BOTTOM_PX = 32;
  const CARDS = ['ask', 'question', 'plan'];

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  const str = (v) => (typeof v === 'string' ? v : v == null ? '' : String(v));

  // Markdown, the small part of it Claude writes: headings, lists, code
  // fences, quotes, rules, tables, and inline code, bold, italic, strike
  // and links. Built as DOM nodes, never as an HTML string.

  const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([^`\s]*)/;
  // Every pattern here runs on lines of up to 16 KB from the PC, so none
  // may backtrack over a long run: the rest of a line is taken with
  // [\s\S]*, which always matches, never with .* before an anchor.
  const HEADING = /^ {0,3}(#{1,6})(?:\s+([\s\S]*))?$/;
  const RULE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
  const QUOTE = /^ {0,3}>\s?/;
  const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+([\s\S]*)$/;
  // Tested on the trimmed line: two space runs around an optional bar,
  // as at either end untrimmed, make every split of the run a try.
  const TABLE_SEP = /^\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?$/;
  const tableSep = (line) => line.includes('-') && TABLE_SEP.test(line.trim());

  const indentOf = (line) => line.match(/^\s*/)[0].replace(/\t/g, '    ').length;
  const blank = (line) => !line.trim();

  // A heading's level and text. The closing run of #s is cut by hand: as
  // a pattern it backtracked over every space before it, seconds a line.
  function heading(line) {
    const m = HEADING.exec(line.trimEnd());
    if (!m) return null;
    let text = m[2] || '';
    let end = text.length;
    while (end > 0 && text[end - 1] === '#') end--;
    if (end === 0 || /\s/.test(text[end - 1])) text = text.slice(0, end);
    return { level: m[1].length, text: text.trim() };
  }

  function startsBlock(lines, i) {
    const l = lines[i];
    return (
      FENCE.test(l) ||
      heading(l) ||
      RULE.test(l) ||
      QUOTE.test(l) ||
      ITEM.test(l) ||
      (l.includes('|') && i + 1 < lines.length && tableSep(lines[i + 1]))
    );
  }

  function cells(line) {
    let s = line.trim();
    if (s.startsWith('|')) s = s.slice(1);
    if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
    const out = [];
    let cur = '';
    for (let k = 0; k < s.length; k++) {
      if (s[k] === '\\' && s[k + 1] === '|') {
        cur += '|';
        k++;
      } else if (s[k] === '|') {
        out.push(cur.trim());
        cur = '';
      } else cur += s[k];
    }
    out.push(cur.trim());
    return out;
  }

  function markdown(src) {
    const root = el('div', 'fo-md');
    blocksInto(root, str(src).replace(/\r\n?/g, '\n').split('\n'));
    return root;
  }

  // Lists, quotes and marks nest by calling themselves, so a line of
  // "- - - - ..." or "> > > ..." would run the stack out. Past this depth
  // what is left is shown as written.
  const DEEPEST = 24;
  let nest = 0;

  function blocksInto(parent, lines) {
    if (nest >= DEEPEST) {
      parent.appendChild(el('p', 'fo-p', lines.join('\n')));
      return;
    }
    nest++;
    try {
      blocksAt(parent, lines);
    } finally {
      nest--;
    }
  }

  function blocksAt(parent, lines) {
    let i = 0;
    const n = lines.length;
    while (i < n) {
      const line = lines[i];
      if (blank(line)) {
        i++;
        continue;
      }
      let m = line.match(FENCE);
      if (m) {
        const mark = m[1];
        const body = [];
        const pad = indentOf(line);
        i++;
        // An unclosed fence runs to the end: a reply still streaming.
        while (i < n && !new RegExp('^ {0,3}' + mark[0] + '{' + mark.length + ',}\\s*$').test(lines[i])) {
          body.push(lines[i].replace(new RegExp('^ {0,' + pad + '}'), ''));
          i++;
        }
        i++;
        parent.appendChild(codeBlock(body.join('\n'), m[2]));
        continue;
      }
      const head = heading(line);
      if (head) {
        const h = el('h' + Math.min(head.level + 1, 6), 'fo-h');
        inline(head.text, h);
        parent.appendChild(h);
        i++;
        continue;
      }
      if (RULE.test(line)) {
        parent.appendChild(el('hr', 'fo-rule'));
        i++;
        continue;
      }
      if (line.includes('|') && i + 1 < n && tableSep(lines[i + 1])) {
        const head = cells(line);
        const align = cells(lines[i + 1]).map((c) =>
          c.endsWith(':') ? (c.startsWith(':') ? 'center' : 'right') : '',
        );
        i += 2;
        const rows = [];
        while (i < n && !blank(lines[i]) && lines[i].includes('|')) rows.push(cells(lines[i++]));
        parent.appendChild(table(head, align, rows));
        continue;
      }
      if (QUOTE.test(line)) {
        const body = [];
        while (i < n && !blank(lines[i]) && (QUOTE.test(lines[i]) || !startsBlock(lines, i))) {
          body.push(lines[i].replace(QUOTE, ''));
          i++;
        }
        const q = el('blockquote', 'fo-quote');
        blocksInto(q, body);
        parent.appendChild(q);
        continue;
      }
      if (ITEM.test(line)) {
        i = list(parent, lines, i);
        continue;
      }
      const para = [];
      while (i < n && !blank(lines[i]) && (para.length === 0 || !startsBlock(lines, i))) {
        para.push(lines[i].trim());
        i++;
      }
      const p = el('p', 'fo-p');
      para.forEach((t, k) => {
        if (k > 0) p.appendChild(document.createTextNode(' '));
        inline(t, p);
      });
      parent.appendChild(p);
    }
  }

  // A list from `lines[i]`, its items' own lines handed down without their
  // indent, so a list inside an item is parsed as any list is.
  function list(parent, lines, i) {
    const first = lines[i].match(ITEM);
    const base = indentOf(lines[i]);
    const ordered = /\d/.test(first[2]);
    const box = el(ordered ? 'ol' : 'ul', 'fo-list');
    if (ordered) {
      const start = parseInt(first[2], 10);
      if (start !== 1) box.start = start;
    }
    const items = [];
    let cur = null;
    let lastBlank = false;
    const n = lines.length;
    while (i < n) {
      const line = lines[i];
      const m = line.match(ITEM);
      const ind = indentOf(line);
      if (m && ind <= base + 1 && /\d/.test(m[2]) === ordered) {
        cur = { lines: [m[3]], inner: ind + m[2].length + 1 };
        items.push(cur);
        lastBlank = false;
        i++;
      } else if (blank(line)) {
        let k = i + 1;
        while (k < n && blank(lines[k])) k++;
        if (k < n && indentOf(lines[k]) > base && cur) {
          cur.lines.push('');
          lastBlank = true;
          i++;
        } else break;
      } else if (cur && ind > base) {
        cur.lines.push(line.slice(Math.min(ind, cur.inner)));
        lastBlank = false;
        i++;
      } else if (cur && !lastBlank && !startsBlock(lines, i)) {
        cur.lines.push(line.trim());
        i++;
      } else break;
    }
    for (const it of items) {
      const li = el('li', 'fo-li');
      const task = it.lines[0].match(/^\[([ xX])\]\s+([\s\S]*)$/);
      if (task) {
        it.lines[0] = task[2];
        li.classList.add('fo-task');
        li.appendChild(el('span', 'fo-check' + (task[1] === ' ' ? '' : ' fo-checked'), task[1] === ' ' ? '☐' : '☑'));
      }
      blocksInto(li, it.lines);
      box.appendChild(li);
    }
    parent.appendChild(box);
    return i;
  }

  function codeBlock(text, lang) {
    const wrap = el('div', 'fo-code');
    if (lang) wrap.appendChild(el('div', 'fo-code-lang', lang));
    const pre = el('pre', 'fo-pre');
    pre.appendChild(el('code', null, text));
    wrap.appendChild(pre);
    return wrap;
  }

  function table(head, align, rows) {
    const wrap = el('div', 'fo-table-wrap');
    const t = el('table', 'fo-table');
    const tr = el('tr');
    head.forEach((c, k) => {
      const th = el('th');
      if (align[k]) th.style.textAlign = align[k];
      inline(c, th);
      tr.appendChild(th);
    });
    const thead = el('thead');
    thead.appendChild(tr);
    t.appendChild(thead);
    const body = el('tbody');
    for (const r of rows) {
      const row = el('tr');
      head.forEach((_, k) => {
        const td = el('td');
        if (align[k]) td.style.textAlign = align[k];
        inline(r[k] || '', td);
        row.appendChild(td);
      });
      body.appendChild(row);
    }
    t.appendChild(body);
    wrap.appendChild(t);
    return wrap;
  }

  const safeUrl = (u) => /^(https?:\/\/|mailto:)/i.test(u);

  function link(href, parent) {
    const a = el('a', 'fo-link');
    a.href = href;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    parent.appendChild(a);
    return a;
  }

  let inlineNest = 0;

  function inline(s, parent) {
    if (inlineNest >= DEEPEST) {
      if (s) parent.appendChild(document.createTextNode(s));
      return;
    }
    inlineNest++;
    try {
      inlineAt(s, parent);
    } finally {
      inlineNest--;
    }
  }

  // Inline marks in `s`, into `parent`. Plain text gathers until a mark
  // that closes is found; a mark that never closes stays as written.
  function inlineAt(s, parent) {
    // Where each bracket closes and which marks close nowhere, found once
    // a line: looked for from every opener, a line of "[[[[" or "*a *a"
    // took a scan to its end for each.
    const seen = { pairs: null, none: {} };
    let buf = '';
    const flush = () => {
      if (buf) parent.appendChild(document.createTextNode(buf));
      buf = '';
    };
    let i = 0;
    const n = s.length;
    while (i < n) {
      const c = s[i];
      if (c === '\\' && i + 1 < n && /[!-/:-@[-`{-~]/.test(s[i + 1])) {
        buf += s[i + 1];
        i += 2;
        continue;
      }
      if (c === '`') {
        let run = 1;
        while (s[i + run] === '`') run++;
        const tick = '`'.repeat(run);
        const end = s.indexOf(tick, i + run);
        if (end > 0) {
          flush();
          let code = s.slice(i + run, end);
          if (code.length > 2 && code[0] === ' ' && code[code.length - 1] === ' ' && code.trim()) code = code.slice(1, -1);
          parent.appendChild(el('code', 'fo-icode', code));
          i = end + run;
          continue;
        }
        buf += tick;
        i += run;
        continue;
      }
      if (c === '[') {
        const got = linkAt(s, i, seen);
        if (got) {
          flush();
          if (safeUrl(got.url)) inline(got.label, link(got.url, parent));
          else inline(got.label, parent);
          i = got.end;
          continue;
        }
      }
      if (c === '<') {
        const m = s.slice(i).match(/^<((?:https?:\/\/|mailto:)[^\s<>]+)>/i);
        if (m) {
          flush();
          link(m[1], parent).textContent = m[1];
          i += m[0].length;
          continue;
        }
      }
      if ((c === 'h' || c === 'H') && !/[\w/]/.test(s[i - 1] || '')) {
        const m = s.slice(i).match(/^https?:\/\/[^\s<>`]+/i);
        if (m) {
          let url = m[0];
          // Punctuation after a link is the sentence's, a bracket the
          // link's only when it opened one. Counted once, not per cut.
          let opens = 0;
          let closes = 0;
          for (const ch of url) {
            if (ch === '(') opens++;
            else if (ch === ')') closes++;
          }
          while (`.,;:!?'"])`.includes(url[url.length - 1])) {
            if (url[url.length - 1] === ')') {
              if (opens >= closes) break;
              closes--;
            }
            url = url.slice(0, -1);
          }
          flush();
          link(url, parent).textContent = url;
          i += url.length;
          continue;
        }
      }
      if (c === '*' || c === '_' || c === '~') {
        let run = 1;
        while (s[i + run] === c) run++;
        const got = emphasisAt(s, i, c, run, seen);
        if (got) {
          flush();
          let box = parent;
          if (c === '~') box = box.appendChild(el('s', 'fo-strike'));
          else {
            if (got.run >= 2) box = box.appendChild(el('strong'));
            if (got.run % 2 === 1) box = box.appendChild(el('em'));
          }
          inline(got.inner, box);
          i = got.end;
          continue;
        }
        buf += s.slice(i, i + run);
        i += run;
        continue;
      }
      buf += c;
      i++;
    }
    flush();
  }

  // Each [ and ( mapped to where it closes, nested ones first, as a depth
  // count from it finds. A bracket's count skips an escaped character, a
  // paren's does not.
  function pairsOf(s) {
    const at = new Map();
    const open = [];
    for (let k = 0; k < s.length; k++) {
      if (s[k] === '\\') k++;
      else if (s[k] === '[') open.push(k);
      else if (s[k] === ']' && open.length) at.set(open.pop(), k);
    }
    for (let k = 0; k < s.length; k++) {
      if (s[k] === '(') open.push(k);
      else if (s[k] === ')' && open.length) at.set(open.pop(), k);
    }
    return at;
  }

  function linkAt(s, i, seen) {
    if (!seen.pairs) seen.pairs = pairsOf(s);
    const k = seen.pairs.get(i);
    if (k === undefined || s[k + 1] !== '(') return null;
    const label = s.slice(i + 1, k);
    const j = seen.pairs.get(k + 1);
    if (j === undefined) return null;
    let url = s.slice(k + 2, j).trim();
    url = url.replace(/\s+("[^"]*"|'[^']*')$/, '').replace(/^<(.*)>$/, '$1');
    return { label, url, end: j + 1 };
  }

  function emphasisAt(s, i, c, run, seen) {
    if (c === '~' && run !== 2) return null;
    const use = Math.min(run, 3);
    const after = s[i + run];
    if (!after || /\s/.test(after)) return null;
    // An underscore inside a word (snake_case) is no mark.
    if (c === '_' && /\w/.test(s[i - 1] || '')) return null;
    const mark = c.repeat(use);
    // Whether a closer fits hangs on its opener only by coming after it,
    // so none from one point means none from any later one.
    const none = seen.none[mark];
    if (none !== undefined && i + run >= none) return null;
    let from = i + run;
    for (;;) {
      const end = s.indexOf(mark, from);
      if (end < 0) {
        seen.none[mark] = i + run + 1;
        return null;
      }
      const before = s[end - 1];
      const next = s[end + use];
      const ok = end > i + run && !/\s/.test(before) && !(c === '_' && /\w/.test(next || ''));
      if (ok && next !== c) return { inner: s.slice(i + run, end), run: use, end: end + use };
      from = end + 1;
    }
  }

  // The view.

  function create(container, opts) {
    opts = opts || {};
    const send = typeof opts.send === 'function' ? opts.send : () => {};
    const cards = () => opts.cards || window.FolioCards || null;

    const scroller = el('div', 'fo');
    const col = el('div', 'fo-col');
    const more = el('div', 'fo-more');
    more.hidden = true;
    const list = el('div', 'fo-blocks');
    const busy = el('div', 'fo-busy');
    busy.hidden = true;
    const mark = el('span', 'fo-busy-mark');
    const busyText = el('span', 'fo-busy-text');
    busy.append(mark, busyText);
    // What the PC refused that no card can show: the page's note bar is
    // hidden while a session is open, so it is said here.
    const note = el('div', 'fo-note');
    note.hidden = true;
    note.setAttribute('role', 'status');
    col.append(more, list, busy, note);
    scroller.appendChild(col);
    container.appendChild(scroller);

    const v = {
      id: opts.id || null,
      blocks: [],
      sent: [],
      els: [],
      control: null,
      first: 0,
      len: 0,
      seq: 0,
      syncing: false,
      paging: false,
      // A seq gap seen inside a split message, acted on at its last part.
      lost: false,
      state: null,
    };
    // A folio_more the PC never answers must not stop paging for good.
    let pagingTimer = 0;
    const PAGING_MS = 10000;
    // What the human opened or closed, by block and step, kept across a
    // block being drawn again.
    const open = new Map();
    const isOpen = (key, dflt) => (open.has(key) ? open.get(key) : dflt);
    const canControl = () => {
      if (v.control != null) return v.control;
      return typeof opts.canControl === 'function' ? !!opts.canControl() : opts.canControl !== false;
    };

    const atBottom = () => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < BOTTOM_PX;
    const toBottom = () => {
      scroller.scrollTop = scroller.scrollHeight;
    };

    // The id is left out until a message named it: the page's own send
    // names the watched session then.
    const ask = (obj) => send(v.id ? Object.assign(obj, { id: v.id }) : obj);

    function sync() {
      if (v.syncing) return;
      v.syncing = true;
      v.lost = false;
      stopPaging();
      ask({ t: 'folio_sync' });
    }

    function stopPaging() {
      clearTimeout(pagingTimer);
      v.paging = false;
      more.hidden = v.first <= 0;
      more.textContent = v.first > 0 ? 'Earlier messages' : '';
    }

    function onScrollTop() {
      if (v.paging || v.syncing || v.first <= 0) return;
      v.paging = true;
      more.hidden = false;
      more.textContent = 'Loading earlier…';
      clearTimeout(pagingTimer);
      pagingTimer = setTimeout(stopPaging, PAGING_MS);
      ask({ t: 'folio_more', before: v.first });
    }

    scroller.addEventListener(
      'scroll',
      () => {
        if (scroller.scrollTop < TOP_PX) onScrollTop();
      },
      { passive: true },
    );

    function drop(i) {
      const e = v.els[i];
      if (e && e.parentNode) e.parentNode.removeChild(e);
      v.els[i] = undefined;
      v.blocks[i] = undefined;
      v.sent[i] = undefined;
    }

    function clear() {
      for (let i = 0; i < v.els.length; i++) drop(i);
      v.blocks = [];
      v.sent = [];
      v.els = [];
      open.clear();
    }

    function place(i, e) {
      const was = v.els[i];
      if (was === e) return;
      if (was && was.parentNode) {
        was.parentNode.replaceChild(e, was);
      } else {
        let next = null;
        for (let k = i + 1; k < v.els.length; k++) {
          if (v.els[k] && v.els[k].parentNode === list) {
            next = v.els[k];
            break;
          }
        }
        list.insertBefore(e, next);
      }
      v.els[i] = e;
    }

    function draw(i, b) {
      const was = v.els[i];
      const old = v.blocks[i];
      if (old && old.type !== b.type) {
        for (const k of [...open.keys()]) if (k === String(i) || k.startsWith(i + ':')) open.delete(k);
      }
      v.blocks[i] = b;
      const C = cards();
      if (CARDS.includes(b.type) && C) {
        if (was && old && old.type === b.type && was.dataset.card === '1' && typeof C.update === 'function') {
          C.update(was, b);
          spacing(i);
          return;
        }
        const e = wrap(C.render(b, { send, id: v.id, canControl: canControl() }), b);
        e.dataset.card = '1';
        place(i, e);
      } else {
        place(i, wrap(render(i, b), b));
      }
      spacing(i);
    }

    function wrap(inner, b) {
      const e = el('div', 'fo-block fo-' + (KNOWN.includes(b.type) ? b.type : 'notice'));
      if (inner) e.appendChild(inner);
      if (b.cut) e.appendChild(el('span', 'fo-cut', 'cut'));
      return e;
    }

    // A prompt's pictures sit close under it, as on the desktop.
    function spacing(i) {
      for (const k of [i, i + 1]) {
        const e = v.els[k];
        if (!e) continue;
        const prev = v.blocks[k - 1];
        e.classList.toggle('fo-tight', !!prev && prev.type === 'prompt' && v.blocks[k].type === 'images');
      }
    }

    function rerender(i) {
      const b = v.blocks[i];
      if (!b) return;
      const keep = scroller.scrollTop;
      const pinned = atBottom();
      place(i, wrap(render(i, b), b));
      spacing(i);
      if (pinned) toBottom();
      else scroller.scrollTop = keep;
    }

    function toggle(key, dflt, i) {
      open.set(key, !isOpen(key, dflt));
      rerender(i);
    }

    function fold(head, key, dflt, i) {
      head.setAttribute('role', 'button');
      head.tabIndex = 0;
      head.setAttribute('aria-expanded', String(isOpen(key, dflt)));
      const go = (ev) => {
        if (ev.target.closest && ev.target.closest('a')) return;
        toggle(key, dflt, i);
      };
      head.addEventListener('click', go);
      head.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          go(ev);
        }
      });
    }

    function chevron(isOpenNow) {
      return el('span', 'fo-chev' + (isOpenNow ? ' fo-open' : ''), isOpenNow ? '▾' : '▸');
    }

    function render(i, b) {
      switch (b.type) {
        case 'prompt':
          return prompt(b);
        case 'images':
          return images(b);
        case 'reply':
          return markdown(b.md);
        case 'thinking':
          return thinking(i, b);
        case 'tools':
          return tools(i, b);
        case 'footer':
          return footer(b);
        case 'aside':
          return aside(b);
        case 'shell':
          return shell(b);
        case 'notice':
          return notice(i, b);
        case 'none':
          return null;
        case 'ask':
          return cardless(b.title || 'A permission is asked', b.summary);
        case 'question':
          return cardless('A question is asked', '');
        case 'plan':
          return markdown(b.md);
        default:
          return notice(i, { kind: 'other', line: 'Shown on the PC', text: null });
      }
    }

    // Only when folio-cards.js did not load: what waits, without buttons.
    function cardless(title, summary) {
      const e = el('div', 'fo-cardless');
      e.appendChild(el('div', 'fo-cardless-title', title));
      if (summary) e.appendChild(el('div', 'fo-small', summary));
      return e;
    }

    function prompt(b) {
      const e = el('div', 'fo-plate');
      e.appendChild(el('span', 'fo-plate-mark'));
      e.appendChild(el('div', 'fo-plate-text', str(b.text)));
      return e;
    }

    function images(b) {
      const e = el('div', 'fo-thumbs');
      for (const img of Array.isArray(b.list) ? b.list : []) {
        const t = str(img && img.thumb);
        if (t && /^[A-Za-z0-9+/]+=*$/.test(t)) {
          const im = el('img', 'fo-thumb');
          im.alt = 'Picture';
          im.decoding = 'async';
          im.src = 'data:image/jpeg;base64,' + t;
          im.addEventListener('load', () => {
            if (atBottom()) toBottom();
          });
          e.appendChild(im);
        } else {
          const ph = el('div', 'fo-thumb fo-thumb-none', 'Image');
          if (img && img.w && img.h) ph.style.aspectRatio = img.w + ' / ' + img.h;
          e.appendChild(ph);
        }
      }
      return e;
    }

    function thinking(i, b) {
      const e = el('div');
      const key = String(i);
      const isOpenNow = isOpen(key, false);
      const head = el('div', 'fo-row fo-fold');
      head.append(el('span', 'fo-icon', '✦'), el('span', 'fo-row-text', str(b.line) || 'Thought'), chevron(isOpenNow));
      fold(head, key, false, i);
      e.appendChild(head);
      if (isOpenNow && b.text) {
        const body = markdown(b.text);
        body.classList.add('fo-thought');
        e.appendChild(body);
      }
      return e;
    }

    function tools(i, b) {
      const e = el('div');
      const key = String(i);
      const isOpenNow = isOpen(key, false);
      const steps = Array.isArray(b.steps) ? b.steps : [];
      const failed = Number(b.failed) || 0;
      let text = str(b.summary) || 'Tools';
      if (b.state === 'running') text += ' …';
      else if (b.state === 'stopped') text += ' · stopped';
      else if (failed > 0) text += ' · ' + failed + ' failed';
      const head = el('div', 'fo-row fo-fold');
      const icon = el('span', 'fo-icon fo-run-icon', '⚒');
      if (b.state === 'running') icon.classList.add('fo-live');
      else if (failed > 0 && b.state !== 'stopped') icon.classList.add('fo-bad');
      head.append(icon, el('span', 'fo-row-text', text), chevron(isOpenNow));
      fold(head, key, false, i);
      e.appendChild(head);
      const base = Number(b.more) || 0;
      if (isOpenNow) {
        const box = el('div', 'fo-steps');
        if (base > 0) box.appendChild(el('div', 'fo-steps-more', base + ' earlier ' + (base === 1 ? 'step' : 'steps') + ' on the PC'));
        steps.forEach((s, k) => box.appendChild(step(i, base + k, s)));
        e.appendChild(box);
      } else {
        // A subagent at work says what it is doing even folded.
        const working = steps.find((s) => s && s.lane && s.lane.working);
        if (working) e.appendChild(laneLine(working.lane, true));
      }
      return e;
    }

    function step(i, n, s) {
      s = s || {};
      const e = el('div', 'fo-step fo-step-' + (['running', 'done', 'failed', 'stopped'].includes(s.state) ? s.state : 'done'));
      const key = i + ':' + n;
      const detail = !!(s.out || s.lane);
      const dflt = s.state === 'failed';
      const isOpenNow = detail && isOpen(key, dflt);
      const row = el('div', 'fo-step-row');
      row.appendChild(el('span', 'fo-dot'));
      if (s.tag) row.appendChild(el('span', 'fo-tag', str(s.tag)));
      row.appendChild(el('span', 'fo-step-line', str(s.line) || str(s.tool)));
      for (const p of Array.isArray(s.pills) ? s.pills : []) {
        if (p && p.text) row.appendChild(el('span', 'fo-pill' + (p.error ? ' fo-pill-error' : ''), str(p.text)));
      }
      if (s.meta) row.appendChild(el('span', 'fo-meta', str(s.meta)));
      if (s.state === 'running') row.appendChild(el('span', 'fo-meta', '…'));
      if (detail) {
        row.appendChild(chevron(isOpenNow));
        row.classList.add('fo-fold');
        fold(row, key, dflt, i);
      }
      e.appendChild(row);
      if (isOpenNow) {
        if (s.lane) e.appendChild(lane(s.lane));
        if (s.out) e.appendChild(el('pre', 'fo-out' + (s.state === 'failed' ? ' fo-out-bad' : ''), str(s.out)));
      } else if (s.lane && s.lane.working) {
        e.appendChild(laneLine(s.lane, false));
      }
      return e;
    }

    function laneWords(l) {
      const who = str(l.agent) || 'Agent';
      const n = Number(l.steps) || 0;
      return who + ' · ' + n + (n === 1 ? ' step' : ' steps');
    }

    function laneLine(l, nested) {
      const e = el('div', 'fo-lane-line' + (nested ? ' fo-nest' : ''));
      if (l.working) e.appendChild(el('span', 'fo-live-mark'));
      let t = laneWords(l);
      if (l.working && l.progress) t += ' · ' + str(l.progress);
      e.appendChild(el('span', 'fo-row-text', t));
      return e;
    }

    function lane(l) {
      const e = el('div', 'fo-lane' + (l.working ? ' fo-lane-working' : ''));
      const head = el('div', 'fo-lane-head');
      if (l.working) head.appendChild(el('span', 'fo-live-mark'));
      head.appendChild(el('span', null, laneWords(l)));
      if (!l.working) head.appendChild(el('span', 'fo-meta', 'done'));
      e.appendChild(head);
      if (l.working && l.progress) e.appendChild(el('div', 'fo-lane-progress', str(l.progress)));
      return e;
    }

    function footer(b) {
      const e = el('div', 'fo-foot' + (b.ending === 'failed' ? ' fo-foot-failed' : ''));
      const line = el('div', 'fo-small', str(b.line));
      if (typeof b.at === 'number') {
        try {
          line.title = new Date(b.at).toLocaleString();
        } catch {
          /* a time the phone cannot show is no reason to lose the line */
        }
      }
      e.append(line, el('div', 'fo-foot-rule'));
      return e;
    }

    function aside(b) {
      const e = el('div', 'fo-aside');
      e.appendChild(el('div', 'fo-small', 'By the way: ' + str(b.q)));
      if (b.a == null) e.appendChild(el('div', 'fo-small', '…'));
      else if (b.failed) e.appendChild(el('div', 'fo-small fo-bad-text', str(b.a)));
      else e.appendChild(markdown(b.a));
      return e;
    }

    function shell(b) {
      const e = el('div');
      const plate = el('pre', 'fo-shell');
      const cmd = '! ' + str(b.cmd).replace(/\s+$/, '').replace(/\n/g, '\n  ');
      plate.appendChild(el('span', 'fo-shell-cmd', cmd));
      const failed = (b.code != null && b.code !== 0) || (!b.running && b.code == null);
      if (b.out) plate.appendChild(el('span', 'fo-shell-out' + (failed ? ' fo-out-bad' : ''), '\n' + str(b.out)));
      e.appendChild(plate);
      let said;
      if (b.running) said = 'Running…';
      else if (b.code === 0) said = 'Done.';
      else if (b.code != null) said = 'Exit code ' + b.code + '.';
      else said = 'It did not run.';
      e.appendChild(el('div', 'fo-small', said));
      return e;
    }

    function notice(i, b) {
      const kind = str(b.kind);
      const line = str(b.line);
      if (kind === 'api_error' || kind === 'refused') {
        const e = el('div', 'fo-error');
        e.appendChild(el('div', 'fo-error-title', line || 'It went wrong'));
        if (b.text) e.appendChild(el('div', 'fo-small', str(b.text)));
        return e;
      }
      const e = el('div');
      const row = el('div', 'fo-notice-row');
      row.appendChild(el('span', 'fo-notice-text', line));
      e.appendChild(row);
      if (b.text) {
        const key = String(i);
        const isOpenNow = isOpen(key, false);
        row.appendChild(chevron(isOpenNow));
        row.classList.add('fo-fold');
        fold(row, key, false, i);
        if (isOpenNow) e.appendChild(kind === 'output' ? el('pre', 'fo-out', str(b.text)) : markdown(b.text));
      }
      return e;
    }

    function showState(msg) {
      v.state = {
        busy: !!msg.busy,
        status: msg.status == null ? null : str(msg.status),
        model: msg.model == null ? null : str(msg.model),
        mode: msg.mode == null ? null : str(msg.mode),
        todos: Array.isArray(msg.todos) ? msg.todos : [],
        context: msg.context || null,
        queued: Array.isArray(msg.queued) ? msg.queued : [],
      };
      drawState();
      if (typeof view.onState === 'function') view.onState(v.state);
    }

    // A paused session runs nothing, whatever the last turn left behind,
    // so its line says paused and never a stale "Working".
    function drawState() {
      const st = v.state;
      const paused = !!st && st.status === 'paused';
      busy.hidden = !st || !(st.busy || paused);
      mark.hidden = paused;
      busyText.textContent = paused ? 'Paused on the PC.' : st && st.status === 'compacting' ? 'Compacting…' : 'Working…';
    }

    // The page heard the session is paused some other way (an old PC's
    // answer to watch): shown as a folio message saying so would be.
    function paused() {
      v.state = Object.assign({}, v.state || { model: null, mode: null, todos: [], context: null, queued: [] }, {
        busy: false,
        status: 'paused',
      });
      drawState();
      if (typeof view.onState === 'function') view.onState(v.state);
    }

    function apply(msg) {
      if (!msg || msg.t !== 'folio') return;
      if (v.id && msg.id && msg.id !== v.id) return;
      if (!v.id && msg.id) v.id = msg.id;
      const seq = Number(msg.seq);
      const fresh = seq === 1;
      // A message too large for one frame comes in parts, each but the
      // last saying more. Blocks of later parts are not missing yet, so
      // what is missing is asked for only once the last part is in.
      const partial = msg.more === true;
      // Each watch and sync starts again at 1, so anything else that does
      // not follow the last means one was lost, the first one included.
      if (!fresh) {
        if (v.syncing) return;
        if (v.lost || (Number.isFinite(seq) && seq !== v.seq + 1)) {
          v.seq = Number.isFinite(seq) ? seq : v.seq;
          v.lost = partial;
          if (!partial) {
            v.seq = 0;
            sync();
          }
          return;
        }
      }
      const pinned = atBottom() || fresh;
      const oldFirst = v.first;
      const oldHeight = scroller.scrollHeight;
      const oldTop = scroller.scrollTop;
      if (fresh) {
        clear();
        v.syncing = false;
        v.lost = false;
        clearTimeout(pagingTimer);
        v.paging = false;
      }
      if (Number.isFinite(seq)) v.seq = seq;
      const len = Math.max(0, Number(msg.len) || 0);
      const first = Math.min(len, Math.max(0, Number(msg.first) || 0));
      for (let k = len; k < v.els.length; k++) drop(k);
      v.blocks.length = Math.min(v.blocks.length, len);
      v.sent.length = Math.min(v.sent.length, len);
      v.els.length = Math.min(v.els.length, len);
      for (let k = 0; k < first && k < v.els.length; k++) if (v.els[k]) drop(k);
      v.first = first;
      v.len = len;
      for (const b of Array.isArray(msg.blocks) ? msg.blocks : []) {
        const i = b && Number(b.i);
        if (!Number.isInteger(i) || i < first || i >= len) continue;
        const json = JSON.stringify(b);
        if (v.sent[i] === json) continue;
        v.sent[i] = json;
        draw(i, b);
      }
      showState(msg);
      const paged = !fresh && first < oldFirst;
      if (paged) stopPaging();
      more.hidden = !(v.paging || v.first > 0);
      if (!v.paging) more.textContent = v.first > 0 ? 'Earlier messages' : '';
      for (let k = first; k < len && !partial; k++) {
        if (v.sent[k] === undefined) {
          sync();
          return;
        }
      }
      if (paged && !pinned) scroller.scrollTop = oldTop + (scroller.scrollHeight - oldHeight);
      else if (pinned) toBottom();
    }

    more.addEventListener('click', onScrollTop);

    const ERRORS = {
      'not running': 'Claude is not running on the PC.',
      'view only': 'This PC lets this phone only watch.',
      'too large': 'That is too large to send.',
      'bad image': 'The PC could not read a picture.',
      'not waiting': 'That was already answered.',
    };
    const CARD_FOR = { folio_answer: 'ask', folio_pick: 'question', folio_plan: 'plan' };

    function say(text) {
      note.hidden = !text;
      note.textContent = text || '';
    }

    // The card an answer went from: the one still sending, else the
    // newest waiting card of its kind.
    function cardFor(kind) {
      let waiting = null;
      for (let k = v.els.length - 1; k >= 0; k--) {
        const e = v.els[k];
        const b = v.blocks[k];
        if (!e || !b || b.type !== kind || e.dataset.card !== '1') continue;
        const inner = e.firstChild;
        if (inner && inner._fc && inner._fc.pending) return inner;
        if (!waiting && b.state === 'waiting') waiting = inner;
      }
      return waiting;
    }

    function error(msg) {
      const why = msg && msg.for;
      if (why === 'folio_more') stopPaging();
      if (why === 'folio_sync') v.syncing = false;
      const C = cards();
      const kind = CARD_FOR[why];
      const card = kind && cardFor(kind);
      if (card && C && typeof C.error === 'function') {
        C.error(card, msg.text);
        return;
      }
      const atEnd = atBottom();
      say(ERRORS[msg && msg.text] || str(msg && msg.text) || 'The PC could not do that.');
      if (atEnd) toBottom();
    }

    function done(msg) {
      if (msg && msg.for === 'folio_more') stopPaging();
      say(null);
    }

    // Whether this link may act, as its hello says; cards drawn already
    // follow.
    function control(can) {
      v.control = !!can;
      const C = cards();
      if (!C || typeof C.control !== 'function') return;
      v.els.forEach((e) => {
        if (e && e.dataset.card === '1' && e.firstChild) C.control(e.firstChild, v.control);
      });
    }

    function reset() {
      clear();
      v.id = null;
      say(null);
      v.first = 0;
      v.len = 0;
      v.seq = 0;
      v.syncing = false;
      v.lost = false;
      clearTimeout(pagingTimer);
      v.paging = false;
      v.state = null;
      busy.hidden = true;
      more.hidden = true;
    }

    const view = {
      el: scroller,
      apply,
      reset,
      // Called from outside (coming back to the foreground), it asks even
      // when an earlier ask may have been lost on the way.
      sync() {
        const id = v.id;
        reset();
        v.id = id;
        sync();
      },
      error,
      done,
      control,
      paused,
      onScrollTop,
      onState: null,
      get id() {
        return v.id;
      },
      set id(x) {
        if (x !== v.id) reset();
        v.id = x;
      },
      get state() {
        return v.state;
      },
      block: (i) => v.blocks[i],
      scrollToBottom: toBottom,
      destroy() {
        reset();
        if (scroller.parentNode) scroller.parentNode.removeChild(scroller);
      },
    };
    return view;
  }

  const KNOWN = ['prompt', 'images', 'reply', 'thinking', 'tools', 'ask', 'question', 'plan', 'footer', 'aside', 'shell', 'notice', 'none'];

  window.Folio = { create, markdown, inline };
})();
