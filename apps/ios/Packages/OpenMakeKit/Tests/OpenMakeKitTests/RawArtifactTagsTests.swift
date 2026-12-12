import XCTest
@testable import OpenMakeKit

/// 저장된 답 본문에 남은 아티팩트 태그 원문 나누기(2026-12-12) — 예전 서버가 오류로 끊긴 답을 저장하던 꼴(토큰 원문 + 안내 인용)과
/// 닫는 태그 없이 끝난 답. 정상 답 · 아티팩트 없는 답 · 코드 안 예시는 그대로(nil) 둔다.
final class RawArtifactTagsTests: XCTestCase {
    private let notice = "\n\n> ⚠️ 오류로 응답이 중단되었습니다. 위 내용은 중단 시점까지의 부분 응답입니다."
    private let body = "<!doctype html>\n<html><body>\n<h1>3분기 보고서</h1>\n<table><tr><th>지역</th>"

    private func artifacts(_ segments: [RawArtifactSegment]?) -> [RawArtifact] {
        (segments ?? []).compactMap { if case .artifact(let a) = $0 { return a } else { return nil } }
    }

    private func texts(_ segments: [RawArtifactSegment]?) -> [String] {
        (segments ?? []).compactMap { if case .text(let t) = $0 { return t } else { return nil } }
    }

    func testLegacyErrorRowBecomesLeadTextCutArtifactAndNotice() {
        let content = "분기 보고서를 HTML 로 만들게요.\n\n<artifact id=\"q3-report\" kind=\"html\" title=\"3분기 보고서\">\n\(body)" + notice
        let segments = RawArtifactTags.split(content)
        XCTAssertEqual(segments, [
            .text("분기 보고서를 HTML 로 만들게요.\n\n"),
            .artifact(RawArtifact(
                id: "q3-report", kind: "html", title: "3분기 보고서", language: nil,
                content: body, isClosed: false)),
            .text(notice),
        ])
    }

    func testClosedBlockWithUnquotedAttributesAndTrailingText() {
        let content = "예제예요.\n<ARTIFACT id=ex1 KIND=Code lang=python title='예제'>\nprint(1)\n</artifact>\n끝."
        let segments = RawArtifactTags.split(content)
        XCTAssertEqual(artifacts(segments), [RawArtifact(
            id: "ex1", kind: "code", title: "예제", language: "python", content: "print(1)", isClosed: true)])
        XCTAssertEqual(texts(segments), ["예제예요.\n", "\n끝."])
    }

    func testAttributesMaySpanLinesAndMissingOnesGetDefaults() {
        let content = "<artifact\n  title=\"긴 제목\"\n>\n본문\n</artifact>"
        XCTAssertEqual(artifacts(RawArtifactTags.split(content)), [RawArtifact(
            id: "raw-artifact-1", kind: "code", title: "긴 제목", language: nil, content: "본문", isClosed: true)])
    }

    func testCutOpenTagBeforeNoticeIsDroppedWithoutSwallowingTheNotice() {
        // 안내 인용의 `>` 를 여는 태그의 끝으로 읽으면 안내가 아티팩트 본문이 된다
        let content = "만들게요.\n\n<artifact id=\"q3\" ki" + notice
        XCTAssertEqual(RawArtifactTags.split(content), [.text("만들게요.\n\n" + notice)])
        for fragment in ["<arti", "<ARTIFACT", "<a"] {
            XCTAssertEqual(
                RawArtifactTags.split("만들게요.\n\n" + fragment + notice), [.text("만들게요.\n\n" + notice)],
                "끊긴 행 끝의 \(fragment) 조각")
        }
    }

    func testCutOpenTagAtEndOfTruncatedAnswerIsDropped() {
        XCTAssertEqual(RawArtifactTags.split("보고서를 만들게요.\n<artifact id=\"r\" kind=\"ht"), [.text("보고서를 만들게요.\n")])
        // 안내 없는 답 끝의 앞부분 조각은 글일 수 있어 그대로 둔다
        XCTAssertNil(RawArtifactTags.split("끝 <arti"))
        XCTAssertNil(RawArtifactTags.split("끝 <a"))
    }

    func testTwoBlocksClosedThenCut() {
        let content = "둘이에요.\n<artifact id=\"a\" kind=\"code\">x = 1</artifact>\n그리고\n<artifact id=\"b\" kind=\"html\"><p>받던" + notice
        let found = artifacts(RawArtifactTags.split(content))
        XCTAssertEqual(found.map(\.id), ["a", "b"])
        XCTAssertEqual(found.map(\.isClosed), [true, false])
        XCTAssertEqual(found.map(\.content), ["x = 1", "<p>받던"])
        XCTAssertEqual(texts(RawArtifactTags.split(content)), ["둘이에요.\n", "\n그리고\n", notice])
    }

    func testFencesInsideArtifactBodyDoNotFlipOutsideFenceState() {
        let content = "<artifact id=\"doc\" kind=\"markdown\">\n```js\nlet x\n</artifact>\n뒤\n<artifact id=\"two\" kind=\"code\">y</artifact>"
        XCTAssertEqual(artifacts(RawArtifactTags.split(content)).map(\.id), ["doc", "two"])
    }

    func testModelWarningQuoteInsideBodyIsNotTheServerNotice() {
        // 서버 안내는 본문 맨 끝 한 줄 — 모델이 쓴 여러 줄 경고 인용은 받은 본문이다
        let content = "<artifact id=\"d\" kind=\"markdown\">\n# 문서\n\n> ⚠️ 주의\n둘째 줄"
        XCTAssertEqual(artifacts(RawArtifactTags.split(content)).first?.content, "# 문서\n\n> ⚠️ 주의\n둘째 줄")
    }

    func testCodeExamplesStayAsText() {
        let fenced = "태그는 이렇게 써요.\n```xml\n<artifact id=\"x\" kind=\"html\">\n<p>예</p>\n</artifact>\n```\n끝."
        XCTAssertNil(RawArtifactTags.split(fenced))
        let fencedOpenOnly = "```\n<artifact id=\"x\" kind=\"html\">\n```\n그다음 설명"
        XCTAssertNil(RawArtifactTags.split(fencedOpenOnly))
        XCTAssertNil(RawArtifactTags.split("여는 태그 `<artifact id=\"x\" kind=\"html\">` 로 시작해요."))
    }

    func testCodeExampleNextToRealTagKeepsExampleAndSplitsTag() {
        let content = "예시 `<artifact id=\"x\">` 와 달리\n```\n<artifact id=\"y\">\n```\n<artifact id=\"real\" kind=\"html\">본문</artifact>"
        let segments = RawArtifactTags.split(content)
        XCTAssertEqual(artifacts(segments).map(\.id), ["real"])
        XCTAssertEqual(texts(segments), ["예시 `<artifact id=\"x\">` 와 달리\n```\n<artifact id=\"y\">\n```\n"])
    }

    func testAnswersWithoutRawTagsAreUnchanged() {
        for content in [
            "",
            "부분 답이에요.\n\n- 항목 a < b",
            "끝이 a < b",
            "x <",
            "<b>굵게</b> 그리고 <artifactual 이란 낱말",
            "<artifact> 처럼 속성 없는 낱말",
            "만들었어요. [[artifact:q3-report]]\n\n설명은 카드에.",
            "부분 답이에요." + notice,
        ] {
            XCTAssertNil(RawArtifactTags.split(content), content)
        }
    }

    func testOnlyACutArtifactLeavesNoText() {
        let segments = RawArtifactTags.split("<artifact id=\"q\" kind=\"html\">\n<p>받던")
        XCTAssertEqual(segments?.count, 1)
        XCTAssertEqual(artifacts(segments).first?.isClosed, false)
    }

    // 아래 둘은 웹 tests/web/raw-artifacts-parity.test.ts 와 같은 입력 · 같은 기대(2026-12-12)

    func testAttributeLengthsCountUTF16LikeServer() {
        // 서버 parseAttrs · 웹은 `slice(0, n)`(UTF-16 단위)로 자른다 — 이모지 하나는 2단위
        let content = "<artifact id=\"\(String(repeating: "가", count: 81))\" title=\"\(String(repeating: "😀", count: 201))\">본문</artifact>"
        let found = artifacts(RawArtifactTags.split(content)).first
        XCTAssertEqual(found?.id, String(repeating: "가", count: 80))
        XCTAssertEqual(found?.title, String(repeating: "😀", count: 100))
    }

    func testLongAnswerWithManyAngleBracketsStaysLinear() {
        // `<a` 가 있어 빠른 길을 지나도, `<` 마다 나머지 본문을 복사하지 않는다(종전엔 175KB · `<` 2만 개에 약 1분)
        let lines = (0..<4000).map { "줄 \($0): <b>굵게</b> 와 a < b 비교, 태그 <i>기울임</i>" }
        let big = "<a href=x>링크</a> 시작\n" + lines.joined(separator: "\n")
        let started = Date()
        XCTAssertNil(RawArtifactTags.split(big))
        XCTAssertNil(RawArtifactTags.split(big + notice))
        XCTAssertLessThan(Date().timeIntervalSince(started), 2, "긴 답 나누기는 2초 안에 끝난다")
    }
}
