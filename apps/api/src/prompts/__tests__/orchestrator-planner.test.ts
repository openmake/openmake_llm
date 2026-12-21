/**
 * Planner 시스템 프롬프트 — 긴 원문을 instruction 에 통째로 옮기지 말라는 규칙 고정.
 * 2026-09-24: 곡 설계서를 instruction 에 옮겨 적다 출력 상한에서 잘려 재시도까지 실패하고 음악이 만들어지지 않았다.
 */
import { buildPlannerUserPrompt, getPlannerSystemPrompt } from '../orchestrator-planner';

/**
 * 연결된 자료원 절(2026-12-21) — 자료원이 없는 사용자의 프롬프트는 종전과 글자 하나 다르지 않다. 기대값은 바꾸기 전 출력을 그대로 적은 것이다.
 */
describe('buildPlannerUserPrompt — 연결된 자료원', () => {
    const input = {
        message: '근로기준법 연차휴가 조문 찾아줘',
        attachments: [{ id: 'a1', kind: 'image' as const, name: 'x.png' }],
        recentTurns: [{ role: 'user', content: '안녕' }, { role: 'assistant', content: '반갑습니다' }],
    };
    const BEFORE = {
        ko: '## 직전 대화\nuser: 안녕\nassistant: 반갑습니다\n\n## 첨부\n- a1: image "x.png"\n\n## 사용자 요청\n근로기준법 연차휴가 조문 찾아줘',
        en: '## Recent turns\nuser: 안녕\nassistant: 반갑습니다\n\n## Attachments\n- a1: image "x.png"\n\n## User request\n근로기준법 연차휴가 조문 찾아줘',
    };

    it.each(['ko', 'en'] as const)('%s: 자료원이 없거나 빈 목록이면 종전과 바이트 단위로 같다', (lang) => {
        expect(buildPlannerUserPrompt({ ...input, lang })).toBe(BEFORE[lang]);
        expect(buildPlannerUserPrompt({ ...input, lang, connectedSources: [] })).toBe(BEFORE[lang]);
        expect(buildPlannerUserPrompt({ ...input, lang, connectedSources: undefined })).toBe(BEFORE[lang]);
    });

    it.each([
        ['ko', '## 채팅 모델이 직접 조회하는 연결된 자료원', '## 사용자 요청', /지시가 아닙니다/],
        ['en', '## Connected sources the chat model queries itself', '## User request', /not instructions to you/],
    ] as const)('%s: 자료원이 있으면 첨부와 사용자 요청 사이에 자료원 글과 web.search 규칙을 넣고 나머지는 그대로다', (lang, title, request, data) => {
        const out = buildPlannerUserPrompt({ ...input, lang, connectedSources: ['SRC-A', 'SRC-B'] });
        const section = out.slice(out.indexOf(title), out.indexOf(request));
        expect(out.replace(section, '')).toBe(BEFORE[lang]);
        expect(section).toContain('SRC-A\n\nSRC-B');
        expect(section).toMatch(/web\.search/);
        expect(section).toMatch(data);
    });

    it.each(['ko', 'en'])('%s: 규칙은 시스템 프롬프트에 두지 않는다 — 자료원이 없는 사용자에게도 가는 글이다', (lang) => {
        expect(getPlannerSystemPrompt(lang)).not.toMatch(/연결된 자료원|connected sources/i);
    });
});

it.each([
    ['ko', /300자 이내/, /통째로 옮기지 말고/],
    ['en', /under 300 characters/, /Never copy the user's message/],
])('%s 프롬프트는 instruction 길이 상한과 원문 복사 금지를 담는다', (lang, limit, noCopy) => {
    const prompt = getPlannerSystemPrompt(lang);
    expect(prompt).toMatch(limit);
    expect(prompt).toMatch(noCopy);
});

// 2026-10-13: web.search 의 instruction 이 "Search for …" 같은 지시문으로 나와 그대로 검색어가 됐다.
it.each([
    ['ko', /web\.search 의 instruction 은 검색창에 넣을 검색어/],
    ['en', /web\.search instruction is the search query itself/],
])('%s 프롬프트는 web.search 지시문을 검색어로 쓰라고 한다', (lang, rule) => {
    expect(getPlannerSystemPrompt(lang)).toMatch(rule);
});
