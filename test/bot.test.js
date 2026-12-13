// The bot on the phone page (docs/PORTAL.md, "Protocol v3: the bot"): the
// page run against a stand-in PC, see page.js. What it sends, and what the
// human would see.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { openPage, visible, PC_ID } = require('./page');

const now = () => Math.floor(Date.now() / 1000);

function entry(over = {}) {
  return {
    intent: 'i1',
    id: 's1',
    state: 'working',
    project: '',
    title: 'Book the dentist',
    branch: '',
    kind: 'files',
    files: [],
    reply: '',
    reply_cut: false,
    turn: 0,
    by: 'phone',
    at: now() - 180,
    ended: false,
    ...over,
  };
}
const tasks = (list, over = {}) => ({ t: 'tasks', hold: false, usage: false, list, ...over });

// A page whose machine said it is a bot, with one project to pick.
async function bot(hello = {}, options) {
  const p = openPage(options);
  await p.pc.greet({ bot: 1, ...hello });
  await p.pc.say({ t: 'projects', list: [{ path: '/srv/acme', name: 'acme' }] });
  await p.pc.say({ t: 'sessions', list: [] });
  await p.pc.say(tasks([]));
  return p;
}

const sendButton = (p) => p.$('taskform').querySelector('button[type=submit]');
const rows = (p) => p.$('tasks').querySelectorAll('.task');
const texts = (node, sel) => node.querySelectorAll(sel).map((n) => n.textContent);

test('a machine that is not a bot shows nothing of the bot and is sent nothing of it', async () => {
  const p = openPage();
  await p.pc.greet({});
  await p.pc.say({ t: 'sessions', list: [] });
  // Even a tasks message from it changes nothing.
  await p.pc.say(tasks([entry({ state: 'done', reply: 'Booked.' })]));
  assert.ok(!visible(p.$('bot')));
  assert.ok(!visible(p.$('tasks')));
  assert.strictEqual(rows(p).length, 0);
  p.$('tasktext').value = 'Book the dentist';
  p.$('taskform').requestSubmit();
  p.$('holdbtn').click();
  await p.pc.quiet();
  assert.deepStrictEqual(p.pc.got().map((m) => m.t), ['hello']);
});

test('a bot shows the composer, with Me before its projects', async () => {
  const p = await bot();
  assert.ok(visible(p.$('taskform')));
  assert.ok(visible(p.$('tasks')));
  assert.deepStrictEqual(texts(p.$('taskproject'), 'option'), ['Me', 'acme']);
  assert.strictEqual(p.$('taskproject').value, '');
  assert.strictEqual(p.$('tasks').textContent, 'TasksNo tasks');
});

test('a task with no project names none, and one in a project names its path', async () => {
  const p = await bot();
  p.$('tasktext').value = '  Book the dentist  ';
  sendButton(p).click();
  const first = await p.pc.next('task');
  assert.match(first.intent, /^[0-9a-f]{32}$/);
  assert.strictEqual(first.prompt, 'Book the dentist');
  assert.ok(!('project' in first));
  assert.ok(!('model' in first));
  // Until the bot answers, a second press sends nothing.
  assert.ok(sendButton(p).disabled);
  assert.strictEqual(sendButton(p).textContent, 'Sending...');
  await p.pc.say({ t: 'tasked', intent: first.intent, id: 's1', kind: 'files', branch: '' });
  assert.strictEqual(p.$('tasktext').value, '');
  assert.ok(!sendButton(p).disabled);

  p.$('tasktext').value = 'Fix the build';
  p.$('taskproject').value = '/srv/acme';
  sendButton(p).click();
  const second = await p.pc.next('task', 2);
  assert.strictEqual(second.project, '/srv/acme');
  assert.notStrictEqual(second.intent, first.intent);
});

test('a task resent after a dropped connection keeps its intent until the bot answers', async () => {
  const p = await bot();
  p.$('tasktext').value = 'Book the dentist';
  sendButton(p).click();
  const first = await p.pc.next('task');
  // The answer never came: the connection dropped. After the next hello
  // the page sends the same task again, by itself.
  await p.pc.drop();
  await p.pc.greet({ bot: 1 });
  const again = await p.pc.next('task');
  assert.strictEqual(again.intent, first.intent);
  assert.strictEqual(again.prompt, 'Book the dentist');
  await p.pc.drop();
  await p.pc.greet({ bot: 1 });
  assert.strictEqual((await p.pc.next('task')).intent, first.intent);
  // Answered, it is sent no more, and the next press is a new task.
  await p.pc.say({ t: 'tasked', intent: first.intent, id: '', kind: 'files', branch: '' });
  await p.pc.drop();
  await p.pc.greet({ bot: 1 });
  await p.pc.quiet();
  assert.strictEqual(p.pc.sent('task').length, 0);
  p.$('tasktext').value = 'Book the dentist';
  sendButton(p).click();
  assert.notStrictEqual((await p.pc.next('task')).intent, first.intent);
});

test('a task the list shows was taken, though its answer was lost', async () => {
  const p = await bot();
  p.$('tasktext').value = 'Book the dentist';
  sendButton(p).click();
  const sent = await p.pc.next('task');
  await p.pc.drop();
  await p.pc.greet({ bot: 1 });
  await p.pc.say(tasks([entry({ intent: sent.intent, state: 'queued', id: '' })]));
  assert.strictEqual(p.$('tasktext').value, '');
  assert.ok(!sendButton(p).disabled);
});

test('a refusal shows its reason and keeps the words', async () => {
  const p = await bot();
  p.$('tasktext').value = 'Book the dentist';
  sendButton(p).click();
  const sent = await p.pc.next('task');
  // One about another press is not about this one.
  await p.pc.say({ t: 'error', for: 'task', intent: 'other', text: 'old' });
  assert.ok(sendButton(p).disabled);
  await p.pc.say({ t: 'error', for: 'task', intent: sent.intent, text: 'The bot is on hold.' });
  assert.ok(visible(p.$('note')));
  assert.strictEqual(p.$('note').textContent, 'The bot is on hold.');
  assert.strictEqual(p.$('tasktext').value, 'Book the dentist');
  assert.ok(!sendButton(p).disabled);
  assert.strictEqual(sendButton(p).textContent, 'Send');
  // The refused press is over: the same words pressed again are a new task.
  sendButton(p).click();
  assert.notStrictEqual((await p.pc.next('task', 2)).intent, sent.intent);
});

test('tasks are listed newest first, each in its state', async () => {
  const p = await bot();
  const states = ['queued', 'starting', 'working', 'waiting', 'done', 'failed', 'stopped'];
  await p.pc.say(
    tasks(
      states.map((state, i) =>
        entry({ intent: 'i' + i, id: 's' + i, state, title: 'Task ' + state, reply: state === 'done' ? '\nBooked for Friday.\nMore.' : state === 'failed' ? 'The push was refused.' : 'said', project: i === 2 ? '/srv/acme' : '' }),
      ),
    ),
  );
  const list = rows(p);
  assert.deepStrictEqual(list.map((r) => r.querySelector('.name').textContent), states.slice().reverse().map((s) => 'Task ' + s));
  const by = Object.fromEntries(list.map((r) => [r.querySelector('.name').textContent.slice(5), r]));
  const lamp = (s) => by[s].querySelector('.lamp').className;
  const line = (s) => by[s].querySelector('.line').textContent;
  assert.strictEqual(line('queued'), 'Queued · 3m');
  assert.strictEqual(lamp('queued'), 'lamp idle');
  assert.strictEqual(line('starting'), 'Starting · 3m');
  assert.strictEqual(lamp('starting'), 'lamp working');
  assert.strictEqual(line('working'), 'Working · 3m');
  assert.strictEqual(lamp('working'), 'lamp working');
  assert.strictEqual(line('waiting'), 'Waiting · 3m');
  assert.strictEqual(lamp('waiting'), 'lamp waiting');
  assert.ok(by.waiting.classList.contains('waiting'));
  assert.strictEqual(line('done'), 'Done · 3m');
  assert.strictEqual(lamp('done'), 'lamp review');
  assert.strictEqual(line('failed'), 'Failed · 3m');
  assert.strictEqual(lamp('failed'), 'lamp blocked');
  assert.strictEqual(line('stopped'), 'Stopped · 3m');
  assert.strictEqual(lamp('stopped'), 'lamp ended');
  // The start of the reply for a task that is done, and why one failed.
  assert.strictEqual(by.done.querySelector('.said').textContent, 'Booked for Friday.');
  assert.strictEqual(by.failed.querySelector('.said').textContent, 'The push was refused.');
  assert.strictEqual(by.working.querySelector('.said'), null);
  // No project is the human's own.
  assert.strictEqual(by.done.querySelector('.where').textContent, 'Me');
  assert.strictEqual(by.working.querySelector('.where').textContent, 'acme');
});

test('a new turn marks the reply as new until the task is opened', async () => {
  const p = await bot();
  await p.pc.say(tasks([entry({ state: 'working', turn: 0 })]));
  assert.strictEqual(rows(p)[0].querySelector('.new'), null);
  await p.pc.say(tasks([entry({ state: 'done', turn: 1, reply: 'Booked for Friday.' })]));
  assert.strictEqual(rows(p)[0].querySelector('.new').textContent, 'new');
  rows(p)[0].click();
  assert.ok(visible(p.$('task')));
  assert.strictEqual(p.$('title').textContent, 'Book the dentist');
  p.run('history.back()');
  assert.ok(visible(p.$('list')));
  assert.strictEqual(rows(p)[0].querySelector('.new'), null);
  // The same turn told again is not new, the next one is.
  await p.pc.say(tasks([entry({ state: 'done', turn: 1, reply: 'Booked for Friday.' })]));
  assert.strictEqual(rows(p)[0].querySelector('.new'), null);
  await p.pc.say(tasks([entry({ state: 'done', turn: 2, reply: 'Moved to Monday.' })]));
  assert.strictEqual(rows(p)[0].querySelector('.new').textContent, 'new');
  // A turn that ends while the task is open is read as it comes.
  rows(p)[0].click();
  await p.pc.say(tasks([entry({ state: 'done', turn: 3, reply: 'Moved to Tuesday.' })]));
  assert.match(p.$('taskbody').textContent, /Moved to Tuesday\./);
  p.run('history.back()');
  assert.strictEqual(rows(p)[0].querySelector('.new'), null);
});

test('a task opens with its reply, its branch or its files, a follow up and stop', async () => {
  const p = await bot({}, { folio: true });
  await p.pc.say(
    tasks([
      entry({ intent: 'home', id: 's1', state: 'done', turn: 1, reply: '**Booked** for Friday.', files: [{ name: 'notes/visit.md', size: 2048 }, { name: 'receipt.pdf', size: 300 }] }),
      entry({ intent: 'repo', id: 's2', state: 'working', title: 'Fix the build', project: '/srv/acme', kind: 'branch', branch: 'bot/fix-the-build' }),
    ]),
  );
  rows(p)[1].click();
  const body = p.$('taskbody');
  assert.strictEqual(body.querySelector('.tstate').textContent, 'Done · 3m');
  // Markdown is drawn, not shown as written.
  assert.strictEqual(body.querySelector('.treply').querySelector('strong').textContent, 'Booked');
  assert.strictEqual(body.querySelector('.tbranch'), null);
  assert.deepStrictEqual(texts(body.querySelector('.tfiles'), '.file'), ['notes/visit.md2 KB', 'receipt.pdf300 B']);
  // More can be said to it, and its turn being over there is nothing to stop.
  assert.ok(visible(p.$('say')));
  assert.ok(!visible(p.$('taskstop')));
  const say = p.$('say').querySelector('button[type=submit]');
  p.$('saytext').value = 'Make it Monday instead';
  say.click();
  assert.deepStrictEqual(pick(await p.pc.next('task_say')), { t: 'task_say', intent: 'home', text: 'Make it Monday instead' });
  // The words stay until the bot has them, and go out once.
  assert.strictEqual(p.$('saytext').value, 'Make it Monday instead');
  assert.ok(say.disabled);
  say.click();
  await p.pc.say({ t: 'tasked', intent: 'home', id: 's1', kind: 'files', branch: '' });
  assert.strictEqual(p.$('saytext').value, '');
  assert.ok(!say.disabled);
  await p.pc.quiet();
  assert.strictEqual(p.pc.sent('task_say').length, 1);

  p.run('history.back()');
  rows(p)[0].click();
  assert.strictEqual(p.$('title').textContent, 'Fix the build');
  assert.strictEqual(body.querySelector('.tbranch').textContent, 'bot/fix-the-build');
  assert.strictEqual(body.querySelector('.tfiles'), null);
  assert.ok(visible(p.$('taskstop')));
  p.$('taskstop').click();
  assert.deepStrictEqual(pick(await p.pc.next('task_stop')), { t: 'task_stop', intent: 'repo' });
});

// A message without the connection's id and count.
function pick(m) {
  const { s, n, ...rest } = m;
  return rest;
}

test('a follow up that is refused stays in its field, with the reason', async () => {
  const p = await bot();
  await p.pc.say(tasks([entry({ state: 'failed', turn: 1, reply: 'The push was refused.' })]));
  rows(p)[0].click();
  const say = p.$('say').querySelector('button[type=submit]');
  p.$('saytext').value = 'Try again';
  say.click();
  const sent = await p.pc.next('task_say');
  await p.pc.say({ t: 'error', for: 'task_say', intent: sent.intent, text: 'Two tasks are at work already.' });
  assert.ok(visible(p.$('tnote')));
  assert.strictEqual(p.$('tnote').textContent, 'Two tasks are at work already.');
  assert.strictEqual(p.$('saytext').value, 'Try again');
  assert.ok(!say.disabled);
});

test('a follow up is offered only to a task whose turn ended and whose session lives', async () => {
  const p = await bot();
  const shows = async (over) => {
    await p.pc.say(tasks([entry(over)]));
    if (!visible(p.$('task'))) rows(p)[0].click();
    return { say: visible(p.$('saytext')), stop: visible(p.$('taskstop')) };
  };
  assert.deepStrictEqual(await shows({ state: 'queued', id: '' }), { say: false, stop: true });
  assert.deepStrictEqual(await shows({ state: 'working' }), { say: false, stop: true });
  assert.deepStrictEqual(await shows({ state: 'waiting' }), { say: false, stop: true });
  assert.deepStrictEqual(await shows({ state: 'done', turn: 1 }), { say: true, stop: false });
  assert.deepStrictEqual(await shows({ state: 'failed', turn: 1 }), { say: true, stop: false });
  assert.deepStrictEqual(await shows({ state: 'stopped' }), { say: false, stop: false });
  // Over for good: its session is gone and nothing more can be said.
  assert.deepStrictEqual(await shows({ state: 'done', turn: 1, ended: true }), { say: false, stop: false });
  // Whatever is pressed then, nothing is sent.
  p.$('saytext').value = 'More';
  p.$('say').requestSubmit();
  p.$('taskstop').click();
  await p.pc.quiet();
  assert.strictEqual(p.pc.sent('task_say').length + p.pc.sent('task_stop').length, 0);
});

test('a reply that was cut is asked for whole, by its session', async () => {
  const p = await bot();
  await p.pc.say(tasks([entry({ id: 's7', state: 'done', turn: 1, reply: 'The start', reply_cut: true })]));
  rows(p)[0].click();
  assert.match(p.$('taskbody').textContent, /The start/);
  assert.deepStrictEqual(pick(await p.pc.next('reply')), { t: 'reply', id: 's7' });
  await p.pc.say({ t: 'reply', id: 's7', text: 'The start and all the rest' });
  assert.match(p.$('taskbody').textContent, /The start and all the rest/);
  // The same entry told again asks nothing more.
  await p.pc.say(tasks([entry({ id: 's7', state: 'done', turn: 1, reply: 'The start', reply_cut: true })]));
  assert.match(p.$('taskbody').textContent, /The start and all the rest/);
  await p.pc.quiet();
  assert.strictEqual(p.pc.sent('reply').length, 1);
  // A reply that is whole is not asked for.
  const q = await bot();
  await q.pc.say(tasks([entry({ state: 'done', turn: 1, reply: 'All of it' })]));
  rows(q)[0].click();
  await q.pc.quiet();
  assert.strictEqual(q.pc.sent('reply').length, 0);
});

test('a waiting task shows what its session asks, as the inbox does', async () => {
  const p = await bot();
  const ask = { kind: 'permission', tool: 'Bash', detail: 'rm -rf build', options: [{ label: 'Yes', keys: '1' }, { label: 'No', keys: '\u001b' }], since: now() - 30 };
  await p.pc.say({ t: 'sessions', list: [{ id: 's1', name: 'dentist', project: 'home', phase: 'waiting', line: '', ask }] });
  await p.pc.say(tasks([entry({ state: 'waiting' })]));
  rows(p)[0].click();
  const card = p.$('taskbody').querySelector('.card');
  assert.match(card.textContent, /Bash: rm -rf build/);
  card.querySelector('.pill').click();
  assert.deepStrictEqual(pick(await p.pc.next('input')), { t: 'input', id: 's1', data: '1' });
  assert.match(p.$('taskbody').querySelector('.card').textContent, /Sent: Yes/);
});

test('the hold switch shows what holds the bot and asks for the other', async () => {
  const p = await bot();
  assert.ok(visible(p.$('holdbtn')));
  assert.strictEqual(p.$('holdtext').textContent, '');
  assert.strictEqual(p.$('holdbtn').textContent, 'Hold');
  p.$('holdbtn').click();
  assert.deepStrictEqual(pick(await p.pc.next('bot_hold')), { t: 'bot_hold', on: true });
  // Nothing shows as held until the bot says so.
  assert.strictEqual(p.$('holdbtn').textContent, 'Hold');
  await p.pc.say(tasks([], { hold: true }));
  assert.strictEqual(p.$('holdtext').textContent, 'On hold');
  assert.strictEqual(p.$('holdbtn').textContent, 'Release');
  p.$('holdbtn').click();
  assert.deepStrictEqual(pick(await p.pc.next('bot_hold', 2)), { t: 'bot_hold', on: false });
  // A usage limit holds it too, and the same switch frees it.
  await p.pc.say(tasks([], { usage: true }));
  assert.strictEqual(p.$('holdtext').textContent, 'Held by a usage limit');
  p.$('holdbtn').click();
  assert.deepStrictEqual(pick(await p.pc.next('bot_hold', 3)), { t: 'bot_hold', on: false });
});

test('a phone that may only watch sees the tasks and replies, and no controls', async () => {
  const p = await bot({ control: false });
  await p.pc.say(tasks([entry({ state: 'working' }), entry({ intent: 'i2', id: 's2', state: 'done', turn: 1, reply: 'Booked.' })], { hold: true }));
  assert.ok(!visible(p.$('taskform')));
  assert.ok(!visible(p.$('holdbtn')));
  // What holds the bot is still said.
  assert.ok(visible(p.$('holdtext')));
  assert.strictEqual(p.$('holdtext').textContent, 'On hold');
  assert.strictEqual(rows(p).length, 2);
  rows(p)[0].click();
  assert.match(p.$('taskbody').textContent, /Booked\./);
  assert.ok(!visible(p.$('say')));
  p.run('history.back()');
  rows(p)[1].click();
  assert.ok(!visible(p.$('say')));
  assert.ok(!visible(p.$('taskstop')));
  // Nothing that needs control leaves the page, whatever is pressed.
  p.$('saytext').value = 'More';
  p.$('say').requestSubmit();
  p.$('taskstop').click();
  p.$('holdbtn').click();
  p.$('tasktext').value = 'Book the dentist';
  p.$('taskform').requestSubmit();
  await p.pc.quiet();
  assert.deepStrictEqual(p.pc.got().map((m) => m.t), ['hello']);
});

test('a notification about a task opens it, before or after the bot lists it', async () => {
  // The page was shut: the link carries the task, and the view waits for
  // the bot's list.
  const p = openPage({ hash: '#t=i1&pc=' + PC_ID });
  assert.ok(visible(p.$('task')));
  assert.match(p.$('taskbody').textContent, /Waiting for the bot/);
  await p.pc.greet({ bot: 1 });
  await p.pc.say({ t: 'sessions', list: [] });
  await p.pc.say(tasks([entry({ state: 'done', turn: 1, reply: 'Booked for Friday.' })]));
  assert.strictEqual(p.$('title').textContent, 'Book the dentist');
  assert.match(p.$('taskbody').textContent, /Booked for Friday\./);
  // The page was open: the service worker tells it.
  const q = await bot();
  await q.pc.say(tasks([entry({ state: 'failed', turn: 1, reply: 'The push was refused.' })]));
  q.fromWorker({ t: 'open', task: 'i1', pc: PC_ID });
  assert.ok(visible(q.$('task')));
  assert.match(q.$('taskbody').textContent, /The push was refused\./);
  // A task the bot does not list says so.
  q.fromWorker({ t: 'open', task: 'gone', pc: PC_ID });
  assert.match(q.$('taskbody').textContent, /does not list this task/);
});

// Closing tasks and adding projects go only to a bot that said "cowork":1.

// What the page asked with confirm, each answered with `yes`.
function asks(p, yes = true) {
  p.run(`asked = []; confirm = (q) => (asked.push(q), ${yes})`);
  return () => JSON.parse(p.run('JSON.stringify(asked)'));
}
const closeAll = (p) => p.$('tasks').querySelector('button.resume');

test('a finished task closes from its view without a question, and the list comes back', async () => {
  const p = await bot({ cowork: 1 });
  await p.pc.say(tasks([entry({ state: 'done', turn: 1, reply: 'Booked.' })]));
  const asked = asks(p);
  rows(p)[0].click();
  assert.ok(visible(p.$('taskclose')));
  p.$('taskclose').click();
  assert.deepStrictEqual(pick(await p.pc.next('task_close')), { t: 'task_close', intent: 'i1' });
  assert.deepStrictEqual(asked(), []);
  assert.ok(visible(p.$('list')));
  // Until the bot lists again the row stays, dimmed; then the list is what it says.
  assert.ok(rows(p)[0].classList.contains('closing'));
  await p.pc.say(tasks([]));
  assert.strictEqual(rows(p).length, 0);
});

test('a running task asks before it is stopped and closed', async () => {
  const p = await bot({ cowork: 1 });
  await p.pc.say(tasks([entry({ state: 'working' })]));
  rows(p)[0].click();
  let asked = asks(p, false);
  p.$('taskclose').click();
  assert.deepStrictEqual(asked(), ['Stop and close this task?']);
  await p.pc.quiet();
  assert.strictEqual(p.pc.sent('task_close').length, 0);
  assert.ok(visible(p.$('task')));
  asked = asks(p, true);
  p.$('taskclose').click();
  assert.deepStrictEqual(pick(await p.pc.next('task_close')), { t: 'task_close', intent: 'i1' });
  assert.ok(visible(p.$('list')));
});

test('finished rows close one by one, and all at once after one question', async () => {
  const p = await bot({ cowork: 1 });
  const t = (intent, state) => entry({ intent, state, title: 'T' + intent });
  await p.pc.say(tasks([t('w', 'working')]));
  // No finished task, nothing to close in the list.
  assert.strictEqual(closeAll(p), null);
  assert.strictEqual(p.$('tasks').querySelector('.tclose'), null);
  await p.pc.say(tasks([t('w', 'working'), t('d', 'done'), t('f', 'failed'), t('s', 'stopped')]));
  assert.strictEqual(rows(p).filter((r) => r.querySelector('.tclose')).length, 3);
  assert.strictEqual(rowOf(p, 'w').querySelector('.tclose'), null);
  rowOf(p, 'd').querySelector('.tclose').click();
  assert.deepStrictEqual(pick(await p.pc.next('task_close')), { t: 'task_close', intent: 'd' });
  // The tap on the cross does not open the task.
  assert.ok(visible(p.$('list')));
  assert.ok(rowOf(p, 'd').classList.contains('closing'));
  const asked = asks(p);
  closeAll(p).click();
  assert.deepStrictEqual(asked(), ['Close all finished tasks?']);
  assert.deepStrictEqual(pick(await p.pc.next('task_close', 2)), { t: 'task_close', finished: true });
  assert.strictEqual(rows(p).filter((r) => r.classList.contains('closing')).length, 3);
  assert.ok(!rowOf(p, 'w').classList.contains('closing'));
  // One the bot could not close says why, and shows as it is again.
  await p.pc.say({ t: 'error', for: 'task_close', intent: 'f', text: 'No task has that intent.' });
  assert.strictEqual(p.$('note').textContent, 'No task has that intent.');
  assert.ok(!rowOf(p, 'f').classList.contains('closing'));
});

// The row of the task with this intent, found by its title.
function rowOf(p, intent) {
  return rows(p).find((r) => r.querySelector('.name').textContent === 'T' + intent);
}

test('view only and an older bot see no close and no add', async () => {
  for (const hello of [{ cowork: 1, control: false }, {}]) {
    const p = await bot(hello);
    await p.pc.say(tasks([entry({ state: 'done', turn: 1 }), entry({ intent: 'i2', state: 'working' })]));
    assert.strictEqual(closeAll(p), null);
    assert.strictEqual(p.$('tasks').querySelector('.tclose'), null);
    assert.ok(!visible(p.$('addrepo')));
    assert.ok(!visible(p.$('repoform')));
    rows(p)[1].click();
    assert.ok(!visible(p.$('taskclose')));
    p.$('taskclose').click();
    p.$('repourl').value = 'acme/widgets';
    p.$('repoform').requestSubmit();
    await p.pc.quiet();
    assert.strictEqual(p.pc.sent('task_close').length + p.pc.sent('bot_project').length, 0);
  }
});

test('a repository is read as owner/name or any GitHub URL', async () => {
  const p = await bot({ cowork: 1 });
  const of = (text) => JSON.parse(p.run(`JSON.stringify(repoOf(${JSON.stringify(text)}))`));
  const want = { name: 'widgets', url: 'https://github.com/acme/widgets.git' };
  for (const text of ['acme/widgets', ' acme/widgets.git ', 'https://github.com/acme/widgets', 'https://github.com/acme/widgets.git', 'https://github.com/acme/widgets/', 'ssh://git@github.com/acme/widgets.git', 'git@github.com:acme/widgets.git', 'git@github.com:acme/widgets']) {
    assert.deepStrictEqual(of(text), want, text);
  }
  assert.deepStrictEqual(of('Acme-Co/my.site'), { name: 'my.site', url: 'https://github.com/Acme-Co/my.site.git' });
  for (const text of ['', 'widgets', 'https://gitlab.com/acme/widgets', 'acme/widgets/tree/main', '/srv/acme', 'acme/.hidden']) {
    assert.strictEqual(of(text), null, text);
  }
});

test('a project is added from the bot view and shows its copy until it is ready', async () => {
  const p = await bot({ cowork: 1 });
  assert.ok(visible(p.$('addrepo')));
  p.$('addrepo').click();
  assert.ok(visible(p.$('repoform')));
  const add = p.$('repoform').querySelector('button[type=submit]');
  p.$('repourl').value = 'not a repo';
  add.click();
  assert.match(p.$('repohint').textContent, /owner\/name/);
  p.$('repourl').value = 'https://github.com/acme/widgets';
  add.click();
  assert.deepStrictEqual(pick(await p.pc.next('bot_project')), { t: 'bot_project', name: 'widgets', url: 'https://github.com/acme/widgets.git' });
  assert.ok(add.disabled);
  // The bot writes it down at once and lists it while it copies.
  await p.pc.say(tasks([], { projects: [{ name: 'widgets', url: 'https://github.com/acme/widgets.git', project: '/home/bot/work/widgets', mirror: 'cloning', why: '' }] }));
  assert.strictEqual(p.$('repourl').value, '');
  assert.ok(!visible(p.$('repoform')));
  assert.deepStrictEqual(texts(p.$('taskproject'), 'option'), ['Me', 'acme', 'widgets · cloning']);
  await p.pc.say(tasks([], { projects: [{ name: 'widgets', url: 'https://github.com/acme/widgets.git', project: '/home/bot/work/widgets', mirror: 'ready', why: '' }] }));
  assert.deepStrictEqual(texts(p.$('taskproject'), 'option'), ['Me', 'acme', 'widgets']);
  p.$('taskproject').value = '/home/bot/work/widgets';
  p.$('tasktext').value = 'Fix the export';
  sendButton(p).click();
  assert.strictEqual((await p.pc.next('task')).project, '/home/bot/work/widgets');
});

test('a project the bot cannot reach says why, as the bot put it', async () => {
  const p = await bot({ cowork: 1 });
  p.$('addrepo').click();
  p.$('repourl').value = 'globex/secret';
  p.$('repoform').requestSubmit();
  await p.pc.next('bot_project');
  const why = 'The bot has no access to https://github.com/globex/secret.git: give its GitHub token access to this repository.';
  await p.pc.say({ t: 'error', for: 'bot_project', name: 'secret', text: why });
  assert.strictEqual(p.$('repohint').textContent, why);
  assert.strictEqual(p.$('repourl').value, 'globex/secret');
  assert.ok(!p.$('repoform').querySelector('button[type=submit]').disabled);
  // Listed as failed, the picker says so.
  await p.pc.say(tasks([], { projects: [{ name: 'secret', url: 'https://github.com/globex/secret.git', project: '/home/bot/work/secret', mirror: 'failed', why }] }));
  assert.deepStrictEqual(texts(p.$('taskproject'), 'option'), ['Me', 'acme', 'secret · failed']);
});

// Schedules go only to a bot that said "schedules":1.

const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;
function sched(over = {}) {
  return {
    id: 'c1',
    name: 'Morning news',
    when: { every: 'weekdays', at: '07:30' },
    tz: TZ,
    prompt: 'Read the news and tell me what matters',
    project: '',
    on: true,
    next: now() + 3600,
    last: 0,
    last_intent: '',
    by: 'phone:Pixel',
    ...over,
  };
}
const schedRows = (p) => p.$('scheds').querySelectorAll('.sched');
const addSched = (p) => p.$('scheds').querySelector('button.plus');
const saveButton = (p) => p.$('schedform').querySelector('button[type=submit]');

test('a rhythm reads in plain words', async () => {
  const p = await bot({ schedules: 1 });
  const words = (when, tz = TZ) => p.run(`rhythmWords(${JSON.stringify(when)}, ${JSON.stringify(tz)})`);
  assert.strictEqual(words({ every: 'day', at: '06:00' }), 'Every day at 06:00');
  assert.strictEqual(words({ every: 'weekdays', at: '07:30' }), 'Weekdays at 07:30');
  assert.strictEqual(words({ every: 'week', day: 'mon', at: '09:15' }), 'Mondays at 09:15');
  assert.strictEqual(words({ every: 'week', day: 'sun', at: '21:00' }), 'Sundays at 21:00');
  assert.strictEqual(words({ every: 'hours', hours: 4 }), 'Every 4 hours');
  assert.strictEqual(words({ every: 'hours', hours: 1 }), 'Every hour');
  // A time kept in another zone says which.
  const other = TZ === 'Asia/Tokyo' ? 'Europe/Oslo' : 'Asia/Tokyo';
  assert.strictEqual(words({ every: 'day', at: '06:00' }, other), `Every day at 06:00 (${other})`);
  for (const when of [{}, { every: 'day' }, { every: 'day', at: '25:00' }, { every: 'week', day: 'xyz', at: '07:00' }, { every: 'hours' }, { every: 'month', at: '07:00' }]) {
    assert.strictEqual(words(when), '', JSON.stringify(when));
  }
  const next = (d) => p.run(`nextWords(${Math.floor(d.getTime() / 1000)})`);
  const today = new Date();
  today.setHours(23, 59, 0, 0);
  assert.strictEqual(next(today), 'today 23:59');
  const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1, 7, 5);
  assert.strictEqual(next(tomorrow), 'tomorrow 07:05');
  const later = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 3, 18, 0);
  assert.strictEqual(next(later), `${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][later.getDay()]} 18:00`);
});

test('a bot that did not say schedules shows none, whatever it lists', async () => {
  const p = await bot({ cowork: 1 });
  await p.pc.say(tasks([], { schedules: [sched()] }));
  assert.ok(!visible(p.$('scheds')));
  assert.strictEqual(schedRows(p).length, 0);
});

test('schedules list with their rhythm, next run, switch and who made them', async () => {
  const p = await bot({ schedules: 1 });
  assert.ok(visible(p.$('scheds')));
  assert.strictEqual(p.$('scheds').textContent, 'Schedules+No schedules');
  await p.pc.say(tasks([], { schedules: [sched(), sched({ id: 'c2', name: 'Check the build', when: { every: 'hours', hours: 4 }, project: '/srv/acme', on: false, by: 'bot:i9' })] }));
  const [a, b] = schedRows(p);
  assert.strictEqual(a.querySelector('.name').textContent, 'Morning news');
  assert.match(a.querySelector('.line').textContent, /^Weekdays at 07:30 · next (today|tomorrow) \d\d:\d\d$/);
  assert.deepStrictEqual(texts(a, '.where'), ['Me']);
  assert.strictEqual(a.querySelector('.toggle').textContent, 'On');
  // One that is off has no next run, and the bot's own is marked.
  assert.strictEqual(b.querySelector('.line').textContent, 'Every 4 hours');
  assert.deepStrictEqual(texts(b, '.where'), ['bot', 'acme']);
  assert.strictEqual(b.querySelector('.toggle').textContent, 'Off');
  // The switch sends the whole schedule back, turned.
  b.querySelector('.toggle').click();
  assert.deepStrictEqual(pick(await p.pc.next('bot_schedule')), {
    t: 'bot_schedule', id: 'c2', name: 'Check the build', when: { every: 'hours', hours: 4 }, prompt: 'Read the news and tell me what matters', on: true, tz: TZ, project: '/srv/acme',
  });
  // The tap on the switch does not open it.
  assert.ok(visible(p.$('list')));
});

test('a schedule is added with the phone\'s time zone, and the form closes once the bot lists it', async () => {
  const p = await bot({ schedules: 1 });
  addSched(p).click();
  assert.ok(visible(p.$('sched')));
  assert.strictEqual(p.$('title').textContent, 'New schedule');
  assert.ok(!visible(p.$('schedtools')));
  assert.deepStrictEqual(texts(p.$('schedproject'), 'option'), ['Me', 'acme']);
  // Nothing leaves without a name and words.
  saveButton(p).click();
  assert.match(p.$('schedhint').textContent, /name/);
  p.$('schedname').value = 'Weekly review';
  p.$('schedprompt').value = '  Sum up the week\nand what is open  ';
  p.$('schedproject').value = '/srv/acme';
  p.$('schedevery').value = 'week';
  p.$('schedevery').dispatchEvent({ type: 'change' });
  assert.ok(visible(p.$('schedday')));
  assert.ok(visible(p.$('schedat')));
  p.$('schedday').value = 'fri';
  p.$('schedat').value = '16:45';
  saveButton(p).click();
  const sent = pick(await p.pc.next('bot_schedule'));
  assert.deepStrictEqual(sent, {
    t: 'bot_schedule', name: 'Weekly review', when: { every: 'week', day: 'fri', at: '16:45' }, prompt: 'Sum up the week\nand what is open', on: true, tz: TZ, project: '/srv/acme',
  });
  assert.ok(TZ && typeof TZ === 'string');
  assert.ok(saveButton(p).disabled);
  assert.strictEqual(saveButton(p).textContent, 'Saving...');
  await p.pc.say(tasks([], { schedules: [sched({ id: 'c3', name: 'Weekly review' })] }));
  assert.ok(visible(p.$('list')));
  assert.strictEqual(schedRows(p).length, 1);

  // Every few hours sends hours, not a time.
  addSched(p).click();
  p.$('schedname').value = 'Mail';
  p.$('schedprompt').value = 'Sort the mail';
  p.$('schedevery').value = 'hours';
  p.$('schedevery').dispatchEvent({ type: 'change' });
  assert.ok(!visible(p.$('schedat')));
  p.$('schedhours').value = '30';
  saveButton(p).click();
  assert.match(p.$('schedhint').textContent, /1 to 24/);
  p.$('schedhours').value = '3';
  saveButton(p).click();
  const hours = pick(await p.pc.next('bot_schedule', 2));
  assert.deepStrictEqual(hours.when, { every: 'hours', hours: 3 });
  assert.ok(!('project' in hours));
});

test('a schedule is edited in place, run now, and removed after one question', async () => {
  const p = await bot({ schedules: 1 });
  await p.pc.say(tasks([entry({ intent: 'r1', state: 'done', turn: 1, reply: 'Nothing new.', title: 'Morning news' })], { schedules: [sched({ last: now() - 7200, last_intent: 'r1', on: false })] }));
  schedRows(p)[0].click();
  assert.ok(visible(p.$('sched')));
  assert.strictEqual(p.$('title').textContent, 'Morning news');
  assert.strictEqual(p.$('schedname').value, 'Morning news');
  assert.strictEqual(p.$('schedevery').value, 'weekdays');
  assert.strictEqual(p.$('schedat').value, '07:30');
  assert.ok(visible(p.$('schedtools')));
  // An update from the bot leaves what is typed alone.
  p.$('schedat').value = '06:45';
  await p.pc.say(tasks([entry({ intent: 'r1', state: 'done', turn: 1, reply: 'Nothing new.', title: 'Morning news' })], { schedules: [sched({ last: now() - 7200, last_intent: 'r1', on: false })] }));
  assert.strictEqual(p.$('schedat').value, '06:45');
  saveButton(p).click();
  const edit = pick(await p.pc.next('bot_schedule'));
  assert.deepStrictEqual(edit, {
    t: 'bot_schedule', id: 'c1', name: 'Morning news', when: { every: 'weekdays', at: '06:45' }, prompt: 'Read the news and tell me what matters', on: false, tz: TZ,
  });
  await p.pc.say(tasks([entry({ intent: 'r1', state: 'done', turn: 1, reply: 'Nothing new.', title: 'Morning news' })], { schedules: [sched({ last: now() - 7200, last_intent: 'r1' })] }));
  assert.ok(visible(p.$('list')));

  schedRows(p)[0].click();
  p.$('schedrun').click();
  assert.deepStrictEqual(pick(await p.pc.next('bot_schedule_run')), { t: 'bot_schedule_run', id: 'c1' });
  assert.ok(p.$('schedrun').disabled);

  // Its last run opens as any task.
  assert.match(p.$('schedlast').textContent, /Last run/);
  p.$('schedlast').querySelector('.task').click();
  assert.ok(visible(p.$('task')));
  assert.match(p.$('taskbody').textContent, /Nothing new\./);
  p.run('history.back()');
  assert.ok(visible(p.$('list')));

  schedRows(p)[0].click();
  let asked = asks(p, false);
  p.$('schedremove').click();
  assert.deepStrictEqual(asked(), ['Remove this schedule?']);
  await p.pc.quiet();
  assert.strictEqual(p.pc.sent('bot_schedule_remove').length, 0);
  asked = asks(p, true);
  p.$('schedremove').click();
  assert.deepStrictEqual(pick(await p.pc.next('bot_schedule_remove')), { t: 'bot_schedule_remove', id: 'c1' });
  assert.ok(visible(p.$('list')));
  assert.ok(schedRows(p)[0].classList.contains('closing'));
  // One the bot refused shows as it was, with why.
  await p.pc.say({ t: 'error', for: 'bot_schedule', id: 'c1', text: 'No schedule has that id.' });
  assert.strictEqual(p.$('note').textContent, 'No schedule has that id.');
  assert.ok(!schedRows(p)[0].classList.contains('closing'));
});

test('a refused save keeps the form and says why', async () => {
  const p = await bot({ schedules: 1 });
  addSched(p).click();
  p.$('schedname').value = 'Too often';
  p.$('schedprompt').value = 'Ping';
  saveButton(p).click();
  await p.pc.next('bot_schedule');
  await p.pc.say({ t: 'error', for: 'bot_schedule', text: 'The bot keeps at most 20 schedules.' });
  assert.ok(visible(p.$('sched')));
  assert.strictEqual(p.$('snote').textContent, 'The bot keeps at most 20 schedules.');
  assert.strictEqual(p.$('schedname').value, 'Too often');
  assert.ok(!saveButton(p).disabled);
});

test('a phone that may only watch sees the schedules and no controls', async () => {
  const p = await bot({ schedules: 1, control: false });
  await p.pc.say(tasks([], { schedules: [sched()] }));
  assert.strictEqual(schedRows(p).length, 1);
  assert.match(schedRows(p)[0].textContent, /Weekdays at 07:30/);
  assert.strictEqual(addSched(p), null);
  assert.strictEqual(schedRows(p)[0].querySelector('.toggle'), null);
  schedRows(p)[0].click();
  assert.ok(visible(p.$('list')));
  p.run("openSched('c1', state.links[0])");
  assert.ok(visible(p.$('list')));
  p.$('schedform').requestSubmit();
  p.$('schedrun').click();
  p.$('schedremove').click();
  await p.pc.quiet();
  assert.deepStrictEqual(p.pc.got().map((m) => m.t), ['hello']);
});

// Sensors go only to a bot that said "sensors":1, and only a controller
// switches, runs or removes one.

function sensor(over = {}) {
  return {
    id: 'n1',
    name: 'exit1 errors',
    every: 5,
    cooldown: 120,
    path: '/home/bot/me/sensors/errors.sh',
    on: true,
    last: now() - 120,
    last_result: 'ok',
    last_reason: '',
    fired_at: 0,
    by: 'bot:t1',
    made: now() - 86400,
    ...over,
  };
}
const sensorRows = (p) => p.$('sensors').querySelectorAll('.sensor');

test('a bot that did not say sensors shows none, whatever it lists', async () => {
  const p = await bot({ schedules: 1 });
  await p.pc.say(tasks([], { sensors: [sensor()] }));
  assert.ok(!visible(p.$('sensors')));
  assert.strictEqual(sensorRows(p).length, 0);
});

test('sensors list with their rhythm, last result, switch and who made them', async () => {
  const p = await bot({ sensors: 1 });
  assert.ok(visible(p.$('sensors')));
  assert.strictEqual(p.$('sensors').textContent, 'SensorsNo sensors');
  await p.pc.say(tasks([], {
    sensors: [
      sensor(),
      sensor({ id: 'n2', name: 'signups', every: 60, project: '/srv/acme', last_result: 'fired', last_reason: 'No signup in 24 hours', fired_at: now() - 600, by: 'phone:Pixel' }),
      sensor({ id: 'n3', name: 'ci', every: 180, on: false, last_result: 'error', last_reason: 'exit 2' }),
      sensor({ id: 'n4', name: 'new', last: 0, last_result: null }),
    ],
  }));
  const [a, b, c, d] = sensorRows(p);
  assert.strictEqual(a.querySelector('.name').textContent, 'exit1 errors');
  assert.strictEqual(a.querySelector('.line').textContent, 'Every 5 min · ok 2m ago');
  assert.deepStrictEqual(texts(a, '.where'), ['bot', 'Me']);
  assert.strictEqual(a.querySelector('.toggle').textContent, 'On');
  assert.strictEqual(b.querySelector('.line').textContent, 'Every hour · fired 10m ago');
  assert.strictEqual(b.querySelector('.why').textContent, 'No signup in 24 hours');
  assert.deepStrictEqual(texts(b, '.where'), ['acme']);
  assert.strictEqual(c.querySelector('.line').textContent, 'Every 3 h · error 2m ago');
  assert.strictEqual(c.querySelector('.why').textContent, 'exit 2');
  assert.strictEqual(c.querySelector('.toggle').textContent, 'Off');
  assert.ok(c.classList.contains('off'));
  assert.strictEqual(d.querySelector('.line').textContent, 'Every 5 min · not run yet');
  // The switch sends only the turn, and the tap on it opens nothing.
  c.querySelector('.toggle').click();
  assert.deepStrictEqual(pick(await p.pc.next('bot_sensor')), { t: 'bot_sensor', id: 'n3', on: true });
  assert.strictEqual(p.$('sensors').querySelector('.stools'), null);
});

test('a sensor runs now and is removed after one question, and a refusal says why', async () => {
  const p = await bot({ sensors: 1 });
  await p.pc.say(tasks([], { sensors: [sensor()] }));
  sensorRows(p)[0].click();
  const tools = () => p.$('sensors').querySelector('.stools');
  assert.ok(tools());
  tools().querySelector('.srun').click();
  assert.deepStrictEqual(pick(await p.pc.next('bot_sensor_run')), { t: 'bot_sensor_run', id: 'n1' });
  assert.ok(tools().querySelector('.srun').disabled);
  assert.strictEqual(tools().querySelector('.srun').textContent, 'Running...');
  await p.pc.say({ t: 'error', for: 'bot_sensor_run', id: 'n1', text: 'That sensor is running now.' });
  assert.strictEqual(p.$('note').textContent, 'That sensor is running now.');
  assert.ok(!tools().querySelector('.srun').disabled);

  let asked = asks(p, false);
  tools().querySelector('.sremove').click();
  assert.deepStrictEqual(asked(), ['Remove this sensor?']);
  await p.pc.quiet();
  assert.strictEqual(p.pc.sent('bot_sensor_remove').length, 0);
  asked = asks(p, true);
  tools().querySelector('.sremove').click();
  assert.deepStrictEqual(pick(await p.pc.next('bot_sensor_remove')), { t: 'bot_sensor_remove', id: 'n1' });
  assert.ok(sensorRows(p)[0].classList.contains('closing'));
  await p.pc.say(tasks([], { sensors: [] }));
  assert.strictEqual(sensorRows(p).length, 0);
});

test('a phone that may only watch sees the sensors and no controls', async () => {
  const p = await bot({ sensors: 1, control: false });
  await p.pc.say(tasks([], { sensors: [sensor({ last_result: 'fired', last_reason: '5xx at 4.1%' })] }));
  assert.strictEqual(sensorRows(p).length, 1);
  assert.match(sensorRows(p)[0].textContent, /5xx at 4\.1%/);
  assert.strictEqual(sensorRows(p)[0].querySelector('.toggle'), null);
  sensorRows(p)[0].click();
  assert.strictEqual(p.$('sensors').querySelector('.stools'), null);
  await p.pc.quiet();
  assert.deepStrictEqual(p.pc.got().map((m) => m.t), ['hello']);
});
