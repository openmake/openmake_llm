/**
 * Agent Task 동적 도구 서브셋팅 (Phase 2-A) — capability 회복.
 *
 * 샌드박스 활성 시 전체 MCP 카탈로그(~150 도구)를 LLM 에 넘기면 vLLM guided-decoding
 * 문법 컴파일이 수백 KB union 에서 폭주(첫 토큰 100s+ → Connection error)한다. 그래서
 * 현재는 샌드박스 도구 + 정적 extraTools 화이트리스트(2개)만 노출해 searxng/postgres/notion
 * 등 실제 통합 도구를 자율 작업에서 못 썼다.
 *
 * 이 모듈은 목표(goal)에 대한 **관련성 기반 top-K** 서브셋을 골라 예산 내에서만 합류시킨다.
 * 무-LLM·결정적(키워드 오버랩) — 추가 지연 0, 유닛테스트 가능. 관련성 0(키워드 미매칭) 도구는
 * 절대 넣지 않아(budget 채우기 금지) 문법 폭주를 재유발하지 않는다.
 *
 * ⚠️ measure-first: budget 상한은 vLLM 문법 컴파일 지연을 실측해 정한다(config 기본 보수적).
 *
 * @module services/agent-task/tool-selector
 */
import type { ToolDefinition } from '../../llm/types';
import { MCP_NAMESPACE_SEPARATOR } from '../../tool-contract/types';
import {
    TOOL_SELECT_KOREAN_STOPWORDS, TOOL_SELECT_KOREAN_SUFFIXES, TOOL_SELECT_KOREAN_WEAK_WORDS, TOOL_SELECT_KOREAN_WORD_MAX_SOURCES,
} from '../../config/tool-selection-words';
import { hasHangul, stripKoreanSuffix } from '../../utils/korean-stem';

/** 문자열을 낱말로 분해 — 소문자화 + 영숫자/한글 경계 분리 + 2자 이상만(조사는 그대로). 과거 작업의 목표 비교(task-learning)도 쓴다. */
export function tokenizeGoal(goal: string): string[] {
    const raw = goal.toLowerCase().split(/[^a-z0-9가-힣]+/).filter(Boolean);
    // 중복 제거(같은 토큰이 점수를 이중 가산하지 않게) + 너무 짧은 토큰(1자) 제외.
    return [...new Set(raw)].filter((t) => t.length >= 2);
}

/**
 * PURE: 도구를 고를 때 맞춰 볼 낱말. 한글이 없는 낱말은 그대로 둔다 — 영어 목표의 선별은 조사 떼기 전과 똑같다.
 * 한글 낱말은 조사·어미를 떼고("검색해서" → "검색", "postgres에서" → "postgres") 기능어를 뺀다.
 */
function selectionWords(goal: string): string[] {
    const out = new Set<string>();
    for (const raw of tokenizeGoal(goal)) {
        if (!hasHangul(raw)) { out.add(raw); continue; }
        if (TOOL_SELECT_KOREAN_STOPWORDS.has(raw)) continue;
        const word = stripKoreanSuffix(raw, TOOL_SELECT_KOREAN_SUFFIXES);
        if (!TOOL_SELECT_KOREAN_STOPWORDS.has(word)) out.add(word);
    }
    return [...out];
}

/** PURE: 도구에 이 낱말이 나오는가 — 이름 3점, 설명 1점, 없으면 0. */
function wordScore(tool: ToolDefinition, word: string): number {
    if ((tool.function.name ?? '').toLowerCase().includes(word)) return 3;
    return (tool.function.description ?? '').toLowerCase().includes(word) ? 1 : 0;
}

/** PURE: 단일 도구의 목표 관련성 점수. name 매칭은 description 매칭보다 가중. */
export function scoreTool(tool: ToolDefinition, tokens: string[]): number {
    return tokens.reduce((score, tk) => score + wordScore(tool, tk), 0);
}

/** PURE: 도구가 나온 곳 — MCP 서버의 도구는 그 서버, 내장 도구는 도구 하나가 한 곳이다. */
function sourceOf(tool: ToolDefinition): string {
    const name = tool.function.name ?? '';
    const at = name.indexOf(MCP_NAMESPACE_SEPARATOR);
    return at > 0 ? name.slice(0, at + MCP_NAMESPACE_SEPARATOR.length) : name;
}

/**
 * PURE: 혼자서 도구를 고를 수 있는 낱말 — 한글이 아닌 낱말은 모두(종전 그대로), 한글 낱말은 나오는 곳이 몇 안 되는 것만.
 * 여러 서버의 설명에 흩어진 낱말 하나로 예산이 이름순으로 차지 않게 한다.
 */
function decisiveWords(words: readonly string[], catalog: readonly ToolDefinition[]): ReadonlySet<string> {
    return new Set(words.filter((w) => !hasHangul(w) || (!TOOL_SELECT_KOREAN_WEAK_WORDS.has(w)
        && new Set(catalog.filter((t) => wordScore(t, w) > 0).map(sourceOf)).size <= TOOL_SELECT_KOREAN_WORD_MAX_SOURCES)));
}

/** PURE: 이 도구를 골라도 되는가 — 혼자서 고를 수 있는 낱말이 맞았거나, 이름에 맞았거나, 거드는 낱말만이 아닌 낱말 둘 이상이 맞았다. */
function isRelevant(tool: ToolDefinition, words: readonly string[], decisive: ReadonlySet<string>): boolean {
    const hits = words.filter((w) => wordScore(tool, w) > 0);
    if (hits.some((w) => decisive.has(w))) return true;
    const strong = hits.filter((w) => !TOOL_SELECT_KOREAN_WEAK_WORDS.has(w));
    return strong.length > 0 && (hits.length >= 2 || strong.some((w) => wordScore(tool, w) > 1));
}

export interface SelectToolsOptions {
    /** 추가로 노출할 최대 도구 수(예산). 0 이하면 빈 배열. */
    budget: number;
    /** 이미 노출된 도구 이름(샌드박스 도구 + 정적 extraTools) — 제외. */
    exclude?: Set<string>;
    /** 원장 귀속 사용자(F25 PR-4, S6)이자 임베딩 행위자(text.embed 개인 배정·BYOK 의 주인) — embedding 모드(tool-selector-embedding)에서만 쓴다. 키워드 모드는 무시. */
    costUserId?: string;
}

/**
 * PURE: 목표에 관련된 도구를 점수 내림차순으로 budget 개까지 선별.
 * 관련성 0 도구는 제외(budget 을 무관 도구로 채우지 않음 — 문법 폭주 방지).
 * 설명의 흔한 한글 낱말 하나만 맞은 도구도 제외한다(isRelevant). 한글이 없는 목표는 점수가 0 보다 크면 모두 후보다.
 * 동점은 이름 오름차순으로 결정적 정렬.
 */
export function selectRelevantTools(
    goal: string,
    catalog: ToolDefinition[],
    opts: SelectToolsOptions,
): ToolDefinition[] {
    if (opts.budget <= 0) return [];
    const words = selectionWords(goal);
    if (words.length === 0) return [];
    const exclude = opts.exclude ?? new Set<string>();
    const decisive = decisiveWords(words, catalog);

    const scored = catalog
        .filter((t) => !exclude.has(t.function.name))
        .filter((t) => isRelevant(t, words, decisive))
        .map((t) => ({ t, s: scoreTool(t, words) }))
        .sort((a, b) => b.s - a.s || a.t.function.name.localeCompare(b.t.function.name));

    return scored.slice(0, opts.budget).map((x) => x.t);
}
