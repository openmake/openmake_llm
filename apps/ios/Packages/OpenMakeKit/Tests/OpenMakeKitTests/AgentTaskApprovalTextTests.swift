import XCTest
@testable import OpenMakeKit

/// 승인 정책·자동 승인 설명이 서버 판정과 같은 대상을 말하는지 고정한다.
///
/// 서버 판정은 Swift 시험에서 부를 수 없어서, 대상 → 낱말 표를 웹 대조 시험
/// (`apps/api/src/__tests__/web/approval-mode-hints.test.ts` 의 `WORDS.ko`·`AUTO_APPROVE_WORDS.ko`)의 낱말을 담은 같은 말로 둔다.
/// 판정이 바뀌어 그 시험이 깨지면 이 표와 `AgentTaskApprovalText` 를 함께 고친다.
final class AgentTaskApprovalTextTests: XCTestCase {
    /// high-risk 가 묻는 대상 — exec·network·destructive 등급, 외부 MCP 서버 도구, 자격증명·지시 파일 쓰기.
    private let highRiskTargets = ["셸", "파이썬", "브라우저", "삭제", "외부 MCP 도구", "자격증명", "지시 파일"]
    /// 정책 none 이 묻지 않고 거절하는 바닥(DENIED_UNDER_NONE).
    private let deniedUnderNone = ["외부 MCP 도구", "자격증명", "지시 파일"]
    /// 작업 자동 승인을 켜도 묻는 것 — 질문 채널 + 바닥 6종.
    private let stillAskedUnderAutoApprove = ["질문", "자격증명", "지시 파일", "외부 MCP 도구", "메모리 저장", "허용 목록", "PC 파일"]
    /// 작업 자동 승인이 통과시키는 등급 — 계속 묻는 것처럼 적으면 틀린 말이다.
    private let passedUnderAutoApprove = ["셸", "파이썬", "브라우저", "삭제"]

    func testPolicyTitlesPairWithServerValues() {
        // 라벨 ↔ 서버 값(POST /api/agent-tasks/:id/execute approvalPolicy) — 어긋나면 고른 것과 다른 정책으로 실행된다.
        let pairs = AgentTaskApprovalText.policyOrder.map { ($0.rawValue, AgentTaskApprovalText.title($0)) }
        XCTAssertEqual(pairs.map(\.0), ["all", "high-risk", "none"])
        XCTAssertEqual(pairs.map(\.1), ["항상 확인", "고위험만 확인", "승인 없이 실행"])
        XCTAssertEqual(Set(AgentTaskApprovalText.policyOrder), Set(AgentTaskApprovalPolicy.allCases))
    }

    func testDefaultPolicyMatchesWebComposer() throws {
        // 웹 작성창의 기본값 — store 의 agentApprovalMode 초기값(`agentApprovalMode: "all",` — 타입 줄 `"all" | …` 은 쉼표가 없어 걸리지 않는다).
        // 기본값은 선택 목록 맨 앞에 둔다.
        let store = try String(contentsOf: Self.repoRoot().appendingPathComponent("apps/web/lib/store.ts"), encoding: .utf8)
        let re = try NSRegularExpression(pattern: #"agentApprovalMode:\s*"([^"]+)","#)
        let ns = store as NSString
        let webDefault = try XCTUnwrap(re.firstMatch(in: store, range: NSRange(location: 0, length: ns.length)).map { ns.substring(with: $0.range(at: 1)) },
                                       "웹 store 에서 agentApprovalMode 기본값을 찾지 못함")
        XCTAssertEqual(AgentTaskApprovalText.defaultPolicy.rawValue, webDefault)
        XCTAssertEqual(AgentTaskApprovalText.policyOrder.first, AgentTaskApprovalText.defaultPolicy)
    }

    /// 이 파일 → OpenMakeKitTests → Tests → OpenMakeKit → Packages → ios → apps → 저장소 루트
    private static func repoRoot() -> URL {
        var url = URL(fileURLWithPath: #filePath)
        for _ in 0..<7 { url.deleteLastPathComponent() }
        return url
    }

    func testNonePolicyAvoidsWebAutoWord() {
        // 웹 "자동" = high-risk 다. iOS 의 none 이름에 "자동"이 들어가면 같은 낱말이 다른 정책을 가리킨다(사용자 결정 2026-12-20).
        XCTAssertFalse(AgentTaskApprovalText.title(.none).contains("자동"), AgentTaskApprovalText.title(.none))
        // 각주는 이름을 되풀이하지 않고 무엇을 하고 무엇을 막는지 말한다.
        XCTAssertFalse(AgentTaskApprovalText.summary(.none).contains(AgentTaskApprovalText.title(.none)), AgentTaskApprovalText.summary(.none))
    }

    func testHighRiskSummaryNamesEveryApprovedTarget() {
        let text = AgentTaskApprovalText.summary(.highRisk)
        for word in highRiskTargets {
            XCTAssertTrue(text.contains(word), "고위험만 확인 각주에 '\(word)' 가 없다: \(text)")
        }
    }

    func testAllSummarySaysControlToolsAreNotAsked() {
        let text = AgentTaskApprovalText.summary(.all)
        XCTAssertTrue(text.contains("모든 도구"), text)
        XCTAssertTrue(text.contains("제어"), "항상 확인도 제어 등급은 묻지 않는다: \(text)")
    }

    func testNoneSummarySaysBlockedToolsInsteadOfRunningEverything() {
        let text = AgentTaskApprovalText.summary(.none)
        for word in deniedUnderNone {
            XCTAssertTrue(text.contains(word), "승인 없이 실행 각주에 차단 대상 '\(word)' 가 없다: \(text)")
        }
        XCTAssertTrue(text.contains("차단"), text)
        XCTAssertFalse(text.contains("모든 도구"), "정책 none 은 외부 MCP 도구 등을 막는다 — 모든 도구를 실행한다고 읽히면 안 된다: \(text)")
    }

    func testAutoApproveSummaryListsWhatStillAsks() {
        let text = AgentTaskApprovalText.autoApproveSummary
        XCTAssertTrue(text.contains(AgentTaskApprovalText.autoApproveButton), "보조 줄은 어느 버튼 설명인지 이름을 댄다: \(text)")
        for word in stillAskedUnderAutoApprove {
            XCTAssertTrue(text.contains(word), "자동 승인 보조 줄에 계속 묻는 '\(word)' 가 없다: \(text)")
        }
        for word in passedUnderAutoApprove {
            XCTAssertFalse(text.contains(word), "자동 승인은 '\(word)' 를 통과시킨다 — 계속 묻는다고 적으면 틀린 말이다: \(text)")
        }
    }
}
