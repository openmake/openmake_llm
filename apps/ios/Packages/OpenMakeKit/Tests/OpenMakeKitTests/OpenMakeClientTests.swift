// OpenMakeClient 인증 코어 테스트 (축 3 Step 2)
// MockURLProtocol 로 서버를 대역화 — CSRF 부트스트랩, 로그인 토큰 저장,
// 401→refresh 회전→재시도, refresh 실패 시 세션 폐기를 검증한다.
import XCTest
@testable import OpenMakeKit

/// path 기반 스크립트 응답 — 같은 path 는 큐 순서대로 소비
final class MockURLProtocol: URLProtocol {
    struct Scripted {
        let status: Int
        let json: String
    }

    nonisolated(unsafe) static var scripts: [String: [Scripted]] = [:]
    nonisolated(unsafe) static var recorded: [URLRequest] = []
    static let lock = NSLock()

    static func reset() {
        lock.lock(); defer { lock.unlock() }
        scripts = [:]
        recorded = []
    }

    static func script(_ path: String, _ responses: Scripted...) {
        lock.lock(); defer { lock.unlock() }
        scripts[path, default: []].append(contentsOf: responses)
    }

    static func requests(to path: String) -> [URLRequest] {
        lock.lock(); defer { lock.unlock() }
        return recorded.filter { $0.url?.path == path }
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        Self.lock.lock()
        Self.recorded.append(request)
        let path = request.url?.path ?? ""
        let scripted = Self.scripts[path]?.isEmpty == false ? Self.scripts[path]?.removeFirst() : nil
        Self.lock.unlock()

        guard let scripted else {
            client?.urlProtocol(self, didFailWithError: URLError(.unsupportedURL))
            return
        }
        let response = HTTPURLResponse(
            url: request.url!, statusCode: scripted.status, httpVersion: nil,
            headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: scripted.json.data(using: .utf8)!)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

final class OpenMakeClientTests: XCTestCase {
    private var store: InMemoryTokenStore!
    private var client: OpenMakeClient!

    private static let userJSON = #"{"id":"u1","email":"user@example.com","role":"user","created_at":"2026-08-16T00:00:00.000Z","is_active":true}"#
    private static let meta = #"{"timestamp":"2026-08-16T00:00:00.000Z"}"#

    override func setUp() {
        super.setUp()
        MockURLProtocol.reset()
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [MockURLProtocol.self]
        store = InMemoryTokenStore()
        client = OpenMakeClient(
            configuration: .init(serverURL: URL(string: "https://chat.example.com")!),
            tokenStore: store,
            session: URLSession(configuration: config))
    }

    private func scriptCsrf() {
        MockURLProtocol.script("/api/csrf-token", .init(status: 200, json: #"{"token":"csrf-1"}"#))
    }

    private func bodyData(from request: URLRequest?) -> Data? {
        if let data = request?.httpBody { return data }
        guard let stream = request?.httpBodyStream else { return nil }
        stream.open()
        defer { stream.close() }
        var result = Data()
        var buffer = [UInt8](repeating: 0, count: 1024)
        while stream.hasBytesAvailable {
            let count = stream.read(&buffer, maxLength: buffer.count)
            if count <= 0 { break }
            result.append(buffer, count: count)
        }
        return result
    }

    func testLoginStoresTokensAndSendsCsrfHeader() async throws {
        scriptCsrf()
        MockURLProtocol.script("/api/auth/login", .init(status: 200, json:
            #"{"success":true,"data":{"success":true,"token":"at-1","refreshToken":"rt-1","user":\#(Self.userJSON)},"meta":\#(Self.meta)}"#))

        let user = try await client.login(email: "user@example.com", password: "pw")
        XCTAssertEqual(user.email, "user@example.com")
        XCTAssertEqual(store.load(), AuthTokens(access: "at-1", refresh: "rt-1"))

        // CSRF Double-Submit 규약: 사전 인증 POST 에 부트스트랩 토큰 헤더 동봉
        let loginRequest = MockURLProtocol.requests(to: "/api/auth/login").first
        XCTAssertEqual(loginRequest?.value(forHTTPHeaderField: "X-CSRF-Token"), "csrf-1")
    }

    func testMeRetriesOnceAfterRefreshRotation() async throws {
        store.save(AuthTokens(access: "at-old", refresh: "rt-old"))
        scriptCsrf()
        MockURLProtocol.script("/api/auth/me",
            .init(status: 401, json: #"{"success":false,"error":{"code":"UNAUTHORIZED","message":"만료"},"meta":\#(Self.meta)}"#),
            .init(status: 200, json: #"{"success":true,"data":{"user":\#(Self.userJSON)},"meta":\#(Self.meta)}"#))
        MockURLProtocol.script("/api/auth/refresh", .init(status: 200, json:
            #"{"success":true,"data":{"token":"at-new","refreshToken":"rt-new","user":\#(Self.userJSON)},"meta":\#(Self.meta)}"#))

        let user = try await client.me()
        XCTAssertEqual(user?.id, "u1")
        // 회전된 토큰이 저장되고, 재시도 요청은 새 access 를 사용
        XCTAssertEqual(store.load(), AuthTokens(access: "at-new", refresh: "rt-new"))
        let meRequests = MockURLProtocol.requests(to: "/api/auth/me")
        XCTAssertEqual(meRequests.count, 2)
        XCTAssertEqual(meRequests[0].value(forHTTPHeaderField: "Authorization"), "Bearer at-old")
        XCTAssertEqual(meRequests[1].value(forHTTPHeaderField: "Authorization"), "Bearer at-new")
        // refresh 는 body 모드 (축 2) — 쿠키가 아닌 body 로 구 refresh 전달
        let refreshRequest = MockURLProtocol.requests(to: "/api/auth/refresh").first
        XCTAssertNotNil(refreshRequest)
    }

    func testRefreshFailureClearsSession() async throws {
        store.save(AuthTokens(access: "at-old", refresh: "rt-dead"))
        scriptCsrf()
        MockURLProtocol.script("/api/auth/me",
            .init(status: 401, json: #"{"success":false,"error":{"code":"UNAUTHORIZED","message":"만료"},"meta":\#(Self.meta)}"#))
        MockURLProtocol.script("/api/auth/refresh",
            .init(status: 401, json: #"{"success":false,"error":{"code":"UNAUTHORIZED","message":"무효"},"meta":\#(Self.meta)}"#))

        do {
            _ = try await client.me()
            XCTFail("notAuthenticated 이어야 함")
        } catch let error as OpenMakeAPIError {
            XCTAssertEqual(error, .notAuthenticated)
        }
        XCTAssertNil(store.load(), "refresh 실패 시 세션 폐기 (재로그인 유도)")
    }

    func testExchangeStoresTokens() async throws {
        scriptCsrf()
        MockURLProtocol.script("/api/auth/mobile/exchange", .init(status: 200, json:
            #"{"success":true,"data":{"token":"at-x","refreshToken":"rt-x","user":\#(Self.userJSON)},"meta":\#(Self.meta)}"#))

        let user = try await client.exchange(code: String(repeating: "a", count: 64))
        XCTAssertEqual(user.id, "u1")
        XCTAssertEqual(store.load(), AuthTokens(access: "at-x", refresh: "rt-x"))
    }

    func testLogoutClearsLocalTokensEvenIfServerFails() async {
        store.save(AuthTokens(access: "at", refresh: "rt"))
        MockURLProtocol.script("/api/auth/logout",
            .init(status: 500, json: #"{"success":false,"error":{"code":"INTERNAL","message":"err"},"meta":\#(Self.meta)}"#))
        await client.logout()
        XCTAssertNil(store.load())
    }

    func testSessionsListDecodesWithBearerAndLimit() async throws {
        store.save(AuthTokens(access: "at", refresh: "rt"))
        MockURLProtocol.script("/api/chat/sessions", .init(status: 200, json:
            #"{"success":true,"data":{"sessions":[{"id":"s1","userId":"u1","title":"테스트 대화","createdAt":"2026-08-16T00:00:00.000Z","updatedAt":"2026-08-16T01:00:00.000Z","messageCount":4,"model":"local-llm:m1"}]},"meta":\#(Self.meta)}"#))

        let sessions = try await client.sessions(limit: 20)
        XCTAssertEqual(sessions.count, 1)
        XCTAssertEqual(sessions.first?.title, "테스트 대화")
        let request = MockURLProtocol.requests(to: "/api/chat/sessions").first
        XCTAssertEqual(request?.value(forHTTPHeaderField: "Authorization"), "Bearer at")
        XCTAssertEqual(request?.url?.query, "limit=20")
    }

    func testMessagesDecodes() async throws {
        store.save(AuthTokens(access: "at", refresh: "rt"))
        MockURLProtocol.script("/api/chat/sessions/s1/messages", .init(status: 200, json:
            #"{"success":true,"data":{"messages":[{"role":"user","content":"안녕"},{"role":"assistant","content":"안녕하세요","model":"local-llm:m1","tokens":10}]},"meta":\#(Self.meta)}"#))

        let messages = try await client.messages(sessionId: "s1")
        XCTAssertEqual(messages.count, 2)
        XCTAssertEqual(messages.last?.role, .assistant)
    }

    func testMessagesDecodeDbIdForBranching() async throws {
        store.save(AuthTokens(access: "at", refresh: "rt"))
        MockURLProtocol.script("/api/chat/sessions/s1/messages", .init(status: 200, json:
            #"{"success":true,"data":{"messages":[{"id":"42","role":"user","content":"안녕"}]},"meta":\#(Self.meta)}"#))

        let messages = try await client.messages(sessionId: "s1")
        XCTAssertEqual(messages.first?.id, "42")
    }

    func testCloneSessionSendsUptoAndReturnsNewSession() async throws {
        store.save(AuthTokens(access: "at", refresh: "rt"))
        MockURLProtocol.script("/api/chat/sessions/s1/clone", .init(status: 201, json:
            #"{"success":true,"data":{"session":{"id":"s2","title":"테스트 대화 (분기)","parentSessionId":"s1","parentMessageId":42},"copied":3},"meta":\#(Self.meta)}"#))

        let cloned = try await client.cloneSession(id: "s1", uptoMessageId: 42)
        XCTAssertEqual(cloned.id, "s2")
        XCTAssertEqual(cloned.title, "테스트 대화 (분기)")
        let body = try XCTUnwrap(bodyData(from: MockURLProtocol.requests(to: "/api/chat/sessions/s1/clone").first))
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: Any])
        XCTAssertEqual(json["uptoMessageId"] as? Int, 42)
    }

    func testSessionsListSendsFolderAndTagFilters() async throws {
        store.save(AuthTokens(access: "at", refresh: "rt"))
        MockURLProtocol.script("/api/chat/sessions", .init(status: 200, json:
            #"{"success":true,"data":{"sessions":[{"id":"s1","title":"t","createdAt":"2026-09-17T00:00:00.000Z","updatedAt":"2026-09-17T00:00:00.000Z","messageCount":1,"model":"m","folderId":null,"tags":["업무"]}]},"meta":\#(Self.meta)}"#))

        let sessions = try await client.sessions(folderId: OpenMakeClient.unfiledFolderFilter, tag: "업무")
        XCTAssertEqual(sessions.first?.tags, ["업무"])
        let items = URLComponents(url: try XCTUnwrap(MockURLProtocol.requests(to: "/api/chat/sessions").first?.url), resolvingAgainstBaseURL: true)?.queryItems
        XCTAssertEqual(items, [URLQueryItem(name: "folderId", value: "none"), URLQueryItem(name: "tag", value: "업무")])
    }

    func testFoldersListAndCreateDecode() async throws {
        store.save(AuthTokens(access: "at", refresh: "rt"))
        let folder = #"{"id":"f1","name":"업무","position":0,"sessionCount":2,"createdAt":"2026-09-17T00:00:00.000Z","updatedAt":"2026-09-17T00:00:00.000Z"}"#
        MockURLProtocol.script("/api/chat/folders",
            .init(status: 200, json: #"{"success":true,"data":{"folders":[\#(folder)]},"meta":\#(Self.meta)}"#),
            .init(status: 201, json: #"{"success":true,"data":{"folder":\#(folder)},"meta":\#(Self.meta)}"#))

        let folders = try await client.folders()
        XCTAssertEqual(folders.first?.sessionCount, 2)
        let created = try await client.createFolder(name: "업무")
        XCTAssertEqual(created.id, "f1")
        XCTAssertEqual(MockURLProtocol.requests(to: "/api/chat/folders").last?.httpMethod, "POST")
    }

    func testOrganizeSessionSendsExplicitNullFolder() async throws {
        store.save(AuthTokens(access: "at", refresh: "rt"))
        MockURLProtocol.script("/api/chat/sessions/s1", .init(status: 200, json:
            #"{"success":true,"data":{"session":{"id":"s1"}},"meta":\#(Self.meta)}"#))

        try await client.organizeSession(id: "s1", folderId: nil, tags: ["a", "b"])
        let request = MockURLProtocol.requests(to: "/api/chat/sessions/s1").first
        XCTAssertEqual(request?.httpMethod, "PATCH")
        // folderId 를 생략하면 서버는 "변경 없음" 으로 본다 — 미분류로 옮기려면 null 이 실제로 실려야 한다
        let body = try XCTUnwrap(bodyData(from: request))
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: Any])
        XCTAssertTrue(json.keys.contains("folderId"))
        XCTAssertTrue(json["folderId"] is NSNull)
        XCTAssertEqual(json["tags"] as? [String], ["a", "b"])
    }

    func testDeleteSessionUsesDeleteMethod() async throws {
        store.save(AuthTokens(access: "at", refresh: "rt"))
        MockURLProtocol.script("/api/chat/sessions/s1", .init(status: 200, json:
            #"{"success":true,"data":{"deleted":true},"meta":\#(Self.meta)}"#))
        try await client.deleteSession(id: "s1")
        XCTAssertEqual(MockURLProtocol.requests(to: "/api/chat/sessions/s1").first?.httpMethod, "DELETE")
    }

    func testModelCatalogDecodes() async throws {
        store.save(AuthTokens(access: "at", refresh: "rt"))
        MockURLProtocol.script("/api/models", .init(status: 200, json:
            #"{"success":true,"data":{"defaultModel":"local-llm:m1","models":[{"name":"M1","modelId":"local-llm:m1","description":"로컬","provider":"local-llm","capabilities":{"executionStrategy":"single","thinking":"medium","vision":true,"toolCalling":true,"streaming":true}}],"imageModel":null},"meta":\#(Self.meta)}"#))

        let catalog = try await client.modelCatalog()
        XCTAssertEqual(catalog.defaultModel, "local-llm:m1")
        XCTAssertEqual(catalog.models.first?.capabilities.vision, true)
        XCTAssertNil(catalog.imageModel)
    }

    func testUserAgentsDecodes() async throws {
        store.save(AuthTokens(access: "at", refresh: "rt"))
        MockURLProtocol.script("/api/users/me/agents", .init(status: 200, json:
            #"{"success":true,"data":{"agents":[{"id":"a1","name":"도우미","description":null,"system_prompt":"p","icon":"🤖","model":null,"visibility":"private","is_active":true,"created_at":"2026-08-16T00:00:00.000Z","updated_at":"2026-08-16T00:00:00.000Z"}]},"meta":\#(Self.meta)}"#))

        let agents = try await client.userAgents()
        XCTAssertEqual(agents.first?.name, "도우미")
        XCTAssertEqual(agents.first?.icon, "🤖")
    }

    func testAgentTaskCreateAndExecuteUseDetachedAPI() async throws {
        store.save(AuthTokens(access: "at", refresh: "rt"))
        MockURLProtocol.script("/api/agent-tasks", .init(status: 201, json:
            #"{"success":true,"data":{"task":{"id":"t1","goal":"앱을 점검해줘","status":"pending","progress":0,"current_turn":0,"max_turns":10,"created_at":"2026-08-16T00:00:00.000Z","updated_at":"2026-08-16T00:00:00.000Z","resumable":false},"concurrentActive":0,"warnings":[]},"meta":\#(Self.meta)}"#))
        MockURLProtocol.script("/api/agent-tasks/t1/execute", .init(status: 202, json:
            #"{"success":true,"data":{"message":"작업이 시작되었습니다.","taskId":"t1","queued":false},"meta":\#(Self.meta)}"#))

        let created = try await client.createAgentTask(goal: "앱을 점검해줘")
        XCTAssertEqual(created.task.id, "t1")
        XCTAssertEqual(created.task.status, .pending)
        let execution = try await client.executeAgentTask(id: "t1", approvalPolicy: .highRisk)
        XCTAssertFalse(execution.queued)

        // 중복 생성 방지 — 생성 요청마다 Idempotency-Key 를 보낸다(재전송돼도 서버는 한 번만 만든다)
        let createKey = MockURLProtocol.requests(to: "/api/agent-tasks").first?.value(forHTTPHeaderField: "Idempotency-Key")
        XCTAssertNotNil(UUID(uuidString: try XCTUnwrap(createKey)))

        let request = MockURLProtocol.requests(to: "/api/agent-tasks/t1/execute").first
        let body = try XCTUnwrap(bodyData(from: request))
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: String])
        XCTAssertEqual(json["approvalPolicy"], "high-risk")
    }

    func testAgentTaskExecuteDefaultsToAlwaysAskLikeWeb() async throws {
        // 기본 정책은 웹 작성창과 같은 all(항상 확인) — 값은 늘 본문에 실어 서버 설치본의 기본값과 무관하게 화면과 같게 실행한다
        store.save(AuthTokens(access: "at", refresh: "rt"))
        MockURLProtocol.script("/api/agent-tasks/t1/execute", .init(status: 202, json:
            #"{"success":true,"data":{"message":"작업이 시작되었습니다.","taskId":"t1","queued":false},"meta":\#(Self.meta)}"#))
        _ = try await client.executeAgentTask(id: "t1")
        let body = try XCTUnwrap(bodyData(from: MockURLProtocol.requests(to: "/api/agent-tasks/t1/execute").first))
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: String])
        XCTAssertEqual(json["approvalPolicy"], "all")
    }

    func testRoleModelFallbackSettingsReadOwnDefaultAndOrgMin() async throws {
        store.save(AuthTokens(access: "at", refresh: "rt"))
        MockURLProtocol.script("/api/users/me/preferences", .init(status: 200, json:
            #"{"success":true,"data":{"preferences":{"emailAlerts":true,"roleModelFallback":"never","theme":{"mode":"dark"}},"roleModelFallback":{"default":"ask","orgMin":"ask"}},"meta":\#(Self.meta)}"#))
        let settings = try await client.roleModelFallbackSettings()
        XCTAssertEqual(settings, RoleModelFallbackSettings(own: .never, defaultMode: .ask, orgMin: .ask))
        XCTAssertEqual(settings.shown, .never)
    }

    func testRoleModelFallbackSettingsWithoutChoiceShowDefault() async throws {
        // 고른 적이 없고 조직 하한이 없다 — 서버 기본값을 보인다. 모르는 값은 버린다(웹과 같이 ask 로)
        store.save(AuthTokens(access: "at", refresh: "rt"))
        MockURLProtocol.script("/api/users/me/preferences", .init(status: 200, json:
            #"{"success":true,"data":{"preferences":{"roleModelFallback":"sometimes"},"roleModelFallback":{"default":"auto","orgMin":null}},"meta":\#(Self.meta)}"#))
        let settings = try await client.roleModelFallbackSettings()
        XCTAssertEqual(settings, RoleModelFallbackSettings(own: nil, defaultMode: .auto, orgMin: nil))
        XCTAssertEqual(settings.shown, .auto)

        MockURLProtocol.script("/api/users/me/preferences", .init(status: 200, json:
            #"{"success":true,"data":{"preferences":{},"roleModelFallback":{"default":"later","orgMin":"maybe"}},"meta":\#(Self.meta)}"#))
        let unknown = try await client.roleModelFallbackSettings()
        XCTAssertEqual(unknown, RoleModelFallbackSettings(own: nil, defaultMode: .ask, orgMin: nil))
    }

    func testSetRoleModelFallbackSendsOnlyThatKey() async throws {
        // 서버는 부분 갱신 — 이 키만 보내야 다른 앱 설정(메일 알림 등)을 덮지 않는다
        store.save(AuthTokens(access: "at", refresh: "rt"))
        scriptCsrf()
        MockURLProtocol.script("/api/users/me/preferences", .init(status: 200, json:
            #"{"success":true,"data":{"saved":true,"preferences":{"roleModelFallback":"auto"}},"meta":\#(Self.meta)}"#))
        try await client.setRoleModelFallback(.auto)
        let request = try XCTUnwrap(MockURLProtocol.requests(to: "/api/users/me/preferences").first)
        XCTAssertEqual(request.httpMethod, "PUT")
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: try XCTUnwrap(bodyData(from: request))) as? [String: String])
        XCTAssertEqual(json, ["roleModelFallback": "auto"])
    }

    func testAgentTaskCreateDecodesDeduplicatedResponse() async throws {
        store.save(AuthTokens(access: "at", refresh: "rt"))
        // 같은 Idempotency-Key 의 재요청 — 서버가 이미 실행 중인 기존 작업을 200 으로 돌려준다
        MockURLProtocol.script("/api/agent-tasks", .init(status: 200, json:
            #"{"success":true,"data":{"task":{"id":"t1","goal":"앱을 점검해줘","status":"running","progress":10,"current_turn":1,"max_turns":10,"created_at":"2026-08-16T00:00:00.000Z","updated_at":"2026-08-16T00:00:00.000Z","resumable":false},"deduplicated":true,"concurrentActive":0,"warnings":[]},"meta":\#(Self.meta)}"#))

        let created = try await client.createAgentTask(goal: "앱을 점검해줘")
        XCTAssertTrue(created.deduplicated)
        XCTAssertTrue(created.alreadyStarted)
    }

    func testAgentTaskCreateWithoutDeduplicatedFieldIsNotStarted() async throws {
        store.save(AuthTokens(access: "at", refresh: "rt"))
        MockURLProtocol.script("/api/agent-tasks", .init(status: 201, json:
            #"{"success":true,"data":{"task":{"id":"t1","goal":"g","status":"pending","progress":0,"current_turn":0,"max_turns":10,"created_at":"2026-08-16T00:00:00.000Z","updated_at":"2026-08-16T00:00:00.000Z","resumable":false},"concurrentActive":0,"warnings":[]},"meta":\#(Self.meta)}"#))

        let created = try await client.createAgentTask(goal: "g")
        XCTAssertFalse(created.deduplicated)
        XCTAssertFalse(created.alreadyStarted)
    }

    func testAgentTaskDetailDecodesSteps() async throws {
        store.save(AuthTokens(access: "at", refresh: "rt"))
        MockURLProtocol.script("/api/agent-tasks/t1", .init(status: 200, json:
            #"{"success":true,"data":{"task":{"id":"t1","goal":"조사","status":"running","progress":35,"current_turn":2,"max_turns":10,"created_at":"2026-08-16T00:00:00.000Z","updated_at":"2026-08-16T00:01:00.000Z","resumable":false},"steps":[{"id":1,"task_id":"t1","step_number":0,"step_type":"tool_result","tool_name":"web_search","content":"공식 문서 확인","status":"completed","created_at":"2026-08-16T00:01:00.000Z"}]},"meta":\#(Self.meta)}"#))

        let detail = try await client.agentTask(id: "t1")
        XCTAssertEqual(detail.task.currentTurn, 2)
        XCTAssertEqual(detail.steps.first?.toolName, "web_search")
    }

    func testModelSwitchChoiceIsSentAsAnswerTextNotApproval() async throws {
        // 역할 모델 전환 질문 — 승인함 목록에서 선택지를 읽고, 고른 선택지 id 를 답변 글로 보낸다(웹 카드와 같은 본문).
        // 승인(approve)으로 보내면 서버는 글 없는 승인을 "이번만 로컬로"로 읽는다 — 다른 선택지를 골라도 그렇게 된다.
        store.save(AuthTokens(access: "at", refresh: "rt"))
        MockURLProtocol.script("/api/agent-tasks/approvals/pending", .init(status: 200, json:
            #"{"success":true,"data":{"pending":[{"approvalId":"ap1","taskId":"t1","userId":"u1","toolName":"model_switch","riskClass":"external","sensitive":false,"createdAt":1,"args":{"question":"q","role":"agent","fromModel":"openrouter:example/model-a","toModel":"local-llm:example-local","reason":"NO_RESPONSE","answerChoices":["local_once","local_always","retry","abort"],"answerChoiceLabels":{"local_once":"로컬 모델로 계속"}}}]},"meta":\#(Self.meta)}"#))
        MockURLProtocol.script("/api/agent-tasks/approvals/ap1/answer", .init(status: 200, json:
            #"{"success":true,"data":{"approvalId":"ap1","answered":true,"resumed":false},"meta":\#(Self.meta)}"#))

        let pending = try await client.pendingAgentTaskApprovals()
        let approval = try XCTUnwrap(pending.first)
        XCTAssertEqual(approval.modelSwitch?.reason, "NO_RESPONSE")
        let choice = try XCTUnwrap(approval.answerChoices.first { $0.id == "local_always" })
        try await client.answerAgentTaskApproval(id: approval.id, choice: choice)

        let request = try XCTUnwrap(MockURLProtocol.requests(to: "/api/agent-tasks/approvals/ap1/answer").first)
        XCTAssertEqual(request.httpMethod, "POST")
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: try XCTUnwrap(bodyData(from: request))) as? [String: String])
        XCTAssertEqual(json, ["text": "local_always"])
        XCTAssertTrue(MockURLProtocol.requests(to: "/api/agent-tasks/approvals/ap1/approve").isEmpty)
    }

    func testArtifactsListDecodesLatestContent() async throws {
        store.save(AuthTokens(access: "at", refresh: "rt"))
        MockURLProtocol.script("/api/sessions/s1/artifacts", .init(status: 200, json:
            #"{"success":true,"data":{"artifacts":[{"pk_id":1,"artifact_id":"a1","version":2,"session_id":"s1","message_id":"m1","user_id":"u1","kind":"code","title":"Sample.swift","language":"swift","content":"let answer = 42","deps":null,"created_at":"2026-08-16T00:00:00.000Z"}],"total":1},"meta":\#(Self.meta)}"#))

        let artifacts = try await client.artifacts(sessionId: "s1")
        XCTAssertEqual(artifacts.first?.id, "a1")
        XCTAssertEqual(artifacts.first?.content, "let answer = 42")
        XCTAssertEqual(artifacts.first?.version, 2)
    }

    func testNativePushTokenRegistrationUsesAuthenticatedEndpoint() async throws {
        store.save(AuthTokens(access: "at", refresh: "rt"))
        MockURLProtocol.script("/api/push/native/subscribe", .init(status: 200, json:
            #"{"success":true,"data":{"message":"등록됨"},"meta":\#(Self.meta)}"#))

        try await client.registerNativePushToken(
            "abc123abc123abc123",
            environment: .development,
            bundleId: "cc.openmake.chat")

        let request = MockURLProtocol.requests(to: "/api/push/native/subscribe").first
        XCTAssertEqual(request?.value(forHTTPHeaderField: "Authorization"), "Bearer at")
        let body = try XCTUnwrap(bodyData(from: request))
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: String])
        XCTAssertEqual(json["environment"], "development")
        XCTAssertEqual(json["bundleId"], "cc.openmake.chat")
    }

    func testNoSessionThrowsNotAuthenticated() async {
        do {
            _ = try await client.me()
            XCTFail("notAuthenticated 이어야 함")
        } catch let error as OpenMakeAPIError {
            XCTAssertEqual(error, .notAuthenticated)
        } catch {
            XCTFail("예상 밖 에러: \(error)")
        }
    }
}
