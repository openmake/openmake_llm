/** 설치 화면의 판정(apps/web/lib/install-plan.ts) — 순수 함수라 api Jest 에서 검증한다. */
// apps/api tsconfig rootDir 밖 파일이라 require 로 런타임만 불러온다(ts-jest 가 변환)
export {};
const lib = require('../../../../web/lib/install-plan') as {
    isInstallPlanId: (v: string) => boolean;
    installPlanPath: (id: string) => string;
    installPlanIdFromHref: (href: string | undefined, origin: string | undefined) => string | null;
    componentsOf: (plan: unknown, kind: string) => { id: string }[];
    defaultSelection: (plan: unknown) => Set<string>;
    selectionCounts: (plan: unknown, selected: ReadonlySet<string>) => { kind: string; total: number; selected: number; max: number }[];
    overLimit: (counts: unknown) => { kind: string }[];
    willBeRemoved: (plan: unknown, selected: ReadonlySet<string>) => { id: string }[];
    missingInputs: (plan: unknown, selected: ReadonlySet<string>, values: unknown) => { componentId: string; key: string }[];
    applyBody: (plan: unknown, selected: ReadonlySet<string>, values: unknown) => { select: string[]; env: Record<string, Record<string, string>> };
    canApply: (plan: unknown, selected: ReadonlySet<string>, values: unknown) => boolean;
    replanTarget: (plan: unknown) => unknown;
    needsReplan: (code: string | null) => boolean;
    installFailure: (e: unknown) => { code: string | null; message: string; missing: unknown[] };
    codedText: (t: unknown, locale: string, item: { code: string | null; message: string; detail?: string }) => string;
    groupNotices: (notices: unknown, isKnown: (code: string) => boolean) => { code: string; items: { message: string }[] }[];
    parseNotice: (text: string) => { code: string; message: string };
    versionLabel: (version: string) => string;
    revisionLabel: (plan: unknown) => string;
    anyConnecting: (c: unknown) => boolean;
    canReconnect: (c: unknown) => boolean;
    sourceHref: (address: string) => string | null;
    shortRevision: (commit: string) => string;
    launchLine: (server: unknown) => string;
    formatSize: (bytes: number) => string;
    bulkUpdateReview: (plan: unknown) => string | null;
};

const ID = '0f8fad5b-d9cb-469f-a165-70867728950e';
const ORIGIN = 'https://chat.example.test';

const skill = (id: string, over: Record<string, unknown> = {}) => ({
    id, kind: 'skill', name: id, description: '', selected: true, change: 'new', notes: [], path: `${id}/SKILL.md`, fromCommand: false, bytes: 10, assets: [], ...over,
});
const mcp = (id: string, inputs: unknown[] = [], over: Record<string, unknown> = {}) => ({
    id, kind: 'mcp', name: id, description: '', selected: true, change: 'new', notes: [], transport: 'stdio', command: 'npx', args: ['-y', id],
    url: null, sandboxNetwork: 'full', inputs, ...over,
});
const input = (key: string, over: Record<string, unknown> = {}) => ({ key, sensitive: true, required: true, satisfied: false, ...over });
const plan = (components: unknown[], over: Record<string, unknown> = {}) => ({
    id: ID, status: 'ready', mode: 'install', existing: null, source: { kind: 'git', address: 'https://github.com/o/r', url: 'https://github.com/o/r', commit: 'abc', path: '' },
    components, maxSelected: { skill: 2, agent: 1, mcp: 2 }, ...over,
});

describe('installPlanIdFromHref — 카드로 바꿀 링크', () => {
    it.each([
        [`/install/${ID}`, ID],
        [`/install/${ID}/`, ID],
        [`/install/${ID}?address=https%3A%2F%2Fgithub.com%2Fo%2Fr&choice=a%2Fb#x`, ID],
        [`/install/${ID.toUpperCase()}`, ID],
        [`${ORIGIN}/install/${ID}`, ID],
    ])('%s → 계획 id', (href, want) => {
        expect(lib.installPlanIdFromHref(href, ORIGIN)).toBe(want);
    });

    it.each([
        ['다른 사이트의 같은 모양', `https://evil.test/install/${ID}`],
        ['이 주소로 시작하는 다른 사이트', `${ORIGIN}.evil.test/install/${ID}`],
        ['프로토콜 없는 다른 사이트', `//evil.test/install/${ID}`],
        ['주소 입력 화면', '/install'],
        ['id 가 아님', '/install/latest'],
        ['아래 경로', `/install/${ID}/apply`],
        ['다른 경로', `/x/install/${ID}`],
        ['스크립트 주소', `javascript:/install/${ID}`],
    ])('%s 는 카드로 만들지 않는다', (_name, href) => {
        expect(lib.installPlanIdFromHref(href, ORIGIN)).toBeNull();
    });

    it('주소가 없거나 출처를 모르면 null, 만든 링크는 되읽는다', () => {
        expect(lib.installPlanIdFromHref(undefined, ORIGIN)).toBeNull();
        expect(lib.installPlanIdFromHref(`${ORIGIN}/install/${ID}`, undefined)).toBeNull();
        expect(lib.installPlanIdFromHref(lib.installPlanPath(ID), undefined)).toBe(ID);
        expect(lib.isInstallPlanId('0f8fad5b')).toBe(false);
    });
});

describe('선택', () => {
    const p = plan([skill('a'), skill('b', { selected: false }), skill('c', { blocked: { code: 'CONVENTION_BLOCKED', message: 'x' } }), mcp('m')]);

    it('처음에는 서버가 고른 것 중 막히지 않은 것만', () => {
        expect([...lib.defaultSelection(p)]).toEqual(['a', 'm']);
    });

    it('종류별 수 — 없는 종류는 뺀다', () => {
        expect(lib.selectionCounts(p, new Set(['a', 'm']))).toEqual([
            { kind: 'skill', total: 3, selected: 1, max: 2 },
            { kind: 'mcp', total: 1, selected: 1, max: 2 },
        ]);
        expect(lib.componentsOf(p, 'agent')).toEqual([]);
    });

    it('상한을 넘은 종류', () => {
        const big = plan([skill('a'), skill('b'), skill('c')]);
        const all = new Set(['a', 'b', 'c']);
        expect(lib.overLimit(lib.selectionCounts(big, all)).map((c) => c.kind)).toEqual(['skill']);
        expect(lib.canApply(big, all, {})).toBe(false);
        expect(lib.canApply(big, new Set(['a', 'b']), {})).toBe(true);
    });

    it('아무것도 고르지 않으면 적용할 수 없다', () => {
        expect(lib.canApply(p, new Set(), {})).toBe(false);
    });

    it('업데이트에서 선택을 푼 설치분만 지워진다 — 새것·원래 고르지 않은 것·새 설치는 아니다', () => {
        const comps = [skill('old', { change: 'same' }), skill('mod', { change: 'changed' }), skill('fresh', { change: 'new' }), skill('off', { change: 'same', selected: false })];
        expect(lib.willBeRemoved(plan(comps, { mode: 'update' }), new Set(['mod'])).map((c) => c.id)).toEqual(['old']);
        expect(lib.willBeRemoved(plan(comps, { mode: 'current' }), new Set(['old', 'mod', 'fresh'])).map((c) => c.id)).toEqual([]);
        expect(lib.willBeRemoved(plan(comps), new Set())).toEqual([]);
    });
});

describe('입력', () => {
    const p = plan([
        skill('s'),
        mcp('m', [input('API_KEY'), input('REGION', { required: false }), input('SAVED', { satisfied: true })]),
        mcp('n', [input('TOKEN')]),
    ]);

    it('고른 서버의 빈 필수 칸만 — 선택 칸과 저장된 값은 비워도 된다', () => {
        expect(lib.missingInputs(p, new Set(['s', 'm']), {})).toEqual([{ componentId: 'm', key: 'API_KEY' }]);
        expect(lib.missingInputs(p, new Set(['m']), { m: { API_KEY: '   ' } })).toEqual([{ componentId: 'm', key: 'API_KEY' }]);
        expect(lib.missingInputs(p, new Set(['m']), { m: { API_KEY: 'k' } })).toEqual([]);
        expect(lib.missingInputs(p, new Set(['s']), {})).toEqual([]);
    });

    it('보내는 값은 고른 서버의 채운 칸뿐 — 고르지 않은 서버에 적은 값은 보내지 않는다', () => {
        const values = { m: { API_KEY: ' k ', REGION: '', SAVED: '  ', NOT_A_FIELD: 'x' }, n: { TOKEN: 'secret' } };
        expect(lib.applyBody(p, new Set(['s', 'm']), values)).toEqual({ select: ['s', 'm'], env: { m: { API_KEY: 'k' } } });
    });

    it('계획에 없는 id 는 보내지 않는다', () => {
        expect(lib.applyBody(p, new Set(['s', 'ghost']), {})).toEqual({ select: ['s'], env: {} });
    });
});

describe('다시 만들기', () => {
    it('업데이트는 설치된 확장으로, 새 설치는 주소로, 붙여 넣은 설정은 다시 만들지 못한다', () => {
        const existing = { extensionId: 'e1', version: '1', commit: 'c' };
        expect(lib.replanTarget(plan([], { mode: 'update', existing }))).toEqual({ extensionId: 'e1' });
        expect(lib.replanTarget(plan([], { mode: 'current', existing }))).toEqual({ extensionId: 'e1' });
        expect(lib.replanTarget(plan([]))).toEqual({ address: 'https://github.com/o/r' });
        expect(lib.replanTarget(plan([], { source: { kind: 'config', address: '(설정)', url: '', commit: 'h', path: '' } }))).toBeNull();
    });

    it.each([['INSTALL_PLAN_STALE', true], ['INSTALL_PLAN_EXPIRED', true], ['INSTALL_PLAN_NOT_FOUND', true], ['REQUIRED_INPUT_MISSING', false], [null, false]])('%s → %s', (code, want) => {
        expect(lib.needsReplan(code)).toBe(want);
    });
});

describe('installFailure', () => {
    const apiError = (status: number, body: unknown) => Object.assign(new Error(`HTTP ${status}`), { status, body });

    it('서버 응답의 코드·문구·빈 칸', () => {
        expect(lib.installFailure(apiError(422, { success: false, error: { code: 'REQUIRED_INPUT_MISSING', message: '빈 칸', details: { missing: [{ componentId: 'm', key: 'K' }, { key: 1 }, null] } } })))
            .toEqual({ code: 'REQUIRED_INPUT_MISSING', message: '빈 칸', missing: [{ componentId: 'm', key: 'K' }] });
    });

    it('코드만 문자열이고 문구가 바깥에 있는 응답', () => {
        expect(lib.installFailure(apiError(409, { success: false, error: 'MCP_SERVER_NOT_APPROVED', message: '승인한 뒤 로그인할 수 있습니다' })))
            .toEqual({ code: 'MCP_SERVER_NOT_APPROVED', message: '승인한 뒤 로그인할 수 있습니다', missing: [] });
        expect(lib.installFailure(apiError(400, { error: null }))).toEqual({ code: null, message: '', missing: [] });
    });

    it('서버의 답이 아니면(오류 화면·네트워크 실패) 빈 문구 — 화면이 일반 문구를 쓴다', () => {
        expect(lib.installFailure(apiError(502, '<html>'))).toEqual({ code: null, message: '', missing: [] });
        expect(lib.installFailure(new TypeError('Failed to fetch'))).toEqual({ code: null, message: '', missing: [] });
        expect(lib.installFailure(null)).toEqual({ code: null, message: '', missing: [] });
    });
});

describe('codedText — 아는 코드는 번역하고 모르면 서버 문구', () => {
    const t = Object.assign((k: string, v: { detail: string }) => `[${k}${v.detail && ` ${v.detail}`}]`, { has: (k: string) => k === 'NO_COMPONENTS' });
    it.each([
        ['ko 는 서버 문구가 더 자세하다', 'ko', { code: 'NO_COMPONENTS', message: '자세한 문구' }, '자세한 문구'],
        ['ko 라도 문구가 코드뿐이면 번역', 'ko', { code: 'NO_COMPONENTS', message: 'NO_COMPONENTS' }, '[NO_COMPONENTS]'],
        ['ko 라도 문장이 아닌 원본 오류면 번역', 'ko', { code: 'NO_COMPONENTS', message: '500 /repos/o/r' }, '[NO_COMPONENTS]'],
        ['모르는 코드의 원본 오류는 그대로', 'ko', { code: 'NEW_CODE', message: '500 /repos/o/r' }, '500 /repos/o/r'],
        ['다른 언어는 번역', 'en', { code: 'NO_COMPONENTS', message: '자세한 문구' }, '[NO_COMPONENTS]'],
        ['덧붙일 값도 번역에 넣는다', 'en', { code: 'NO_COMPONENTS', message: '자세한 문구', detail: 'Bash(git:*)' }, '[NO_COMPONENTS Bash(git:*)]'],
        ['ko 의 서버 문구에는 값이 이미 들어 있다', 'ko', { code: 'NO_COMPONENTS', message: '자세한 문구', detail: 'x' }, '자세한 문구'],
        ['모르는 코드는 서버 문구', 'en', { code: 'NEW_CODE', message: '문구' }, '문구'],
        ['모르는 코드에 문구도 없으면 코드', 'en', { code: 'NEW_CODE', message: '' }, 'NEW_CODE'],
        ['코드가 없으면 문구', 'en', { code: null, message: '문구' }, '문구'],
        ['둘 다 없으면 빈 문자열', 'ko', { code: null, message: '' }, ''],
        // 코드 자리에 점이 든 값이 오면 다른 메시지 키를 읽게 된다
        ['코드 모양이 아니면 번역하지 않는다', 'en', { code: 'a.b', message: '문구' }, '문구'],
    ])('%s', (_name, locale, item, want) => {
        expect(lib.codedText(t, locale, item)).toBe(want);
    });
});

describe('안내 묶기', () => {
    const n = (code: string, message: string) => ({ code, message });

    it('같은 안내는 처음 나온 자리에 한 줄로 — 모르는 코드는 문구가 제각각이라 묶지 않는다', () => {
        const groups = lib.groupNotices(
            [n('SKIP', 'a'), n('OTHER', 'x'), n('SKIP', 'b'), n('NOTICE', 'p'), n('NOTICE', 'q'), n('SKIP', 'c')],
            (code) => code === 'SKIP' || code === 'OTHER',
        );
        expect(groups.map((g) => [g.code, g.items.map((i) => i.message).join('')])).toEqual([['SKIP', 'abc'], ['OTHER', 'x'], ['NOTICE', 'p'], ['NOTICE', 'q']]);
    });

    it('설치 기록의 글은 코드와 문구로 나눈다 — 코드가 없으면 그대로', () => {
        expect(lib.parseNotice('ASSET_FAILED: a.sh — 500: x')).toEqual(n('ASSET_FAILED', 'a.sh — 500: x'));
        expect(lib.parseNotice('훅은 설치되지 않습니다: 4개')).toEqual(n('NOTICE', '훅은 설치되지 않습니다: 4개'));
        expect(lib.parseNotice('URL: 확인')).toEqual(n('URL', '확인'));
    });
});

describe('버전·리비전 표시', () => {
    const show = (over: Record<string, unknown> = {}, kind = 'git', commit = '0123456789abcdef0123456789abcdef01234567') =>
        lib.revisionLabel({ source: { kind, commit }, extension: { version: '1.2.0' }, existing: null, mode: 'install', ...over });

    it('버전을 적지 않은 원본은 버전을 보이지 않는다', () => {
        expect([lib.versionLabel('1.0.0'), lib.versionLabel('0.0.0'), lib.versionLabel('')]).toEqual(['1.0.0', '', '']);
    });

    it('커밋은 짧게, 업데이트는 전후로, 버전과 같으면 되풀이하지 않는다', () => {
        expect(show()).toBe('0123456');
        expect(show({}, 'package', '1.2.0')).toBe('');
        expect(show({}, 'package', '1.3.0')).toBe('1.3.0');
        expect(show({ mode: 'update', existing: { commit: 'fedcba9876543210fedcba9876543210fedcba98' } })).toBe('fedcba9 → 0123456');
        expect(show({}, 'git', '')).toBe('');
    });

    it.each(['remote', 'config'])('%s 의 리비전은 내용에서 계산한 값이라 보이지 않는다', (kind) => {
        expect(show({}, kind)).toBe('');
        expect(show({ mode: 'update', existing: { commit: 'a'.repeat(40) } }, kind)).toBe('');
    });
});

describe('연결·표시', () => {
    it('연결 중이면 다시 읽고, 실패·쉬는 중이면 다시 연결할 수 있다(꺼 둔 것은 아니다)', () => {
        expect(lib.anyConnecting([{ state: 'connected' }, { state: 'connecting' }])).toBe(true);
        expect(lib.anyConnecting([{ state: 'failed' }])).toBe(false);
        expect(lib.canReconnect([{ state: 'connected' }, { state: 'off' }])).toBe(true);
        expect(lib.canReconnect([{ state: 'needs_sign_in' }, { state: 'connecting' }, { state: 'disabled' }])).toBe(false);
    });

    it('열 수 있는 주소만 링크로', () => {
        expect(lib.sourceHref('https://github.com/o/r')).toBe('https://github.com/o/r');
        for (const a of ['npm:pkg', 'javascript:alert(1)', 'http://x.test', 'o/r', 'https://a b']) expect(lib.sourceHref(a)).toBeNull();
    });

    it('커밋은 앞 7자, 버전은 그대로', () => {
        expect(lib.shortRevision('0123456789abcdef0123456789abcdef01234567')).toBe('0123456');
        expect(lib.shortRevision('1.2.3')).toBe('1.2.3');
    });

    it('MCP 서버가 하는 일 한 줄', () => {
        expect(lib.launchLine(mcp('pkg'))).toBe('npx -y pkg');
        expect(lib.launchLine(mcp('r', [], { transport: 'streamable-http', command: null, args: [], url: 'https://mcp.test/mcp' }))).toBe('https://mcp.test/mcp');
    });

    it.each([[0, '0 B'], [1023, '1023 B'], [1536, '1.5 KB'], [20480, '20 KB'], [3 * 1024 * 1024, '3.0 MB']])('%d → %s', (bytes, want) => {
        expect(lib.formatSize(bytes)).toBe(want);
    });
});

describe('bulkUpdateReview — 한꺼번에 업데이트해도 되는 계획', () => {
    const update = (components: unknown[], over: Record<string, unknown> = {}) =>
        plan(components, { mode: 'update', existing: { extensionId: 'e', version: '1', commit: 'a' }, permissions: { requested: null, blocked: [], state: 'undeclared' }, notices: [], ...over });

    it('바뀐 스킬·에이전트, 그대로인 MCP 서버만이면 그대로 적용한다', () => {
        expect(lib.bulkUpdateReview(update([skill('a', { change: 'changed' }), skill('b', { change: 'new' }), mcp('m', [], { change: 'same' })]))).toBeNull();
    });

    it.each([
        ['permissions', update([skill('a', { change: 'changed' })], { permissions: { requested: ['network:internet'], blocked: ['network:internet'], state: 'review_required' } })],
        ['removals', update([skill('a', { change: 'changed' })], { notices: [{ code: 'COMPONENTS_WILL_BE_REMOVED', message: 'x', detail: 'old' }] })],
        ['removals', update([skill('a', { change: 'same', blocked: { code: 'X', message: 'x' } }), skill('b', { change: 'changed' })])],
        ['servers', update([skill('a', { change: 'changed' }), mcp('m')])],
        ['servers', update([mcp('m', [], { change: 'changed' })])],
        ['inputs', update([mcp('m', [input('KEY')], { change: 'same' })])],
        ['selection', update([skill('a', { selected: false })])],
        ['selection', update([skill('a', { change: 'changed' }), skill('b', { change: 'changed' }), skill('c', { change: 'changed' })])],
    ])('%s 는 사람이 본다', (reason, p) => {
        expect(lib.bulkUpdateReview(p)).toBe(reason);
    });

    it('고르지 않은(기본 선택 밖) 새 MCP 서버는 실행되지 않으니 막지 않는다', () => {
        expect(lib.bulkUpdateReview(update([skill('a', { change: 'changed' }), mcp('m', [], { selected: false })]))).toBeNull();
    });
});

describe('문구(정적) — 한꺼번에 업데이트의 사유가 5개 언어에 있다', () => {
    const fs = require('fs') as typeof import('fs');
    const path = require('path') as typeof import('path');
    it.each(['ko', 'en', 'ja', 'zh', 'de'])('%s', (lang) => {
        const { extensions } = JSON.parse(fs.readFileSync(path.join(__dirname, `../../../../web/messages/${lang}.json`), 'utf8'));
        for (const k of ['permissions', 'removals', 'servers', 'inputs', 'selection', 'choices']) {
            expect(extensions.update.reviewReason[k]).toEqual(expect.any(String));
        }
    });
});

describe('문구(정적) — 화면이 조합하는 키가 5개 언어에 있다', () => {
    const fs = require('fs') as typeof import('fs');
    const path = require('path') as typeof import('path');
    it.each(['ko', 'en', 'ja', 'zh', 'de'])('%s', (lang) => {
        const { install: m } = JSON.parse(fs.readFileSync(path.join(__dirname, `../../../../web/messages/${lang}.json`), 'utf8'));
        const want: [Record<string, unknown>, string[]][] = [
            [m.mode, ['install', 'update', 'current']],
            [m.apply, ['install', 'update', 'current']],
            [m.done, ['install', 'update', 'current']],
            [m.use, ['skill', 'agent', 'mcp']],
            [m.kinds, ['skill', 'agent', 'mcp']],
            [m.component.change, ['new', 'changed', 'same']],
            [m.connection.state, ['connected', 'connecting', 'failed', 'needs_sign_in', 'off', 'disabled']],
        ];
        for (const [group, keys] of want) for (const k of keys) expect(group[k]).toEqual(expect.any(String));
        // 모든 코드는 화면이 번역할 수 있는 모양이다
        for (const code of Object.keys(m.codes)) expect(code).toMatch(/^[A-Z][A-Z0-9_]*$/);
    });
});
