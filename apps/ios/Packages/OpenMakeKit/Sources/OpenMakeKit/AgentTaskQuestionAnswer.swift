import Foundation

/// 질문 카드가 답을 받는 방식 — 웹 `apps/web/components/approvals/task-approvals.tsx` 의 분기와 같은 판정이다.
/// 판정 규칙은 웹 `lib/hitl-question.ts` 의 `isApprovalQuestion`·`isBrowserHandoffQuestion` 과 같다(시험이 원본과 대조한다).
public enum AgentTaskQuestionAnswerKind: Sendable, Equatable {
    /// 정해진 선택지 버튼(역할 모델 전환 등) — 누르면 선택지 id 를 답으로 보낸다.
    case choices
    /// 브라우저 넘겨받기를 부탁한 질문(`ask_human` + `handoff:'browser'`). 넘겨받기 창은 웹에만 있어 앱은 안내와 거절만 보인다.
    /// 승인(`approve`)을 보내면 질문이 닫혀 웹의 '완료하고 돌려주기'가 만료로 끝나고, "했어요" 글 답을 보내면 하지 않은 일을
    /// 한 것으로 알고 에이전트가 진행한다.
    case browserHandoff
    /// 글이 아니라 승인·거절로 답하는 질문(`ask_human` + `answerMode:'approval'`). 글 답은 서버가 거절로 읽는다
    /// (`services/task-sandbox/browser-unresolved-gate.ts` — 글 없는 승인만 승인).
    case approval
    /// 글로 답하는 질문 — 답변 입력란.
    case text
}

/// 질문 카드의 답 방식별 글자·값.
public enum AgentTaskQuestionText {
    /// 승인·거절 질문의 표지 값 — 서버 `APPROVAL_ANSWER_MODE`(browser-unresolved-gate.ts)·웹 `isApprovalQuestion`.
    public static let approvalAnswerMode = "approval"
    /// 넘겨받기 질문의 표지 값 — 서버 `isBrowserHandoffQuestion`(agent-task-approval-repository.ts)·웹 `isBrowserHandoffQuestion`.
    public static let browserHandoff = "browser"

    /// 승인·거절 질문의 두 버튼 — 웹 `approvals.approve`·`approvals.tasks.reject`. 버튼은 답 글을 보내지 않고 승인·거절로 결정한다.
    public static let approveChoice = AgentTaskAnswerChoice(id: "approve", label: "승인")
    public static let rejectChoice = AgentTaskAnswerChoice(id: "reject", label: "거절")
    public static let approvalChoices = [approveChoice, rejectChoice]

    /// 웹 넘겨받기 버튼 이름 — `agentTasks.takeover.openBrowser`·`agentTasks.takeover.complete`.
    public static let openBrowserLabel = "브라우저 열기"
    public static let completeLabel = "완료하고 돌려주기"

    /// 넘겨받기 질문 안내 — 웹 버튼 이름을 그대로 써서 웹에서 무엇을 누를지 알려 준다.
    public static let browserHandoffNotice =
        "이 질문은 웹에서 이어 주세요. 웹 작업 화면의 ‘\(openBrowserLabel)’로 에이전트가 쓰던 브라우저를 넘겨받아 마친 뒤 ‘\(completeLabel)’로 답해요. 앱에서는 거절만 할 수 있어요."
}

public extension AgentTaskApproval {
    /// 질문 카드가 답을 받는 방식 — 질문이 아니면 nil(도구 실행 승인 버튼).
    /// 순서: 정해진 선택지 → 넘겨받기 → 승인·거절 → 글. 넘겨받기를 승인·거절보다 앞에 둔다 — 넘겨받기 질문을 승인하면 질문이 닫혀
    /// 웹에서 마친 일을 돌려줄 수 없게 된다.
    var answerKind: AgentTaskQuestionAnswerKind? {
        guard isQuestion else { return nil }
        if !answerChoices.isEmpty { return .choices }
        guard toolName == Self.askHumanToolName else { return .text }
        if args["handoff"] == AgentTaskQuestionText.browserHandoff { return .browserHandoff }
        if args["answerMode"] == AgentTaskQuestionText.approvalAnswerMode { return .approval }
        return .text
    }

    /// 답 방식 표지를 싣는 질문 도구 — 웹 판정도 `ask_human` 만 본다(외부 MCP 입력 요청 인자에 같은 이름이 있어도 글 답).
    static let askHumanToolName = "ask_human"
}
