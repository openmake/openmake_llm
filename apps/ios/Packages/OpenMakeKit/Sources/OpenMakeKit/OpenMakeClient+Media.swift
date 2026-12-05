// 서버가 소유자 인증으로 내려주는 미디어 받기 — 생성 산출물(`/generated/<name>`, 2026-09-23 P04 부터 소유자만)과
// 사용자 메시지 첨부 이미지(`/api/chat/sessions/{sid}/messages/{mid}/images/{idx}`, 225).
//
// 서버는 둘 다 쿠키 또는 Bearer 를 요구한다(인증 없이 받으면 401·403). 앱은 쿠키가 없고 Bearer 만 있으므로
// `AsyncImage`·`AVPlayer(url:)`·`URLSession.shared` 로 받으면 실패한다 — 이미지는 `mediaData(at:)`(Bearer),
// 헤더를 실을 수 없는 재생기·Safari·파일 저장은 `generatedDeliveryURL(for:)`(서버가 주는 짧은 수명 전달 티켓 주소)로 받는다.
import Foundation

public extension OpenMakeClient {
    /// 같은 출처 미디어의 바이트 — Bearer 로 받고, 401 이면 refresh 1회 뒤 다시 받는다.
    /// 서버와 출처가 다른 주소에는 토큰을 싣지 않는다(요청하지 않고 `invalidResponse`).
    func mediaData(at url: URL) async throws -> Data {
        guard SameOriginURL.isSameOrigin(url, serverURL) else { throw OpenMakeAPIError.invalidResponse }
        let (data, _) = try await authorizedSend(
            method: "GET", path: Self.requestPath(of: url), extraHeaders: ["Accept": "*/*"])
        return data
    }

    /// `/generated/<name>` → 서버 전달 티켓(`?t=`, 서버 기본 10분)이 붙은 절대 주소.
    /// 서버가 소유자를 확인한 뒤에만 준다(`GET /api/generated/{name}/ticket`, routes/generated-artifacts).
    func generatedDeliveryURL(for url: URL) async throws -> URL {
        try await generatedDelivery(for: url).url
    }

    /// 전달 티켓 주소와 만료 시각 — 재생기가 만료 전에 새로 받거나, 재생이 실패하면 다시 받는 데 쓴다.
    func generatedDelivery(for url: URL, now: Date = Date()) async throws -> GeneratedDelivery {
        guard let name = GeneratedMediaURLResolver.fileName(of: url, serverURL: serverURL) else {
            throw OpenMakeAPIError.invalidResponse
        }
        struct Ticket: Decodable { let url: String; let expiresInMs: Double? }
        struct Envelope: Decodable { let data: Ticket }
        let (data, _) = try await authorizedSend(method: "GET", path: "/api/generated/\(name)/ticket")
        let ticket = try decodeContract(Envelope.self, from: data).data
        // 티켓 주소도 같은 출처 `/generated/<name>` 이어야 한다 — 다른 곳을 가리키면 쓰지 않는다
        guard let resolved = GeneratedMediaURLResolver.resolve(source: ticket.url, serverURL: serverURL),
              GeneratedMediaURLResolver.fileName(of: resolved, serverURL: serverURL) == name else {
            throw OpenMakeAPIError.invalidResponse
        }
        // 만료를 알 수 없으면 이미 만료된 것으로 둔다 — 다음 재생 때 새로 받는다
        let lifetime = max(0, (ticket.expiresInMs ?? 0) / 1000)
        return GeneratedDelivery(url: resolved, expiresAt: now.addingTimeInterval(lifetime))
    }

    /// 절대 URL → 서버 기준 경로(+쿼리). `perform` 이 서버 주소에 붙여 보낸다.
    internal static func requestPath(of url: URL) -> String {
        let path = url.path.isEmpty ? "/" : url.path
        guard let query = url.query, !query.isEmpty else { return path }
        return "\(path)?\(query)"
    }
}

/// 전달 티켓 주소 — 서버가 정한 수명(`expiresInMs`, 기본 10분)이 지나면 그 주소는 401 이다.
public struct GeneratedDelivery: Equatable, Sendable {
    public let url: URL
    public let expiresAt: Date

    public init(url: URL, expiresAt: Date) {
        self.url = url
        self.expiresAt = expiresAt
    }

    /// 곧 끝나는가 — 재생을 시작하기 전에 새로 받을지(남은 시간이 margin 이하)
    public func needsRefresh(now: Date = Date(), margin: TimeInterval = 30) -> Bool {
        expiresAt.timeIntervalSince(now) <= margin
    }
}

/// 재생 실패 때 티켓을 자동으로 다시 받는 한도 — 재생이 한 번 준비될(readyToPlay) 때마다 1회.
/// 새 티켓으로도 준비되지 못하면(파일이 지워짐·권한 없음·네트워크) 더 돌지 않고 실패 칸으로 넘긴다.
public struct PlaybackRecoveryBudget: Equatable, Sendable {
    private var refreshedSinceReady = false

    public init() {}

    /// 재생 실패를 받았다 — 티켓을 다시 받아 이어 볼지
    public mutating func shouldRefreshAfterFailure() -> Bool {
        guard !refreshedSinceReady else { return false }
        refreshedSinceReady = true
        return true
    }

    /// 재생 항목이 준비됐다 — 다음 실패에 다시 자동 재시도할 수 있다
    public mutating func markReady() {
        refreshedSinceReady = false
    }
}

/// 미디어를 받지 못한 까닭 — 화면에 보일 안내. 서버 상태 코드·Kit 오류를 사용자가 할 수 있는 일로 묶는다.
public enum MediaLoadFailure: Equatable, Sendable {
    /// 로그인이 끝났거나 토큰을 갱신하지 못했다
    case signedOut
    /// 다른 계정의 파일이거나 소유를 확인할 수 없다(403)
    case forbidden
    /// 파일이 없다(404) — 생성 산출물은 30일 뒤 지워진다
    case missing
    /// 받았지만 이미지로 읽지 못했다
    case undecodable
    /// 그 밖(네트워크·서버 오류) — 다시 시도할 만하다
    case network

    public init(_ error: Error) {
        switch error {
        case OpenMakeAPIError.notAuthenticated:
            self = .signedOut
        case OpenMakeAPIError.server(let status, _, _):
            switch status {
            case 401: self = .signedOut
            case 403: self = .forbidden
            case 404, 410: self = .missing
            default: self = .network
            }
        default:
            self = .network
        }
    }

    public var message: String {
        switch self {
        case .signedOut: "로그인이 만료됐습니다. 다시 로그인해 주세요."
        case .forbidden: "이 계정으로는 볼 수 없는 파일입니다."
        case .missing: "파일이 없습니다. 보관 기간(30일)이 지났거나 삭제됐을 수 있어요."
        case .undecodable: "이미지 형식을 읽지 못했습니다."
        case .network: "네트워크 상태를 확인하고 다시 시도해 주세요."
        }
    }

    /// 다시 시도해서 나아질 수 있는가 — 없는 파일·권한 없음은 다시 받아도 같다
    public var isRetryable: Bool {
        switch self {
        case .network, .undecodable, .signedOut: true
        case .forbidden, .missing: false
        }
    }
}
