// OpenMakeKit — 답변 웹검색 출처 (F19.4, 2026-09-17)
//
// 스트리밍(search_sources WS 이벤트, quicktype 생성 타입)과 히스토리(REST ChatMessage.sources, openapi 생성 타입)의
// 두 표현을 화면용 하나로 맞춘다. 번호 n 은 본문 [N] 과 같다.
import Foundation

public struct ChatSourceItem: Identifiable, Hashable, Sendable {
    public let n: Int
    public let title: String
    public let url: String
    public let snippet: String
    public let domain: String

    public var id: Int { n }

    public init(n: Int, title: String, url: String, snippet: String, source: String?) {
        self.n = n
        self.title = title
        self.url = url
        self.snippet = snippet
        self.domain = Self.displayDomain(url: url, source: source)
    }

    /// 출처 중계 호스트 — 열리는 주소가 이 호스트면 원문으로 넘겨 주는 중계(리디렉션)다(Google News RSS 기사 주소).
    /// 서버 `config/source-relay-hosts.ts`·웹 `lib/constants/source-relay-hosts.ts` 와 같은 목록(짝 검사: apps/api `__tests__/web/citations.test.ts`).
    /// 호스트는 소문자·앞 `www.` 없이 정확히 같아야 한다(접미사 아님).
    static let relayHosts: [String] = [
        "news.google.com",
    ]

    /// 도메인 꼴 — 소문자 호스트 이름(점으로 나뉜 칸, 끝은 글자 TLD). 언론사 이름 글자(`조선일보`)·대문자가 섞인 이름(`Chosun.com`)은 아니다
    /// (저장된 옛 대화의 Google News 출처 `source`). 서버 `format-sources.ts`·웹 `lib/citations.ts` 의 같은 이름 정규식과 짝이다.
    static let domainShapePattern = #"^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$"#

    /// 표시 도메인 — **실제 열리는 주소**(http·https)의 호스트(소문자, 앞 `www.` 제거)가 먼저다. `source` 는 주소에 호스트가 없을 때만
    /// 쓴다(앱 상대 딥링크 출처의 라벨). 저장된 대화의 `source` 엔 검색 provider 라벨이 들어 있을 수 있어(원문 기사 링크인데 도메인만
    /// provider 도메인 — 2026-12-05 운영 라이브) 주소에서 뽑는다.
    /// 예외 하나: 주소의 호스트가 중계 호스트(`relayHosts`)이고 `source` 가 그 호스트와 다른 도메인 꼴이면 `source`(서버가 RSS
    /// `<source url>` 에서 실은 언론사 도메인, 앞 `www.` 제거). 서버 `sourceRefDomain`·`relayOriginDomain`·웹 `sourceDomain` 과 같은 규칙.
    static func displayDomain(url: String, source: String?) -> String {
        if let parsed = URL(string: url), let scheme = parsed.scheme?.lowercased(), scheme == "http" || scheme == "https",
           let rawHost = parsed.host?.lowercased(), !rawHost.isEmpty {
            let host = rawHost.hasPrefix("www.") ? String(rawHost.dropFirst(4)) : rawHost
            if relayHosts.contains(host), let source,
               source.range(of: domainShapePattern, options: .regularExpression) != nil {
                let domain = source.hasPrefix("www.") ? String(source.dropFirst(4)) : source
                if domain != host { return domain }
            }
            return host
        }
        if let source, !source.isEmpty { return source }
        return url
    }

    public init(_ ref: SearchSourceRef) {
        self.init(n: Int(ref.n), title: ref.title, url: ref.url, snippet: ref.snippet, source: ref.source)
    }

    public init(_ ref: Components.Schemas.SearchSourceRef) {
        self.init(n: ref.n, title: ref.title, url: ref.url, snippet: ref.snippet, source: ref.source)
    }

    /// 확정 메시지(REST 모델)에 실을 때
    public var contractRef: Components.Schemas.SearchSourceRef {
        .init(n: n, title: title, url: url, snippet: snippet, source: domain)
    }
}
