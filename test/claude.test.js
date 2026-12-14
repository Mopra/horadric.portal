// The Claude account and model on the phone page (docs/PORTAL.md in
// horadric.dev, "the Claude account and model"): the page run against a
// stand-in PC, see page.js.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { openPage, visible } = require('./page');

const account = {
  list: [
    { id: 'u1:o1', email: 'me@acme.test', plan: 'Team Premium', org: 'Acme', live: true },
    { id: 'u2:o2', email: 'me@globex.test', plan: 'Max 5x', live: false },
  ],
};
const model = {
  value: null,
  name: 'Opus 5.5',
  from: 'settings',
  choices: [
    { value: 'claude-opus-5-5', name: 'Opus 5.5' },
    { value: 'claude-sonnet-5-5', name: 'Sonnet 5.5' },
  ],
};

async function page(sessions = { account, model }, hello = {}) {
  const p = openPage();
  await p.pc.greet(hello);
  await p.pc.say({ t: 'sessions', list: [], ...sessions });
  return p;
}

const section = (p) => p.$('groups').querySelectorAll('.claude')[0];

test('an older PC that sends neither shows no Claude section', async () => {
  const p = await page({});
  assert.strictEqual(section(p), undefined);
});

test('the account in use and the model show, with what chose the model', async () => {
  const p = await page();
  const sec = section(p);
  assert.ok(visible(sec));
  const text = sec.textContent;
  assert.match(text, /me@acme\.test/);
  assert.match(text, /Team Premium · Acme/);
  assert.match(text, /In use/);
  assert.match(text, /Opus 5\.5, from Claude Code's settings/);
  assert.match(text, /running session/);
});

test('switching asks the PC for the kept account, and the model pick sends it', async () => {
  const p = await page();
  const sec = section(p);
  const button = sec.querySelectorAll('button.resume')[0];
  assert.strictEqual(button.textContent, 'Switch');
  button.click();
  const asked = await p.pc.next('account_switch');
  assert.strictEqual(asked.id, 'u2:o2');
  const pick = sec.querySelectorAll('select')[0];
  assert.strictEqual(pick.value, '');
  pick.value = 'claude-sonnet-5-5';
  pick.onchange();
  assert.strictEqual((await p.pc.next('model_set')).value, 'claude-sonnet-5-5');
  pick.value = '';
  pick.onchange();
  assert.strictEqual((await p.pc.next('model_set', 2)).value, null);
});

test('a switch under way says so, and a view only phone only looks', async () => {
  const p = await page({ account: { ...account, switching: { to: 'u2:o2', waits: 2 } }, model });
  assert.match(section(p).textContent, /Switching, waits for 2/);
  const v = await page({ account, model }, { control: false });
  assert.strictEqual(section(v).querySelectorAll('button.resume').length, 0);
  assert.strictEqual(section(v).querySelectorAll('select').length, 0);
});
