/**
 * 첨부 + 파일 가공 자동 위임 판정(apps/web/lib/file-task-intent.ts) — 하네스 C1(2026-12-12).
 * 종전엔 소문자 부분일치라 가공 뜻이 없는 문장도 에이전트 작업이 됐다(운영 1.173.6 재현):
 *  - 첨부 파일 이름 속 형식 낱말("sample-audit.csv" 의 csv)
 *  - 부정 표현("변경 금지", "수정하지 말고", "don't modify")
 *  - 형식 낱말이 산출 형식이 아니라 대상일 때("이 엑셀 파일 요약해줘")
 * 위임되면 문장 전체가 작업 목표가 되어 "위임 도구로 백그라운드에 맡겨" 같은 지시까지 목표로 들어갔다.
 * 표의 '종전' 칸은 바꾸기 전 판정(기록) — 시험은 '이후' 칸을 본다.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { detectFileTaskIntent } from '../../apps/web/lib/file-task-intent';

type Row = [sentence: string, names: string[], before: '위임' | '채팅', after: '위임' | '채팅'];

const CSV = ['sample-audit.csv'];
const ROWS: Row[] = [
  // 계속 위임 — 가공·변환·생성 요청
  ['이 csv 를 엑셀로 바꿔줘', CSV, '위임', '위임'],
  ['첨부한 표의 합계를 계산해서 새 시트로 만들어줘', CSV, '위임', '위임'],
  ['두 파일을 합쳐줘', ['a.xlsx', 'b.xlsx'], '위임', '위임'],
  ['매출 열 기준으로 정렬해서 저장해줘', CSV, '위임', '위임'],
  ['이 데이터 분석해줘', CSV, '위임', '위임'],
  ['3행의 코드를 LEAF42 로 수정해줘', CSV, '위임', '위임'],
  ['pdf 로 변환해줘', ['report.docx'], '위임', '위임'],
  ['결과를 파일로 내려받게 해줘', CSV, '위임', '위임'],
  ['요약해서 xlsx로 줘', ['notes.txt'], '위임', '위임'],
  ['Convert this to xlsx', CSV, '위임', '위임'],
  ['Export it as a pdf', ['memo.docx'], '위임', '위임'],
  ['Merge these two files', ['a.csv', 'b.csv'], '위임', '위임'],
  // 오탐 — 이제 채팅(채팅 모델이 읽거나, 필요하면 위임 도구를 직접 부른다)
  ['sample-audit.csv 의 code 값만 읽어 알려줘. 변경 금지', CSV, '위임', '채팅'],
  ['sample-audit.csv 의 값을 읽어줘', CSV, '위임', '채팅'],
  ['파일 내용은 수정하지 말고 무엇이 들어 있는지만 알려줘', CSV, '위임', '채팅'],
  ['원본은 바꾸지 말고 몇 행인지만 말해줘', CSV, '채팅', '채팅'],
  ['이 엑셀 파일 뭐가 들어 있어?', ['data.xlsx'], '위임', '채팅'],
  ['이 pdf 읽어줘', ['paper.pdf'], '위임', '채팅'],
  ["Read the values only, don't modify the file", CSV, '위임', '채팅'],
  ['Tell me what is in it without changing anything', CSV, '채팅', '채팅'],
  // 종전에도 채팅
  ['요약해줘', CSV, '채팅', '채팅'],
  ['이게 뭐야?', CSV, '채팅', '채팅'],
];

for (const [sentence, names, , after] of ROWS) {
  test(`${after === '위임' ? '위임' : '채팅'} — ${sentence}`, () => {
    assert.equal(detectFileTaskIntent(sentence, names), after === '위임');
  });
}

test('부정 표현을 지운 뒤에도 가공 요청이 남아 있으면 위임한다', () => {
  assert.equal(detectFileTaskIntent('원본은 수정하지 말고 복사본으로 정렬해서 저장해줘', CSV), true);
});

test('첨부 이름을 넘기지 않아도(종전 호출) 부정 표현은 위임하지 않는다', () => {
  assert.equal(detectFileTaskIntent('값만 읽어줘, 변경 금지'), false);
});

test('빈 문장은 위임하지 않는다', () => {
  assert.equal(detectFileTaskIntent('   ', CSV), false);
});
