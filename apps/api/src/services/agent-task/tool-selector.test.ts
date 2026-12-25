import { tokenizeGoal, scoreTool, selectRelevantTools } from './tool-selector';
import type { ToolDefinition } from '../../llm/types';
import { KOREAN_TOOL_CATALOG } from './__tests__/fixtures/korean-tool-catalog';

function tool(name: string, description = ''): ToolDefinition {
    return { type: 'function', function: { name, description, parameters: { type: 'object', properties: {} } } };
}

const CATALOG: ToolDefinition[] = [
    tool('postgres_query', 'PostgreSQL 데이터베이스에서 SQL 을 실행해 행을 조회'),
    tool('notion_search', 'Notion 워크스페이스의 페이지를 검색'),
    tool('web_search', '웹을 검색해 결과를 반환'),
    tool('generate_image', '이미지를 생성'),
    tool('slack_send', 'Slack 채널에 메시지를 전송'),
];

describe('tokenizeGoal', () => {
    it('소문자화 + 2자 이상 + 중복 제거', () => {
        expect(tokenizeGoal('Postgres 에서 postgres 사용자 a')).toEqual(['postgres', '에서', '사용자']);
    });
    it('빈/기호만 입력은 빈 배열', () => {
        expect(tokenizeGoal('  !!! ')).toEqual([]);
    });
});

describe('scoreTool', () => {
    it('name 매칭이 description 매칭보다 가중(3 vs 1)', () => {
        expect(scoreTool(tool('postgres_query', ''), ['postgres'])).toBe(3);
        expect(scoreTool(tool('db_query', 'postgres 실행'), ['postgres'])).toBe(1);
    });
});

describe('selectRelevantTools — 한국어 목표', () => {
    const KO = [tool('web_search', '웹에서 최신 정보를 검색한다'), tool('research_topic', '주제를 깊이 조사해 보고서를 쓴다'), tool('db_query', '데이터베이스 질의')];
    const names = (goal: string) => selectRelevantTools(goal, KO, { budget: 5 }).map((t) => t.function.name);

    it('조사·어미가 붙은 낱말도 설명의 낱말과 맞춘다', () => {
        expect(names('프로젝트 문서를 검색해서 답해줘')).toEqual(['web_search']);
        expect(names('논문을 조사해서 정리해줘')).toEqual(['research_topic']);
    });

    it('기능어로는 고르지 않는다 — 무관한 목표는 0개', () => {
        expect(names('이것을 하고 저것을 해서 주세요')).toEqual([]);
    });

    it('라틴 낱말에 붙은 조사도 뗀다', () => {
        const picked = selectRelevantTools('postgres에서 행을 꺼내줘', CATALOG, { budget: 5 });
        expect(picked.map((t) => t.function.name)).toEqual(['postgres_query']);
    });
});

describe('selectRelevantTools — 설명이 한국어인 도구가 많은 목록', () => {
    const BUDGET = 15;
    const many = KOREAN_TOOL_CATALOG.map(([name, description]) => tool(name, description));
    const names = (goal: string) => selectRelevantTools(goal, many, { budget: BUDGET }).map((t) => t.function.name);

    it('흔한 낱말만 있는 목표는 하나도 고르지 않는다 — 같은 목표를 낱말 그대로 세면 예산이 찬다', () => {
        const goal = '정보를 조회해서 파일을 생성하는 도구를 사용해줘';
        const common = ['정보', '조회', '파일', '생성', '도구', '사용'];
        expect(many.filter((t) => scoreTool(t, common) > 0).length).toBeGreaterThan(BUDGET);
        expect(names(goal)).toEqual([]);
    });

    it('여러 서버에 흩어진 낱말 하나("검색")로는 고르지 않는다', () => {
        expect(many.filter((t) => scoreTool(t, ['검색']) > 0).length).toBeGreaterThan(5);
        expect(names('검색해서 답해줘')).toEqual([]);
    });

    it.each([
        ['노션에서 회의록을 찾아줘', ['notes::create_page', 'notes::search_pages', 'notes::update_page']],
        ['판례를 검색해서 요약해줘', ['law::get_precedent']],
        ['데이터베이스에서 지난달 매출을 뽑아 차트로 그려줘', ['db::list_tables', 'db::run_query', 'sheet::create_chart']],
        ['이번 주 일정을 확인해서 메일로 보내줘', ['calendar::create_event', 'calendar::delete_event', 'calendar::list_events', 'mail::list_labels', 'mail::search', 'mail::send']],
    ])('대상을 가리키는 낱말은 그 서버의 도구만 고른다 — %s', (goal, expected) => {
        expect(names(goal).sort()).toEqual(expected);
    });

    it('한 서버의 도구 여럿에 나오는 낱말은 한 곳으로 센다 — 도구가 많은 서버라고 빠지지 않는다', () => {
        const booking = (server: (i: number) => string) => [1, 2, 3, 4, 5].map((i) => tool(`${server(i)}::t${i}`, `회의실 ${i}번 예약`));
        const count = (catalog: ToolDefinition[]) => selectRelevantTools('회의실을 잡아줘', catalog, { budget: BUDGET }).length;
        expect(count([...many, ...booking(() => 'rooms')])).toBe(6); // 회의실을 말하는 캘린더 도구 하나까지
        expect(count([...many, ...booking((i) => `rooms${i}`)])).toBe(0);
    });

    it('흔한 낱말은 다른 낱말이 맞은 도구의 순서를 거든다', () => {
        expect(names('일정 목록 조회')[0]).toBe('calendar::list_events');
    });
});

describe('selectRelevantTools — 사용자를 다루는 도구', () => {
    const USERS = [tool('slack::list_users', '워크스페이스의 사용자 목록을 조회'), tool('news::latest', 'Latest news headlines'), tool('mail::send', '메일을 보낸다')];
    const names = (goal: string) => selectRelevantTools(goal, USERS, { budget: 5 }).map((t) => t.function.name);

    it.each([
        ['list slack users', 'slack::list_users'],
        ['사용자 목록 조회', 'slack::list_users'],
        ['latest news', 'news::latest'],
    ])('%s → %s — 기억 순위에서 버리는 낱말도 도구를 고를 때는 쓴다', (goal, expected) => {
        expect(names(goal)).toEqual([expected]);
    });
});

describe('selectRelevantTools — 한글이 없는 목표는 조사 떼기 전과 같다', () => {
    const LATIN = [
        ...CATALOG, tool('github::list_issues', 'List issues in a repository'), tool('github::create_issue', 'Create a new issue'),
        tool('slack::list_users', 'List users in the workspace'), tool('news::latest', 'Latest news headlines'),
        tool('prefs::get', 'Read what the user likes and prefers'), tool('files::next_page', 'Get the next page of results'),
    ];
    /** 조사 떼기를 넣기 전의 규칙 — 낱말을 그대로 맞추고 0점만 뺀다 */
    const before = (goal: string, budget: number) => LATIN
        .map((t) => ({ n: t.function.name, s: scoreTool(t, tokenizeGoal(goal)) }))
        .filter((x) => x.s > 0).sort((a, b) => b.s - a.s || a.n.localeCompare(b.n)).slice(0, budget).map((x) => x.n);

    it.each([
        'list slack users', 'latest news', 'create a new issue in the repository', 'what does the user like and prefer',
        'get the next page of results', 'generate images', 'run a postgres query', 'send messages to slack channels', 'zzz',
    ])('%s', (goal) => {
        for (const budget of [1, 3, 20]) {
            expect(selectRelevantTools(goal, LATIN, { budget }).map((t) => t.function.name)).toEqual(before(goal, budget));
        }
    });
});

describe('selectRelevantTools', () => {
    it('관련 도구를 점수순으로 예산 내에서 선별', () => {
        const picked = selectRelevantTools('postgres 에서 사용자 수를 조회', CATALOG, { budget: 3 });
        expect(picked[0].function.name).toBe('postgres_query');
    });

    it('관련성 0 도구는 제외(예산 남아도 무관 도구 미포함)', () => {
        const picked = selectRelevantTools('notion 페이지 검색', CATALOG, { budget: 10 });
        const names = picked.map((t) => t.function.name);
        expect(names).toContain('notion_search');
        expect(names).not.toContain('generate_image');
        expect(names).not.toContain('slack_send');
    });

    it('exclude 된 도구는 제외', () => {
        const picked = selectRelevantTools('웹 검색', CATALOG, { budget: 5, exclude: new Set(['web_search']) });
        expect(picked.map((t) => t.function.name)).not.toContain('web_search');
    });

    it('budget 0 이하 또는 토큰 없음이면 빈 배열', () => {
        expect(selectRelevantTools('postgres', CATALOG, { budget: 0 })).toEqual([]);
        expect(selectRelevantTools('!!!', CATALOG, { budget: 5 })).toEqual([]);
    });

    it('budget 로 개수 제한', () => {
        const picked = selectRelevantTools('검색 search', CATALOG, { budget: 1 });
        expect(picked).toHaveLength(1);
    });
});
