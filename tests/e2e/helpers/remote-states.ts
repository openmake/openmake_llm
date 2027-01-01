/** 폰 화면이 가질 수 있는 상태 — 칸을 넘기기 쉬운 긴 경로·해시·명령을 넣어 둔다(remote-screen.spec.ts 가 크기를 잰다). */
const PATH = 'packages/workspace-configuration/src/internal/very-long-directory-name/remote-session-controller.integration.test.ts';
const HASH = 'f3a9c1d27be84056a1b2c3d4e5f60718293a4b5c6d7e8f9012345678abcdef01';
const CMD = `OPENMAKE_ENV=staging node --test --test-reporter=spec ${PATH} --token-file=/Users/user/Library/ApplicationSupport/openmake/${HASH}`;
const big = { at: 'pairing', digits: null, isMissed: false };
const open = { at: 'open', isNew: false, now: { type: 'now', session: 's', asks: [], deskOnly: [], untold: 0 }, talk: null, isRead: true, isStopping: false, card: null, more: 0, unreadable: 0, note: null };
const command = { text: CMD, notes: ['이 명령은 폴더 밖의 파일을 바꿀 수 있습니다. This command can change files outside the folder.'], skill: 'review-and-release', folder: `/Users/user/projects/${PATH}`, sandbox: true, sandboxNote: '네트워크 없음 · no network' };
const shown = { title: '명령을 돌리려고 합니다 — run the command below', body: '', command, detail: null };
const file = { title: '파일을 고치려고 합니다', body: '두 파일이 바뀝니다.', command: null, detail: { notes: ['저장하지 않은 글이 있습니다'], lines: [PATH, HASH], blocks: [
  { mark: 'skip', text: '… 120' }, { mark: 'remove', text: `const a = "${HASH}";` }, { mark: 'add', text: `const a = readFileSync("${PATH}", "utf8");` }, { mark: '', text: '    return a;' }] } };
const card = (step: string, s: object = shown, isMissed = false) => ({ ask: { id: 1 }, shown: s, step, isMissed });
const r = (s: string, x = {}) => ({ s, ...x });
const tool = (id: number, op: string, state: string, depth = 0, x = {}) => ({ kind: 'tool', id, depth, name: op, shown: depth ? 'npm run test' : PATH, result: `${HASH}\n${PATH}:12:4 error`, state, op, ms: 12345, code: 1, ...x });
const OPS = ['read', 'list', 'find', 'edit', 'make', 'delete', 'cmd', 'server', 'check', 'agent', 'todo', 'skill', 'mcp', 'other'];
const ST = ['running', 'done', 'failed', 'denied', 'stopped', 'unknown'];
const talk = (blocks: object[], x = {}) => ({ seq: 1, from: 1, state: 'running', title: 'openmake-workspace-with-a-rather-long-folder-name-2027', blocks, changedFiles: 12, canStop: true, cut: null, ...x });
const q = (id: number) => ({ kind: 'question', id, text: '원격 화면의 시험을 모두 고치고 결과를 알려 줘. Fix every failing test and tell me what changed.', skill: 'review' });
const answer = { kind: 'answer', id: 90, open: false, parts: [
  { t: 'h', level: 2, runs: [r('고친 것 What changed')] }, { t: 'p', runs: [r('세 곳을 '), r('고쳤습니다', { bold: true }), r(' — '), r(PATH, { code: true })] },
  { t: 'quote', runs: [r('이 글은 인용입니다. '), r(HASH)] }, { t: 'code', lang: 'ts', text: `${CMD}\nconst x = 1;` }, { t: 'rule' },
  { t: 'table', align: ['left', 'center', 'right', 'none'], head: [[r('파일 File')], [r('통과 Passed')], [r('실패 Failed')], [r('메모 Notes')]], rows: [{ cells: [[r(PATH)], [r('1,771')], [r('0')], [r('모두 통과했습니다 all green')]] }, { cells: [[r('합계')], [r('3')], [r('0')], [r('')]], whole: true }] },
] };
const everything = [q(1), ...OPS.map((o, i) => tool(10 + i, o, ST[i % 6], i % 4)), answer,
  ...['stopped', 'failed', 'cut', 'unknown'].map((held, i) => ({ kind: 'answer', id: 100 + i, open: false, parts: [], held })), { kind: 'answer', id: 105, open: true, parts: [] },
  { kind: 'changed', id: 110, commands: true, files: [{ path: PATH, added: 12345, removed: 6789, new: true, deleted: false }, { path: 'a.ts', added: 0, removed: 3, new: false, deleted: true }] },
  { kind: 'undone', id: 111, redo: false, text: '되돌리지 못한 것이 있습니다', files: ['done', 'removed', 'skipped'].map((state) => ({ path: PATH, state, why: '그 뒤에 고쳐졌습니다 changed since', kept: [`/Users/user/${PATH}.orig`] })) },
  { kind: 'note', id: 112, depth: 0, text: '알림입니다', given: [{ from: HASH + HASH, text: CMD }] }, { kind: 'error', id: 113, depth: 0, text: `Connection refused: https://gateway.example.com/${HASH}` }, { kind: 'long', id: 114 }];
/** 이름 → 그 상태. 이름이 `-opened` 로 끝나면 도구의 줄을 모두 펼친다 */
export const STATES: Record<string, object> = {
  loading: { at: 'loading' }, joining: { at: 'joining' },
  ...Object.fromEntries(['browser', 'address', 'lock', 'store'].map((why) => [`unsupported-${why}`, { at: 'unsupported', why }])),
  'pair-joining': { ...big, step: 'joining' }, 'pair-digits': { ...big, step: 'digits', digits: '488 888' }, 'pair-digits6': { ...big, step: 'digits', digits: '488888' },
  'pair-enroll': { ...big, step: 'enroll' }, 'pair-enroll-missed': { ...big, step: 'enroll', isMissed: true }, 'pair-enrolling': { ...big, step: 'enrolling' }, 'pair-saving': { ...big, step: 'saving' },
  ...Object.fromEntries(['qr', 'late', 'other', 'broken'].map((why) => [`failed-${why}`, { at: 'failed', why }])),
  ...Object.fromEntries(['nokey', 'other', 'gone'].map((why) => [`repair-${why}`, { at: 'repair', why }])),
  ...Object.fromEntries(['lost', 'elsewhere', 'refused'].map((why) => [`off-${why}`, { at: 'off', why, note: null }])),
  'off-note': { at: 'off', why: 'lost', note: { how: 'unsure', title: shown.title, isCommand: true } },
  'locked-ask': { at: 'locked', step: 'ask', isMissed: false }, 'locked-missed': { at: 'locked', step: 'ask', isMissed: true }, 'locked-checking': { at: 'locked', step: 'checking', isMissed: false }, 'locked-sent': { at: 'locked', step: 'sent', isMissed: false },
  'open-new': { ...open, isNew: true }, 'open-none': open, 'open-reading': { ...open, isRead: false },
  'open-working': { ...open, talk: talk([q(1), tool(2, 'cmd', 'running')]) }, 'open-stopping': { ...open, isStopping: true, talk: talk([q(1)]) },
  'open-done': { ...open, talk: talk([q(1), answer], { state: 'idle', canStop: false }) }, 'open-failed': { ...open, talk: talk([q(1), { kind: 'error', id: 2, depth: 0, text: 'x' }], { state: 'idle', canStop: false }) },
  ...Object.fromEntries(['drawing', 'armed', 'open', 'checking', 'sent', 'refused', 'unsure'].map((s) => [`ask-${s}`, { ...open, card: card(s), more: 3, talk: talk([q(1)], { state: 'asking' }) }])),
  'ask-missed': { ...open, card: card('open', shown, true) }, 'ask-file': { ...open, card: card('open', file) }, 'ask-no-sandbox': { ...open, card: card('open', { ...shown, command: { ...command, sandbox: false, notes: [], skill: null } }) },
  'desk-only': { ...open, now: { ...open.now, deskOnly: [{ id: 3, title: `무엇을 할지 고르세요 ${PATH}` }], untold: 2 }, unreadable: 1 },
  ...Object.fromEntries(['allowed', 'denied', 'unsure'].map((how) => [`note-${how}`, { ...open, note: { how, title: shown.title, isCommand: false } }])),
  'note-command': { ...open, note: { how: 'allowed', title: shown.title, isCommand: true } }, 'note-untitled': { ...open, note: { how: 'unsure', title: null, isCommand: true } },
  'talk-all': { ...open, talk: talk(everything) }, 'talk-all-opened': { ...open, talk: talk(everything.map((b) => b.kind === 'tool' ? { ...b, mcp: { server: 'filesystem-server', tool: 'read_multiple_files' }, count: { of: 'lines', n: 1234 }, change: { path: PATH, added: 10, removed: 2 } } : b)) },
  'talk-older': { ...open, talk: talk([q(1), q(2), q(3)]) }, 'talk-cut': { ...open, talk: talk([q(1)], { cut: 5 }) },
};
