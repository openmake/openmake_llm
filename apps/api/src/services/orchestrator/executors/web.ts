/**
 * @module services/orchestrator/executors/web
 * @description web.search — 기존 검색 오케스트레이터(SearXNG·네이버·구글 등)를 함수로 호출해 결과 요약 텍스트를 만든다.
 * 모델 배정 없음(model_assignments 대상 아님). 요청 사용자를 costUserId 로 넘긴다 — 원장 귀속이자
 * 의미 리랭킹 임베딩의 행위자(text.embed 개인 배정·BYOK 의 주인).
 */
import { ORCHESTRATOR } from '../../../config/capabilities';
import { performWebSearch } from '../../../tools/web-search/search-orchestrator';
import { cleanSearchQuery, searchQueryFromInstruction } from '../../../tools/web-search/query-cleaner';
import type { CapabilityExecutor } from '../types';

export const webSearchExecutor: CapabilityExecutor = async (task, ctx) => {
    // 계획기 지시문("Search for …")은 문장이고 사용자 메시지("…조사해서 보고해")는 대화체 — 둘 다 검색어로 다듬는다
    const instruction = (task.instruction || '').trim();
    const query = instruction ? searchQueryFromInstruction(instruction) : cleanSearchQuery(ctx.userMessage);
    if (!query) throw new Error('web.search: 검색어가 없습니다');
    const results = await performWebSearch(query, { maxResults: ORCHESTRATOR.WEB_SEARCH_MAX_RESULTS, language: ctx.lang, signal: ctx.signal, preferRecent: true, costUserId: ctx.userId });
    if (results.length === 0) {
        return { ok: true, text: ctx.lang === 'ko' ? `"${query}" 검색 결과 없음` : `No results for "${query}"`, media: [] };
    }
    const sources = results.slice(0, ORCHESTRATOR.WEB_SEARCH_MAX_RESULTS).map((r) => ({ title: r.title, url: r.url, snippet: (r.snippet || '').replace(/\s+/g, ' ').slice(0, 300), ...(r.source ? { source: r.source } : {}), ...(r.siteUrl ? { siteUrl: r.siteUrl } : {}) }));
    const lines = sources.map((r, i) => `${i + 1}. ${r.title}\n   ${r.url}\n   ${r.snippet}`);
    const text = `${ctx.lang === 'ko' ? '검색어' : 'Query'}: ${query}\n${lines.join('\n')}`;
    // sources — 종합 블록이 턴 출처 번호를 매겨 싣는다(번호표 등록). text 는 다음 작업의 refs 입력이라 형식을 그대로 둔다
    return { ok: true, text: text.slice(0, ORCHESTRATOR.RESULT_MAX_CHARS), media: [], sources };
};
