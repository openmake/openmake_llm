import XCTest
@testable import OpenMakeKit

/// 질문 카드의 답 방식(`AgentTaskApproval.answerKind`)이 웹 카드와 같은 판정인지 고정한다.
///
/// 표지 값·판정 규칙·버튼 글자는 모노레포 원본(웹 `lib/hitl-question.ts`·`messages/ko.json`, 서버
/// `services/task-sandbox/browser-unresolved-gate.ts`·`data/repositories/agent-task-approval-repository.ts`)을 읽어 비교한다.
/// 원본을 못 찾으면 건너뛰지 않고 실패한다(`AgentTaskModelSwitchTests` 와 같은 방식).
final class AgentTaskQuestionAnswerTests: XCTestCase {
    private func approval(_ toolName: String, args: String) throws -> AgentTaskApproval {
        let json = #"{"approvalId":"a1","taskId":"t1","toolName":"\#(toolName)","riskClass":"control","args":\#(args)}"#
        return try JSONDecoder().decode(AgentTaskApproval.self, from: Data(json.utf8))
    }

    // MARK: - 판정

    func testApprovalModeQuestionAnswersWithApproveAndReject() throws {
        // 서버 browser-unresolved-gate 가 싣는 모양 — 글 답은 거절로 읽히므로 입력란이 아니라 승인·거절 버튼이어야 한다
        let a = try approval("ask_human", args: #"{"question":"확인하지 못한 입력 2곳에 그대로 쓸까요?","answerMode":"approval"}"#)
        XCTAssertEqual(a.answerKind, .approval)
        XCTAssertTrue(a.isQuestion)
        XCTAssertFalse(a.offersAutoApprove, "질문은 작업 자동 승인으로 풀리지 않는다")
        XCTAssertEqual(AgentTaskQuestionText.approvalChoices.map(\.id), ["approve", "reject"])
    }

    func testBrowserHandoffQuestionCannotBeAnsweredInApp() throws {
        let a = try approval("ask_human", args: #"{"question":"로그인 화면이에요. 직접 로그인해 주세요.\n(웹 작업 화면에서 \"브라우저 열기\"로 …)","handoff":"browser"}"#)
        XCTAssertEqual(a.answerKind, .browserHandoff)
        // 승인·거절 표지가 함께 있어도 넘겨받기 — 승인하면 질문이 닫혀 웹에서 돌려줄 수 없다
        let both = try approval("ask_human", args: #"{"question":"q","handoff":"browser","answerMode":"approval"}"#)
        XCTAssertEqual(both.answerKind, .browserHandoff)
        // 구조화 질문이어도 넘겨받기(입력란이 없으니 선택지 버튼도 그리지 않는다 — 카드는 서버 줄글을 보인다)
        let structured = try approval("ask_human", args: #"{"question":"1) 어느 계정? (A / B)","questions":[{"question":"어느 계정?","options":["A","B"]}],"handoff":"browser"}"#)
        XCTAssertFalse(structured.questions.isEmpty)
        XCTAssertEqual(structured.answerKind, .browserHandoff)
    }

    func testOtherQuestionsKeepTheirAnswerWay() throws {
        XCTAssertEqual(try approval("ask_human", args: #"{"question":"어느 쪽?"}"#).answerKind, .text)
        XCTAssertEqual(try approval("ask_human", args: #"{"question":"q","answerMode":"text","handoff":"none"}"#).answerKind, .text)
        // 웹 판정은 ask_human 만 본다 — 외부 MCP 입력 요청 인자에 같은 이름이 있어도 글 답
        XCTAssertEqual(try approval("mcp_elicit", args: #"{"server":"s","question":"q","answerMode":"approval","handoff":"browser"}"#).answerKind, .text)
        XCTAssertEqual(try approval("model_switch", args: #"{"question":"q","answerChoices":["local_once","abort"]}"#).answerKind, .choices)
        // 도구 실행 승인은 질문 카드가 아니다
        XCTAssertNil(try approval("bash", args: #"{"command":"ls","answerMode":"approval","handoff":"browser"}"#).answerKind)
    }

    // MARK: - 원본 대조

    func testMarkersMatchWebAndServer() throws {
        let root = Self.repoRoot()
        let web = try String(contentsOf: root.appendingPathComponent("apps/web/lib/hitl-question.ts"), encoding: .utf8)
        XCTAssertTrue(web.contains(#"toolName === "\#(AgentTaskApproval.askHumanToolName)" && args?.answerMode === "\#(AgentTaskQuestionText.approvalAnswerMode)""#),
                      "웹 isApprovalQuestion 규칙이 바뀜 — answerKind 와 함께 고칠 것")
        XCTAssertTrue(web.contains(#"toolName === "\#(AgentTaskApproval.askHumanToolName)" && args?.handoff === "\#(AgentTaskQuestionText.browserHandoff)""#),
                      "웹 isBrowserHandoffQuestion 규칙이 바뀜 — answerKind 와 함께 고칠 것")

        let gate = try String(contentsOf: root.appendingPathComponent("apps/api/src/services/task-sandbox/browser-unresolved-gate.ts"), encoding: .utf8)
        XCTAssertEqual(Self.captures(#"APPROVAL_ANSWER_MODE\s*=\s*'([^']+)'"#, in: gate).first, AgentTaskQuestionText.approvalAnswerMode)
        let repo = try String(contentsOf: root.appendingPathComponent("apps/api/src/data/repositories/agent-task-approval-repository.ts"), encoding: .utf8)
        XCTAssertTrue(repo.contains("toolName === '\(AgentTaskApproval.askHumanToolName)' && args?.handoff === '\(AgentTaskQuestionText.browserHandoff)'"),
                      "서버 넘겨받기 질문 판정이 바뀜 — answerKind 와 함께 고칠 것")
    }

    func testWordsMatchWebMessages() throws {
        let data = try Data(contentsOf: Self.repoRoot().appendingPathComponent("apps/web/messages/ko.json"))
        let root = try XCTUnwrap(try JSONSerialization.jsonObject(with: data) as? [String: Any])
        let approvals = try XCTUnwrap(root["approvals"] as? [String: Any])
        let tasks = try XCTUnwrap(approvals["tasks"] as? [String: Any])
        XCTAssertEqual(AgentTaskQuestionText.approveChoice.label, approvals["approve"] as? String)
        XCTAssertEqual(AgentTaskQuestionText.rejectChoice.label, tasks["reject"] as? String)

        let agentTasks = try XCTUnwrap(root["agentTasks"] as? [String: Any])
        let takeover = try XCTUnwrap(agentTasks["takeover"] as? [String: Any])
        XCTAssertEqual(AgentTaskQuestionText.openBrowserLabel, takeover["openBrowser"] as? String)
        XCTAssertEqual(AgentTaskQuestionText.completeLabel, takeover["complete"] as? String)
        // 안내는 웹 버튼 이름 그대로 — 웹에서 무엇을 누를지 같은 말로 알려 준다
        XCTAssertTrue(AgentTaskQuestionText.browserHandoffNotice.contains("‘\(AgentTaskQuestionText.openBrowserLabel)’"))
        XCTAssertTrue(AgentTaskQuestionText.browserHandoffNotice.contains("‘\(AgentTaskQuestionText.completeLabel)’"))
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
