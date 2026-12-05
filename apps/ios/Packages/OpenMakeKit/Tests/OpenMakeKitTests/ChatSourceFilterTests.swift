import XCTest
@testable import OpenMakeKit

/// 답변 아래 접힌 출처 목록 거르기 — 본문이 인용했거나 본문에 주소가 나온 출처만 (2026-12-05 "출처 33" 신고)
final class ChatSourceFilterTests: XCTestCase {
    private func source(_ n: Int, _ title: String, _ url: String) -> ChatSourceItem {
        ChatSourceItem(n: n, title: title, url: url, snippet: "\(title) 요약", source: nil)
    }

    /// 신고 대화 모양 — 사전 검색 1~18 + 도구 출처 19~33, 그중 모델이 읽은 페이지 27~33
    private func reportedSources() -> [ChatSourceItem] {
        var items: [ChatSourceItem] = []
        for n in 1...18 { items.append(source(n, "사전 검색 \(n)", "https://news.example.com/pre/\(n)")) }
        items.append(source(19, "X 고객센터 도움말", "https://help.x.com/ko/using-x"))
        items.append(source(20, "독립신문 1897년(영문) — 네이버 지식백과", "https://terms.naver.com/entry.naver?docId=1897"))
        for n in 21...26 { items.append(source(n, "도구 검색 \(n)", "https://search.example.org/r/\(n)")) }
        for n in 27...33 { items.append(source(n, "읽은 페이지 \(n)", "https://forum.example.net/thread/\(n)?page=2")) }
        return items
    }

    private let reportedBody = """
        포럼 글들을 읽어 보면 1897년 기록과 [2025] 개정판의 차이는 두 가지입니다.

        1. 첫째 …
        2. 둘째 …
        """

    func testReportedConversationNumberedListKeepsOnlyReadPages() {
        let sources = reportedSources()
        let list = (27...33).map { "- **\($0).** [읽은 페이지 \($0)](https://forum.example.net/thread/\($0)?page=2)" }
        let content = reportedBody + "\n\n---\n\n**출처**\n" + list.joined(separator: "\n")

        let visible = ChatSourceFilter.visibleSources(in: content, from: sources)

        XCTAssertEqual(visible.map(\.n), Array(27...33))
        XCTAssertEqual(visible.first?.title, "읽은 페이지 27")
    }

    func testReportedConversationUnnumberedListKeepsOnlyReadPages() {
        let sources = reportedSources()
        let list = (27...33).map { "- [읽은 페이지 \($0)](https://forum.example.net/thread/\($0)?page=2)" }
        let content = reportedBody + "\n\n---\n\n**출처**\n" + list.joined(separator: "\n")

        XCTAssertEqual(ChatSourceFilter.visibleSources(in: content, from: sources).map(\.n), Array(27...33))
    }

    func testCitationMarkersKeepCitedNumbersOnly() {
        let sources = reportedSources()
        let content = """
            올해 개정은 두 번 있었다[출처 3, 20]. 영문판은 따로 나왔다 [Source 1, 2].
            일본어 자료도 같다[出典 5]·[来源 6]·[Fuente 7]·[Quelle 8]. 대소문자도 [source 9].
            번호마다 라벨을 붙인 인용[출처 11, 출처 16], 쉼표 대신 가운뎃점[출처 12·13], 연속 인용 [21][22].
            도구 결과의 번호 인용[4].
            """

        XCTAssertEqual(
            ChatSourceFilter.visibleSources(in: content, from: sources).map(\.n),
            [1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 12, 13, 16, 20, 21, 22])
    }

    func testCitationsAndListUnion() {
        let sources = reportedSources()
        let content = "운영 공지에 따르면 바뀌었다[출처 3].\n\n---\n\n**출처**\n- **3.** [사전 검색 3](https://news.example.com/pre/3)\n"
            + "- **27.** [읽은 페이지 27](https://forum.example.net/thread/27?page=2)"

        XCTAssertEqual(ChatSourceFilter.visibleSources(in: content, from: sources).map(\.n), [3, 27])
    }

    func testMarkdownLinkTextDigitsAreNotCitations() {
        let sources = reportedSources()
        // `[12](url)` 의 12 는 링크 글자, `[텍스트][5]` 는 참조형 링크 — 웹도 칩으로 바꾸지 않는다
        let content = "자세한 표는 [12](https://elsewhere.example.com/table) 와 [참고 문헌][5] 을 보세요. [출처 14](https://elsewhere.example.com/x)"

        XCTAssertEqual(ChatSourceFilter.visibleSources(in: content, from: sources).map(\.n), [])
    }

    func testLabeledMarkerTurnsFollowingNumberIntoCitation() {
        // 웹은 라벨 마커를 `[3](#cite-3)` 으로 먼저 바꾸고 `[N]` 을 찾으므로 `[출처 3][4]` 의 [4] 도 칩이 된다
        let sources = reportedSources()
        XCTAssertEqual(
            ChatSourceFilter.visibleSources(in: "두 출처가 같다[출처 3][4].", from: sources).map(\.n), [3, 4])
    }

    func testCodeIsIgnored() {
        let sources = reportedSources()
        let content = """
            배열 예시입니다.

            ```swift
            let first = items[3]
            print(items[출처 4])
            ```

            인라인 `matrix[5]` 도 인용이 아니고, 이 문장만 인용이다[6].

            ```
            닫히지 않은 코드 [7] [출처 8]
            """

        XCTAssertEqual(ChatSourceFilter.visibleSources(in: content, from: sources).map(\.n), [6])
    }

    func testOutOfRangeMarkersAreDropped() {
        let sources = reportedSources()
        // 웹: 번호가 하나라도 범위 밖인 라벨 마커는 통째로 칩이 아니다 · [0]·[40]·[123] 은 출처 33건의 범위 밖이라 인용이 아니다
        let content = "잘못된 인용[출처 3, 40], [0], [40], [123], [출처 0]."

        XCTAssertEqual(ChatSourceFilter.visibleSources(in: content, from: sources).map(\.n), [])
        XCTAssertEqual(ChatSourceFilter.citedNumbers(in: "[34]", sourceCount: 33), [])
        XCTAssertEqual(ChatSourceFilter.citedNumbers(in: "[33]", sourceCount: 33), [33])
    }

    func testAnswerWithoutCitationsOrURLsShowsNothing() {
        let sources = reportedSources()

        XCTAssertEqual(ChatSourceFilter.visibleSources(in: "검색은 했지만 본문은 인용 없이 요약만 했습니다.", from: sources), [])
        XCTAssertEqual(ChatSourceFilter.visibleSources(in: "", from: sources), [])
        XCTAssertEqual(ChatSourceFilter.visibleSources(in: "[출처 1]", from: []), [])
    }

    func testURLThatIsOnlyPrefixOfAnotherAddressIsNotListed() {
        let sources = [
            source(1, "포럼 첫 화면", "https://forum.example.net"),
            source(2, "포럼 글", "https://forum.example.net/thread/7"),
            source(3, "도움말", "https://help.example.com/ko"),
            source(4, "문서", "https://docs.example.com/guide"),
        ]
        let content = """
            **출처**
            - [포럼 글](https://forum.example.net/thread/7)
            본문에서 언급: https://help.example.com/ko/forms, https://docs.example.com/guide.html
            """

        XCTAssertEqual(ChatSourceFilter.visibleSources(in: content, from: sources).map(\.n), [2])
    }

    func testURLFollowedBySentencePunctuationIsListed() {
        let sources = [source(1, "문서", "https://docs.example.com/guide"), source(2, "제목 없음", "https://b.example.com/p")]
        let content = "공식 문서는 https://docs.example.com/guide. 그리고\n🔗 **URL**\n[9] https://b.example.com/p"

        XCTAssertEqual(ChatSourceFilter.visibleSources(in: content, from: sources).map(\.n), [1, 2])
    }

    func testStreamingPartialMarkerIsNotCountedUntilClosed() {
        let sources = reportedSources()

        XCTAssertEqual(ChatSourceFilter.visibleSources(in: "바뀌었다[출처 3, 2", from: sources).map(\.n), [])
        XCTAssertEqual(ChatSourceFilter.visibleSources(in: "바뀌었다[출처 3, 20]", from: sources).map(\.n), [3, 20])
    }

    // MARK: - 번호가 큰 인용 (2026-12-05 운영 v1.162.6 — 출처 114건 턴에서 [출처 69]~ 가 목록에 안 나왔다)

    /// 라이브 모양 — 사전 검색 1~10 + web_search 30·30·30·14건(11~114)
    private func liveSources() -> [ChatSourceItem] {
        (1...114).map { source($0, "기사 \($0)", "https://news.example.com/\($0)") }
    }

    private let liveBody = "첫째 [출처 85] [출처 92]. 둘째 [출처 56] [출처 69]. 셋째 [출처 48] [출처 114]."

    func testLiveLargeNumbersAreAllCited() {
        XCTAssertEqual(ChatSourceFilter.citedNumbers(in: liveBody, sourceCount: 114), [85, 92, 56, 69, 48, 114])
        // 서버가 답변 끝에 붙이는 **출처** 목록과 함께 와도 같은 6개 — 원래 순서(번호 순)로
        let list = [85, 92, 56, 69, 48, 114].map { "- **\($0).** [기사 \($0)](https://news.example.com/\($0))" }
        let content = liveBody + "\n\n---\n\n**출처**\n" + list.joined(separator: "\n")
        XCTAssertEqual(ChatSourceFilter.visibleSources(in: content, from: liveSources()).map(\.n), [48, 56, 69, 85, 92, 114])
    }

    func testThreeDigitGroupedAndConsecutiveCitations() {
        XCTAssertEqual(
            ChatSourceFilter.citedNumbers(in: "a [출처 99, 100] b [출처 100, 출처 114] c [98][101]", sourceCount: 114),
            [98, 99, 100, 101, 114])
    }

    func testLargeOutOfRangeNumbersAreNotCitations() {
        // 범위 검사 하나로 거른다 — 자릿수와 무관
        let content = "오류 [404] 와 연도 [2026], [출처 115], [출처 3, 404], [1000]."
        XCTAssertEqual(ChatSourceFilter.citedNumbers(in: content, sourceCount: 114), [])
        XCTAssertEqual(ChatSourceFilter.citedNumbers(in: "[404]", sourceCount: 403), [])
        XCTAssertEqual(ChatSourceFilter.citedNumbers(in: "[404]", sourceCount: 404), [404])
    }

    func testNumberTooLongForIntInvalidatesTheWholeMarker() {
        // 웹은 Number() 로 큰 수가 되어 범위 밖 → 마커 전체가 글자. Int 로 못 담는다고 빼 버리면 [출처 3] 만 남아 갈린다
        XCTAssertEqual(ChatSourceFilter.citedNumbers(in: "[출처 3, 99999999999999999999]", sourceCount: 114), [])
        XCTAssertEqual(ChatSourceFilter.citedNumbers(in: "[99999999999999999999]", sourceCount: 114), [])
    }

    /// 번호 자릿수 규칙이 웹·서버와 같은지 — 웹 `citations.ts`·서버 `citation-markers.ts` 원본에 자릿수를 묶는 정규식(`\d{1,2}` 등)이 없어야 한다.
    /// 어느 한쪽만 묶으면 같은 답에서 웹 칩·iOS 목록·서버 출처 목록이 서로 다른 번호를 인정한다.
    func testDigitRuleMatchesServerAndWeb() throws {
        var repoRoot = URL(fileURLWithPath: #filePath)
        for _ in 0..<7 { repoRoot.deleteLastPathComponent() }
        for path in ["apps/web/lib/citations.ts", "apps/api/src/tools/web-search/citation-markers.ts"] {
            let text = try String(contentsOf: repoRoot.appendingPathComponent(path), encoding: .utf8)
            XCTAssertTrue(captures(#"(\\+d\{[0-9,]+\})"#, in: text).isEmpty, "\(path) 에 자릿수를 묶은 번호 규칙이 있다")
            XCTAssertTrue(text.contains(#"\d+"#), "\(path) 에서 번호 규칙(\\d+)을 찾지 못함")
        }
        XCTAssertEqual(ChatSourceFilter.citedNumbers(in: "[출처 114] [114]", sourceCount: 114), [114])
    }

    /// 라벨 집합이 서버 `WEB_SEARCH_TEMPLATES.sourceLabel`·웹 `CITE_LABELS` 와 같은지 — 모노레포 원본 파일을 읽어 비교한다.
    /// 원본을 못 찾으면 건너뛰지 않고 실패한다(조용히 건너뛰면 짝이 어긋나도 모른다 — CI 는 저장소 전체를 받는다)
    func testCitationLabelsMatchServerAndWeb() throws {
        var repoRoot = URL(fileURLWithPath: #filePath)
        // 이 파일 → OpenMakeKitTests → Tests → OpenMakeKit → Packages → ios → apps → 저장소 루트
        for _ in 0..<7 { repoRoot.deleteLastPathComponent() }
        let serverFile = repoRoot.appendingPathComponent("apps/api/src/sockets/ws-chat-locales.ts")
        let webFile = repoRoot.appendingPathComponent("apps/web/lib/citations.ts")

        let server = try String(contentsOf: serverFile, encoding: .utf8)
        let templates = try XCTUnwrap(server.range(of: "export const WEB_SEARCH_TEMPLATES"), "WEB_SEARCH_TEMPLATES 를 찾지 못함")
        let block = String(server[templates.lowerBound...]).components(separatedBy: "\n};").first ?? ""
        let serverLabels = Set(captures(#"sourceLabel:\s*'([^']+)'"#, in: block))
        XCTAssertFalse(serverLabels.isEmpty, "서버 sourceLabel 을 읽지 못함")

        let web = try String(contentsOf: webFile, encoding: .utf8)
        let webList = try XCTUnwrap(captures(#"export const CITE_LABELS\s*=\s*\[([^\]]*)\]"#, in: web).first, "CITE_LABELS 를 찾지 못함")
        let webLabels = Set(captures(#""([^"]+)""#, in: webList))

        XCTAssertEqual(Set(ChatSourceFilter.citationLabels), serverLabels, "iOS 라벨 ↔ 서버 WEB_SEARCH_TEMPLATES.sourceLabel")
        XCTAssertEqual(Set(ChatSourceFilter.citationLabels), webLabels, "iOS 라벨 ↔ 웹 CITE_LABELS")
    }

    private func captures(_ pattern: String, in text: String) -> [String] {
        guard let re = try? NSRegularExpression(pattern: pattern) else { return [] }
        let ns = text as NSString
        return re.matches(in: text, range: NSRange(location: 0, length: ns.length)).map { ns.substring(with: $0.range(at: 1)) }
    }
}
