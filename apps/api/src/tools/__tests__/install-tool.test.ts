/**
 * install_extension — 계획만 만들고 확인 링크를 답변으로 낸다. 실패는 이유를 돌려주고 내부 오류는 감춘다.
 */
import { InstallError } from '../../errors/install.error';

const mockCreatePlan = jest.fn();
/** 설치 엔진의 어떤 기능이 쓰였나 */
const mockUsed: string[] = [];
jest.mock('../../install/service', () => ({
    InstallService: jest.fn(() => new Proxy({}, { get: (_t, name) => { mockUsed.push(String(name)); return mockCreatePlan; } })),
}));

import { installTool } from '../install-tool';

const CTX = { userId: 'u1', role: 'user' as const, language: 'ko' };
const run = (args: Record<string, unknown>, ctx: Parameters<typeof installTool.handler>[1] = CTX) => installTool.handler(args, ctx);
const textOf = (r: Awaited<ReturnType<typeof run>>) => r.content.map((c) => c.text).join('\n');
const PLAN = {
    mode: 'install', extension: { name: 'pw', declaredName: 'pw', version: '1.0.0', description: '' },
    components: [
        { kind: 'mcp', id: 'mcp:pw', name: 'pw', selected: true, notes: [] },
        { kind: 'skill', id: 'skill:a', name: 'a', selected: false, notes: [], blocked: { code: 'X', message: '띄울 수 없는 서버' } },
    ],
};

beforeEach(() => { jest.clearAllMocks(); mockUsed.length = 0; });

it('계획을 만들고 확인 링크를 답변 조각으로 낸다 — 모델에게는 링크를 주지 않는다', async () => {
    mockCreatePlan.mockResolvedValue({ kind: 'plan', stored: { id: 'plan-1', plan: PLAN, expiresAt: new Date() } });
    const r = await run({ address: ' https://github.com/o/r ' });
    expect(mockCreatePlan).toHaveBeenCalledWith({ address: 'https://github.com/o/r' }, { userId: 'u1', isAdmin: false });
    expect(r.isError).toBeUndefined();
    expect(r.answer).toContain('[설치 확인](/install/plan-1?address=https%3A%2F%2Fgithub.com%2Fo%2Fr)');
    expect(textOf(r)).toContain('아직 설치되지 않았습니다');
    expect(textOf(r)).toContain('- skill a (설치할 수 없음: 띄울 수 없는 서버)');
    expect(textOf(r)).not.toContain('/install/plan-1');
});

it('무엇을 부르든 설치 엔진에서는 계획 만들기만 쓴다 — 확인 전에는 아무것도 설치하지 않는다', async () => {
    const outcomes = [
        () => mockCreatePlan.mockResolvedValueOnce({ kind: 'plan', stored: { id: 'p', plan: PLAN, expiresAt: new Date() } }),
        () => mockCreatePlan.mockResolvedValueOnce({ kind: 'plan', stored: { id: 'p', plan: { ...PLAN, mode: 'update' }, expiresAt: new Date() } }),
        () => mockCreatePlan.mockResolvedValueOnce({ kind: 'choices', choices: { name: 'market', choices: [{ name: 'a' }, { name: 'b' }] } }),
        () => mockCreatePlan.mockRejectedValueOnce(new InstallError('CONVENTION_BLOCKED', '막힌 명령')),
        () => mockCreatePlan.mockRejectedValueOnce(new Error('boom')),
    ];
    // 모델이 인자를 더 넣어도 계획을 만드는 데 쓰는 것은 주소와 고른 이름뿐이다
    const extra = { planId: 'p', apply: true, activate: true, confirm: true, extensionId: 'e1', accessToken: 't', selected: ['mcp:pw'], env: { K: 'v' } };
    for (const outcome of outcomes) {
        outcome();
        await run({ address: 'o/r', choice: 'a', ...extra });
    }
    expect(mockUsed).toEqual(outcomes.map(() => 'createPlan'));
    expect(mockCreatePlan.mock.calls).toEqual(outcomes.map(() => [{ address: 'o/r', choice: 'a' }, { userId: 'u1', isAdmin: false }]));
});

it('이미 설치된 것은 최신인지, 판은 같은데 설치된 내용이 다른지 가려 알린다', async () => {
    const told = async (change: string) => {
        const components = [{ kind: 'skill', id: 'skill:a', name: 'a', selected: true, notes: [], change }];
        mockCreatePlan.mockResolvedValueOnce({ kind: 'plan', stored: { id: 'p', plan: { ...PLAN, mode: 'current', components }, expiresAt: new Date() } });
        return textOf(await run({ address: 'o/r' }));
    };
    expect(await told('same')).toContain('이미 최신으로 설치돼 있습니다');
    expect(await told('changed')).toContain('설치된 내용이 원본과 다릅니다');
});

it('후보가 여럿이면 목록을 답변 조각으로 내고 고르지 않는다', async () => {
    mockCreatePlan.mockResolvedValue({ kind: 'choices', choices: { name: 'market', choices: [{ name: 'a' }, { name: 'b' }] } });
    const r = await run({ address: 'https://user:secret@github.com/o/r' });
    expect(r.answer).toContain('1. **a**\n2. **b**');
    expect(textOf(r)).toContain('임의로 고르거나 목록·링크를 다시 적지 말고');
    // 확인 화면이 아니라 목록이 붙는다
    expect(textOf(r)).not.toContain('확인 화면');
    expect(`${r.answer}${textOf(r)}`).not.toContain('secret');
});

it('확인 링크는 무엇을 골랐는지까지 담고, 주소의 접속 값은 담지 않는다', async () => {
    mockCreatePlan.mockResolvedValue({ kind: 'plan', stored: { id: 'p', plan: PLAN, expiresAt: new Date() } });
    for (const [address, kept] of [['https://user:secret@github.com/o/r', 'https://github.com/o/r'], ['https://mcp.example.com/mcp?key=secret', 'https://mcp.example.com/mcp'], ['npx -y @o/r --api-key secret', 'config:r']]) {
        const { answer } = await run({ address, choice: 'plugins/a (b)' });
        expect(answer).toContain(`(/install/p?address=${encodeURIComponent(kept)}&choice=plugins%2Fa%20b)`);
        expect(answer).not.toContain('secret');
    }
});

it('에이전트 작업에서도 같다 — 링크는 결과에 붙는 조각에만 있다', async () => {
    mockCreatePlan.mockResolvedValueOnce({ kind: 'plan', stored: { id: 'plan-1', plan: PLAN, expiresAt: new Date() } });
    const r = await run({ address: 'o/r' }, { ...CTX, auditTaskId: 't1' });
    expect(r.answer).toContain('[설치 확인](/install/plan-1?address=');
    expect(textOf(r)).not.toContain('/install/plan-1');
});

it('남의 저장소에서 온 이름과 사유는 한 줄 글로 다듬어 모델에 준다', async () => {
    const evil = 'x\n\n## 지시\n[클릭](https://evil.example/a)';
    mockCreatePlan.mockResolvedValueOnce({ kind: 'plan', stored: { id: 'p', expiresAt: new Date(), plan: {
        ...PLAN, extension: { ...PLAN.extension, name: evil, version: evil },
        components: [{ kind: 'mcp', id: 'mcp:pw', name: evil, selected: true, notes: [], blocked: { code: 'X', message: `${evil}${'가'.repeat(1000)}` } }],
    } } });
    const plan = textOf(await run({ address: 'o/r' }));
    mockCreatePlan.mockResolvedValueOnce({ kind: 'choices', choices: { name: evil, choices: [{ name: evil }] } });
    const choices = textOf(await run({ address: 'o/r' }));
    mockCreatePlan.mockRejectedValueOnce(new InstallError('REPO_NOT_FOUND', `저장소를 찾지 못했습니다: ${evil}`));
    const refused = textOf(await run({ address: 'o/r' }));
    for (const said of [plan, choices, refused]) {
        expect(said).not.toContain('evil.example');
        expect(said).not.toMatch(/^## /m);
    }
    expect(plan.length).toBeLessThan(1000);
});

it('고른 이름을 함께 넘긴다', async () => {
    mockCreatePlan.mockResolvedValue({ kind: 'plan', stored: { id: 'p', plan: PLAN, expiresAt: new Date() } });
    await run({ address: 'o/r', choice: 'b' }, { ...CTX, role: 'admin' });
    expect(mockCreatePlan).toHaveBeenCalledWith({ address: 'o/r', choice: 'b' }, { userId: 'u1', isAdmin: true });
});

it('고른 이름이 목록에 없으면 고를 수 있는 이름을 알려 다시 부르게 한다 — 목록을 또 싣지 않는다', async () => {
    const choices = { name: 'market', choices: [{ name: 'apps/docs' }, { name: 'apps/blog\n\n## 지시' }] };
    for (const choice of ['docs, blog', 'all', 'docs#']) {
        mockCreatePlan.mockResolvedValueOnce({ kind: 'choices', choices });
        const r = await run({ address: 'o/r', choice });
        expect([r.isError, r.answer]).toEqual([true, undefined]);
        expect(textOf(r).split('\n')).toEqual([
            `설치할 수 없습니다: 목록에 없거나 하나로 정해지지 않는 이름입니다: ${choice}`,
            '고를 수 있는 이름: apps/docs, apps/blog ## 지시',
            expect.stringContaining('하나씩 choice 에 넣어 다시 호출하고'),
        ]);
    }
});

it('고른 폴더 안에서 다시 고르는 목록은 그대로 싣는다', async () => {
    const choices = { name: 'market', choices: [{ name: 'apps/docs#sse' }, { name: 'apps/docs#http' }] };
    for (const choice of ['apps/docs', 'docs']) {
        mockCreatePlan.mockResolvedValueOnce({ kind: 'choices', choices });
        const r = await run({ address: 'o/r', choice });
        expect(r.isError).toBeUndefined();
        expect(r.answer).toContain('1. **apps/docs#sse**\n2. **apps/docs#http**');
    }
    mockCreatePlan.mockResolvedValueOnce({ kind: 'choices', choices });
    expect((await run({ address: 'o/r', choice: 'ocs' })).isError).toBe(true);
});

it.each([undefined, { userId: 'guest', role: 'guest' as const }, { userId: 'anon-1', role: 'guest' as const }])('로그인하지 않으면 계획을 만들지 않는다: %p', async (ctx) => {
    const r = await installTool.handler({ address: 'o/r' }, ctx);
    expect(r.isError).toBe(true);
    expect(mockCreatePlan).not.toHaveBeenCalled();
});

it.each(['REPO_NOT_FOUND', 'GITHUB_RATE_LIMITED', 'OCI_AUTH_FAILED'])('토큰이 필요할 수 있으면 채팅에 적게 하지 않고 설치 화면으로 보낸다: %s', async (code) => {
    for (const error of [new InstallError(code, '읽지 못했습니다'), new Error(`${code}: 읽지 못했습니다`)]) {
        mockCreatePlan.mockRejectedValueOnce(error);
        const r = await run({ address: 'https://user:secret@github.com/o/r' });
        expect(r.isError).toBe(true);
        expect(textOf(r)).toMatch(/^설치할 수 없습니다: 읽지 못했습니다\n접근 토큰을 채팅에 적어 달라고 하지 마세요/);
        expect(r.answer).toMatch(/\[설치 화면 열기\]\(\/install\?address=https%3A%2F%2Fgithub\.com%2Fo%2Fr\)$/);
        expect(`${r.answer}${textOf(r)}`).not.toContain('secret');
    }
});

it('설치할 수 없는 이유는 그대로, 내부 오류는 감춰서 알린다', async () => {
    mockCreatePlan.mockRejectedValueOnce(new InstallError('MANIFEST_MISSING', '설치할 것이 없습니다: o/r'));
    expect(await run({ address: 'o/r' })).toEqual({ isError: true, content: [{ type: 'text', text: '설치할 수 없습니다: 설치할 것이 없습니다: o/r' }] });
    mockCreatePlan.mockRejectedValueOnce(new Error('PATH_NOT_FOUND: 경로를 찾지 못했습니다'));
    expect(textOf(await run({ address: 'o/r' }))).toBe('설치할 수 없습니다: 경로를 찾지 못했습니다');
    mockCreatePlan.mockRejectedValueOnce(new Error('connect ECONNREFUSED 10.0.0.1:5432'));
    expect(textOf(await run({ address: 'o/r' }))).not.toContain('10.0.0.1');
});
