import XCTest
@testable import OpenMakeKit

/// 역할 모델 전환 방식 설정(배정한 모델을 쓸 수 없을 때)이 서버 규칙·웹 글자와 같은지 고정한다.
///
/// 값·엄격도는 서버 `apps/api/src/config/role-model-fallback.ts`, 글자는 웹 `apps/web/messages/ko.json` 을 읽어 비교한다.
/// 원본을 못 찾으면 건너뛰지 않고 실패한다(`AgentTaskModelSwitchTests` 와 같은 방식).
final class RoleModelFallbackTests: XCTestCase {
    func testModesAndStrictnessMatchServer() throws {
        let source = try String(contentsOf: Self.repoRoot().appendingPathComponent("apps/api/src/config/role-model-fallback.ts"), encoding: .utf8)
        let modes = try XCTUnwrap(Self.captures(#"ROLE_MODEL_FALLBACK_MODES\s*=\s*\[([^\]]*)\]"#, in: source).first, "ROLE_MODEL_FALLBACK_MODES 를 찾지 못함")
        XCTAssertEqual(Self.captures(#"'([^']+)'"#, in: modes), RoleModelFallbackMode.allCases.map(\.rawValue), "값·순서가 서버와 같아야 한다(선택지 순서)")

        let table = try XCTUnwrap(Self.captures(#"ROLE_MODEL_FALLBACK_STRICTNESS[^=]*=\s*\{([^}]*)\}"#, in: source).first, "ROLE_MODEL_FALLBACK_STRICTNESS 를 찾지 못함")
        for mode in RoleModelFallbackMode.allCases {
            let value = try XCTUnwrap(Self.captures(mode.rawValue + #"\s*:\s*(\d+)"#, in: table).first.flatMap(Int.init), mode.rawValue)
            XCTAssertEqual(mode.strictness, value, mode.rawValue)
        }
    }

    func testOrgMinBlocksLooserModesOnly() {
        // 조직 하한 ask — 항상 로컬로 전환(auto)은 더 느슨해서 못 고르고, 매번 묻기·멈춤은 고를 수 있다
        XCTAssertFalse(RoleModelFallbackMode.auto.isAllowed(orgMin: .ask))
        XCTAssertTrue(RoleModelFallbackMode.ask.isAllowed(orgMin: .ask))
        XCTAssertTrue(RoleModelFallbackMode.never.isAllowed(orgMin: .ask))
        XCTAssertEqual(RoleModelFallbackMode.allCases.filter { $0.isAllowed(orgMin: .never) }, [.never])
        XCTAssertEqual(RoleModelFallbackMode.allCases.filter { $0.isAllowed(orgMin: nil) }, RoleModelFallbackMode.allCases)
    }

    func testWordsMatchWebMessages() throws {
        let data = try Data(contentsOf: Self.repoRoot().appendingPathComponent("apps/web/messages/ko.json"))
        let root = try XCTUnwrap(try JSONSerialization.jsonObject(with: data) as? [String: Any])
        let modelSwitch = try XCTUnwrap(root["modelSwitch"] as? [String: Any])
        let web = try XCTUnwrap(modelSwitch["setting"] as? [String: String], "ko.json 에 modelSwitch.setting 이 없음")
        XCTAssertEqual(RoleModelFallbackText.label, web["label"])
        XCTAssertEqual(RoleModelFallbackText.hint, web["hint"])
        XCTAssertEqual(RoleModelFallbackText.saveFailed, web["saveFailed"])
        for mode in RoleModelFallbackMode.allCases {
            XCTAssertEqual(RoleModelFallbackText.title(mode), web[mode.rawValue], mode.rawValue)
            let name = RoleModelFallbackText.title(mode)
            XCTAssertEqual(RoleModelFallbackText.defaultLine(mode), web["default"]?.replacingOccurrences(of: "{mode}", with: name))
            XCTAssertEqual(RoleModelFallbackText.orgMinLine(mode), web["orgMin"]?.replacingOccurrences(of: "{mode}", with: name))
        }
        let settings = try XCTUnwrap(root["settings"] as? [String: Any])
        XCTAssertEqual(RoleModelFallbackText.saving, settings["saving"] as? String)
        XCTAssertEqual(RoleModelFallbackText.savedAt("오후 3:04"), (settings["savedAt"] as? String)?.replacingOccurrences(of: "{time}", with: "오후 3:04"))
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
