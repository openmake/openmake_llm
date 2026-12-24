// OpenMakeKit — 주인이 아직 확인하지 않은 보안 알림. 웹 lib/account-protection-notice.ts · components/account-protection-notice.tsx 대응.
// 서버가 남이 먼저 만든 계정의 자격증명·실행 통로를 닫고 적어 둔 것이다(apps/api/src/data/account-protection-notice.ts).
// OpenAPI(packages/api-contracts)에 이 경로가 없어 손으로 쓴 디코더를 쓴다(역할 모델 전환 방식과 같은 방식).
//   GET    /api/users/me/preferences → { preferences: { accountProtectionNotice?: { at, revokedApiKeys, closed, review }, … } }
//   DELETE /api/users/me/account-protection-notice — 확인한 알림 치우기(없어도 성공)
import Foundation

public struct AccountProtectionNotice: Decodable, Sendable, Equatable {
    /// 마지막으로 닫은 시각(ISO)
    public let at: String
    public let revokedApiKeys: Int
    /// 닫은 것의 종류별 수
    public let closed: [String: Int]
    /// 주인이 살펴볼 것의 종류별 수 — 있다/없다로 오는 것(맞춤 지침)은 1/0
    public let review: [String: Int]

    public init(at: String, revokedApiKeys: Int, closed: [String: Int], review: [String: Int]) {
        self.at = at
        self.revokedApiKeys = revokedApiKeys
        self.closed = closed
        self.review = review
    }

    private enum CodingKeys: String, CodingKey { case at, revokedApiKeys, closed, review }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        func counts(_ key: CodingKeys) throws -> [String: Int] {
            try container.decode(ScalarDictionary.self, forKey: key).values.compactMapValues { $0 == "true" ? 1 : Int($0) }
        }
        at = try container.decode(String.self, forKey: .at)
        revokedApiKeys = (try? container.decode(Int.self, forKey: .revokedApiKeys)) ?? 0
        closed = try counts(.closed)
        review = try counts(.review)
    }
}

/// 알림 글자 — 웹 `apps/web/messages/ko.json` 의 `auth.accountProtection.*` 와 같은 말, 싣는 항목·순서는 웹 `accountProtectionDetail` 과 같다.
public enum AccountProtectionText {
    public static let title = "이 이메일로 먼저 만들어진 계정이라 보안 조치를 했어요"

    enum Item: String, CaseIterable {
        case schedules, triggers, tasks, toolServers, externalKeys, shares, pushDevices
        case assignedSkills, customInstructions, memories
        case skills, extensions, agents, taskTemplates

        func text(_ count: Int) -> String {
            switch self {
            case .schedules: "예약 \(count)개"
            case .triggers: "트리거 \(count)개"
            case .tasks: "진행 중이던 작업 \(count)개"
            case .toolServers: "도구 서버 \(count)개"
            case .externalKeys: "외부 모델 키 \(count)개"
            case .shares: "공유 링크 \(count)개"
            case .pushDevices: "알림 받는 기기 \(count)대"
            case .memories: "메모리 \(count)개"
            case .customInstructions: "맞춤 지침"
            case .agents: "에이전트 \(count)개"
            case .assignedSkills: "개인 스킬 \(count)개"
            case .skills: "배정하지 않은 스킬 \(count)개"
            case .extensions: "확장 \(count)개"
            case .taskTemplates: "작업 템플릿 \(count)개"
            }
        }
    }

    /// 닫은 것 → 합칠 서버 키. 주인이 다시 켤 일이 없는 것(작업 승인·대화별 허용 등)은 싣지 않는다.
    static let closedItems: [(item: Item, keys: [String])] = [
        (.schedules, ["schedules"]),
        (.triggers, ["triggers"]),
        (.tasks, ["tasks"]),
        (.toolServers, ["toolServers"]),
        (.externalKeys, ["externalKeys"]),
        (.shares, ["conversationShares", "taskShares", "artifactPublications"]),
        (.pushDevices, ["webPushSubscriptions", "mobilePushTokens"]),
    ]
    /// 대화를 시작하면 저절로 쓰이는 것 — 모르는 내용이 있으면 답에 바로 영향을 준다.
    static let appliedItems: [Item] = [.assignedSkills, .customInstructions, .memories]
    /// 주인이나 모델이 골라야 쓰이는 것.
    static let optionalItems: [Item] = [.skills, .extensions, .agents, .taskTemplates]

    /// 없앤 것, 끈 것, 살펴볼 것을 수와 함께(0 인 것은 싣지 않는다).
    public static func detail(_ notice: AccountProtectionNotice) -> String {
        func list(_ counts: [(Item, Int)]) -> String? {
            let shown = counts.filter { $0.1 > 0 }.map { $0.0.text($0.1) }
            return shown.isEmpty ? nil : shown.joined(separator: ", ")
        }
        func review(_ items: [Item]) -> String? { list(items.map { ($0, notice.review[$0.rawValue] ?? 0) }) }

        let closed = list(closedItems.map { entry in (entry.item, entry.keys.reduce(0) { $0 + (notice.closed[$1] ?? 0) }) })
        return [
            notice.revokedApiKeys == 0 ? "이전 비밀번호를 없앴어요." : "이전 비밀번호와 API 키 \(notice.revokedApiKeys)개를 없앴어요.",
            closed.map { "끄거나 지운 것: \($0)." },
            review(appliedItems).map { "대화에 자동으로 들어가니 모르는 내용이 없는지 먼저 확인하세요: \($0)." },
            review(optionalItems).map { "골라 쓰는 것도 확인하세요: \($0)." },
        ].compactMap { $0 }.joined(separator: " ")
    }
}

/// 화면이 들고 있는 알림. 닫거나 로그아웃한 뒤에 늦게 도착한 조회 결과가 알림을 되살리거나 다른 계정에 보이지 않게 한다.
public struct AccountProtectionInbox: Sendable {
    public private(set) var notice: AccountProtectionNotice?
    /// 조회를 시작할 때 받아 두고 결과와 함께 돌려준다.
    public private(set) var ticket = 0

    public init() {}

    public mutating func receive(_ notice: AccountProtectionNotice?, ticket: Int) {
        guard ticket == self.ticket else { return }
        self.notice = notice
    }

    public mutating func clear() {
        notice = nil
        ticket += 1
    }
}

public extension OpenMakeClient {
    /// 확인하지 않은 보안 알림 — 없거나 모양이 다르면(옛 서버·손상) nil.
    func accountProtectionNotice() async throws -> AccountProtectionNotice? {
        struct Preferences: Decodable {
            let notice: AccountProtectionNotice?
            private enum CodingKeys: String, CodingKey { case accountProtectionNotice }
            init(from decoder: Decoder) throws {
                notice = try? decoder.container(keyedBy: CodingKeys.self).decode(AccountProtectionNotice.self, forKey: .accountProtectionNotice)
            }
        }
        struct Payload: Decodable { let preferences: Preferences }
        struct Envelope: Decodable { let data: Payload }
        let (data, _) = try await authorizedSend(method: "GET", path: "/api/users/me/preferences")
        return try decodeContract(Envelope.self, from: data).data.preferences.notice
    }

    func dismissAccountProtectionNotice() async throws {
        _ = try await authorizedSend(method: "DELETE", path: "/api/users/me/account-protection-notice")
    }
}
