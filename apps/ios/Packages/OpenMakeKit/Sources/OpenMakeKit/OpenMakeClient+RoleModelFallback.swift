// OpenMakeKit — 역할 모델 전환 방식(배정한 모델을 쓸 수 없을 때). 웹 settings/role-model-fallback-row.tsx 대응.
// 계약: apps/api/src/controllers/user-preferences.controller.ts · 규칙 apps/api/src/config/role-model-fallback.ts
// OpenAPI(packages/api-contracts)에 이 경로가 없어 손으로 쓴 디코더를 쓴다(모델 배정과 같은 방식).
//   GET /api/users/me/preferences → { preferences: { roleModelFallback?, … }, roleModelFallback: { default, orgMin|null } }
//   PUT /api/users/me/preferences  body { roleModelFallback: 'ask'|'auto'|'never' } — 부분 갱신(다른 설정은 그대로)
import Foundation

/// 배정한 역할 모델을 쓸 수 없을 때 할 일 — 서버 `ROLE_MODEL_FALLBACK_MODES` 와 같은 값·같은 순서(시험이 고정한다).
public enum RoleModelFallbackMode: String, Codable, Sendable, CaseIterable, Equatable {
    case ask
    case auto
    case never

    /// 엄격한 순서 auto < ask < never — 서버 `ROLE_MODEL_FALLBACK_STRICTNESS` 와 같다.
    public var strictness: Int {
        switch self {
        case .auto: 0
        case .ask: 1
        case .never: 2
        }
    }

    /// 고를 수 있는 값인가 — 조직 하한이 있으면 그보다 엄격하거나 같아야 한다(웹 `isModeAllowed`).
    public func isAllowed(orgMin: RoleModelFallbackMode?) -> Bool {
        guard let orgMin else { return true }
        return strictness >= orgMin.strictness
    }
}

/// 설정 화면이 그릴 값 — 내가 고른 값, 고르지 않았을 때 쓰일 값, 조직 하한.
public struct RoleModelFallbackSettings: Sendable, Equatable {
    /// 내가 저장한 값 — 고른 적이 없으면 nil.
    public let own: RoleModelFallbackMode?
    /// 고르지 않았을 때 쓰이는 값 — 관리자 기본값과 조직 하한 중 엄격한 쪽(서버가 계산해 준다). 모르는 값이면 ask.
    public let defaultMode: RoleModelFallbackMode
    /// 조직 하한 — 없으면 nil.
    public let orgMin: RoleModelFallbackMode?

    public init(own: RoleModelFallbackMode?, defaultMode: RoleModelFallbackMode, orgMin: RoleModelFallbackMode?) {
        self.own = own
        self.defaultMode = defaultMode
        self.orgMin = orgMin
    }

    /// 선택 칸에 보일 값 — 웹 `shown = picked ?? ownMode ?? defaultMode` 에서 고르는 중(picked)을 뺀 것.
    public var shown: RoleModelFallbackMode { own ?? defaultMode }
}

/// 설정 줄 글자 — 웹 `apps/web/messages/ko.json` 의 `modelSwitch.setting.*`·`settings.saving`·`settings.savedAt` 과 같은 말.
public enum RoleModelFallbackText {
    public static let label = "배정한 모델을 쓸 수 없을 때"
    public static let hint = "크레딧·한도·키 문제나 응답이 없을 때 로컬 모델로 바꿀지 정해요. 예약·트리거 작업은 답할 사람이 없어 항상 로컬로 바꿔요."
    public static let saveFailed = "전환 방식을 저장하지 못했어요"
    public static let saving = "저장하는 중…"

    public static func title(_ mode: RoleModelFallbackMode) -> String {
        switch mode {
        case .ask: "매번 묻기"
        case .auto: "항상 로컬로 전환"
        case .never: "전환하지 않고 멈춤"
        }
    }

    /// 고른 적이 없을 때 — 지금 쓰이는 값.
    public static func defaultLine(_ mode: RoleModelFallbackMode) -> String {
        "기본값 — \(title(mode))"
    }

    /// 조직 하한이 있을 때.
    public static func orgMinLine(_ mode: RoleModelFallbackMode) -> String {
        "조직 정책으로 “\(title(mode))” 보다 느슨하게 고를 수 없어요"
    }

    public static func savedAt(_ time: String) -> String {
        "\(time) 저장됨"
    }
}

public extension OpenMakeClient {
    /// 역할 모델 전환 방식 — 내가 고른 값·기본값·조직 하한.
    func roleModelFallbackSettings() async throws -> RoleModelFallbackSettings {
        struct Info: Decodable {
            let `default`: String?
            let orgMin: String?
        }
        struct Payload: Decodable {
            let preferences: ScalarDictionary?
            let roleModelFallback: Info?
        }
        struct Envelope: Decodable { let data: Payload }
        let (data, _) = try await authorizedSend(method: "GET", path: "/api/users/me/preferences")
        let payload = try decodeContract(Envelope.self, from: data).data
        return RoleModelFallbackSettings(
            own: payload.preferences?.values["roleModelFallback"].flatMap(RoleModelFallbackMode.init(rawValue:)),
            defaultMode: payload.roleModelFallback?.default.flatMap(RoleModelFallbackMode.init(rawValue:)) ?? .ask,
            orgMin: payload.roleModelFallback?.orgMin.flatMap(RoleModelFallbackMode.init(rawValue:)))
    }

    /// 역할 모델 전환 방식 저장 — 다른 앱 설정은 그대로 둔다(서버가 부분 갱신).
    func setRoleModelFallback(_ mode: RoleModelFallbackMode) async throws {
        struct Request: Encodable { let roleModelFallback: RoleModelFallbackMode }
        _ = try await authorizedSend(method: "PUT", path: "/api/users/me/preferences", body: Request(roleModelFallback: mode))
    }
}
