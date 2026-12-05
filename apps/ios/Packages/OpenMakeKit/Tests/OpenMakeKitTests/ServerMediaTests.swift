// 서버 미디어 받기 시험 — 생성 이미지(`/generated/…`)는 2026-09-23 부터 소유자 인증이 있어야 내려온다.
// 앱이 `AsyncImage(url:)` 로 받아 인증 없이 401 → "이미지를 불러오지 못했습니다" 가 뜨던 결함(2026-12-05 보고)의 Kit 쪽 고정.
import XCTest
@testable import OpenMakeKit

final class ServerMediaResolverTests: XCTestCase {
    private let server = URL(string: "https://chat.example.com")!

    func testAcceptsGeneratedAndStoredMessageImagePathsOnSameOrigin() {
        XCTAssertEqual(
            ServerMediaURLResolver.resolve(source: "/generated/img-1-a.png", serverURL: server)?.absoluteString,
            "https://chat.example.com/generated/img-1-a.png")
        XCTAssertEqual(
            ServerMediaURLResolver.resolve(
                source: "/api/chat/sessions/67f0c4f9-aaaa/messages/11495/images/0", serverURL: server)?.absoluteString,
            "https://chat.example.com/api/chat/sessions/67f0c4f9-aaaa/messages/11495/images/0")
    }

    func testRejectsOtherOriginsAndOtherPaths() {
        XCTAssertNil(ServerMediaURLResolver.resolve(source: "https://evil.example/generated/a.png", serverURL: server))
        XCTAssertNil(ServerMediaURLResolver.resolve(
            source: "https://evil.example/api/chat/sessions/s/messages/1/images/0", serverURL: server))
        XCTAssertNil(ServerMediaURLResolver.resolve(source: "http://chat.example.com/generated/a.png", serverURL: server))
        XCTAssertNil(ServerMediaURLResolver.resolve(source: "/api/chat/sessions/s/messages", serverURL: server))
        XCTAssertNil(ServerMediaURLResolver.resolve(source: "/api/chat/sessions/s/messages/x/images/0", serverURL: server))
        XCTAssertNil(ServerMediaURLResolver.resolve(source: "/api/auth/me", serverURL: server))
        XCTAssertNil(ServerMediaURLResolver.resolve(source: "data:image/png;base64,AAAA", serverURL: server))
    }

    func testGeneratedFileNameIsSingleSafeSegment() {
        XCTAssertEqual(
            GeneratedMediaURLResolver.fileName(of: URL(string: "https://chat.example.com/generated/img-1.png?x=1")!, serverURL: server),
            "img-1.png")
        // 예약 리포트 게시물(공개)·하위 경로·다른 출처는 티켓 대상이 아니다
        XCTAssertNil(GeneratedMediaURLResolver.fileName(
            of: URL(string: "https://chat.example.com/generated/reports/r1/index.html")!, serverURL: server))
        XCTAssertNil(GeneratedMediaURLResolver.fileName(
            of: URL(string: "https://evil.example/generated/img-1.png")!, serverURL: server))
        XCTAssertNil(GeneratedMediaURLResolver.fileName(
            of: URL(string: "https://chat.example.com/generated/")!, serverURL: server))
    }
}

final class ServerMediaClientTests: XCTestCase {
    private var store: InMemoryTokenStore!
    private var client: OpenMakeClient!
    private static let meta = #"{"timestamp":"2026-12-05T00:00:00.000Z"}"#
    private static let userJSON = #"{"id":"u1","email":"user@example.com","role":"user","created_at":"2026-08-16T00:00:00.000Z","is_active":true}"#

    override func setUp() {
        super.setUp()
        MockURLProtocol.reset()
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [MockURLProtocol.self]
        store = InMemoryTokenStore()
        store.save(AuthTokens(access: "at-1", refresh: "rt-1"))
        client = OpenMakeClient(
            configuration: .init(serverURL: URL(string: "https://chat.example.com")!),
            tokenStore: store,
            session: URLSession(configuration: config))
    }

    func testMediaDataSendsBearerToServer() async throws {
        MockURLProtocol.script("/generated/img-1.png", .init(status: 200, json: "PNGBYTES"))

        let data = try await client.mediaData(at: URL(string: "https://chat.example.com/generated/img-1.png")!)

        XCTAssertEqual(String(data: data, encoding: .utf8), "PNGBYTES")
        let request = MockURLProtocol.requests(to: "/generated/img-1.png").first
        XCTAssertEqual(request?.value(forHTTPHeaderField: "Authorization"), "Bearer at-1")
        XCTAssertEqual(request?.value(forHTTPHeaderField: "Accept"), "*/*")
        XCTAssertEqual(request?.url?.host, "chat.example.com")
    }

    func testMediaDataRefreshesOnceAfter401() async throws {
        let path = "/api/chat/sessions/s1/messages/7/images/0"
        MockURLProtocol.script(path,
            .init(status: 401, json: #"{"success":false,"error":{"code":"UNAUTHORIZED","message":"만료"},"meta":\#(Self.meta)}"#),
            .init(status: 200, json: "JPEGBYTES"))
        MockURLProtocol.script("/api/csrf-token", .init(status: 200, json: #"{"token":"csrf-1"}"#))
        MockURLProtocol.script("/api/auth/refresh", .init(status: 200, json:
            #"{"success":true,"data":{"token":"at-2","refreshToken":"rt-2","user":\#(Self.userJSON)},"meta":\#(Self.meta)}"#))

        let data = try await client.mediaData(at: URL(string: "https://chat.example.com\(path)")!)

        XCTAssertEqual(String(data: data, encoding: .utf8), "JPEGBYTES")
        let requests = MockURLProtocol.requests(to: path)
        XCTAssertEqual(requests.map { $0.value(forHTTPHeaderField: "Authorization") }, ["Bearer at-1", "Bearer at-2"])
    }

    func testMediaDataNeverSendsTokenToOtherOrigin() async {
        do {
            _ = try await client.mediaData(at: URL(string: "https://evil.example/generated/img-1.png")!)
            XCTFail("다른 출처는 거절해야 한다")
        } catch {
            XCTAssertEqual(error as? OpenMakeAPIError, .invalidResponse)
        }
        XCTAssertTrue(MockURLProtocol.requests(to: "/generated/img-1.png").isEmpty, "요청 자체를 보내지 않는다")
    }

    func testMediaDataSurfacesServerStatus() async {
        MockURLProtocol.script("/generated/gone.png", .init(status: 404, json:
            #"{"success":false,"error":{"code":"NOT_FOUND","message":"not_found"}}"#))
        do {
            _ = try await client.mediaData(at: URL(string: "https://chat.example.com/generated/gone.png")!)
            XCTFail("404 는 실패여야 한다")
        } catch {
            XCTAssertEqual(MediaLoadFailure(error), .missing)
        }
    }

    func testDeliveryURLAsksTicketWithBearer() async throws {
        MockURLProtocol.script("/api/generated/vid-1.mp4/ticket", .init(status: 200, json:
            #"{"success":true,"data":{"url":"/generated/vid-1.mp4?t=123.abc","expiresInMs":600000},"meta":\#(Self.meta)}"#))

        let url = try await client.generatedDeliveryURL(for: URL(string: "https://chat.example.com/generated/vid-1.mp4")!)

        XCTAssertEqual(url.absoluteString, "https://chat.example.com/generated/vid-1.mp4?t=123.abc")
        let request = MockURLProtocol.requests(to: "/api/generated/vid-1.mp4/ticket").first
        XCTAssertEqual(request?.value(forHTTPHeaderField: "Authorization"), "Bearer at-1")
    }

    func testDeliveryURLRejectsTicketPointingElsewhere() async {
        MockURLProtocol.script("/api/generated/vid-1.mp4/ticket", .init(status: 200, json:
            #"{"success":true,"data":{"url":"https://evil.example/generated/vid-1.mp4?t=1","expiresInMs":1},"meta":\#(Self.meta)}"#))
        do {
            _ = try await client.generatedDeliveryURL(for: URL(string: "https://chat.example.com/generated/vid-1.mp4")!)
            XCTFail("다른 출처 티켓 주소는 쓰지 않는다")
        } catch {
            XCTAssertEqual(error as? OpenMakeAPIError, .invalidResponse)
        }
    }

    /// 재생기는 만료 시각으로 새 티켓이 필요한지 판단한다 — 서버가 준 수명을 그대로 쓴다
    func testDeliveryCarriesServerExpiry() async throws {
        MockURLProtocol.script("/api/generated/vid-1.mp4/ticket", .init(status: 200, json:
            #"{"success":true,"data":{"url":"/generated/vid-1.mp4?t=1.a","expiresInMs":600000},"meta":\#(Self.meta)}"#))
        let now = Date(timeIntervalSince1970: 1_000_000)

        let delivery = try await client.generatedDelivery(
            for: URL(string: "https://chat.example.com/generated/vid-1.mp4")!, now: now)

        XCTAssertEqual(delivery.expiresAt, now.addingTimeInterval(600))
        XCTAssertFalse(delivery.needsRefresh(now: now.addingTimeInterval(500)))
        XCTAssertTrue(delivery.needsRefresh(now: now.addingTimeInterval(571)), "만료 30초 전부터 새로 받는다")
        XCTAssertTrue(delivery.needsRefresh(now: now.addingTimeInterval(700)))
    }

    func testDeliveryWithoutExpiryIsTreatedAsExpired() async throws {
        MockURLProtocol.script("/api/generated/vid-1.mp4/ticket", .init(status: 200, json:
            #"{"success":true,"data":{"url":"/generated/vid-1.mp4?t=1.a"},"meta":\#(Self.meta)}"#))
        let delivery = try await client.generatedDelivery(for: URL(string: "https://chat.example.com/generated/vid-1.mp4")!)
        XCTAssertTrue(delivery.needsRefresh())
    }

    /// 재생 실패 → 티켓 다시 받기는 재생이 준비될 때마다 1회 — 새 티켓으로도 안 되면 멈춘다(끝없이 돌지 않는다)
    func testRecoveryBudgetAllowsOneRefreshPerReady() {
        var budget = PlaybackRecoveryBudget()
        XCTAssertTrue(budget.shouldRefreshAfterFailure(), "처음 실패(티켓 만료)는 다시 받는다")
        XCTAssertFalse(budget.shouldRefreshAfterFailure(), "새 티켓으로도 준비되지 못하면 더 받지 않는다")
        budget.markReady()
        XCTAssertTrue(budget.shouldRefreshAfterFailure(), "다시 재생된 뒤의 실패(또 만료)는 다시 받는다")
        budget = PlaybackRecoveryBudget()
        XCTAssertTrue(budget.shouldRefreshAfterFailure(), "사용자의 다시 시도는 한도를 처음으로 되돌린다")
    }

    func testFailureMessages() {
        XCTAssertEqual(MediaLoadFailure(OpenMakeAPIError.notAuthenticated), .signedOut)
        XCTAssertEqual(MediaLoadFailure(OpenMakeAPIError.server(status: 401, code: nil, message: nil)), .signedOut)
        XCTAssertEqual(MediaLoadFailure(OpenMakeAPIError.server(status: 403, code: "FORBIDDEN", message: nil)), .forbidden)
        XCTAssertEqual(MediaLoadFailure(URLError(.notConnectedToInternet)), .network)
        XCTAssertFalse(MediaLoadFailure.missing.isRetryable)
        XCTAssertTrue(MediaLoadFailure.network.isRetryable)
    }
}
