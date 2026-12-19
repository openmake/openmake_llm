import Foundation

/// 승인 정책·작업 자동 승인을 설명하는 화면 글자.
///
/// iOS 에는 웹의 말풍선(`title`)이 없어 이 글자를 각주·보조 줄로 화면에 그린다. 그래서 실제 판정과 다르면 바로 틀린 안내가 된다.
/// 기준(서버, 2026-12-20):
/// - 정책별 승인 대상 — `apps/api/src/config/tool-policy.ts` `policyRequiresApproval`: high-risk 는 exec(셸·파이썬·스킬 실행)·
///   network(브라우저)·destructive(삭제) 등급 + 외부 MCP 서버 도구(`isThirdPartyTool`) + 자격증명 파일 쓰기를 묻고,
///   all 은 제어 등급(계획·종료·질문·위임)을 뺀 전부를 묻는다. 지시 파일 쓰기는 `services/task-sandbox/approval-gate.ts`
///   `requiresApproval` 이 바닥(`approval-floor.ts`)으로 high-risk 에서 승인으로 올린다.
/// - 정책 none — `approval-floor.ts` `DENIED_UNDER_NONE`: 외부 MCP 도구·자격증명·지시 파일 쓰기는 묻지 않고 거절하고,
///   `services/agent-task/tool-assembly.ts` 가 그 도구를 모델 목록에서도 뺀다. 그래서 "모든 도구를 실행"이 아니다.
/// - 작업 자동 승인 — `ApprovalRegistry.autoApproves`: 질문(`HITL_ALWAYS_WAIT_TOOLS`)과 바닥 호출(`approvalFloorReason` —
///   자격증명·지시 파일 쓰기·외부 MCP 도구·메모리 저장·허용 목록 밖 사이트 쓰기·PC 파일 업로드)은 켜도 계속 묻는다.
/// 낱말은 웹 `apps/web/messages/ko.json` 의 `composer.approvalMode.*Hint`·`agentTasks.autoApproveHint` 와 같은 말이다.
/// 웹 문구는 `apps/api/src/__tests__/web/approval-mode-hints.test.ts` 가 판정과 대조한다 — 판정이 바뀌어 그 시험을 고치면
/// 여기와 `AgentTaskApprovalTextTests` 도 함께 고친다.
public enum AgentTaskApprovalText {
    /// 기본 정책 — 웹 작성창(`apps/web/lib/store.ts` `agentApprovalMode` 기본 "all")과 같다(사용자 결정 2026-12-20, 이전 high-risk).
    /// 새 작업 화면·채팅 "에이전트 작업" 모드 모두 이 값에서 시작하고, 고른 값은 저장하지 않는다(웹도 새로 고치면 "all").
    public static let defaultPolicy: AgentTaskApprovalPolicy = .all

    /// 정책 선택 순서 — 기본값(all)을 맨 앞에, 그다음 묻는 것이 적은 순.
    public static let policyOrder: [AgentTaskApprovalPolicy] = [.all, .highRisk, .none]

    /// 정책 고르기의 제목 — 새 작업 화면의 구역 머리말·채팅 "에이전트 작업" 모드의 하위 메뉴.
    public static let policyHeader = "도구 승인"

    /// 정책 선택지 이름. 값(`rawValue`)과의 짝은 시험이 고정한다.
    /// none 은 "자동"이라는 낱말을 쓰지 않는다 — 웹 "자동"은 high-risk 라서, 같은 낱말이 다른 정책을 가리키게 된다(사용자 결정 2026-12-20).
    public static func title(_ policy: AgentTaskApprovalPolicy) -> String {
        switch policy {
        case .highRisk: "고위험만 확인"
        case .all: "항상 확인"
        case .none: "승인 없이 실행"
        }
    }

    /// 고른 정책의 설명 — 새 작업 화면의 정책 각주.
    public static func summary(_ policy: AgentTaskApprovalPolicy) -> String {
        switch policy {
        case .highRisk:
            "고위험 도구만 실행 전에 승인을 받아요 — 셸/파이썬/브라우저/삭제, 외부 MCP 도구, 자격증명·지시 파일 쓰기. 승인은 에이전트 작업 화면에서 할 수 있어요."
        case .all:
            "모든 도구 호출을 실행 전에 승인받아요 (계획·종료 같은 제어 도구 제외). 승인은 에이전트 작업 화면에서 할 수 있어요."
        case .none:
            "묻지 않고 도구를 바로 실행해요. 외부 MCP 도구, 자격증명·지시 파일 쓰기는 차단돼요."
        }
    }

    /// 승인 카드의 작업 자동 승인 버튼.
    public static let autoApproveButton = "이후 자동 승인"

    /// 작업 자동 승인 버튼 아래 보조 줄 — 켜도 계속 묻는 것.
    public static let autoApproveSummary =
        "‘이후 자동 승인’은 이 작업의 이후 도구 실행을 승인 없이 진행해요. 질문, 자격증명·지시 파일 쓰기, 외부 MCP 도구, 메모리 저장, 허용 목록 밖 사이트로 보내기·PC 파일 올리기는 계속 물어요."
}
