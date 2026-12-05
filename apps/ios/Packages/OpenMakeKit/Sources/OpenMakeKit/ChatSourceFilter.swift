// OpenMakeKit — 답변 아래 접힌 출처 목록에 보일 출처 고르기 (2026-12-05)
//
// 저장·전송되는 sources 배열(사전 검색 + 도구 검색 + 읽은 페이지 전부)은 그대로 두고, 화면에는 본문이 실제로 쓴 것만 보인다.
// 남기는 것:
//  ① 본문 인용 마커가 가리킨 번호 — 웹 `apps/web/lib/citations.ts` `linkCitations` 가 인용 칩으로 바꾸는 것과 같은 판정
//     (웹엔 접힌 목록이 없고 본문 마커만 칩이 된다 — 여기가 웹과 어긋나면 같은 답에서 웹과 iOS 가 다른 출처를 보인다.
//      규칙을 바꾸면 웹과 함께 바꿀 것)
//  ② 본문에 주소가 그대로 나오는 출처 — 서버가 답변 끝에 붙이는 **출처** 목록(`- **N.** [제목](url)`·`- [제목](url)`)과
//     모델 출처 섹션의 URL 보강 줄(`[N] url`)은 sources 의 url 을 그대로 싣는다
//     (apps/api/src/services/chat-service/external-deterministic-append.ts `appendDeterministicBlocks`)
import Foundation

public enum ChatSourceFilter {
    /// 인용 라벨 — 서버 `WEB_SEARCH_TEMPLATES.sourceLabel`(apps/api/src/sockets/ws-chat-locales.ts, 7개 언어 → 라벨 6개)·
    /// 웹 `CITE_LABELS`(apps/web/lib/citations.ts) 와 같은 집합이어야 한다. 어긋나면 `ChatSourceFilterTests` 의 짝 검사가 실패한다.
    public static let citationLabels = ["출처", "Source", "出典", "来源", "Fuente", "Quelle"]

    /// 본문(`content`)이 실제로 쓴 출처만 원래 순서·번호(`n`) 그대로 돌려준다 — 인용 마커가 가리킨 번호 ∪ 본문에 주소가 나온 출처.
    /// 둘 다 없으면 빈 배열(화면은 접힌 목록을 숨긴다). 스트리밍 중엔 지금까지 도착한 본문을 넣는다.
    public static func visibleSources(in content: String, from sources: [ChatSourceItem]) -> [ChatSourceItem] {
        guard !content.isEmpty, !sources.isEmpty else { return [] }
        let cited = citedNumbers(in: content, sourceCount: sources.count)
        return sources.filter { cited.contains($0.n) || containsURL($0.url, in: content) }
    }

    /// 웹 `linkCitations(content, sourceCount)` 가 칩으로 바꾸는 인용 번호 — 같은 판정을 옮긴 것:
    /// - 코드펜스(```…```, 닫히지 않으면 끝까지)·인라인 코드(`…`) 안은 보지 않는다
    /// - 라벨 마커 `[출처 3]`·`[Source 1, 2]`·`[출처 11, 출처 16]` — 번호가 하나라도 1…sourceCount 밖이면 그 마커 전체를 버린다
    /// - `[N]`(1…sourceCount) — 바로 뒤에 `(` 가 오는 링크 글자(`[12](url)`)와
    ///   참조형 링크 `[텍스트][N]` 은 제외(앞도 숫자 인용이면 연속 인용 `[1][2]` 로 둘 다 인정)
    /// - 번호 자릿수는 묶지 않는다 — 한 턴의 출처가 100건을 넘으면 `[출처 114]` 가 나온다(서버 `TURN_SOURCES_MAX`).
    ///   `[404]`·`[2026]` 같은 본문 숫자는 범위 검사가 거른다. 웹 `citations.ts`·서버 `CITATION_MARKER_SRC` 와 같은 규칙
    public static func citedNumbers(in content: String, sourceCount: Int) -> Set<Int> {
        guard !content.isEmpty, sourceCount > 0 else { return [] }
        var cited = Set<Int>()
        let ns = content as NSString
        var cursor = 0
        for match in codeSpan.matches(in: content, range: NSRange(location: 0, length: ns.length)) {
            if match.range.location > cursor {
                collect(ns.substring(with: NSRange(location: cursor, length: match.range.location - cursor)),
                        max: sourceCount, into: &cited)
            }
            cursor = match.range.location + match.range.length
        }
        if cursor < ns.length {
            collect(ns.substring(from: cursor), max: sourceCount, into: &cited)
        }
        return cited
    }

    // MARK: - 인용 마커 (웹 citations.ts 와 짝)

    /// JS 정규식 `\s` 와 같은 공백 — ICU `\s` 는 \v·U+FEFF 를 빼서 웹과 판정이 갈릴 수 있다
    private static let space = #"[\t\n\x{000B}\f\r\p{Z}\x{FEFF}]"#
    private static let labelAlt = citationLabels.map(NSRegularExpression.escapedPattern(for:)).joined(separator: "|")

    /// 웹 `CODE_SPLIT_RE` — JS 의 비멀티라인 `$` 는 입력 끝만이라 ICU 에선 `\z`
    private static let codeSpan = regex(#"(```[\s\S]*?(?:```|\z)|`[^`\n]*`)"#)
    /// 웹 `LABELED_CITE_RE`(대소문자 무시)
    private static let labeledCite = regex(
        #"\["# + space + "*(?:" + labelAlt + ")" + space + "*([0-9]+(?:" + space + "*[,·、]" + space
            + "*(?:(?:" + labelAlt + ")" + space + "*)?[0-9]+)*)" + space + #"*\](?!\()"#,
        options: [.caseInsensitive])
    /// 웹 `CITE_RE`
    private static let plainCite = regex(#"\[([0-9]+)\](?!\()"#)
    private static let digitRun = regex("[0-9]+")

    private static func regex(_ pattern: String, options: NSRegularExpression.Options = []) -> NSRegularExpression {
        // 고정 패턴이라 실패는 코드 결함이다 — 시험이 첫 호출에서 잡는다
        try! NSRegularExpression(pattern: pattern, options: options)
    }

    /// 웹 `transformText` — 라벨 마커를 먼저 `[n](#cite-n)` 꼴로 바꾼 글에서 `[N]` 을 찾는다
    /// (바꾼 꼴이 뒤 판정에 쓰인다: `[출처 3][4]` 의 `[4]` 는 앞이 `)` 가 되어 인용으로 인정된다 — 웹과 같다)
    private static func collect(_ text: String, max: Int, into cited: inout Set<Int>) {
        let labeled = transformLabeled(text, max: max, into: &cited) as NSString
        for match in plainCite.matches(in: labeled as String, range: NSRange(location: 0, length: labeled.length)) {
            // Int 로 못 담는 긴 숫자(nil)는 범위 밖 — 웹 `Number()` 는 큰 수가 되어 범위 검사에서 떨어진다
            guard let n = Int(labeled.substring(with: match.range(at: 1))), n >= 1, n <= max else { continue }
            let offset = match.range.location
            if offset > 0, labeled.character(at: offset - 1) == UInt16(UInt8(ascii: "]")) {
                // 참조형 링크 `[텍스트][N]` 는 두고, 앞도 숫자 인용이면(연속 인용) 인정
                let open = labeled.range(of: "[", options: .backwards, range: NSRange(location: 0, length: offset)).location
                let prev = open == NSNotFound
                    ? ""
                    : labeled.substring(with: NSRange(location: open + 1, length: offset - 1 - (open + 1)))
                guard isDigits(prev) else { continue }
            }
            cited.insert(n)
        }
    }

    /// 웹 `transformLabeled` — 번호가 모두 유효한 라벨 마커만 번호별 링크 꼴로 바꾸고 번호를 모은다
    private static func transformLabeled(_ text: String, max: Int, into cited: inout Set<Int>) -> String {
        let ns = text as NSString
        var out = ""
        var cursor = 0
        for match in labeledCite.matches(in: text, range: NSRange(location: 0, length: ns.length)) {
            out += ns.substring(with: NSRange(location: cursor, length: match.range.location - cursor))
            let list = ns.substring(with: match.range(at: 1))
            // Int 로 못 담는 긴 숫자는 0(범위 밖)으로 — 빼 버리면 남은 번호만으로 마커가 유효해져 웹과 갈린다
            let nums = digitRun.matches(in: list, range: NSRange(location: 0, length: (list as NSString).length))
                .map { Int((list as NSString).substring(with: $0.range)) ?? 0 }
            if nums.contains(where: { $0 < 1 || $0 > max }) {
                out += ns.substring(with: match.range)
            } else {
                cited.formUnion(nums)
                out += nums.map { "[\($0)](#cite-\($0))" }.joined()
            }
            cursor = match.range.location + match.range.length
        }
        out += ns.substring(from: cursor)
        return out
    }

    /// 웹 `/^\d+$/` — 비어 있지 않고 ASCII 숫자만
    private static func isDigits(_ s: String) -> Bool {
        !s.isEmpty && s.utf8.allSatisfy { (UInt8(ascii: "0")...UInt8(ascii: "9")).contains($0) }
    }

    // MARK: - 본문에 나온 주소

    /// 저장된 url 문자열이 본문에 그대로 있는지 — 서버는 목록에 url 을 손대지 않고 싣는다(정규화하지 않는다).
    /// 다만 url 이 본문의 더 긴 다른 주소의 앞부분일 뿐이면(`https://a.com/news` ↔ 본문 `https://a.com/news/123`) 나온 것으로 치지 않는다 —
    /// 같은 사이트의 첫 화면과 하위 페이지가 함께 검색되면 읽지 않은 첫 화면이 딸려 들어온다.
    static func containsURL(_ url: String, in content: String) -> Bool {
        guard !url.isEmpty else { return false }
        let ns = content as NSString
        var searchFrom = 0
        while searchFrom < ns.length {
            let found = ns.range(of: url, options: .literal,
                                 range: NSRange(location: searchFrom, length: ns.length - searchFrom))
            if found.location == NSNotFound { return false }
            if endsURL(ns, at: found.location + found.length) { return true }
            searchFrom = found.location + 1
        }
        return false
    }

    /// 주소에 이어 붙을 수 있는 글자 — 글자·숫자(유니코드 포함)와 경로·질의 구분자
    private static let urlContinuation = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "/?#&=-_%~+@("))
    /// 문장 부호 — 뒤에 주소 글자가 이어질 때만(`x.html`·`a.com:8080`) 주소의 일부로 본다
    private static let trailingPunctuation = CharacterSet(charactersIn: ".,;:!")

    private static func endsURL(_ ns: NSString, at index: Int) -> Bool {
        guard let next = scalar(ns, at: index) else { return true }
        if urlContinuation.contains(next) { return false }
        if trailingPunctuation.contains(next), let after = scalar(ns, at: index + 1) {
            return !urlContinuation.contains(after)
        }
        return true
    }

    /// 그 자리의 글자 — BMP 밖 글자(서로게이트 짝, 이모지 등)는 주소 밖 글자(공백)로 본다
    private static func scalar(_ ns: NSString, at index: Int) -> Unicode.Scalar? {
        guard index < ns.length else { return nil }
        return Unicode.Scalar(ns.character(at: index)) ?? " "
    }
}
