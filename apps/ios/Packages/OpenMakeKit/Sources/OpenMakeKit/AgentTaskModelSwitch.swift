import Foundation

/// 선택지가 정해진 질문의 선택지 하나 — 서버가 질문 인자에 실은 `answerChoices`(id 목록)와 `answerChoiceLabels`(id → 라벨).
///
/// 답은 id 를 답변 글로 보낸다(`POST /api/agent-tasks/approvals/:id/answer {text: id}`). 서버
/// `services/task-sandbox/fixed-choice-answer.ts` 가 id·번호·라벨을 id 로 알아보고, 알아보지 못한 답은 400 으로 받지 않는다
/// (질문은 그대로 남는다).
public struct AgentTaskAnswerChoice: Sendable, Equatable, Identifiable {
    public let id: String
    public let label: String

    public init(id: String, label: String) {
        self.id = id
        self.label = label
    }
}

/// 승인 인자(`args`)에서 정해진 선택지만 읽는 디코더 — 서버 `fixedAnswerChoices` 와 같은 규칙: 빈 글·글 아닌 항목은 버리고,
/// 남는 것이 없으면 선택지 없는 질문이다. 라벨이 없거나 글이 아니면 id 를 그대로 보인다.
struct FixedChoiceArgs: Decodable {
    let choices: [AgentTaskAnswerChoice]

    private enum Keys: String, CodingKey { case answerChoices, answerChoiceLabels }

    /// 글이 아닌 항목은 건너뛰는 원소.
    private struct LossyString: Decodable {
        let value: String?
        init(from decoder: Decoder) throws {
            value = try? decoder.singleValueContainer().decode(String.self)
        }
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: Keys.self)
        let ids = ((try? container.decode([LossyString].self, forKey: .answerChoices)) ?? [])
            .compactMap(\.value).filter { !$0.isEmpty }
        let labels = ((try? container.decode([String: LossyString].self, forKey: .answerChoiceLabels)) ?? [:])
            .compactMapValues(\.value)
        choices = ids.map { id in
            let label = labels[id].flatMap { $0.isEmpty ? nil : $0 } ?? id
            return AgentTaskAnswerChoice(id: id, label: label)
        }
    }
}

/// 역할 모델 전환 질문(`model_switch`, 2026-12-18) — 배정한 외부 역할 모델을 못 쓰게 됐을 때(크레딧·한도·키 문제, 무응답)
/// 로컬 모델로 바꿀지 묻는다. 서버 `services/agent-task/model-switch.ts` 의 buildModelSwitchArgs 가 인자를 싣고,
/// 웹 `lib/hitl-question.ts` 의 modelSwitchQuestion 이 같은 규칙으로 읽는다.
public struct AgentTaskModelSwitchQuestion: Sendable, Equatable {
    /// 질문형 승인의 도구 이름 — 서버 `MODEL_SWITCH_QUESTION_TOOL`. 모델에게 주는 도구가 아니다.
    public static let toolName = "model_switch"

    /// 전환할 역할 — 지금은 agent(작업의 주 모델)만 온다.
    public let role: String
    public let fromModel: String
    public let toModel: String
    /// provider 오류 코드 또는 NO_RESPONSE.
    public let reason: String

    public init(role: String, fromModel: String, toModel: String, reason: String) {
        self.role = role
        self.fromModel = fromModel
        self.toModel = toModel
        self.reason = reason
    }
}

/// 역할 모델 전환 질문의 선택지 — 서버 `MODEL_SWITCH_CHOICES` 와 같은 id·순서. 묻는 횟수가 상한에 닿으면 서버가 retry 를 뺀다.
/// - local_once: 이 작업만 로컬로 바꿔 계속
/// - local_always: 바꿔 계속하고, 사용자의 agent 역할 배정을 로컬 모델로 저장한다(설정의 모델 배정과 같은 저장 — 다음 작업부터
///   외부 모델을 쓰지 않으므로 다시 묻지 않는다). 전환 방식 설정(매번 묻기)은 바꾸지 않는다.
/// - retry: 같은 외부 모델로 한 번 더
/// - abort: 작업 중단(거절과 같은 결과)
public enum AgentTaskModelSwitchChoice: String, CaseIterable, Sendable {
    case localOnce = "local_once"
    case localAlways = "local_always"
    case retry
    case abort
}

/// 역할 모델 전환 질문 카드의 글자 — 웹 `apps/web/messages/ko.json` 의 `modelSwitch.*` 와 같은 말이다(시험이 고정한다).
/// 웹 문구를 바꾸면 여기와 `AgentTaskModelSwitchTests` 도 함께 고친다.
public enum AgentTaskModelSwitchText {
    public static let title = "배정한 모델을 지금 쓸 수 없어요"
    public static let roleLabel = "역할"
    public static let currentModelLabel = "지금 모델"
    public static let reasonLabel = "사유"
    public static let targetModelLabel = "바꿀 모델"

    /// 역할 이름 — 모르는 역할은 id 그대로(웹과 같다).
    public static func roleName(_ role: String) -> String {
        switch role {
        case "agent": "에이전트"
        case "spawn": "서브에이전트"
        default: role
        }
    }

    /// 키·구독·모델 접근 문제로 묶는 사유 — 사용자가 할 일이 같다(설정 확인). 웹 `MODEL_SWITCH_ACCESS_REASONS`.
    static let accessReasons: Set<String> = [
        "INVALID_API_KEY", "API_KEY_DISABLED", "MISSING_API_KEY", "SUBSCRIPTION_REQUIRED", "MODEL_ACCESS_RESTRICTED", "MODEL_NOT_FOUND",
    ]

    /// 사유 글 — 웹 `modelSwitchReasonKey` + `modelSwitch.reasons.*`. 모르는 코드는 코드를 함께 보인다.
    public static func reasonText(_ reason: String) -> String {
        switch reason {
        case "INSUFFICIENT_CREDIT": return "크레딧이 떨어졌어요"
        case "QUOTA_EXCEEDED": return "사용 한도를 다 썼어요"
        case "NO_RESPONSE": return "응답이 오지 않아요(원인은 알 수 없어요)"
        default:
            return accessReasons.contains(reason) ? "키·구독·모델 접근 문제예요" : "모델이 요청을 처리하지 못했어요(\(reason))"
        }
    }

    /// 선택지 버튼 이름 — 웹 `modelSwitch.choices.*`(서버 `MODEL_SWITCH_CHOICE_LABELS` 와도 같다).
    public static func choiceTitle(_ choice: AgentTaskModelSwitchChoice) -> String {
        switch choice {
        case .localOnce: "로컬 모델로 계속"
        case .localAlways: "이 역할은 앞으로도 로컬로"
        case .retry: "다시 시도"
        case .abort: "작업 중단"
        }
    }
}
