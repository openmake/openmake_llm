// 일괄 승인 단추(#2371 후속) — "이 작업 동안 모두" 단추·안내는 작업 안의 명령이고 exec 샌드박스가 켜져 있을 때만 보이고,
// 창 결과 해석도 같은 조건을 본다(단추가 없으면 두 번째 단추는 '거부').
import XCTest
import AppKit
import OmkFfi
@testable import OpenMakeCompanion

@MainActor
final class ConfirmBulkButtonTests: XCTestCase {
    private let folder = "/synthetic-omk-bulk"

    /** confirm 하나를 실제 relay 경로로 내고 가짜 창이 `press` 를 누른다 → (단추 제목, 안내문, 호스트가 받은 답). */
    private func runConfirm(taskId: String?, sandbox: Bool, press: NSApplication.ModalResponse) async
        -> (buttons: [String], detail: String, answer: ConfirmChoice?) {
        let f = FakeHosts()
        defer { f.restoreDefaults() }
        f.helper.connect(folder: folder)
        var buttons: [String] = [], detail = ""
        let shown = XCTestExpectation(description: "confirm shown")
        f.helper.showConfirm = { alert in
            buttons = alert.buttons.map(\.title)
            detail = alert.informativeText
            shown.fulfill()
            return press
        }
        f.started[0].1.onEvent(event: .confirm(id: 5, command: "true", taskId: taskId, base: folder, folder: folder,
                                               sandbox: sandbox))
        await fulfillment(of: [shown], timeout: 5)
        for _ in 0..<20 where f.started[0].0.answers.isEmpty { try? await Task.sleep(nanoseconds: 50_000_000) }
        let answer = f.started[0].0.answers.first?.1
        f.exit(0)
        return (buttons, detail, answer)
    }

    /** 샌드박스가 꺼진 작업 명령 — 일괄 단추·안내가 없고, 두 번째 단추('거부')를 누르면 거부로 답한다. */
    func testSandboxOffHidesBulkAndSecondButtonDenies() async {
        let r = await runConfirm(taskId: "t1", sandbox: false, press: .alertSecondButtonReturn)
        XCTAssertEqual(r.buttons, [L("confirm.run"), L("confirm.deny")])
        XCTAssertFalse(r.detail.contains(L("confirm.allHint")))
        XCTAssertTrue(r.detail.contains(L("confirm.sandboxOff")))
        XCTAssertEqual(r.answer, .no, "두 번째 단추는 '거부' — 일괄 승인으로 읽으면 안 된다")
    }

    /** 샌드박스가 켜진 작업 명령 — 일괄 단추·안내가 있고, 두 번째 단추가 일괄 승인이다. */
    func testSandboxOnShowsBulkAndSecondButtonIsAll() async {
        let r = await runConfirm(taskId: "t1", sandbox: true, press: .alertSecondButtonReturn)
        XCTAssertEqual(r.buttons, [L("confirm.run"), L("confirm.runAll"), L("confirm.deny")])
        XCTAssertTrue(r.detail.contains(L("confirm.allHint")))
        XCTAssertEqual(r.answer, .all)
    }

    /** 작업 밖 명령 — 샌드박스가 켜져 있어도 일괄 단추가 없고, 두 번째 단추는 거부다(종전과 같음). */
    func testNoTaskHidesBulkEvenWithSandbox() async {
        let r = await runConfirm(taskId: nil, sandbox: true, press: .alertSecondButtonReturn)
        XCTAssertEqual(r.buttons, [L("confirm.run"), L("confirm.deny")])
        XCTAssertFalse(r.detail.contains(L("confirm.allHint")))
        XCTAssertEqual(r.answer, .no)
    }

    /** 조건·해석 표 — 일괄 단추는 작업 + 샌드박스일 때만, 첫 단추는 늘 실행, 그 밖(세 번째·중단)은 거부. */
    func testConditionAndChoiceTable() {
        XCTAssertTrue(HelperManager.offersBulkApproval(taskId: "t1", sandboxed: true))
        XCTAssertFalse(HelperManager.offersBulkApproval(taskId: "t1", sandboxed: false))
        XCTAssertFalse(HelperManager.offersBulkApproval(taskId: nil, sandboxed: true))
        XCTAssertFalse(HelperManager.offersBulkApproval(taskId: nil, sandboxed: false))
        for offers in [true, false] {
            XCTAssertEqual(HelperManager.confirmChoice(.alertFirstButtonReturn, offersBulk: offers), .yes)
            XCTAssertEqual(HelperManager.confirmChoice(.alertThirdButtonReturn, offersBulk: offers), .no)
            XCTAssertEqual(HelperManager.confirmChoice(.abort, offersBulk: offers), .no)
        }
        XCTAssertEqual(HelperManager.confirmChoice(.alertSecondButtonReturn, offersBulk: true), .all)
        XCTAssertEqual(HelperManager.confirmChoice(.alertSecondButtonReturn, offersBulk: false), .no)
    }
}
