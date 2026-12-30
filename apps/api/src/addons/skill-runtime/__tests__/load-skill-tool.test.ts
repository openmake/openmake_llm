/**
 * load_skill 핸들러 — 이름만 주면 본문, asset_paths 를 주면 그 스킬에 딸린 파일만. 못 찾으면 안내 + miss 기록.
 */
const findMock = jest.fn();
jest.mock('../skill-manager', () => ({ getSkillManager: () => ({
    findSkillsByNames: async (names: string[], userId?: string) => (await findMock(names, userId)).map((s: object) => ({ calledAs: names, ...s })),
    commandOf: async (s: { id: string }) => `cmd-${s.id}`,
}) }));
const recordAutoSelectMock = jest.fn();
const recordUsageMock = jest.fn();
jest.mock('../skill-usage-log', () => ({
    autoSelectFlags: () => ({ topK: 3 }),
    recordSkillUsage: (...a: unknown[]) => recordUsageMock(...a),
    recordAutoSelect: (...a: unknown[]) => recordAutoSelectMock(...a),
}));
const query = jest.fn();
jest.mock('../../../data/models/unified-database', () => ({ getPool: () => ({ query: (...a: unknown[]) => query(...a) }) }));

import { loadSkillTool } from '../load-skill-tool';
import { runWithToolMediaSink } from '../../../utils/tool-media-sink';
import { INSTRUCTION_MAX_CHARS, MAX_TOOL_RESULT_CHARS } from '../../../config/runtime-limits';
import type { UserContext } from '../../../tool-contract/types';

const ctx = { userId: 'u9' } as unknown as UserContext;
const call = async (args: Record<string, unknown>) => {
    const r = await loadSkillTool.handler(args as never, ctx);
    return (r.content[0] as { text: string }).text;
};
/** 스킬 s-big: 본문 20,000자 + 파일 2개 */
const BIG = { id: 's-big', name: 'brainstorming', createdBy: 'u9', updatedAt: new Date(0), content: 'BODY-HEAD ' + 'x'.repeat(20_000) + ' BODY-TAIL' };
const FILES = [
    { id: 'f1', skill_id: 's-big', rel_path: 'scripts/start.sh', content: Buffer.from('#!/bin/sh\necho hi\n') },
    { id: 'f2', skill_id: 's-big', rel_path: 'visual-companion.md', content: Buffer.from('GUIDE-HEAD ' + 'g'.repeat(14_000) + ' GUIDE-TAIL') },
    { id: 'f3', skill_id: 's-other', rel_path: 'visual-companion.md', content: Buffer.from('남의 파일') },
];

beforeEach(() => {
    jest.clearAllMocks();
    query.mockImplementation(async (sql: string, [ids]: [string[]]) => ({
        rows: /skill_id = ANY/.test(sql) ? FILES.filter((f) => ids.includes(f.skill_id)).map(({ content: _c, ...meta }) => meta) : FILES.filter((f) => ids.includes(f.id)),
    }));
});

describe('load_skill — 본문', () => {
    it('찾은 스킬 본문을 돌려주고 called(요청·매칭 수)와 스킬별 사용을 기록한다', async () => {
        findMock.mockResolvedValue([{ id: 's-report', name: '보고서', content: '# 보고서 지침' }]);
        expect(await call({ skill_names: ['보고서', '없는것'] })).toContain('# 보고서 지침');
        expect(findMock).toHaveBeenCalledWith(['보고서', '없는것'], 'u9');
        expect(recordAutoSelectMock).toHaveBeenCalledWith({ event: 'called', userId: 'u9', requested: 2, matched: 1 });
        expect(recordUsageMock.mock.calls[0][0][0]).toMatchObject({ skillId: 's-report', kind: 'load_skill', userId: 'u9' });
        expect(query).not.toHaveBeenCalled();
    });

    it('도구 결과 공통 상한보다 긴 본문도 끝까지 준다', async () => {
        findMock.mockResolvedValue([BIG]);
        const out = await call({ skill_names: ['brainstorming'] });
        expect(out.length).toBeGreaterThan(MAX_TOOL_RESULT_CHARS);
        expect(out.length).toBeLessThanOrEqual(INSTRUCTION_MAX_CHARS);
        expect(out).toContain('BODY-HEAD');
        expect(out).toContain('BODY-TAIL');
    });

    it('다른 사용자가 공개한 스킬에만 안내를 붙인다 — 내 것과 시스템 것에는 없다', async () => {
        findMock.mockResolvedValue([
            { id: 'a', name: 'mine', content: 'M', createdBy: 'u9' }, { id: 'b', name: 'sys', content: 'S', createdBy: null }, { id: 'c', name: 'other', content: 'O', createdBy: 'u1' },
        ]);
        const blocks = (await call({ skill_names: ['mine', 'sys', 'other'] })).split('<skill_context ').slice(1);
        expect(blocks.map((b) => b.includes('다른 사용자가 공개한 스킬'))).toEqual([false, false, true]);
    });

    it('상한보다 긴 본문은 offset 으로 이어 본다', async () => {
        findMock.mockResolvedValue([{ ...BIG, content: `${'x'.repeat(INSTRUCTION_MAX_CHARS)}BODY-TAIL` }]);
        const offset = /offset (\d+) 로/.exec(await call({ skill_names: ['brainstorming'] }))![1];
        expect(await call({ skill_names: ['brainstorming'], offset })).toContain('BODY-TAIL');
    });

    it('결과는 자료가 아니라 따를 지침이라고 선언한다', () => expect(loadSkillTool.returnsInstructions).toBe(true));

    it('찾아서 불러온 스킬의 저장 이름을 결과에 알린다 — 채팅의 "스킬 활성화" 표시용, 못 찾은 이름은 빠진다', async () => {
        findMock.mockResolvedValue([{ id: 's-report', name: '보고서', content: '# 보고서 지침' }, { id: 's-a2ui', name: 'a2ui', content: 'A' }]);
        const r = await loadSkillTool.handler({ skill_names: ['보고서', 'A2UI', '없는것'] } as never, ctx);
        expect(r.activatedSkills).toEqual(['보고서', 'a2ui']);
        expect(r.isError).toBeUndefined();
    });

    it('하나도 못 찾으면 불러온 스킬을 알리지 않는다', async () => {
        findMock.mockResolvedValue([]);
        expect((await loadSkillTool.handler({ skill_names: ['지어낸이름'] } as never, ctx)).activatedSkills).toBeUndefined();
    });

    it('하나도 못 찾으면 안내 문구와 miss 를 기록한다', async () => {
        findMock.mockResolvedValue([]);
        expect(await call({ skill_names: ['지어낸이름'] })).toContain('찾지 못했습니다');
        expect(recordAutoSelectMock).toHaveBeenCalledWith({ event: 'miss', userId: 'u9', requested: 1, matched: 0 });
        expect(recordUsageMock).not.toHaveBeenCalled();
    });

    it('이름이 없으면 아무것도 하지 않는다', async () => {
        await call({ skill_names: [] });
        await call({ skill_names: 'pdf' });
        expect(findMock).not.toHaveBeenCalled();
        expect(recordAutoSelectMock).not.toHaveBeenCalled();
    });

    it('조회가 실패하면 던지지 않고 오류 결과를 돌려준다', async () => {
        findMock.mockRejectedValue(new Error('db down'));
        const r = await loadSkillTool.handler({ skill_names: ['a'] }, ctx);
        expect(r.isError).toBe(true);
        expect((r.content[0] as { text: string }).text).toContain('db down');
    });
});

describe('load_skill — 일부만 있을 때', () => {
    const A = { id: 'a', name: '보고서', content: 'A 지침', calledAs: ['보고서'] };
    it('연 스킬과 함께 없는 이름을 말한다', async () => {
        findMock.mockResolvedValue([A]);
        const out = await call({ skill_names: ['보고서', '없는 것', '이것도'] });
        expect(out).toContain('A 지침');
        expect(out).toContain('찾지 못한 스킬: 없는 것, 이것도');
        expect(out).not.toContain('아직 찾아보지 않은');
    });
    it('딸린 파일을 부를 때도 말한다', async () => {
        findMock.mockResolvedValue([{ ...BIG, calledAs: ['brainstorming'] }]);
        const out = await call({ skill_names: ['brainstorming', '없는 것'], asset_paths: ['scripts/start.sh'] });
        expect(out).toContain('echo hi');
        expect(out).toContain('찾지 못한 스킬: 없는 것');
    });
    it('한 번에 여는 수를 넘은 이름은 없다고 하지 않고, 찾아보지 않았다고 한다', async () => {
        findMock.mockResolvedValue([A]);
        const out = await call({ skill_names: ['보고서', 'b', 'c', 'd'] });
        expect(out).toContain('찾지 못한 스킬: b, c\n');
        expect(out).toContain('한 번에 3개까지 엽니다 — 아직 찾아보지 않은 스킬: d');
        findMock.mockResolvedValue([]);
        expect(await call({ skill_names: ['a', 'b', 'c', 'd'] })).toBe('요청한 스킬을 찾지 못했습니다: a, b, c\n\n한 번에 3개까지 엽니다 — 아직 찾아보지 않은 스킬: d');
    });
    it('모두 찾았으면 아무 말도 더하지 않고, 긴 이름이 섞여도 결과는 상한 안이다', async () => {
        findMock.mockResolvedValue([{ ...A, calledAs: ['보고서', ' 보고서'] }]);
        expect(await call({ skill_names: ['보고서', ' 보고서', ''] })).not.toContain('찾지 못한');
        findMock.mockResolvedValue([{ ...BIG, content: 'x'.repeat(INSTRUCTION_MAX_CHARS * 2), calledAs: ['brainstorming'] }]);
        expect((await call({ skill_names: ['brainstorming', 'y'.repeat(INSTRUCTION_MAX_CHARS)] })).length).toBeLessThanOrEqual(INSTRUCTION_MAX_CHARS);
    });
});

describe('load_skill — 딸린 파일', () => {
    beforeEach(() => findMock.mockResolvedValue([BIG]));

    it('본문은 다시 싣지 않고 그 파일만 끝까지 준다', async () => {
        const out = await call({ skill_names: ['brainstorming'], asset_paths: ['visual-companion.md'] });
        expect(out).toContain('<skill_asset skill="brainstorming" path="visual-companion.md">');
        expect(out).toContain('GUIDE-HEAD');
        expect(out).toContain('GUIDE-TAIL');
        expect(out).not.toContain('BODY-HEAD');
        expect(out).not.toContain('남의 파일');
    });

    it('이어 볼 자리부터 준다 — 글자로 준 숫자도 받고, 숫자가 아니면 처음부터', async () => {
        const at = (offset: unknown) => call({ skill_names: ['brainstorming'], asset_paths: ['visual-companion.md'], offset });
        expect(await at(14_000)).toMatch(/GUIDE-TAIL\n… \(전체 14022자 중 14001~14022자, 끝\)/);
        expect(await at('14000')).toBe(await at(14_000));
        for (const bad of ['x', -5, null, {}]) expect(await at(bad)).toBe(await at(undefined));
    });

    it('찾은 스킬의 id 로 읽고, 부른 파일의 본문만 읽는다', async () => {
        await call({ skill_names: ['brainstorming'], asset_paths: ['start.sh', 'scripts/start.sh'] });
        expect(query.mock.calls.map((c) => c[1])).toEqual([[['s-big']], [['f1']]]);
        expect(recordUsageMock.mock.calls[0][0][0]).toMatchObject({ skillId: 's-big', args: { assetPaths: ['start.sh', 'scripts/start.sh'] } });
    });

    it('다른 사용자가 공개한 스킬의 파일에도 안내를 붙인다', async () => {
        findMock.mockResolvedValue([{ ...BIG, createdBy: 'u1' }]);
        expect(await call({ skill_names: ['brainstorming'], asset_paths: ['scripts/start.sh'] })).toMatch(/path="scripts\/start\.sh">\n> 다른 사용자가 공개한 스킬/);
    });

    it('없는 파일이면 실제로 있는 파일을 알려 준다', async () => {
        const out = await call({ skill_names: ['brainstorming'], asset_paths: ['nope.md'] });
        expect(out).toBe('없는 파일: nope.md\n이 스킬에 딸린 파일: scripts/start.sh, visual-companion.md');
    });
});

describe('load_skill — 에이전트 작업의 작업 공간', () => {
    const inTask = async (args: Record<string, unknown>) => {
        const written: Record<string, string> = {};
        const out = await runWithToolMediaSink({ workspace: true, save: async (p, d) => { written[p] = d.toString('utf8'); } }, () => call(args));
        return { out, written };
    };

    it('본문을 부르면 딸린 파일을 놓고 어디에 있는지 알려 준다', async () => {
        findMock.mockResolvedValue([{ ...BIG, content: 'run `${CLAUDE_PLUGIN_ROOT}/skills/b/scripts/start.sh`', manifestMeta: { gitPath: 'skills/b/SKILL.md' } }]);
        const { out, written } = await inTask({ skill_names: ['brainstorming'] });
        expect(written['.skills/brainstorming-sbig/skills/b/scripts/start.sh']).toBe('#!/bin/sh\necho hi\n');
        expect(Object.keys(written)).toHaveLength(4);
        expect(out).toContain('> 이 스킬의 파일은 작업 공간의 `.skills/brainstorming-sbig/skills/b/` 에 있습니다.');
        expect(out).toContain('`${CLAUDE_PLUGIN_ROOT}` 는 `.skills/brainstorming-sbig` 입니다.');
    });

    it('다른 사용자가 공개한 스킬의 파일은 놓지 않는다', async () => {
        findMock.mockResolvedValue([{ ...BIG, createdBy: 'u1' }]);
        const { out, written } = await inTask({ skill_names: ['brainstorming'] });
        expect(written).toEqual({});
        expect(out).not.toContain('작업 공간의');
    });

    it('파일만 불러도 놓는다 — 본문을 부르지 않고 스크립트부터 쓰는 작업도 있다', async () => {
        findMock.mockResolvedValue([BIG]);
        const { out, written } = await inTask({ skill_names: ['brainstorming'], asset_paths: ['start.sh'] });
        expect(written['.skills/brainstorming-sbig/scripts/start.sh']).toBe('#!/bin/sh\necho hi\n');
        expect(out).toContain('이 스킬의 파일은 작업 공간의 `.skills/brainstorming-sbig/` 에도 있습니다.');
        expect(out).not.toContain('BODY-HEAD');
    });

    it('이어 보는 호출은 놓지 않고, 채팅에서는 놓을 곳이 없다', async () => {
        findMock.mockResolvedValue([BIG]);
        for (const more of [{ offset: 100 }, { asset_paths: ['visual-companion.md'], offset: 100 }]) {
            expect((await inTask({ skill_names: ['brainstorming'], ...more })).written).toEqual({});
        }
        expect(await call({ skill_names: ['brainstorming'] })).not.toContain('작업 공간의');
        expect(await call({ skill_names: ['brainstorming'], asset_paths: ['start.sh'] })).not.toContain('작업 공간의');
    });
});

describe('load_skill — 모델이 스스로 열 수 없는 스킬', () => {
    const CLOSED = { ...BIG, manifestMeta: { modelInvocation: 'disabled' } };
    const OPEN = { id: 's-open', name: '보고서', content: 'A 지침', calledAs: ['보고서'] };
    /** 사용자가 이 턴에 `/이름` 으로 부른 스킬들의 문맥 */
    const callAfter = async (userInvokedIds: string[], args: Record<string, unknown>) =>
        ((await loadSkillTool.handler(args as never, { ...ctx, userInvokedIds })).content[0] as { text: string }).text;

    it('본문도 딸린 파일도 열지 않고, 사용자가 부르는 명령을 한 줄로 알린다', async () => {
        findMock.mockResolvedValue([CLOSED]);
        for (const more of [{}, { asset_paths: ['scripts/start.sh'] }]) {
            expect(await call({ skill_names: ['brainstorming'], ...more })).toBe('스킬 "brainstorming" 은 직접 열 수 없습니다 — 사용자가 채팅에 /cmd-s-big 로 불러야 쓸 수 있습니다.');
        }
        expect(query).not.toHaveBeenCalled();
        expect(recordUsageMock).not.toHaveBeenCalled();
        expect(recordAutoSelectMock).not.toHaveBeenCalled(); // 없는 이름을 부른 것(miss)과 다르다
    });
    it('같은 이름의 다른 스킬이 있으면 대신 열지 않고 그것을 부르는 이름만 알린다', async () => {
        findMock.mockResolvedValue([{ ...CLOSED, callName: 'plug:brainstorming', sameName: ['brainstorming [s-2]'] }]);
        const out = await call({ skill_names: ['brainstorming'] });
        expect(out).toContain('스킬 "plug:brainstorming" 은 직접 열 수 없습니다');
        expect(out).toContain('같은 이름의 다른 스킬: brainstorming [s-2].');
    });
    it('함께 부른 다른 스킬은 열고, 닫힌 스킬을 못 찾았다고 하지 않는다', async () => {
        findMock.mockResolvedValue([{ ...CLOSED, calledAs: ['brainstorming'] }, OPEN]);
        const out = await call({ skill_names: ['brainstorming', '보고서', '없는 것'] });
        expect(out).toContain('A 지침');
        expect(out).not.toContain('BODY-HEAD');
        expect(out).toContain('스킬 "brainstorming" 은 직접 열 수 없습니다');
        expect(out).toMatch(/찾지 못한 스킬: 없는 것$/);
        expect(recordUsageMock.mock.calls[0][0].map((u: { skillId: string }) => u.skillId)).toEqual(['s-open']);
    });
    it('사용자가 이 턴에 부른 스킬은 본문도 딸린 파일도 연다', async () => {
        findMock.mockResolvedValue([CLOSED]);
        expect(await callAfter(['s-big'], { skill_names: ['brainstorming'], asset_paths: ['scripts/start.sh'] })).toContain('echo hi');
        expect(await callAfter(['s-big'], { skill_names: ['brainstorming'] })).toContain('BODY-TAIL');
    });
    it('그 스킬에만 허용한다 — 이름이 같아도 부른 것이 아니면, 부르지 않은 다음 턴이면 열지 않는다', async () => {
        findMock.mockResolvedValue([CLOSED]);
        for (const ids of [['s-other'], []]) expect(await callAfter(ids, { skill_names: ['brainstorming'] })).toContain('직접 열 수 없습니다');
    });
    it('옛 행의 자리도 같은 뜻이다', async () => {
        findMock.mockResolvedValue([{ id: 's-old', name: 'old', content: '옛 본문', manifestMeta: { compat: { upstreamFrontmatter: { 'disable-model-invocation': true } } } }]);
        expect(await call({ skill_names: ['old'] })).not.toContain('옛 본문');
    });
});
