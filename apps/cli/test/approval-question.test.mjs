// Terminal handling of server approval waits in the built CLI (dist/approval-question.js, dist/pending-approval.js;
// run `npm run build --workspace=@openmake/cli` first). Questions are not tool approvals: the server reads an approval
// without text differently per question (ask_human → "approved, continue" with no answer; model_switch → switch to the
// local model; mcp_elicit → accept an empty form), so each question kind takes its own answer. The sets and labels the
// CLI keeps are compared with their server and web sources, which are read as text (the CLI cannot import them).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { DIST, runCli, tempHome } from './fake-server.mjs';

const require = createRequire(import.meta.url);
const Q = () => require(join(DIST, 'approval-question.js'));
const P = () => require(join(DIST, 'pending-approval.js'));
const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const src = (rel) => readFileSync(join(ROOT, rel), 'utf8');

/** `export const NAME = 'value'` in a source file, or undefined. */
function stringConst(text, name) {
  return new RegExp(`export const ${name}\\s*=\\s*'([^']*)'`).exec(text)?.[1];
}

test('the question set is the server HITL_ALWAYS_WAIT_TOOLS (what auto-approval never answers) and the web set', () => {
  const policy = src('apps/api/src/config/tool-policy.ts');
  const fallback = src('apps/api/src/config/role-model-fallback.ts');
  const body = /export const HITL_ALWAYS_WAIT_TOOLS[^=]*=\s*new Set\(\[([^\]]*)\]\)/.exec(policy)?.[1];
  assert.ok(body, 'HITL_ALWAYS_WAIT_TOOLS not found in tool-policy.ts');
  const server = body.split(',').map((s) => s.trim()).filter(Boolean).map((item) => {
    const quoted = /^'([^']*)'$/.exec(item);
    if (quoted) return quoted[1];
    const resolved = stringConst(fallback, item) ?? stringConst(policy, item);
    assert.ok(resolved, `cannot resolve ${item}`);
    return resolved;
  });
  const web = /HITL_QUESTION_TOOLS[^=]*=\s*new Set\(\[([^\]]*)\]\)/.exec(src('apps/web/lib/hitl-question.ts'))?.[1];
  assert.ok(web, 'HITL_QUESTION_TOOLS not found in web hitl-question.ts');
  const { HITL_QUESTION_TOOLS, MODEL_SWITCH_QUESTION_TOOL, APPROVAL_ANSWER_MODE, BROWSER_HANDOFF } = Q();
  assert.deepEqual([...HITL_QUESTION_TOOLS].sort(), [...server].sort());
  assert.ok(web.includes('MODEL_SWITCH_QUESTION_TOOL') && web.includes('"ask_human"') && web.includes('"mcp_elicit"'));
  assert.equal(MODEL_SWITCH_QUESTION_TOOL, stringConst(fallback, 'MODEL_SWITCH_QUESTION_TOOL'));
  assert.equal(APPROVAL_ANSWER_MODE, stringConst(src('apps/api/src/services/task-sandbox/browser-unresolved-gate.ts'), 'APPROVAL_ANSWER_MODE'));
  assert.match(src('apps/api/src/data/repositories/agent-task-approval-repository.ts'), new RegExp(`args\\?\\.handoff === '${BROWSER_HANDOFF}'`));
});

test('model switch choice names are the web names (ko.json modelSwitch.choices) and the server names', () => {
  const ko = JSON.parse(src('apps/web/messages/ko.json'));
  const { MODEL_SWITCH_CHOICE_LABELS } = Q();
  assert.deepEqual({ ...MODEL_SWITCH_CHOICE_LABELS }, ko.modelSwitch.choices);
  const block = /MODEL_SWITCH_CHOICE_LABELS[^=]*=\s*\{([^}]*)\}/.exec(src('apps/api/src/prompts/agent-task-model-switch.ts'))?.[1];
  assert.ok(block, 'MODEL_SWITCH_CHOICE_LABELS not found on the server');
  const server = Object.fromEntries([...block.matchAll(/(\w+):\s*'([^']*)'/g)].map((m) => [m[1], m[2]]));
  assert.deepEqual({ ...MODEL_SWITCH_CHOICE_LABELS }, server);
});

test('the handoff notice names the web buttons and the elicitation hint is the web hint', () => {
  const ko = JSON.parse(src('apps/web/messages/ko.json'));
  const { TEXT, elicitHint } = Q();
  assert.ok(TEXT.handoffNotice.includes(`‘${ko.agentTasks.takeover.openBrowser}’`));
  assert.ok(TEXT.handoffNotice.includes(`‘${ko.agentTasks.takeover.complete}’`));
  const args = { server: 'docs', requestedSchema: { properties: { title: { type: 'string' }, count: { type: 'integer' } }, required: ['title'] } };
  const web = `${ko.approvals.tasks.elicitHint.replace('{server}', 'docs').replace('{fields}', 'title*, count')} · `
    + ko.approvals.tasks.elicitJsonHint.replace('{example}', JSON.stringify({ title: '…', count: 0 }));
  assert.equal(elicitHint(args), web);
  assert.equal(elicitHint({ server: 'docs', requestedSchema: { properties: { q: {} } } }), ko.approvals.tasks.elicitHint.replace('{server}', 'docs').replace('{fields}', 'q'));
});

const MODEL_SWITCH_QUESTION = [
  '에이전트 역할에 배정한 모델 ext-model 을(를) 지금 쓸 수 없어요 — 크레딧이 떨어졌어요.',
  '로컬 모델 local-model 로 바꿔 계속할까요?',
  '1) 로컬 모델로 계속', '2) 이 역할은 앞으로도 로컬로', '3) 다시 시도', '4) 작업 중단',
  '번호나 선택지 이름으로 답하세요.',
].join('\n');
const modelSwitch = (choices = ['local_once', 'local_always', 'retry', 'abort']) => ({
  approvalId: 'apv-ms', toolName: 'model_switch',
  args: { question: MODEL_SWITCH_QUESTION, answerChoices: choices, answerChoiceLabels: Object.fromEntries(choices.map((c) => [c, `server ${c}`])) },
});
const ask = (args) => ({ approvalId: 'apv-ask', toolName: 'ask_human', args: { question: '어느 DB 를 쓸까요?', ...args } });

test('answer kinds: tool approvals, fixed choices, handoff before approval, structured, elicitation, text', () => {
  const { pendingAnswerKind } = Q();
  assert.equal(pendingAnswerKind('file_write', { path: 'a' }), 'tool');
  assert.equal(pendingAnswerKind('model_switch', modelSwitch().args), 'choices');
  assert.equal(pendingAnswerKind('model_switch', { question: 'q' }), 'text');
  assert.equal(pendingAnswerKind('ask_human', { question: 'q' }), 'text');
  assert.equal(pendingAnswerKind('ask_human', { question: 'q', answerMode: 'approval' }), 'approval');
  assert.equal(pendingAnswerKind('ask_human', { question: 'q', handoff: 'browser' }), 'browserHandoff');
  // both marks: handoff wins — approving a handoff question closes it before the web can hand the browser back
  assert.equal(pendingAnswerKind('ask_human', { question: 'q', handoff: 'browser', answerMode: 'approval' }), 'browserHandoff');
  const structured = { question: 'q', questions: [{ question: 'DB?', options: ['pg', 'mysql'] }] };
  assert.equal(pendingAnswerKind('ask_human', structured), 'structured');
  assert.equal(pendingAnswerKind('ask_human', { ...structured, handoff: 'browser' }), 'browserHandoff');
  assert.equal(pendingAnswerKind('ask_human', { ...structured, answerMode: 'approval' }), 'approval');
  // the marks are read on ask_human only — an MCP input request with the same keys is still a text answer
  assert.equal(pendingAnswerKind('mcp_elicit', { question: 'q', handoff: 'browser', answerMode: 'approval' }), 'elicit');
});

test('choices: numbers in the server forms, ids and names pick a choice; empty and unknown input ask again', () => {
  const { answerChoices, interpretChoice, choiceQuestionIntro, renderChoices } = Q();
  const choices = answerChoices('model_switch', modelSwitch().args);
  assert.deepEqual(choices.map((c) => c.label), ['로컬 모델로 계속', '이 역할은 앞으로도 로컬로', '다시 시도', '작업 중단']);
  for (const [input, id] of [['1', 'local_once'], ['2)', 'local_always'], ['3.', 'retry'], ['4번', 'abort'], ['RETRY', 'retry'], [' 작업 중단 ', 'abort']]) {
    assert.deepEqual(interpretChoice(choices, input), { ok: true, id }, input);
  }
  for (const input of ['', '  ', '0', '5', 'y', 'n', '로컬']) assert.equal(interpretChoice(choices, input).ok, false, input);
  assert.equal(choiceQuestionIntro(MODEL_SWITCH_QUESTION), MODEL_SWITCH_QUESTION.split('\n').slice(0, 2).join('\n'));
  assert.equal(renderChoices(choices.slice(0, 2)), '  1) 로컬 모델로 계속\n  2) 이 역할은 앞으로도 로컬로');
  // other fixed-choice questions use the server labels, then the id
  assert.deepEqual(answerChoices('other_question', { answerChoices: ['a', 'b'], answerChoiceLabels: { a: 'A 안' } }), [{ id: 'a', label: 'A 안' }, { id: 'b', label: 'b' }]);
});

/** Runs one approval through the handler with scripted terminal input; records prompts, lines and requests. */
async function handle(item, inputs, { interactive = true } = {}) { // an input of null = the input ended
  const asked = [];
  const said = [];
  const sent = [];
  const queue = [...inputs];
  const term = {
    interactive,
    ask: async (q) => { asked.push(q); assert.ok(queue.length > 0, `unexpected prompt: ${q}`); return queue.shift(); },
    say: (line) => { said.push(line); },
  };
  const api = {
    answerApproval: async (id, decision) => { sent.push({ path: `/api/agent-tasks/approvals/${id}/${decision}` }); },
    answerQuestion: async (id, text) => { sent.push({ path: `/api/agent-tasks/approvals/${id}/answer`, body: { text } }); },
  };
  const outcome = await P().handlePendingApproval(item, api, (talk) => talk(term));
  assert.equal(queue.length, 0, 'not every input was used');
  // the colour codes the handler writes are stripped before matching text
  return { outcome, asked, said, sent, out: [...said, ...asked].join('\n').replace(/\x1b\[[0-9;]*m/g, '') };
}

test('model switch: a number sends the choice id as the answer — never an approval or a rejection', async () => {
  const r = await handle(modelSwitch(), ['', 'y', '2']);
  assert.deepEqual(r.sent, [{ path: '/api/agent-tasks/approvals/apv-ms/answer', body: { text: 'local_always' } }]);
  assert.equal(r.outcome, 'answered');
  assert.match(r.out, /답 필요/);
  assert.doesNotMatch(r.out, /승인 필요|y=승인/);
  assert.ok(r.said.includes('  1) 로컬 모델로 계속\n  2) 이 역할은 앞으로도 로컬로\n  3) 다시 시도\n  4) 작업 중단'));
  assert.equal(r.asked.length, 3);
  // without retry (ask limit reached) the numbers follow the choices the server sent
  const capped = await handle(modelSwitch(['local_once', 'local_always', 'abort']), ['3']);
  assert.deepEqual(capped.sent, [{ path: '/api/agent-tasks/approvals/apv-ms/answer', body: { text: 'abort' } }]);
});

test('ask_human: the typed text is the answer ("y" included), empty asks again, /거절 rejects', async () => {
  const r = await handle(ask(), ['', 'postgres 로 해 주세요']);
  assert.deepEqual(r.sent, [{ path: '/api/agent-tasks/approvals/apv-ask/answer', body: { text: 'postgres 로 해 주세요' } }]);
  assert.match(r.out, /답 필요/);
  assert.deepEqual((await handle(ask(), ['y'])).sent, [{ path: '/api/agent-tasks/approvals/apv-ask/answer', body: { text: 'y' } }]);
  assert.deepEqual((await handle(ask(), ['/거절'])).sent, [{ path: '/api/agent-tasks/approvals/apv-ask/reject' }]);
  assert.deepEqual((await handle(ask(), ['/REJECT'])).sent, [{ path: '/api/agent-tasks/approvals/apv-ask/reject' }]);
});

test('approval-mode question: y approves and n rejects without text', async () => {
  assert.deepEqual((await handle(ask({ answerMode: 'approval' }), ['y'])).sent, [{ path: '/api/agent-tasks/approvals/apv-ask/approve' }]);
  const r = await handle(ask({ answerMode: 'approval' }), ['n']);
  assert.deepEqual(r.sent, [{ path: '/api/agent-tasks/approvals/apv-ask/reject' }]);
  assert.match(r.out, /답 필요[\s\S]*y=승인 \/ n=거절/);
});

test('browser handoff question: only a rejection can be sent; anything else leaves it for the web', async () => {
  for (const input of ['', 'y', '했어요']) {
    const r = await handle(ask({ handoff: 'browser' }), [input]);
    assert.deepEqual(r.sent, [], input);
    assert.equal(r.outcome, 'left');
  }
  const r = await handle(ask({ handoff: 'browser', questions: [{ question: '로그인?', options: ['했다'] }] }), ['n']);
  assert.deepEqual(r.sent, [{ path: '/api/agent-tasks/approvals/apv-ask/reject' }]);
  assert.match(r.out, /웹에서 이어 주세요/);
});

test('structured ask_human: numbers pick options and the answers go as one text; /거절 rejects', async () => {
  const args = { questions: [{ question: 'DB?', options: ['pg', 'mysql'], recommended: 'pg' }, { question: '이름?' }] };
  const r = await handle(ask(args), ['2', '', 'orders']);
  assert.deepEqual(r.sent, [{ path: '/api/agent-tasks/approvals/apv-ask/answer', body: { text: '1) mysql; 2) orders' } }]);
  assert.deepEqual((await handle(ask(args), ['/거절'])).sent, [{ path: '/api/agent-tasks/approvals/apv-ask/reject' }]);
});

test('mcp_elicit: shows the fields and sends the typed text as the answer', async () => {
  const item = { approvalId: 'apv-el', toolName: 'mcp_elicit', args: { server: 'docs', question: '제목을 알려 주세요', requestedSchema: { properties: { title: { type: 'string' } }, required: ['title'] } } };
  const r = await handle(item, ['분기 보고서']);
  assert.deepEqual(r.sent, [{ path: '/api/agent-tasks/approvals/apv-el/answer', body: { text: '분기 보고서' } }]);
  assert.match(r.out, /docs 서버의 입력 요청 · 항목: title\*/);
});

test('tool approvals keep the y/n prompt: y approves, anything else rejects', async () => {
  const tool = { approvalId: 'apv-t', toolName: 'file_write', args: { path: 'a.txt' } };
  const r = await handle(tool, ['y']);
  assert.deepEqual(r.sent, [{ path: '/api/agent-tasks/approvals/apv-t/approve' }]);
  assert.match(r.out, /승인 필요: file_write[\s\S]*y=승인 \/ n=거부/);
  assert.deepEqual((await handle(tool, [''])).sent, [{ path: '/api/agent-tasks/approvals/apv-t/reject' }]);
});

test('every part of a question is shown in the visible form; what is sent is the original text', async () => {
  const bad = 'a\x1b[2K\r\u202eb';
  const seen = 'a\\x1b[2K\\r\\u{202e}b';
  const two = ask({ question: 'q', intro: bad, questions: [{ question: `${bad}\n  y=승인: `, options: [`${bad}\n  2) 안전`, 'x'] }] });
  const item = (toolName, args, more = {}) => ({ approvalId: 'apv-v', toolName, args, ...more });
  for (const [p, input] of [
    [item(bad, {}), 'n'],
    [item('file_write', {}, { kind: bad }), 'n'],
    [item('file_write', {}, { question: bad }), 'n'],
    [item('file_write', { question: bad }), 'n'],
    [ask({ question: bad }), '답'],
    [ask({ question: bad, answerMode: 'approval' }), 'n'],
    [ask({ question: bad, handoff: 'browser' }), 'n'],
    [item('model_switch', { question: bad, answerChoices: [bad] }), '1'],
    [item('mcp_elicit', { question: 'q', server: bad, requestedSchema: { properties: { [bad]: {}, c: {} } } }), '답'],
    [two, '1'],
  ]) {
    const { out } = await handle(p, [input]);
    assert.ok(out.includes(seen), `${p.toolName}: ${JSON.stringify(out)}`);
    assert.doesNotMatch(out, /[\x1b\r\u202e]/, p.toolName);
  }
  const r = await handle(two, ['1']);
  assert.equal(r.said[2], `${seen}\n  │   y=승인: \n  1) ${seen}\\n  2) 안전\n  2) x`);
  assert.deepEqual(r.sent, [{ path: '/api/agent-tasks/approvals/apv-ask/answer', body: { text: `${bad}\n  2) 안전` } }]);
  assert.deepEqual((await handle(item('model_switch', { answerChoices: [bad] }), ['1'])).sent, [{ path: '/api/agent-tasks/approvals/apv-v/answer', body: { text: bad } }]);
});

test('ended input (Ctrl+D) rejects every wait, like a run without a terminal', async () => {
  for (const item of [modelSwitch(), ask(), ask({ answerMode: 'approval' }), ask({ handoff: 'browser' }), { approvalId: 'apv-t', toolName: 'file_write', args: {} }]) {
    const { sent } = await handle(item, [null]);
    assert.deepEqual(sent, [{ path: `/api/agent-tasks/approvals/${item.approvalId}/reject` }], item.toolName);
  }
});

test('non-interactive runs (also what --yes leaves behind) reject every wait — no question is approved or answered', async () => {
  const items = [
    modelSwitch(), ask(), ask({ answerMode: 'approval' }), ask({ handoff: 'browser' }),
    ask({ questions: [{ question: 'DB?', options: ['pg'], recommended: 'pg' }] }),
    { approvalId: 'apv-el', toolName: 'mcp_elicit', args: { question: 'q' } },
    { approvalId: 'apv-t', toolName: 'file_write', args: {} },
  ];
  for (const item of items) {
    const r = await handle(item, [], { interactive: false });
    assert.deepEqual(r.sent, [{ path: `/api/agent-tasks/approvals/${item.approvalId}/reject` }], item.toolName);
    assert.deepEqual(r.asked, []);
  }
});

test('--yes help says questions and floor calls keep asking and the shell is confirmed separately', async (t) => {
  const r = await runCli(tempHome(t), ['help']);
  assert.equal(r.code, 0, r.err);
  const help = r.out.replace(/\s+/g, ' ');
  assert.match(help, /--yes: 이 작업의 서버 도구 승인을 묻지 않고 넘김/);
  assert.match(help, /질문\(답 필요\)과 자격증명·지시 파일 쓰기, 외부 MCP 도구, 메모리 저장/);
  assert.match(help, /셸 실행은 따로 확인/);
  assert.match(help, /비대화형 실행은 --yes 와 같고, 묻는 항목과 셸 실행은 거절됨/);
  assert.doesNotMatch(help, /파일 쓰기류/);
});
