import XCTest
@testable import OpenMakeKit

/// 확인하지 않은 보안 알림 — 서버가 적어 둔 값을 읽고, 웹과 같은 항목·같은 글자로 보이며, 닫으면 서버에서도 지우는지.
/// 원본(웹 문구·항목 표)을 못 찾으면 건너뛰지 않고 실패한다(`RoleModelFallbackTests` 와 같은 방식).
final class AccountProtectionTests: XCTestCase {
    private static let preferencesPath = "/api/users/me/preferences"
    private static let dismissPath = "/api/users/me/account-protection-notice"
    private static let sample = AccountProtectionNotice(
        at: "2026-12-24T00:00:00.000Z", revokedApiKeys: 2,
        closed: ["schedules": 1, "triggers": 2, "approvals": 4, "conversationShares": 1, "taskShares": 2, "conversationSharePreviews": 5],
        review: ["memories": 3, "customInstructions": 1, "assignedSkills": 2, "skills": 4, "agents": 1, "extensions": 1, "taskTemplates": 0])

    private var client: OpenMakeClient!

    override func setUp() {
        super.setUp()
        MockURLProtocol.reset()
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [MockURLProtocol.self]
        let store = InMemoryTokenStore()
        store.save(AuthTokens(access: "at", refresh: "rt"))
        client = OpenMakeClient(
            configuration: .init(serverURL: URL(string: "https://chat.example.com")!),
            tokenStore: store, session: URLSession(configuration: config))
    }

    // MARK: - 읽기·지우기

    func testReadsNoticeFromPreferences() async throws {
        MockURLProtocol.script(Self.preferencesPath, .init(status: 200, json: #"""
        {"success":true,"data":{"preferences":{"saveHistory":true,"accountProtectionNotice":{"at":"2026-12-24T00:00:00.000Z","revokedApiKeys":2,
         "closed":{"schedules":1,"triggers":2,"approvals":4,"conversationShares":1,"taskShares":2,"conversationSharePreviews":5},
         "review":{"memories":3,"customInstructions":true,"assignedSkills":2,"skills":4,"agents":1,"extensions":1,"taskTemplates":0}}}}}
        """#))
        let notice = try await client.accountProtectionNotice()
        XCTAssertEqual(notice, Self.sample)
    }

    func testMissingOrMalformedNoticeIsNone() async throws {
        for preferences in ["{}", #"{"accountProtectionNotice":null}"#, #"{"accountProtectionNotice":"x"}"#, #"{"accountProtectionNotice":{"at":"2026-12-24","closed":{}}}"#] {
            MockURLProtocol.script(Self.preferencesPath, .init(status: 200, json: #"{"success":true,"data":{"preferences":\#(preferences)}}"#))
            let notice = try await client.accountProtectionNotice()
            XCTAssertNil(notice, preferences)
        }
    }

    /// 못 읽은 것과 알림이 없는 것은 다르다 — 섞으면 연결이 끊겼을 때 보이던 알림이 사라진다.
    func testFailedReadThrows() async {
        MockURLProtocol.script(Self.preferencesPath, .init(status: 500, json: #"{"success":false,"error":{"code":"INTERNAL_ERROR","message":"x"}}"#))
        do {
            _ = try await client.accountProtectionNotice()
            XCTFail("실패를 알림 없음으로 돌려주면 안 된다")
        } catch {}
    }

    func testDismissDeletesOnServer() async throws {
        MockURLProtocol.script(Self.dismissPath, .init(status: 200, json: #"{"success":true,"data":{"dismissed":true}}"#))
        try await client.dismissAccountProtectionNotice()
        XCTAssertEqual(MockURLProtocol.requests(to: Self.dismissPath).map(\.httpMethod), ["DELETE"])
    }

    // MARK: - 화면이 들고 있는 상태

    func testLateResultDoesNotReviveClosedNotice() {
        var inbox = AccountProtectionInbox()
        let first = inbox.ticket
        inbox.receive(Self.sample, ticket: first)
        XCTAssertEqual(inbox.notice, Self.sample)
        inbox.clear()
        inbox.receive(Self.sample, ticket: first)
        XCTAssertNil(inbox.notice, "닫기 전에 시작한 조회의 결과는 버린다")
        inbox.receive(Self.sample, ticket: inbox.ticket)
        XCTAssertEqual(inbox.notice, Self.sample, "서버에서 지우지 못했으면 다음 조회에 다시 보인다")
        inbox.receive(nil, ticket: inbox.ticket)
        XCTAssertNil(inbox.notice, "웹에서 닫았으면 여기서도 사라진다")
    }

    // MARK: - 글자

    func testDetailListsOnlyWhatHappened() {
        XCTAssertEqual(AccountProtectionText.detail(Self.sample),
            "이전 비밀번호와 API 키 2개를 없앴어요. 끄거나 지운 것: 예약 1개, 트리거 2개, 공유 링크 3개."
            + " 대화에 자동으로 들어가니 모르는 내용이 없는지 먼저 확인하세요: 개인 스킬 2개, 맞춤 지침, 메모리 3개."
            + " 골라 쓰는 것도 확인하세요: 배정하지 않은 스킬 4개, 확장 1개, 에이전트 1개.")
        XCTAssertEqual(AccountProtectionText.detail(.init(at: "", revokedApiKeys: 0, closed: [:], review: ["memories": 0])), "이전 비밀번호를 없앴어요.")
    }

    func testWordsMatchWebMessages() throws {
        let data = try Data(contentsOf: Self.repoRoot().appendingPathComponent("apps/web/messages/ko.json"))
        let root = try XCTUnwrap(try JSONSerialization.jsonObject(with: data) as? [String: Any])
        let web = try XCTUnwrap((root["auth"] as? [String: Any])?["accountProtection"] as? [String: Any], "ko.json 에 auth.accountProtection 이 없음")
        func word(_ key: String) throws -> String { try XCTUnwrap(web[key] as? String, key) }

        XCTAssertEqual(AccountProtectionText.title, try word("message"))
        let items = try XCTUnwrap(web["item"] as? [String: String])
        XCTAssertEqual(Set(items.keys), Set(AccountProtectionText.Item.allCases.map(\.rawValue)))
        for item in AccountProtectionText.Item.allCases {
            XCTAssertEqual(item.text(7), items[item.rawValue]?.replacingOccurrences(of: "{count}", with: "7"), item.rawValue)
        }

        let removed = Self.captures(#"\{([^{}]*)\}"#, in: try word("removed"))
        XCTAssertEqual(removed.count, 2, "removed 는 0 개·그 밖 두 갈래여야 한다")
        func detail(keys: Int = 0, closed: [String: Int] = [:], review: [String: Int] = [:]) -> String {
            AccountProtectionText.detail(.init(at: "", revokedApiKeys: keys, closed: closed, review: review))
        }
        XCTAssertEqual(detail(), removed.first)
        XCTAssertEqual(detail(keys: 3), removed.last?.replacingOccurrences(of: "#", with: "3"))
        let separator = try word("separator")
        for (key, text, names) in [
            ("closed", detail(closed: ["schedules": 7, "triggers": 7]), ["schedules", "triggers"]),
            ("applied", detail(review: ["memories": 7, "customInstructions": 1]), ["customInstructions", "memories"]),
            ("optional", detail(review: ["agents": 7, "skills": 7]), ["skills", "agents"]),
        ] {
            let list = names.compactMap { items[$0]?.replacingOccurrences(of: "{count}", with: "7") }.joined(separator: separator)
            XCTAssertEqual(text, "\(removed[0]) \(try word(key).replacingOccurrences(of: "{items}", with: list))", key)
        }
    }

    func testItemsAndOrderMatchWeb() throws {
        let source = try String(contentsOf: Self.repoRoot().appendingPathComponent("apps/web/lib/account-protection-notice.ts"), encoding: .utf8)
        let table = try XCTUnwrap(Self.captures(#"CLOSED_ITEMS = \{([^}]*)\}"#, in: source).first, "CLOSED_ITEMS 를 찾지 못함")
        XCTAssertEqual(Self.captures(#"(\w+): \["#, in: table), AccountProtectionText.closedItems.map(\.item.rawValue))
        XCTAssertEqual(Self.captures(#""(\w+)""#, in: table), AccountProtectionText.closedItems.flatMap(\.keys))
        for (name, items) in [("APPLIED_ITEMS", AccountProtectionText.appliedItems), ("OPTIONAL_ITEMS", AccountProtectionText.optionalItems)] {
            let list = try XCTUnwrap(Self.captures(name + #" = \[([^\]]*)\]"#, in: source).first, name)
            XCTAssertEqual(Self.captures(#""(\w+)""#, in: list), items.map(\.rawValue), name)
        }
    }

    // MARK: - 원본 읽기

    /// 이 파일 → OpenMakeKitTests → Tests → OpenMakeKit → Packages → ios → apps → 저장소 루트
    private static func repoRoot() -> URL {
        var url = URL(fileURLWithPath: #filePath)
        for _ in 0..<7 { url.deleteLastPathComponent() }
        return url
    }

    private static func captures(_ pattern: String, in text: String) -> [String] {
        guard let re = try? NSRegularExpression(pattern: pattern) else { return [] }
        let ns = text as NSString
        return re.matches(in: text, range: NSRange(location: 0, length: ns.length)).map { ns.substring(with: $0.range(at: 1)) }
    }
}
