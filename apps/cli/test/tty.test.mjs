// One question at a time, one line per question (dist/tty.js; run `npm run build --workspace=@openmake/cli` first).
// The terminal is a fake input stream; what is written to it is what the user types.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { DIST } from './fake-server.mjs';
import { fakeTty } from './fake-tty.mjs';

const require = createRequire(import.meta.url);
const { Tty } = require(join(DIST, 'tty.js'));

/** `terminal: true` makes readline read key by key, as on a real terminal; false is a terminal whose output is piped. */
function open({ terminal = true, input = fakeTty() } = {}) {
  const output = Object.assign(new PassThrough(), { isTTY: terminal, columns: 80 });
  let text = '';
  output.on('data', (d) => { text += d; });
  let interrupts = 0;
  const tty = new Tty(input, output, () => { interrupts += 1; });
  const shown = async (s) => {
    for (let i = 0; i < 300 && !text.includes(s); i += 1) await wait(10);
    assert.ok(text.includes(s), `not shown: ${s} in ${JSON.stringify(text)}`);
  };
  return { tty, input, shown, text: () => text, interrupts: () => interrupts };
}
const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
const ask = (tty, q) => tty.dialog((term) => term.ask(q));

for (const terminal of [true, false]) {
  test(`two questions at once: one line answers one of them (output ${terminal ? 'on the terminal' : 'piped'})`, async () => {
    const { tty, input, shown, text } = open({ terminal });
    const answers = [];
    const first = ask(tty, 'run? ').then((a) => answers.push(['run', a]));
    const second = ask(tty, 'write? ').then((a) => answers.push(['write', a]));
    await shown('run? ');
    await wait(100);
    assert.ok(!text().includes('write? '));
    input.write('y\n');
    await first;
    await shown('write? ');
    await wait(100);
    assert.deepEqual(answers, [['run', 'y']]);
    input.write(' n \n');
    await second;
    assert.deepEqual(answers, [['run', 'y'], ['write', 'n']]);
    assert.equal(input.isRaw, false);
  });

  test(`what was typed before a question is not its answer (output ${terminal ? 'on the terminal' : 'piped'})`, async () => {
    const { tty, input, shown } = open({ terminal });
    input.write('y\ny'); // a line, and a character that would end up in front of the next line
    const first = ask(tty, 'first? ');
    await shown('first? ');
    input.write('a\nb\nc\n'); // one answer; the other lines came before the second question
    assert.equal(await first, 'a');
    const second = ask(tty, 'second? ');
    await shown('second? ');
    input.write('d\n');
    assert.equal(await second, 'd');
  });
}

test('a dialog keeps the terminal until all its questions are answered, and lets go when it fails', async () => {
  const { tty, input, shown, text } = open();
  const talk = tty.dialog(async (term) => { await term.ask('one? '); term.say('more'); await term.ask('two? '); throw new Error('talk failed'); });
  const next = ask(tty, 'next? ');
  await shown('one? ');
  input.write('v\n');
  await shown('two? ');
  assert.ok(!text().includes('next? '));
  input.write('x\n');
  await assert.rejects(talk, /talk failed/);
  await shown('next? ');
  input.write('ok\n');
  assert.equal(await next, 'ok');
});

test('a note does not cut into the open question, and comes before the questions that wait', async () => {
  const { tty, input, shown, text } = open();
  tty.note('idle'); // nothing is open: printed right away
  assert.equal(text(), 'idle\n');
  // what is said about an answer once it has been worked through is printed before the next question
  const first = ask(tty, 'first? ').then(async (a) => { await null; await null; await null; tty.note(`about ${a}`); });
  const second = tty.dialog(async (term) => { term.say('second'); return term.ask('second? '); });
  await shown('first? ');
  tty.note('held'); // a question is open: printed when it is over
  await wait(50);
  assert.ok(!text().includes('held'));
  input.write('y\n');
  await first;
  await shown('second? ');
  const at = ['first? ', 'held\n', 'about y\n', 'second\n'].map((s) => text().indexOf(s));
  assert.ok(at.every((n, i) => n >= 0 && (i === 0 || n > at[i - 1])), JSON.stringify([at, text()]));
  input.write('n\n');
  assert.equal(await second, 'n');
});

test('a note that came during a dialog is printed even when the dialog fails', async () => {
  const { tty, text } = open();
  await assert.rejects(tty.dialog(async () => { tty.note('held'); throw new Error('talk failed'); }), /talk failed/);
  assert.equal(text(), 'held\n');
});

test('Ctrl+D is no answer (null) and the next question is still asked', async () => {
  const { tty, input, shown } = open();
  const first = ask(tty, 'first? ');
  await shown('first? ');
  input.write('\x04');
  assert.equal(await first, null);
  const second = ask(tty, 'second? ');
  await shown('second? ');
  input.write('y\n');
  assert.equal(await second, 'y');
});

test('Ctrl+C is not an answer — it goes to the process, also in the moment before a question is shown', async () => {
  const { tty, input, shown, interrupts } = open();
  let settled = false;
  void ask(tty, 'first? ').finally(() => { settled = true; });
  await shown('first? ');
  input.write('\x03');
  await wait(50);
  assert.equal(interrupts(), 1);
  assert.equal(settled, false);
  assert.equal(input.isRaw, false);

  const other = open();
  other.input.write('\x03');
  void ask(other.tty, 'q? ');
  await wait(150);
  assert.equal(other.interrupts(), 1);
  assert.equal(other.text(), '');
  assert.equal(other.input.isRaw, false);
});

test('the terminal is put back when something throws while typed-ahead text is dropped', async () => {
  const broken = fakeTty();
  const listeners = broken.listenerCount('data');
  broken.resume = () => { assert.equal(broken.isRaw, true); throw new Error('resume failed'); };
  await assert.rejects(ask(open({ input: broken }).tty, 'q? '), /resume failed/);
  assert.equal(broken.isRaw, false);
  assert.equal(broken.listenerCount('data'), listeners);

  const input = fakeTty();
  const tty = new Tty(input, new PassThrough(), () => { throw new Error('interrupt failed'); });
  input.write('\x03');
  await assert.rejects(ask(tty, 'q? '), /interrupt failed/);
  assert.equal(input.isRaw, false);
  assert.equal(input.listenerCount('data'), 0);
});

test('without a terminal nothing is dropped, and ended input is no answer', async () => {
  const { tty, input } = open({ terminal: false, input: new PassThrough() });
  assert.equal(await tty.dialog(async (term) => term.interactive), false);
  input.write('https://omk.example\n');
  assert.equal(await ask(tty, 'url? '), 'https://omk.example');
  input.end();
  assert.equal(await ask(tty, 'key? '), null);
  assert.equal(await ask(tty, 'again? '), null);
});
