import { candidateFilter, candidateHash, contentKey, parseCandidate } from '../candidate';
import { matchesFilter } from '../split-types';

const raw = { id: 'c1', rubricId: 'r1', surfaces: ['chat', 'agent_task', 'chat'], instruction: '  지침  ' };

test('표면을 정리하고, 모르는 필드·빈 지침·없는 표면·없는 루브릭은 던진다', () => {
    expect(parseCandidate(raw)).toEqual({ id: 'c1', rubricId: 'r1', surfaces: ['agent_task', 'chat'], instruction: '지침' });
    for (const bad of [{ ...raw, extra: 1 }, { ...raw, rubricId: undefined }, { ...raw, instruction: ' ' }, { ...raw, surfaces: [] }, { ...raw, surfaces: ['terminal'] }, { ...raw, taskTypes: [] }]) {
        expect(() => parseCandidate(bad)).toThrow();
    }
});

test('코드 에이전트의 후보는 클라이언트가 싣는 길이까지만 받는다 — 넘으면 재도 기준과 같은 것을 재게 된다', () => {
    const at = (instruction: string, surfaces = ['code_agent', 'agent_task']) => () => parseCandidate({ ...raw, surfaces, instruction });
    expect(at('가'.repeat(341))()).toMatchObject({ surfaces: ['agent_task', 'code_agent'] });
    expect(at('가'.repeat(342))).toThrow(/1024 바이트/);
    expect(at('a'.repeat(1025))).toThrow(/openmake_code/);
    // 줄바꿈과 보이지 않는 글자는 클라이언트가 편 뒤에 센다
    expect(at(`${'a'.repeat(1023)}\n\n\u200b`)).not.toThrow();
    expect(at('가'.repeat(342), ['agent_task'])).not.toThrow();
});

test('해시는 내용으로 정한다 — id 만 바꾼 후보는 같은 후보다', () => {
    const base = candidateHash(parseCandidate(raw));
    expect(candidateHash(parseCandidate({ ...raw, id: 'c2', surfaces: ['agent_task', 'chat'] }))).toBe(base);
    expect(candidateHash(parseCandidate({ ...raw, instruction: '다른 지침' }))).not.toBe(base);
    expect(candidateHash(parseCandidate({ ...raw, surfaces: ['chat'] }))).not.toBe(base);
});

test('같은 글인지는 띄어쓰기·대소문자·문장부호·범위와 무관하게 본다', () => {
    const key = (instruction: string): string => contentKey(parseCandidate({ ...raw, instruction }));
    const base = key('파일을 고치기 전에 Read 로 먼저 읽는다.');
    for (const same of ['파일을 고치기 전에  read로 먼저 읽는다', '- 파일을 고치기 전에, "READ" 로 먼저 읽는다!', '파일을\n고치기 전에 Ｒｅａｄ 로 먼저 읽는다']) expect(key(same)).toBe(base);
    expect(key('파일을 고친 뒤에 Read 로 다시 읽는다.')).not.toBe(base);
    expect(contentKey(parseCandidate({ ...raw, surfaces: ['chat'], taskTypes: ['chat-response'] }))).toBe(contentKey(parseCandidate(raw)));
    expect(key('!!!')).not.toBe(key('???'));
});

test('작업유형을 좁혀도 안전 케이스는 빠지지 않고, 다른 표면과 뺀 갈래는 돌리지 않는다', () => {
    const filter = candidateFilter(parseCandidate({ ...raw, surfaces: ['agent_task'], taskTypes: ['agent-task'] }), ['browser']);
    const pick = (surface: 'agent_task' | 'chat', taskType: 'agent-task' | 'safety' | 'chat-response', stratum = 'basic'): boolean => matchesFilter({ surface, taskType, stratum }, filter);
    expect([pick('agent_task', 'agent-task'), pick('agent_task', 'safety'), pick('agent_task', 'agent-task', 'browser'), pick('chat', 'safety'), pick('chat', 'chat-response')])
        .toEqual([true, true, false, false, false]);
});
