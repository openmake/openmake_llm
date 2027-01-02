/**
 * 답의 활동 요약 집계(lib/turn-summary) — 요약 알약("검색 1회 · 3곳 읽음 · 9초")과 활동 한 줄("웹에서 찾는 중")의 순수 규칙.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  currentActivity,
  elapsedSeconds,
  metaSeconds,
  summarizeTurn,
  summarySeconds,
  toolKind,
  turnSummaryIcon,
  turnSummaryParts,
} from '../../apps/web/lib/turn-summary';
import type { ToolCallView } from '../../apps/web/lib/tool-calls';

const call = (toolName: string, status: ToolCallView['status'] = 'done'): ToolCallView => ({ toolName, status });
const parts = (s: ReturnType<typeof summarizeTurn>) => turnSummaryParts(s).map((p) => [p.key, p.count]);

test('도구 이름을 검색·읽기·그 밖으로 나눈다 — 서버 접두(서버::도구)는 떼고 본다', () => {
  assert.equal(toolKind('web_search'), 'search');
  assert.equal(toolKind('fact_check'), 'search');
  assert.equal(toolKind('research_topic'), 'search');
  assert.equal(toolKind('web_scrape'), 'read');
  assert.equal(toolKind('builtin::extract_webpage'), 'read');
  assert.equal(toolKind('github::search_code'), 'other', '이름에 search 가 들어 있어도 내장 검색 도구가 아니면 도구로 센다');
  assert.equal(toolKind('vision_ocr'), 'other');
});

test('요약 — 거절된 호출(승인을 받지 못해 실행하지 않음)은 검색·읽기여도 "도구 N회" 로 센다(하지 않은 검색·읽지 않은 곳으로 세지 않는다)', () => {
  const s = summarizeTurn({ toolCalls: [call('web_search', 'denied'), call('web_scrape', 'denied'), call('bash', 'denied'), call('web_search')] });
  assert.deepEqual(s, { searches: 1, pages: 0, tools: 3, thought: false, seconds: null });
  assert.equal(turnSummaryIcon(summarizeTurn({ toolCalls: [call('web_search', 'denied')] })), 'tool', '거절된 검색만 있으면 웹 아이콘이 아니다');
});

test('요약 — 검색·읽은 곳(읽기 도구 + 출처)·그 밖의 도구·초를 센다', () => {
  const s = summarizeTurn({
    toolCalls: [call('web_search'), call('web_search', 'error'), call('web_scrape'), call('notion::query')],
    sources: 3,
    reasoning: true,
    elapsedMs: 9_400,
  });
  assert.deepEqual(s, { searches: 2, pages: 4, tools: 1, thought: true, seconds: 9 });
  assert.deepEqual(parts(s), [['searches', 2], ['pages', 4], ['tools', 1], ['seconds', 9]], '도구가 있으면 "생각함" 은 싣지 않는다');
  assert.equal(turnSummaryIcon(s), 'web');
});

test('기록에서 연 답 — 시간을 모르면 초를 싣지 않는다(가짜 값으로 채우지 않는다)', () => {
  const s = summarizeTurn({ sources: 2 });
  assert.equal(s.seconds, null);
  assert.deepEqual(parts(s), [['pages', 2]]);
  for (const elapsedMs of [Number.NaN, -1, Number.POSITIVE_INFINITY]) {
    assert.equal(summarizeTurn({ toolCalls: [call('x')], elapsedMs }).seconds, null, String(elapsedMs));
  }
});

test('도구 없이 생각만 하면 "생각 N초" 한 조각(시간을 모르면 "생각함"), 셀 것이 없으면 빈 배열(알약을 그리지 않는다)', () => {
  const thought = summarizeTurn({ reasoning: true, elapsedMs: 4_200 });
  assert.deepEqual(parts(thought), [['thoughtSeconds', 4]], '시안 v2 "생각 4초" — "생각함 · 4초" 가 아니다');
  assert.deepEqual(parts(summarizeTurn({ reasoning: true })), [['thought', 1]], '다시 연 기록(시간 없음)은 "생각함"');
  assert.equal(turnSummaryIcon(thought), 'thought');
  assert.deepEqual(parts(summarizeTurn({ elapsedMs: 5_000 })), [], '시간만으로는 알약을 만들지 않는다');
  assert.equal(turnSummaryIcon(summarizeTurn({ toolCalls: [call('code_review')] })), 'tool');
});

test('초 — 활동 줄은 지난 초(내림), 알약은 반올림(최소 1초), 메타는 소수 한 자리', () => {
  assert.equal(elapsedSeconds(1_000, 6_999), 5);
  assert.equal(elapsedSeconds(5_000, 4_000), 0, '시계가 거꾸로 가도 음수가 아니다');
  assert.equal(summarySeconds(400), 1);
  assert.equal(summarySeconds(9_500), 10);
  assert.equal(metaSeconds(9_240), '9.2');
  assert.equal(metaSeconds(-5), '0.0');
});

test('지금 하는 일 — 승인 대기 > 도구 > 생각 > 에이전트 > 스킬 > 분석', () => {
  const all = { approvalPending: true, activeTool: 'web_search', thinking: true, agent: { name: '법률' }, skills: ['요약'] };
  assert.deepEqual(currentActivity(all), { kind: 'approval' });
  assert.deepEqual(currentActivity({ ...all, approvalPending: false }), { kind: 'search' });
  // 보이는 글 없이 만드는 중 — 도구·아티팩트보다 뒤, 생각보다 앞
  const idle = { ...all, approvalPending: false, activeTool: null, preparing: 'tool' as const };
  assert.deepEqual(currentActivity({ ...idle, artifactFileName: 'a.html' }), { kind: 'artifact', fileName: 'a.html' });
  assert.deepEqual(currentActivity({ ...idle, artifactFileName: null }), { kind: 'preparing', making: 'tool' });
  assert.deepEqual(currentActivity({ ...all, approvalPending: false, activeTool: 'mcp::web_crawl' }), { kind: 'read' });
  assert.deepEqual(currentActivity({ ...all, approvalPending: false, activeTool: 'notion::query' }), { kind: 'tool', tool: 'notion::query' });
  assert.deepEqual(currentActivity({ ...all, approvalPending: false, activeTool: null }), { kind: 'thinking' });
  assert.deepEqual(
    currentActivity({ ...all, approvalPending: false, activeTool: null, thinkingHeadline: '  표로 정리하자 ' }),
    { kind: 'thinking', headline: '표로 정리하자' },
    '생각 요약 헤드라인이 있으면 그 줄',
  );
  assert.deepEqual(currentActivity({ agent: { name: '법률' }, skills: ['요약'] }), { kind: 'agent', agent: '법률' });
  assert.deepEqual(currentActivity({ skills: ['요약'] }), { kind: 'skills', skills: ['요약'] });
  assert.deepEqual(currentActivity({}), { kind: 'analyzing' });
});
