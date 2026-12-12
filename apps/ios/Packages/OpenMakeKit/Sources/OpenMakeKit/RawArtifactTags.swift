import Foundation

/// 저장된 답 본문에 남은 아티팩트 태그 원문에서 꺼낸 아티팩트 — 서버에는 없다(받은 본문만 있다).
public struct RawArtifact: Equatable, Sendable {
    public let id: String
    public let kind: String
    /// 속성에 없으면 빈 글 — 화면이 대체 이름을 붙인다
    public let title: String
    public let language: String?
    public let content: String
    /// 닫는 태그까지 받았다 — false 면 받다가 끊긴 것
    public let isClosed: Bool
}

public enum RawArtifactSegment: Equatable, Sendable {
    case text(String)
    case artifact(RawArtifact)
}

/// 저장된 답 본문에 남은 `<artifact …>` 원문을 글 · 아티팩트로 나눈다(2026-12-12) — 웹 `apps/web/lib/raw-artifacts.ts` 와 같은 뜻.
///
/// 서버는 끝까지 받은 답의 아티팩트를 `[[artifact:id]]` 로 바꿔 저장하고, 오류로 끊긴 답도 이제 태그를 걷어 내 저장한다.
/// 그 전에 저장된 행(오류로 끊긴 답의 부분 응답)과 닫는 태그 없이 끝난 답(출력 한도 등)에는 원문이 그대로 남아 있다.
/// DB 는 고치지 않으므로 다시 연 대화에서 이 함수가 나누고, 화면은 태그 자리를 끊긴 카드("받은 데까지만")로 그린다.
///
/// 문법은 서버 llm/artifact-parser 와 같다 — 여는 태그 `<artifact 속성>`(대소문자 무시), 닫는 태그 `</artifact>`, 속성 id · kind · title · lang.
/// - 닫히지 않은 블록은 서버 오류 경로가 덧붙인 안내 인용(`\n\n> ⚠️ ` + 한 줄, 본문 맨 끝) 앞까지, 없으면 끝까지가 받은 본문이다.
/// - 받은 끝(안내 앞, 없으면 본문 끝)까지 `>` 없이 이어지는 잘린 여는 태그(`<artifact id="q3" ki`)는 본문이 없어 카드 없이 뺀다.
///   안내 인용의 `>` 를 여는 태그의 끝으로 잘못 읽지 않는다. 안내가 붙은 끊긴 행이면 `<arti` 같은 앞부분 조각(2자 이상)도 뺀다
///   (서버 stripArtifactMarkup 과 같은 판정).
/// - 코드 펜스(줄 머리 ``` — MarkdownText 와 같은 판정) 안과 인라인 코드(`…`) 안의 글자는 건드리지 않는다 — 태그 문법을 적은 예시다.
public enum RawArtifactTags {
    /// 서버 오류 경로가 부분 응답 뒤에 붙이는 안내 인용의 머리(ws-chat-handler — `\n\n> ⚠️ 안내`)
    static let partialNoticeMark = "\n\n> ⚠️ "
    static let openWord = "<artifact"
    static let closeTag = "</artifact>"
    static let maxIdLength = 80
    static let maxKindLength = 20
    static let maxTitleLength = 200

    /// 나눈 결과 — 태그 원문이 없으면 nil(그대로 그린다). 공백뿐인 글 조각은 넣지 않고, 이웃한 글 조각은 하나로 잇는다.
    public static func split(_ content: String) -> [RawArtifactSegment]? {
        guard content.range(of: "<a", options: .caseInsensitive) != nil else { return nil }
        let noticeStart = partialNoticeStart(in: content)
        func receivedEnd(from index: String.Index) -> String.Index {
            if let noticeStart, noticeStart >= index { return noticeStart }
            return content.endIndex
        }

        var segments: [RawArtifactSegment] = []
        var textStart = content.startIndex
        var index = content.startIndex
        var atLineStart = true
        var inFence = false
        var inlineTicks = 0
        var artifactCount = 0
        var changed = false

        func flushText(upTo end: String.Index) {
            let text = String(content[textStart..<end])
            guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
            if case .text(let previous)? = segments.last {
                segments[segments.count - 1] = .text(previous + text)
            } else {
                segments.append(.text(text))
            }
        }

        while index < content.endIndex {
            let char = content[index]
            if char.isNewline {
                atLineStart = true
                inlineTicks = 0
                index = content.index(after: index)
                continue
            }
            if atLineStart, content[index...].hasPrefix("```") {
                inFence.toggle()
                atLineStart = false
                index = content.index(index, offsetBy: 3)
                continue
            }
            atLineStart = false
            if inFence {
                index = content.index(after: index)
                continue
            }
            if char == "`" {
                inlineTicks += 1
            } else if char == "<", inlineTicks.isMultiple(of: 2), startsWithA(content, after: index) {
                let end = receivedEnd(from: index)
                if let match = content[index..<end].prefixMatch(of: openTagPattern) {
                    flushText(upTo: index)
                    let bodyStart = match.range.upperBound
                    let close = content.range(of: closeTag, range: bodyStart..<end)
                    let bodyEnd = close?.lowerBound ?? end
                    artifactCount += 1
                    segments.append(.artifact(artifact(
                        attributes: String(match.output.1),
                        body: content[bodyStart..<bodyEnd],
                        isClosed: close != nil,
                        ordinal: artifactCount)))
                    index = close?.upperBound ?? bodyEnd
                    textStart = index
                    inlineTicks = 0
                    changed = true
                    continue
                }
                if isCutOpenTag(content[index..<end], beforeNotice: end == noticeStart) {
                    flushText(upTo: index)
                    index = end
                    textStart = end
                    changed = true
                    continue
                }
            }
            index = content.index(after: index)
        }
        guard changed else { return nil }
        flushText(upTo: content.endIndex)
        return segments
    }

    /// 서버 안내 인용의 시작 — 마지막 `\n\n> ⚠️ ` 뒤가 한 줄로 끝날 때만(모델이 쓴 경고 인용과 가른다)
    static func partialNoticeStart(in content: String) -> String.Index? {
        guard let mark = content.range(of: partialNoticeMark, options: .backwards) else { return nil }
        return content[mark.upperBound...].contains(where: \.isNewline) ? nil : mark.lowerBound
    }

    /// `<` 다음 글자가 a/A 인지 — 태그일 수 있는 자리만 더 본다(긴 답의 `<b>` · `a < b` 마다 정규식 · 소문자 변환을 하지 않게)
    static func startsWithA(_ content: String, after index: String.Index) -> Bool {
        let next = content.index(after: index)
        return next < content.endIndex && (content[next] == "a" || content[next] == "A")
    }

    /// 받은 끝까지 `>` 없이 이어지는 여는 태그 — `<artifact` + 공백 + 속성 조각. 안내가 붙은 끊긴 행이면 `<artifact` 의 앞부분(2자 이상)도.
    /// 머리 몇 글자만 소문자로 바꿔 본다 — 조각 전체를 바꾸면 `<a` 마다 나머지 본문을 복사해 긴 답에서 제곱으로 느려진다.
    static func isCutOpenTag(_ fragment: Substring, beforeNotice: Bool) -> Bool {
        let head = fragment.prefix(openWord.count + 1).lowercased()
        if head.hasPrefix(openWord) {
            let rest = head.dropFirst(openWord.count)
            if let next = rest.first { return next.isWhitespace && !fragment.contains(">") }
            return beforeNotice
        }
        // 머리가 openWord 보다 짧으면 조각 전체다
        return beforeNotice && (2...openWord.count).contains(head.count) && openWord.hasPrefix(head)
    }

    /// 앞에서 UTF-16 단위 limit 개까지 — 서버 parseAttrs 의 `slice(0, n)` · 웹과 같은 길이. 경계가 글자 묶음 가운데면 그 묶음은 넣지 않는다
    static func prefixUTF16(_ value: String, _ limit: Int) -> String {
        var used = 0
        var end = value.startIndex
        for character in value {
            let units = character.utf16.count
            if used + units > limit { break }
            used += units
            end = value.index(after: end)
        }
        return String(value[..<end])
    }

    static func artifact(attributes: String, body: Substring, isClosed: Bool, ordinal: Int) -> RawArtifact {
        var attrs: [String: String] = [:]
        for match in attributes.matches(of: attributePattern) {
            let value = match.output.2 ?? match.output.3 ?? match.output.4 ?? ""
            attrs[match.output.1.lowercased()] = String(value)
        }
        let id = prefixUTF16(attrs["id"] ?? "", maxIdLength)
        let kind = prefixUTF16((attrs["kind"] ?? "").lowercased(), maxKindLength)
        let language = attrs["lang"].flatMap { $0.isEmpty ? nil : $0 } ?? attrs["language"].flatMap { $0.isEmpty ? nil : $0 }
        return RawArtifact(
            id: id.isEmpty ? "raw-artifact-\(ordinal)" : id,
            kind: kind.isEmpty ? "code" : kind,
            title: prefixUTF16(attrs["title"] ?? "", maxTitleLength),
            language: language,
            content: body.trimmingCharacters(in: .whitespacesAndNewlines),
            isClosed: isClosed)
    }

    /// 서버 OPEN_TAG_PATTERN `/<artifact\s+([^>]*)>/i` 와 같다(속성은 줄을 넘을 수 있다)
    static var openTagPattern: Regex<(Substring, Substring)> {
        #/<artifact\s+([^>]*)>/#.ignoresCase()
    }

    /// 서버 parseAttrs 와 같다 — 큰따옴표 · 작은따옴표 · 따옴표 없는 값
    static var attributePattern: Regex<(Substring, Substring, Substring?, Substring?, Substring?)> {
        #/(\w+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/#.asciiOnlyWordCharacters()
    }
}
