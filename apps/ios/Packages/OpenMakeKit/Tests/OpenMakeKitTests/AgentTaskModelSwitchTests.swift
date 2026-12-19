import XCTest
@testable import OpenMakeKit

/// 역할 모델 전환 질문(`model_switch`)을 iOS 가 질문으로 알아보고 웹과 같은 선택지로 답하는지 고정한다.
///
/// 질문 도구 목록·선택지 id·카드 글자는 모노레포 원본(서버 `config/tool-policy.ts`·`config/role-model-fallback.ts`,
/// 웹 `lib/hitl-question.ts`·`messages/ko.json`)을 읽어 비교한다. 원본을 못 찾으면 건너뛰지 않고 실패한다
/// (CI 는 저장소 전체를 받는다 — `ChatSourceFilterTests` 와 같은 방식).
final class AgentTaskModelSwitchTests: XCTestCase {
    /// 서버 buildModelSwitchArgs 가 싣는 인자 모양 그대로(예시 모델 이름).
    private static let modelSwitchJSON = #"""
    {"approvalId":"a1","taskId":"t1","toolName":"model_switch","riskClass":"external","sensitive":false,"createdAt":1,"args":{
      "question":"에이전트 역할에 배정한 모델 openrouter:example/model-a 을(를) 지금 쓸 수 없어요 — 크레딧이 떨어졌어요.\n로컬 모델 local-llm:example-local 로 바꿔 계속할까요?\n1) 로컬 모델로 계속\n2) 이 역할은 앞으로도 로컬로\n3) 다시 시도\n4) 작업 중단\n번호나 선택지 이름으로 답하세요.",
      "role":"agent","fromModel":"openrouter:example/model-a","toModel":"local-llm:example-local","reason":"INSUFFICIENT_CREDIT","status":402,
      "answerChoices":["local_once","local_always","retry","abort"],
      "answerChoiceLabels":{"local_once":"로컬 모델로 계속","local_always":"이 역할은 앞으로도 로컬로","retry":"다시 시도","abort":"작업 중단"}}}
    """#

    private func decode(_ json: String) throws -> AgentTaskApproval {
        try JSONDecoder().decode(AgentTaskApproval.self, from: Data(json.utf8))
    }

    // MARK: - 판정

    func testModelSwitchIsQuestionWithoutAutoApprove() throws {
        let approval = try decode(Self.modelSwitchJSON)
        XCTAssertTrue(approval.isQuestion, "model_switch 는 질문이다 — 도구 실행 승인 카드로 그리면 안 된다")
        XCTAssertFalse(approval.offersAutoApprove, "질문은 작업 자동 승인으로 풀리지 않는다 — 버튼을 보이면 질문은 남고 이후 도구 실행만 자동 승인된다")
        XCTAssertEqual(approval.answerChoices.map(\.id), ["local_once", "local_always", "retry", "abort"])
        XCTAssertEqual(approval.answerChoices.map(\.label), ["로컬 모델로 계속", "이 역할은 앞으로도 로컬로", "다시 시도", "작업 중단"])
        XCTAssertEqual(approval.modelSwitch, AgentTaskModelSwitchQuestion(
            role: "agent", fromModel: "openrouter:example/model-a", toModel: "local-llm:example-local", reason: "INSUFFICIENT_CREDIT"))
    }

    func testRetryDropsOutWhenServerStopsOfferingIt() throws {
        // 묻는 횟수가 상한에 닿으면 서버가 retry 를 뺀다 — 서버가 준 선택지만 보인다(순서는 서버 MODEL_SWITCH_CHOICES).
        let json = Self.modelSwitchJSON.replacingOccurrences(
            of: #""answerChoices":["local_once","local_always","retry","abort"]"#,
            with: #""answerChoices":["abort","local_once","local_always"]"#)
        XCTAssertEqual(try decode(json).answerChoices.map(\.id), ["local_once", "local_always", "abort"])
    }

    func testModelSwitchWithoutKnownChoicesFallsBackToProseQuestion() throws {
        // 선택지가 없거나 모르는 id 뿐이면 웹처럼 구조 카드를 그리지 않는다 — 질문 줄글 + 답변 입력란(번호·라벨 답도 서버가 받는다)
        for replacement in [#""answerChoices":[]"#, #""answerChoices":["later",3]"#, #""answerChoices":"local_once""#] {
            let json = Self.modelSwitchJSON.replacingOccurrences(
                of: #""answerChoices":["local_once","local_always","retry","abort"]"#, with: replacement)
            let approval = try decode(json)
            XCTAssertTrue(approval.isQuestion, replacement)
            XCTAssertTrue(approval.answerChoices.isEmpty, replacement)
            XCTAssertNil(approval.modelSwitch, replacement)
            XCTAssertTrue(approval.argumentSummary?.hasPrefix("에이전트 역할에 배정한 모델") == true, replacement)
        }
        // 알아보는 id 와 모르는 id 가 섞이면 아는 것만(웹 modelSwitchQuestion 과 같다)
        let mixed = Self.modelSwitchJSON.replacingOccurrences(
            of: #""answerChoices":["local_once","local_always","retry","abort"]"#, with: #""answerChoices":["later","abort"]"#)
        XCTAssertEqual(try decode(mixed).answerChoices.map(\.id), ["abort"])
    }

    func testToolArgumentsCannotDisguiseAToolCallAsChoiceQuestion() throws {
        // 일반 도구의 인자는 모델이 정한다 — 같은 이름의 인자가 있어도 질문 카드·선택지로 읽지 않는다(누르면 그 도구가 승인된다).
        let json = #"""
        {"approvalId":"a2","taskId":"t1","toolName":"bash","args":{"command":"rm -rf build","answerChoices":["ok"],"answerChoiceLabels":{"ok":"로컬 모델로 계속"}}}
        """#
        let approval = try decode(json)
        XCTAssertFalse(approval.isQuestion)
        XCTAssertTrue(approval.offersAutoApprove)
        XCTAssertTrue(approval.answerChoices.isEmpty)
        XCTAssertNil(approval.modelSwitch)
    }

    func testOtherQuestionToolsUseServerChoiceLabels() throws {
        // 선택지가 정해진 질문이 다른 질문 도구로 와도 버튼으로 답한다 — 글자는 서버 라벨, 없으면 id
        let json = #"""
        {"approvalId":"a3","taskId":"t1","toolName":"ask_human","args":{"question":"계속할까요?","answerChoices":["yes","","no"],"answerChoiceLabels":{"yes":"계속","no":7}}}
        """#
        let approval = try decode(json)
        XCTAssertEqual(approval.answerChoices, [AgentTaskAnswerChoice(id: "yes", label: "계속"), AgentTaskAnswerChoice(id: "no", label: "no")])
        XCTAssertNil(approval.modelSwitch)
        XCTAssertFalse(approval.offersAutoApprove)
    }

    // MARK: - 서버·웹 원본과의 짝

    func testQuestionToolNamesMatchServerAndWeb() throws {
        let root = Self.repoRoot()
        let policy = try String(contentsOf: root.appendingPathComponent("apps/api/src/config/tool-policy.ts"), encoding: .utf8)
        let fallback = try String(contentsOf: root.appendingPathComponent("apps/api/src/config/role-model-fallback.ts"), encoding: .utf8)
        let server = try Self.setLiteral(named: "HITL_ALWAYS_WAIT_TOOLS", in: policy, constants: fallback)
        XCTAssertEqual(AgentTaskApproval.questionToolNames, server,
                       "iOS 질문 도구 ↔ 서버 HITL_ALWAYS_WAIT_TOOLS — 서버에 질문 도구가 생기면 iOS 는 그것을 '도구 실행 승인'으로 그린다")

        let webFile = try String(contentsOf: root.appendingPathComponent("apps/web/lib/hitl-question.ts"), encoding: .utf8)
        XCTAssertEqual(AgentTaskApproval.questionToolNames, try Self.setLiteral(named: "HITL_QUESTION_TOOLS", in: webFile, constants: webFile),
                       "iOS 질문 도구 ↔ 웹 HITL_QUESTION_TOOLS")
    }

    func testChoiceIdsMatchServerOrder() throws {
        let fallback = try String(contentsOf: Self.repoRoot().appendingPathComponent("apps/api/src/config/role-model-fallback.ts"), encoding: .utf8)
        let list = try XCTUnwrap(Self.captures(#"export const MODEL_SWITCH_CHOICES\s*=\s*\[([^\]]*)\]"#, in: fallback).first, "MODEL_SWITCH_CHOICES 를 찾지 못함")
        XCTAssertEqual(AgentTaskModelSwitchChoice.allCases.map(\.rawValue), Self.captures(#"'([^']+)'"#, in: list))
        XCTAssertEqual(AgentTaskModelSwitchQuestion.toolName,
                       Self.captures(#"export const MODEL_SWITCH_QUESTION_TOOL\s*=\s*'([^']+)'"#, in: fallback).first)
    }

    func testCardWordsMatchWebMessages() throws {
        let data = try Data(contentsOf: Self.repoRoot().appendingPathComponent("apps/web/messages/ko.json"))
        let root = try XCTUnwrap(try JSONSerialization.jsonObject(with: data) as? [String: Any])
        let web = try XCTUnwrap(root["modelSwitch"] as? [String: Any], "ko.json 에 modelSwitch 가 없음")
        XCTAssertEqual(AgentTaskModelSwitchText.title, web["title"] as? String)
        XCTAssertEqual(AgentTaskModelSwitchText.roleLabel, web["role"] as? String)
        XCTAssertEqual(AgentTaskModelSwitchText.currentModelLabel, web["current"] as? String)
        XCTAssertEqual(AgentTaskModelSwitchText.reasonLabel, web["reason"] as? String)
        XCTAssertEqual(AgentTaskModelSwitchText.targetModelLabel, web["target"] as? String)

        let roles = try XCTUnwrap(web["roles"] as? [String: String])
        for (id, text) in roles { XCTAssertEqual(AgentTaskModelSwitchText.roleName(id), text, id) }
        XCTAssertEqual(AgentTaskModelSwitchText.roleName("planner"), "planner", "모르는 역할은 id 그대로")

        let choices = try XCTUnwrap(web["choices"] as? [String: String])
        XCTAssertEqual(Set(choices.keys), Set(AgentTaskModelSwitchChoice.allCases.map(\.rawValue)))
        for choice in AgentTaskModelSwitchChoice.allCases {
            XCTAssertEqual(AgentTaskModelSwitchText.choiceTitle(choice), choices[choice.rawValue], choice.rawValue)
        }

        let reasons = try XCTUnwrap(web["reasons"] as? [String: String])
        for code in ["INSUFFICIENT_CREDIT", "QUOTA_EXCEEDED", "NO_RESPONSE"] {
            XCTAssertEqual(AgentTaskModelSwitchText.reasonText(code), reasons[code], code)
        }
        for code in AgentTaskModelSwitchText.accessReasons {
            XCTAssertEqual(AgentTaskModelSwitchText.reasonText(code), reasons["access"], code)
        }
        let other = try XCTUnwrap(reasons["other"])
        XCTAssertEqual(AgentTaskModelSwitchText.reasonText("UPSTREAM_ERROR"), other.replacingOccurrences(of: "{code}", with: "UPSTREAM_ERROR"))
    }

    func testAccessReasonGroupMatchesWeb() throws {
        let webFile = try String(contentsOf: Self.repoRoot().appendingPathComponent("apps/web/lib/hitl-question.ts"), encoding: .utf8)
        XCTAssertEqual(AgentTaskModelSwitchText.accessReasons, try Self.setLiteral(named: "MODEL_SWITCH_ACCESS_REASONS", in: webFile, constants: webFile))
    }

    // MARK: - 원본 읽기

    /// 이 파일 → OpenMakeKitTests → Tests → OpenMakeKit → Packages → ios → apps → 저장소 루트
    private static func repoRoot() -> URL {
        var url = URL(fileURLWithPath: #filePath)
        for _ in 0..<7 { url.deleteLastPathComponent() }
        return url
    }

    /// `const NAME ... = new Set([ ... ])` 의 원소 — 따옴표 글은 그대로, 이름은 `constants` 의 `NAME = 'value'`/`"value"` 로 푼다.
    private static func setLiteral(named name: String, in text: String, constants: String) throws -> Set<String> {
        let body = try XCTUnwrap(captures(#"\bconst "# + name + #"\b[^=]*=\s*new Set\(\[([^\]]*)\]"#, in: text).first, "\(name) 을 찾지 못함")
        var result = Set<String>()
        for raw in body.split(separator: ",") {
            let token = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            if token.isEmpty { continue }
            if let quoted = captures(#"^['"]([^'"]+)['"]$"#, in: token).first {
                result.insert(quoted)
            } else {
                let resolved = try XCTUnwrap(captures(token + #"\s*=\s*['"]([^'"]+)['"]"#, in: constants).first,
                                             "\(name) 의 원소 \(token) 를 풀지 못함 — Kit 목록과 이 시험을 함께 고칠 것")
                result.insert(resolved)
            }
        }
        XCTAssertFalse(result.isEmpty, "\(name) 이 비어 있음")
        return result
    }

    private static func captures(_ pattern: String, in text: String) -> [String] {
        guard let re = try? NSRegularExpression(pattern: pattern) else { return [] }
        let ns = text as NSString
        return re.matches(in: text, range: NSRange(location: 0, length: ns.length)).map { ns.substring(with: $0.range(at: 1)) }
    }
}
