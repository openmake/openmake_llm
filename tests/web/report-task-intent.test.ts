/**
 * 조사형 보고서 자동 위임 판정(apps/web/lib/report-task-intent.ts) — 낱말 일치 좁히기(2026-12-06).
 * 종전엔 부분일치라 조사·보고서의 뜻이 아닌 문장도 에이전트 작업이 됐다:
 *  - "알아보기 쉽게"(알아보) · "조사하지 말고"(부정) · "research paper"(research ⊃ search, 명사 research)
 *  - "찾아보고서"(찾아보고+서 — 명사 보고서가 아니다) · "reporter"(report ⊂ reporter)
 * 지금 걸리는 정상 문장("…를 조사해서 보고서로 만들어줘", "search … and write a report")은 계속 걸린다.
 * 표의 '종전' 칸은 바꾸기 전 판정(기록) — 시험은 '이후' 칸을 본다.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { detectReportTaskIntent } from '../../apps/web/lib/report-task-intent';

type Row = [sentence: string, before: '위임' | '채팅', after: '위임' | '채팅'];

const ROWS: Row[] = [
  // 계속 위임 — 조사 + 보고서 산출 요청
  ['AI 반도체 시장을 조사해서 보고서로 만들어줘', '위임', '위임'],
  ['전기차 배터리 업계 동향을 조사해서 보고서로 정리해줘', '위임', '위임'],
  ['LT16211 오늘 한국 경제 뉴스 3가지를 검색해서, 각 항목에 출처를 표시한 한 장짜리 HTML 보고서 아티팩트로 만들어줘', '위임', '위임'],
  ['국내 OTT 시장 리서치해서 리포트 작성해줘', '위임', '위임'],
  ['경쟁사 가격 정책을 찾아서 보고서로 써줘', '위임', '위임'],
  ['생성형 AI 규제 현황을 알아보고 보고서로 정리해줘', '위임', '위임'],
  ['2026 전기차 시장 조사 보고서 작성해줘', '위임', '위임'],
  ['Search the latest EV battery news and write a report', '위임', '위임'],
  ['Research the global chip shortage and write a report', '위임', '위임'],
  ['Investigate the causes of the 2026 power outage and produce a report', '위임', '위임'],
  ['Write a research report on quantum computing', '위임', '위임'],
  ['Do some research on solid-state batteries and write a report', '위임', '위임'],
  ['Use web search and create a report on the EU AI Act', '위임', '위임'],
  // 서버 보고서 판정(REPORT_INTENT_PATTERNS)은 이 둘을 보고서로 보지 않는다 — 웹은 종전대로 위임(보고서 ⑥)
  ['2026 전기차 시장 조사 보고서 부탁해', '위임', '위임'],
  ['Research the EV market and give me a report', '위임', '위임'],
  // 오탐 — 이제 채팅
  ['알아보기 쉽게 HTML 보고서로 정리해줘', '위임', '채팅'],
  ['조사하지 말고 아는 범위에서 보고서로 써줘', '위임', '채팅'],
  ['Write a report on this research paper', '위임', '채팅'],
  ['찾아보기 편하게 목차를 넣어서 보고서로 만들어줘', '위임', '채팅'],
  ['한눈에 알아보는 보고서 양식을 만들어줘', '위임', '채팅'],
  ['이번 주 날씨를 알아보고서 알려줘', '위임', '채팅'],
  ['조사는 필요 없고 내가 준 수치만으로 보고서를 만들어줘', '위임', '채팅'],
  ['검색해서 요약만 해줘, 보고서 말고', '위임', '채팅'],
  ["Don't search the web, just write a report from what you know", '위임', '채팅'],
  ['Write a report without searching the internet', '위임', '채팅'],
  ['Write a report on Google search trends in 2026', '위임', '채팅'],
  ['Summarize the research findings in a short report', '위임', '채팅'],
  ['Research what the reporter said about the merger', '위임', '채팅'],
  ['Summarize what we found so far and research more, then write a report', '위임', '채팅'],
  // 종전에도 채팅
  ['LT16211 오늘 한국 주요 뉴스 3가지를 출처와 함께 짧게 알려줘', '채팅', '채팅'],
  ['LT16211 오늘 한국 경제 뉴스 3가지를 검색해서, 각 항목에 [출처 N] 으로 출처를 표시한 마크다운 문서 아티팩트로 정리해줘', '채팅', '채팅'],
  ['html 보고서로 만들어줘', '채팅', '채팅'],
  ['지금까지 조사한 내용을 보고서로 정리해줘', '채팅', '채팅'],
  ['검색한 결과로 보고서를 만들어줘', '채팅', '채팅'],
  ['방금 검색해서 나온 내용으로 보고서 만들어줘', '채팅', '채팅'],
];

test('표는 20줄 이상이고 바뀐 줄(오탐)과 그대로인 줄(정상 위임)을 함께 담는다', () => {
  assert.ok(ROWS.length >= 20);
  assert.ok(ROWS.some(([, b, a]) => b === '위임' && a === '채팅'), '오탐 줄이 있다');
  assert.ok(ROWS.some(([, b, a]) => b === '위임' && a === '위임'), '계속 위임하는 줄이 있다');
});

for (const [sentence, before, after] of ROWS) {
  test(`${after}${before !== after ? ` (종전 ${before})` : ''}: ${sentence}`, () => {
    assert.equal(detectReportTaskIntent(sentence) ? '위임' : '채팅', after);
  });
}

test('빈 글·공백만 있는 글은 위임하지 않는다', () => {
  assert.equal(detectReportTaskIntent(''), false);
  assert.equal(detectReportTaskIntent('   \n '), false);
});

test('같은 낱말이 부정된 자리와 아닌 자리에 함께 있으면 부정되지 않은 쪽을 본다', () => {
  // "보고서 말고"(부정) 뒤에 다시 "보고서로"(산출) — 산출 요청이 있으니 위임
  assert.equal(detectReportTaskIntent('요약 보고서 말고, 경쟁사를 조사해서 상세 보고서로 만들어줘'), true);
  // 조사 동사가 부정만 됐으면 위임하지 않는다
  assert.equal(detectReportTaskIntent('조사할 필요 없이 보고서로 정리해줘'), false);
});

test('대소문자·전각 아포스트로피와 상관없이 같은 판정', () => {
  assert.equal(detectReportTaskIntent('SEARCH THE LATEST EV NEWS AND WRITE A REPORT'), true);
  assert.equal(detectReportTaskIntent('Don’t research anything, just write a report'), false);
});

test('아주 긴 글도 곧바로 판정한다(되추적 없음)', () => {
  const long = `${'가나다라 마바사 '.repeat(20000)}조사해서 보고서로 만들어줘`;
  const started = Date.now();
  assert.equal(detectReportTaskIntent(long), true);
  assert.ok(Date.now() - started < 1000, `${Date.now() - started}ms`);
});
