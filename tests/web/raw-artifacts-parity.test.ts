/**
 * 저장된 답 본문에 남은 아티팩트 태그 원문 나누기 — iOS `RawArtifactTagsTests` 와 같은 입력 · 같은 기대(2026-12-12).
 *
 * 웹 `splitRawArtifacts` 와 iOS `RawArtifactTags.split` 이 어긋나지 않게 iOS 시험 사례를 하나씩 옮겼다(시험 이름 끝 괄호가 iOS 시험 이름).
 * 예전 서버가 오류로 끊긴 답을 저장하던 꼴(토큰 원문 + 안내 인용)과 닫는 태그 없이 끝난 답을 나누고,
 * 정상 답 · 아티팩트 없는 답 · 코드 안 예시는 그대로(null) 둔다.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { splitRawArtifacts, type RawArtifactSegment } from '../../apps/web/lib/raw-artifacts';

const NOTICE = '\n\n> ⚠️ 오류로 응답이 중단되었습니다. 위 내용은 중단 시점까지의 부분 응답입니다.';
const BODY = '<!doctype html>\n<html><body>\n<h1>3분기 보고서</h1>\n<table><tr><th>지역</th>';

type Raw = { id: string; kind: string; title: string; lang: string | null; content: string; closed: boolean };
const raw = (id: string, kind: string, title: string, lang: string | null, content: string, closed: boolean): RawArtifactSegment =>
  ({ artifact: { id, kind, title, lang, content, unsaved: true }, closed });
const artifacts = (segments: RawArtifactSegment[] | null): Raw[] =>
  (segments ?? []).flatMap((s) => ('artifact' in s ? [{ id: s.artifact.id, kind: s.artifact.kind, title: s.artifact.title, lang: s.artifact.lang, content: s.artifact.content, closed: s.closed }] : []));
const texts = (segments: RawArtifactSegment[] | null): string[] => (segments ?? []).flatMap((s) => ('text' in s ? [s.text] : []));

test('예전 오류 행 — 앞 글 · 끊긴 아티팩트 · 안내(testLegacyErrorRowBecomesLeadTextCutArtifactAndNotice)', () => {
  const content = `분기 보고서를 HTML 로 만들게요.\n\n<artifact id="q3-report" kind="html" title="3분기 보고서">\n${BODY}${NOTICE}`;
  assert.deepEqual(splitRawArtifacts(content), [
    { text: '분기 보고서를 HTML 로 만들게요.\n\n' },
    raw('q3-report', 'html', '3분기 보고서', null, BODY, false),
    { text: NOTICE },
  ]);
});

test('닫힌 블록 · 따옴표 없는 속성 · 뒤 글(testClosedBlockWithUnquotedAttributesAndTrailingText)', () => {
  const segments = splitRawArtifacts("예제예요.\n<ARTIFACT id=ex1 KIND=Code lang=python title='예제'>\nprint(1)\n</artifact>\n끝.");
  assert.deepEqual(artifacts(segments), [{ id: 'ex1', kind: 'code', title: '예제', lang: 'python', content: 'print(1)', closed: true }]);
  assert.deepEqual(texts(segments), ['예제예요.\n', '\n끝.']);
});

test('속성은 줄을 넘을 수 있고 없는 속성은 기본값(testAttributesMaySpanLinesAndMissingOnesGetDefaults)', () => {
  assert.deepEqual(artifacts(splitRawArtifacts('<artifact\n  title="긴 제목"\n>\n본문\n</artifact>')), [
    { id: 'raw-artifact-1', kind: 'code', title: '긴 제목', lang: null, content: '본문', closed: true },
  ]);
});

test('안내 앞 잘린 여는 태그는 빼고 안내는 먹히지 않는다(testCutOpenTagBeforeNoticeIsDroppedWithoutSwallowingTheNotice)', () => {
  // 안내 인용의 `>` 를 여는 태그의 끝으로 읽으면 안내가 아티팩트 본문이 된다
  assert.deepEqual(splitRawArtifacts(`만들게요.\n\n<artifact id="q3" ki${NOTICE}`), [{ text: `만들게요.\n\n${NOTICE}` }]);
  for (const fragment of ['<arti', '<ARTIFACT', '<a']) {
    assert.deepEqual(splitRawArtifacts(`만들게요.\n\n${fragment}${NOTICE}`), [{ text: `만들게요.\n\n${NOTICE}` }], `끊긴 행 끝의 ${fragment} 조각`);
  }
});

test('출력 한도로 끝난 답 끝의 잘린 여는 태그는 뺀다(testCutOpenTagAtEndOfTruncatedAnswerIsDropped)', () => {
  assert.deepEqual(splitRawArtifacts('보고서를 만들게요.\n<artifact id="r" kind="ht'), [{ text: '보고서를 만들게요.\n' }]);
  // 안내 없는 답 끝의 앞부분 조각은 글일 수 있어 그대로 둔다
  assert.equal(splitRawArtifacts('끝 <arti'), null);
  assert.equal(splitRawArtifacts('끝 <a'), null);
});

test('닫힌 블록 다음 끊긴 블록(testTwoBlocksClosedThenCut)', () => {
  const content = `둘이에요.\n<artifact id="a" kind="code">x = 1</artifact>\n그리고\n<artifact id="b" kind="html"><p>받던${NOTICE}`;
  const found = artifacts(splitRawArtifacts(content));
  assert.deepEqual(found.map((a) => a.id), ['a', 'b']);
  assert.deepEqual(found.map((a) => a.closed), [true, false]);
  assert.deepEqual(found.map((a) => a.content), ['x = 1', '<p>받던']);
  assert.deepEqual(texts(splitRawArtifacts(content)), ['둘이에요.\n', '\n그리고\n', NOTICE]);
});

test('아티팩트 본문 안 펜스는 바깥 펜스 판정을 바꾸지 않는다(testFencesInsideArtifactBodyDoNotFlipOutsideFenceState)', () => {
  const content = '<artifact id="doc" kind="markdown">\n```js\nlet x\n</artifact>\n뒤\n<artifact id="two" kind="code">y</artifact>';
  assert.deepEqual(artifacts(splitRawArtifacts(content)).map((a) => a.id), ['doc', 'two']);
});

test('본문 안 모델 경고 인용은 서버 안내가 아니다(testModelWarningQuoteInsideBodyIsNotTheServerNotice)', () => {
  // 서버 안내는 본문 맨 끝 한 줄 — 모델이 쓴 여러 줄 경고 인용은 받은 본문이다
  const content = '<artifact id="d" kind="markdown">\n# 문서\n\n> ⚠️ 주의\n둘째 줄';
  assert.equal(artifacts(splitRawArtifacts(content))[0]?.content, '# 문서\n\n> ⚠️ 주의\n둘째 줄');
});

test('코드 펜스 · 인라인 코드 안의 태그 예시는 글 그대로(testCodeExamplesStayAsText)', () => {
  assert.equal(splitRawArtifacts('태그는 이렇게 써요.\n```xml\n<artifact id="x" kind="html">\n<p>예</p>\n</artifact>\n```\n끝.'), null);
  assert.equal(splitRawArtifacts('```\n<artifact id="x" kind="html">\n```\n그다음 설명'), null);
  assert.equal(splitRawArtifacts('여는 태그 `<artifact id="x" kind="html">` 로 시작해요.'), null);
});

test('코드 예시 옆 진짜 태그 — 예시는 글, 태그만 나눈다(testCodeExampleNextToRealTagKeepsExampleAndSplitsTag)', () => {
  const content = '예시 `<artifact id="x">` 와 달리\n```\n<artifact id="y">\n```\n<artifact id="real" kind="html">본문</artifact>';
  const segments = splitRawArtifacts(content);
  assert.deepEqual(artifacts(segments).map((a) => a.id), ['real']);
  assert.deepEqual(texts(segments), ['예시 `<artifact id="x">` 와 달리\n```\n<artifact id="y">\n```\n']);
});

test('태그 원문 없는 답은 그대로 null(testAnswersWithoutRawTagsAreUnchanged)', () => {
  for (const content of [
    '',
    '부분 답이에요.\n\n- 항목 a < b',
    '끝이 a < b',
    'x <',
    '<b>굵게</b> 그리고 <artifactual 이란 낱말',
    '<artifact> 처럼 속성 없는 낱말',
    '만들었어요. [[artifact:q3-report]]\n\n설명은 카드에.',
    `부분 답이에요.${NOTICE}`,
  ]) {
    assert.equal(splitRawArtifacts(content), null, content);
  }
});

test('끊긴 아티팩트만 있는 답은 글 조각 없이 카드 하나(testOnlyACutArtifactLeavesNoText)', () => {
  const segments = splitRawArtifacts('<artifact id="q" kind="html">\n<p>받던');
  assert.equal(segments?.length, 1);
  assert.equal(artifacts(segments)[0]?.closed, false);
});

test('속성 길이 자르기는 서버 parseAttrs 와 같이 UTF-16 단위(testAttributeLengthsCountUTF16LikeServer)', () => {
  const [a] = artifacts(splitRawArtifacts(`<artifact id="${'가'.repeat(81)}" title="${'😀'.repeat(201)}">본문</artifact>`));
  assert.equal(a.id, '가'.repeat(80));
  assert.equal(a.title, '😀'.repeat(100));
});

/**
 * 코드 안 태그 예시 사례 표 — 서버 스트리밍 파서 시험(apps/api llm/__tests__/artifact-parser-code)과 같은 표를 읽는다(2026-12-12).
 * 서버가 글로 남긴 예시를 다시 연 화면이 카드로 나누면 생성 중 화면 · 다시 연 화면이 갈린다 — 같은 판정이어야 한다.
 * 표의 `ios` 는 iOS RawArtifactTags 가 아직 다르게 읽는 id(이번엔 고치지 않고 보고만) — 웹은 서버(tags)와 같아야 한다.
 */
const CODE_CASES = JSON.parse(readFileSync(join(process.cwd(), 'tests/fixtures/artifact-tag-code-cases.json'), 'utf8')) as {
  cases: Array<{ name: string; text: string; tags: string[] }>;
};

for (const c of CODE_CASES.cases) {
  test(`코드 안 태그 예시 사례 표 — ${c.name}`, () => {
    const segments = splitRawArtifacts(c.text);
    assert.deepEqual(artifacts(segments).map((a) => a.id), c.tags);
    if (c.tags.length === 0) assert.equal(segments, null);
  });
}

test('보고된 사례 — 저장된 답의 코드 블록 안 한 줄 예시는 다시 열어도 글 그대로', () => {
  const saved = '요청하신 줄이에요.\n\n```text\n<artifact id="ex" kind="text" title="예시">내용</artifact>\n```\n\n아티팩트는 만들지 않았어요.';
  assert.equal(splitRawArtifacts(saved), null);
});

test('긴 답에 `<` 가 많아도 한 번 훑기로 끝난다(testLongAnswerWithManyAngleBracketsStaysLinear)', () => {
  const big = `<a href=x>링크</a> 시작\n${Array.from({ length: 4000 }, (_, i) => `줄 ${i}: <b>굵게</b> 와 a < b 비교, 태그 <i>기울임</i>`).join('\n')}`;
  const started = performance.now();
  assert.equal(splitRawArtifacts(big), null);
  assert.equal(splitRawArtifacts(`${big}${NOTICE}`), null);
  assert.ok(performance.now() - started < 1000, `${Math.round(performance.now() - started)}ms`);
});
