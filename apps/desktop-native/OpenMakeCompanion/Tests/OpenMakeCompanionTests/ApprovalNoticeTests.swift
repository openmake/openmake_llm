// 승인 대기 알림의 글(2026-12-20) — 서버가 질문 정보(question·questionExcerpt)를 실으면 도구 이름 대신 "답을 기다린다"는 글로,
// 싣지 않는 구 서버라도 ask_human 은 질문으로, 나머지는 도구 실행 승인(도구 이름)으로 보인다. 문구는 5개 표에 모두 있다.
import XCTest
@testable import OpenMakeCompanion

@MainActor
final class ApprovalNoticeTests: XCTestCase {
    func testQuestionInfoFromServerDecidesTheNotice() {
        XCTAssertEqual(HelperManager.approvalNotice(toolName: "model_switch", question: "model_switch", questionExcerpt: nil),
                       .modelSwitch)
        XCTAssertEqual(HelperManager.approvalNotice(toolName: "ask_human", question: "ask", questionExcerpt: "배포할까요?"),
                       .questionAbout("배포할까요?"))
        XCTAssertEqual(HelperManager.approvalNotice(toolName: "mcp_elicit", question: "ask", questionExcerpt: nil), .question)
        XCTAssertEqual(HelperManager.approvalNotice(toolName: "ask_human", question: "ask", questionExcerpt: ""), .question)
        // 역할 모델 전환은 질문 앞부분이 와도 고정된 뜻
        XCTAssertEqual(HelperManager.approvalNotice(toolName: "model_switch", question: "model_switch", questionExcerpt: "x"),
                       .modelSwitch)
    }

    /** 질문 정보를 싣지 않는 구 서버 — 종전 동작 그대로(ask_human 만 질문, 나머지는 도구 이름). */
    func testOldServerWithoutQuestionInfo() {
        XCTAssertEqual(HelperManager.approvalNotice(toolName: "ask_human", question: nil, questionExcerpt: nil), .question)
        XCTAssertEqual(HelperManager.approvalNotice(toolName: "bash", question: nil, questionExcerpt: nil),
                       .toolApproval(toolName: "bash"))
        XCTAssertEqual(HelperManager.approvalNotice(toolName: "model_switch", question: nil, questionExcerpt: nil),
                       .toolApproval(toolName: "model_switch"))
    }

    /** `swift test` 에선 L() 이 키를 돌려준다(F-35) — 종류마다 어느 키를 쓰는지 본다. 도구 실행 승인 글은 그대로다. */
    func testKeysPerNotice() {
        XCTAssertEqual(HelperManager.approvalNoticeText(.toolApproval(toolName: "bash")).title, "notify.approval.title")
        XCTAssertEqual(HelperManager.approvalNoticeText(.toolApproval(toolName: "bash")).body, "notify.approval.body")
        XCTAssertEqual(HelperManager.approvalNoticeText(.question).title, "notify.question.title")
        XCTAssertEqual(HelperManager.approvalNoticeText(.question).body, "notify.question.body")
        XCTAssertEqual(HelperManager.approvalNoticeText(.questionAbout("q")).body, "notify.question.bodyAbout")
        XCTAssertEqual(HelperManager.approvalNoticeText(.modelSwitch).title, "notify.question.title")
        XCTAssertEqual(HelperManager.approvalNoticeText(.modelSwitch).body, "notify.question.bodyAbout")
    }

    /** 5개 표 — 알림 키가 모두 있고 지정자가 ko 와 같다. 역할 모델 전환의 뜻은 웹 modelSwitch.title 과 같은 말이다. */
    func testTablesHaveNoticeKeys() throws {
        let keys = ["notify.approval.title", "notify.approval.body", "notify.question.title", "notify.question.body",
                    "notify.question.bodyAbout", "notify.question.modelSwitch"]
        let ko = try XCTUnwrap(localizationTable("ko"))
        for lang in locales {
            let t = try XCTUnwrap(localizationTable(lang), "표 없음: \(lang)")
            for k in keys {
                guard let v = t[k] else { XCTFail("\(lang): \(k) 없음"); continue }
                XCTAssertEqual(specifiers(v), specifiers(ko[k]!), "\(lang): \(k)")
            }
        }
        XCTAssertEqual(specifiers(ko["notify.question.bodyAbout"]!), ["1:@"])
        XCTAssertEqual(ko["notify.question.modelSwitch"], "배정한 모델을 지금 쓸 수 없어요")
        XCTAssertEqual(localizationTable("en")?["notify.question.modelSwitch"], "The assigned model can't be used right now")
    }
}
