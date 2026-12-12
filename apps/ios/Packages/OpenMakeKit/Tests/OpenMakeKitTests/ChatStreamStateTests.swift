// ChatStreamState 리듀서 테스트 (축 3 Step 4)
import XCTest
@testable import OpenMakeKit

final class ChatStreamStateTests: XCTestCase {
    private func event(_ json: String) -> WsServerEvent {
        try! JSONDecoder().decode(WsServerEvent.self, from: json.data(using: .utf8)!)
    }

    func testTokenAccumulationEndsThinking() {
        var state = ChatStreamState()
        state.begin()
        XCTAssertEqual(state.statusText, "요청을 분석하고 있어요")
        state.apply(event(#"{"type":"thinking","token":"…"}"#))
        XCTAssertTrue(state.isThinking)
        XCTAssertEqual(state.statusText, "답변을 생각하고 있어요")
        state.apply(event(#"{"type":"token","token":"안녕"}"#))
        state.apply(event(#"{"type":"token","token":"하세요"}"#))
        XCTAssertEqual(state.streamingText, "안녕하세요")
        XCTAssertFalse(state.isThinking)
    }

    func testBeginHintExplainsLongRunningModes() {
        var state = ChatStreamState()
        state.begin(hint: "이미지를 생성하고 있어요 (최대 1분)")
        XCTAssertEqual(state.statusText, "이미지를 생성하고 있어요 (최대 1분)")
        XCTAssertFalse(state.isDone)
    }

    func testStreamWithoutDoneStaysIncomplete() {
        // done 이 오기 전 연결이 끊기면 isDone 은 false 로 남아야 한다
        // (호출자가 이 조건으로 "응답 중단" 을 사용자에게 알린다 — 조용한 실패 방지)
        var state = ChatStreamState()
        state.begin()
        state.apply(event(#"{"type":"token","token":"부분"}"#))
        XCTAssertFalse(state.isDone)
        XCTAssertEqual(state.streamingText, "부분")
        XCTAssertNil(state.errorMessage)
    }

    func testServedModelTracksActualModelAndFallback() {
        // 선택 모델이 아니라 실제로 답하는 모델 — 폴백이면 새 값으로 바뀐다
        var state = ChatStreamState()
        state.begin()
        XCTAssertNil(state.servedModel)
        state.apply(event(#"{"type":"served_model","model":"chatgpt:gpt-5.5"}"#))
        XCTAssertEqual(state.servedModel, "chatgpt:gpt-5.5")
        state.apply(event(#"{"type":"served_model","model":"retired-chat-model"}"#))
        XCTAssertEqual(state.servedModel, "retired-chat-model")
        state.begin()
        XCTAssertNil(state.servedModel)
    }

    func testStreamResumeRestoresServedModel() {
        var state = ChatStreamState()
        state.begin()
        state.apply(event(#"{"type":"stream_resume","content":"이어","finished":false,"servedModel":"retired-chat-model"}"#))
        XCTAssertEqual(state.servedModel, "retired-chat-model")
        XCTAssertEqual(state.streamingText, "이어")
    }

    func testOrchestratorTaskCarriesModel() {
        var state = ChatStreamState()
        state.begin()
        state.apply(event(#"{"type":"system_event","payload":{"type":"orchestrator_plan","message":"","metadata":{"complexity":"multi","tasks":[{"id":"t1","capability":"image.generate"}]}}}"#))
        XCTAssertNil(state.orchestrator?.tasks.first?.model)
        state.apply(event(#"{"type":"system_event","payload":{"type":"orchestrator_task","message":"","metadata":{"id":"t1","capability":"image.generate","status":"running","model":"hasa:flux-2"}}}"#))
        XCTAssertEqual(state.orchestrator?.tasks.first?.model, "hasa:flux-2")
        state.apply(event(#"{"type":"system_event","payload":{"type":"orchestrator_task","message":"","metadata":{"id":"t1","capability":"image.generate","status":"ok","ms":1200}}}"#))
        XCTAssertEqual(state.orchestrator?.tasks.first?.model, "hasa:flux-2")
    }

    func testSessionCreatedAdoptsId() {
        var state = ChatStreamState()
        state.apply(event(#"{"type":"session_created","sessionId":"s-new"}"#))
        XCTAssertEqual(state.sessionId, "s-new")
    }

    func testDoneCarriesMetrics() {
        var state = ChatStreamState()
        state.begin()
        state.apply(event(#"{"type":"done","messageId":"m1","cleanedContent":"정리된 답변","metrics":{"tokenCount":42,"tokensPerSec":"12.50"}}"#))
        XCTAssertTrue(state.isDone)
        XCTAssertEqual(state.streamingText, "정리된 답변")
        XCTAssertNil(state.statusText)
        XCTAssertEqual(state.metrics, ChatStreamMetrics(tokenCount: 42, tokensPerSec: "12.50"))
    }

    func testErrorEndsStreamWithMessage() {
        var state = ChatStreamState()
        state.apply(event(#"{"type":"error","message":"백엔드 오류"}"#))
        XCTAssertTrue(state.isDone)
        XCTAssertEqual(state.errorMessage, "백엔드 오류")
    }

    func testStreamResumeReplacesTextAndReopensStream() {
        var state = ChatStreamState()
        state.begin()
        state.apply(event(#"{"type":"token","token":"안녕"}"#))
        state.apply(event(#"{"type":"stream_resume","messageId":"m1","sessionId":"s1","content":"안녕하세요, 이어서","finished":false}"#))
        XCTAssertEqual(state.streamingText, "안녕하세요, 이어서")
        XCTAssertEqual(state.sessionId, nil) // sessionId 는 session_created 재생이 담당
        XCTAssertFalse(state.isDone)
        state.apply(event(#"{"type":"token","token":" 답합니다"}"#))
        state.apply(event(#"{"type":"done","messageId":"m1"}"#))
        XCTAssertEqual(state.streamingText, "안녕하세요, 이어서 답합니다")
        XCTAssertTrue(state.isDone)
    }

    func testResumeNoneEndsStreamWithFlag() {
        var state = ChatStreamState()
        state.begin()
        state.apply(event(#"{"type":"resume_none"}"#))
        XCTAssertTrue(state.isDone)
        XCTAssertTrue(state.resumeUnavailable)
        XCTAssertNil(state.errorMessage)
    }

    func testAbortedEndsStream() {
        var state = ChatStreamState()
        state.apply(event(#"{"type":"aborted"}"#))
        XCTAssertTrue(state.isDone)
    }

    func testTokenWarningFlagsRefresh() {
        var state = ChatStreamState()
        state.apply(event(#"{"type":"token_warning","message":"만료 임박"}"#))
        XCTAssertTrue(state.needsTokenRefresh)
        XCTAssertFalse(state.isDone)
    }

    func testIrrelevantEventsAreNoops() {
        var state = ChatStreamState()
        state.apply(event(#"{"type":"build_id","buildId":"b1"}"#))
        XCTAssertEqual(state.streamingText, "")
        XCTAssertFalse(state.isDone)
    }

    func testAgentAndResearchEventsExposeOneSafeActivityLine() {
        var state = ChatStreamState()
        state.apply(event(#"{"type":"agent_selected","agent":{"name":"Researcher","type":"researcher"}}"#))
        XCTAssertEqual(state.statusText, "Researcher 에이전트가 작업을 준비하고 있어요")
        XCTAssertEqual(state.activityKind, .agent)

        state.apply(event(#"{"type":"chat_mode_progress","modeId":"deep-research","progress":{"message":"자료를 찾는 중\n  2 / 5","progress":40,"currentLoop":2,"totalLoops":5}}"#))
        XCTAssertEqual(state.statusText, "자료를 찾는 중 2 / 5")
        XCTAssertEqual(state.activityKind, .agent)
    }

    func testChatModeProgressUsesServerProgressMessage() {
        var state = ChatStreamState()
        state.apply(event(#"{"type":"chat_mode_progress","modeId":"discussion","progress":{"phase":"discussing","message":"라운드 1/3","progress":30,"roundNumber":1,"totalRounds":3}}"#))
        XCTAssertEqual(state.statusText, "라운드 1/3")
        XCTAssertEqual(state.activityKind, .agent)
    }

    func testChatModeProgressWithoutMessageFallsBackToNeutralText() {
        var state = ChatStreamState()
        state.apply(event(#"{"type":"chat_mode_progress","modeId":"discussion","progress":{"progress":10}}"#))
        XCTAssertEqual(state.statusText, "요청한 모드로 처리하고 있어요")
        XCTAssertEqual(state.activityKind, .agent)
    }

    func testChatModeProgressAcceptsAnyModeShape() {
        // progress 모양은 모드가 정한다 — 앱이 모르는 모드의 값이어도 message 를 그대로 보인다
        var state = ChatStreamState()
        state.apply(event(#"{"type":"chat_mode_progress","modeId":"mode-x","progress":{"phase":"custom-phase","message":"준비 중","steps":[1,2],"detail":{"a":true},"ratio":null}}"#))
        XCTAssertEqual(state.statusText, "준비 중")
        state.apply(event(#"{"type":"chat_mode_progress","modeId":"mode-x","progress":{"message":{"ko":"문자열이 아님"}}}"#))
        XCTAssertEqual(state.statusText, "요청한 모드로 처리하고 있어요")
        XCTAssertEqual(state.activityKind, .agent)
    }

    func testModeSpecificProgressEventsFromOlderServersAreIgnored() {
        // 모드별 이벤트는 계약에서 없어졌다 — 아직 함께 보내는 구 서버에 붙어도 앱은 무시한다
        for legacy in [
            #"{"type":"research_progress","progress":{"message":"x"}}"#,
            #"{"type":"discussion_progress","progress":{"message":"y","phase":"discussing","progress":10}}"#,
        ] {
            XCTAssertNil(WsEventDecoder.decode(Data(legacy.utf8)), legacy)
        }
    }

    func testActivatedSkillsAreVisibleUntilNextQuestion() {
        var state = ChatStreamState()
        state.begin()
        state.apply(event(#"{"type":"skills_activated","skillNames":[" web-search ","report","web-search",""]}"#))

        XCTAssertEqual(state.activeSkillNames, ["web-search", "report"])
        XCTAssertEqual(state.statusText, "web-search, report 적용 중")
        XCTAssertEqual(state.activityKind, .agent)

        // 본문이 오기 시작하면 상태는 "작성 중" 으로 바뀐다 (비우면 화면이 정적이 되어 멈춘 것처럼 보임)
        state.apply(event(#"{"type":"token","token":"결과"}"#))
        XCTAssertEqual(state.statusText, "응답을 작성하고 있어요")
        XCTAssertEqual(state.activeSkillNames, ["web-search", "report"])

        state.begin()
        XCTAssertTrue(state.activeSkillNames.isEmpty)
        XCTAssertEqual(state.activityLog.count, 1, "새 질문은 이력을 초기화한다")
    }

    func testAbortMarksWasAbortedForNotice() {
        var state = ChatStreamState()
        state.begin()
        state.apply(event(#"{"type":"aborted"}"#))
        XCTAssertTrue(state.isDone)
        XCTAssertTrue(state.wasAborted, "중단은 오류가 아니라 안내로 구분해 표시한다")
        XCTAssertNil(state.errorMessage)
    }

    func testActivityLogAccumulatesDistinctSteps() {
        var state = ChatStreamState()
        state.begin()
        state.apply(event(#"{"type":"agent_selected","agent":{"name":"Researcher","type":"researcher"}}"#))
        state.apply(event(#"{"type":"mcp_tool_start","toolName":"web_search"}"#))
        state.apply(event(#"{"type":"mcp_tool_start","toolName":"web_search"}"#)) // 중복 — 이력 증가 없음
        state.apply(event(#"{"type":"token","token":"답"}"#))

        let texts = state.activityLog.map(\.text)
        XCTAssertEqual(texts.first, "요청을 분석하고 있어요")
        XCTAssertEqual(texts.last, "응답을 작성하고 있어요")
        XCTAssertEqual(texts.count, Set(texts).count, "연속 중복 단계는 이력에 쌓이지 않는다")
    }

    func testAgentTaskProgressUsesStepPreviewWithoutMultilineOutput() {
        var state = ChatStreamState()
        state.apply(event(#"{"type":"agent_task_progress","taskId":"task-1","currentTurn":2,"status":"running","step":{"stepType":"tool_result","toolName":"web_search","preview":"공식 문서를\n확인했어요"}}"#))
        XCTAssertEqual(state.statusText, "공식 문서를 확인했어요")
        XCTAssertEqual(state.activityKind, .agent)
    }

    func testAgentTaskChangeNotificationDoesNotOverwriteActivity() {
        var state = ChatStreamState()
        state.apply(event(#"{"type":"agent_task_progress","taskId":"task-1","currentTurn":2,"status":"running","step":{"stepType":"tool_result","preview":"문서를 읽었어요"}}"#))
        state.apply(event(#"{"type":"agent_task_progress","taskId":"task-1","currentTurn":2,"status":"paused","approvalId":"apv-1","reason":"assigned"}"#))
        XCTAssertEqual(state.statusText, "문서를 읽었어요")
    }

    func testArtifactLifecycleAccumulatesContent() {
        var state = ChatStreamState()
        state.apply(event(#"{"type":"artifact_start","artifact":{"id":"a1","kind":"code","lang":"swift","title":"Sample.swift"}}"#))
        state.apply(event(#"{"type":"artifact_chunk","id":"a1","delta":"let answer = "}"#))
        state.apply(event(#"{"type":"artifact_chunk","id":"a1","delta":"42"}"#))
        XCTAssertEqual(state.artifacts.first?.content, "let answer = 42")
        XCTAssertFalse(state.artifacts.first?.isComplete ?? true)

        state.apply(event(#"{"type":"artifact_end","id":"a1"}"#))
        XCTAssertTrue(state.artifacts.first?.isComplete ?? false)
        XCTAssertEqual(state.statusText, "답변을 정리하고 있어요")
    }

    // 받던 중에 답이 끝나면(중지 · 오류 · 이어받을 것 없음) 받은 데까지로 멈춘다 — 카드가 스피너인 채 눌리지 않던 결함(2026-12-12)
    private func startedArtifact() -> ChatStreamState {
        var state = ChatStreamState()
        state.begin()
        state.apply(event(#"{"type":"artifact_start","artifact":{"id":"a1","kind":"html","lang":"html","title":"보고서"}}"#))
        state.apply(event(#"{"type":"artifact_chunk","id":"a1","delta":"<h1>보고서</h1>"}"#))
        return state
    }

    func testTerminalEventsWithoutDoneCutOpenArtifactToReceivedContent() {
        for terminal in [#"{"type":"aborted"}"#, #"{"type":"error","message":"실패"}"#, #"{"type":"resume_none"}"#] {
            var state = startedArtifact()
            state.apply(event(terminal))
            let artifact = state.artifacts.first
            XCTAssertTrue(state.isDone, terminal)
            XCTAssertTrue(artifact?.isComplete ?? false, "카드가 열린다: \(terminal)")
            XCTAssertTrue(artifact?.isPartial ?? false, "받은 데까지만: \(terminal)")
            XCTAssertEqual(artifact?.content, "<h1>보고서</h1>", terminal)
        }
    }

    func testArtifactFinishedBeforeAbortIsNotPartial() {
        var state = startedArtifact()
        state.apply(event(#"{"type":"artifact_end","id":"a1"}"#))
        state.apply(event(#"{"type":"aborted"}"#))
        XCTAssertTrue(state.artifacts.first?.isComplete ?? false)
        XCTAssertFalse(state.artifacts.first?.isPartial ?? true, "끝까지 받은 것은 그대로")
    }

    func testDoneFinishesArtifactWithoutEnd() {
        var state = startedArtifact()
        state.apply(event(#"{"type":"done","messageId":"m1"}"#))
        XCTAssertTrue(state.artifacts.first?.isComplete ?? false)
        XCTAssertFalse(state.artifacts.first?.isPartial ?? true, "done 은 끊긴 것이 아니다")
    }

    func testConnectionLostCutsAndStreamResumeRestoresUntilReplayedEnd() {
        var state = startedArtifact()
        state.connectionLost()
        XCTAssertTrue(state.artifacts.first?.isComplete ?? false, "끊긴 동안 카드가 열린다")
        XCTAssertTrue(state.artifacts.first?.isPartial ?? false)
        state.connectionLost()
        XCTAssertTrue(state.artifacts.first?.isPartial ?? false, "여러 번 불러도 같다")

        state.apply(event(#"{"type":"stream_resume","content":"","finished":false,"lastSeq":2}"#))
        XCTAssertFalse(state.artifacts.first?.isComplete ?? true, "이어받으면 다시 받는 중")
        XCTAssertFalse(state.artifacts.first?.isPartial ?? true)
        state.apply(event(#"{"type":"artifact_chunk","id":"a1","delta":"<p>끝</p>"}"#))
        state.apply(event(#"{"type":"artifact_end","id":"a1"}"#))
        XCTAssertTrue(state.artifacts.first?.isComplete ?? false)
        XCTAssertFalse(state.artifacts.first?.isPartial ?? true)
        XCTAssertEqual(state.artifacts.first?.content, "<h1>보고서</h1><p>끝</p>")
    }

    func testStreamResumeLeavesFinishedArtifactsFinished() {
        var state = startedArtifact()
        state.apply(event(#"{"type":"artifact_end","id":"a1"}"#))
        state.connectionLost()
        state.apply(event(#"{"type":"stream_resume","content":"","finished":false,"lastSeq":3}"#))
        XCTAssertTrue(state.artifacts.first?.isComplete ?? false, "끊기기 전에 끝난 것은 끝난 그대로")
        XCTAssertFalse(state.artifacts.first?.isPartial ?? true)
    }
}

final class ChatSourcesTests: XCTestCase {
    private func decode(_ json: String) -> WsServerEvent { WsEventDecoder.decode(Data(json.utf8))! }

    func testSearchSourcesEventReplacesListAndBeginClears() {
        var state = ChatStreamState()
        state.begin()
        state.apply(decode(#"{"type":"search_sources","messageId":"m","sources":[{"n":1,"title":"A","url":"https://a.example/x","snippet":"s"}]}"#))
        XCTAssertEqual(state.sources.map(\.n), [1])
        XCTAssertEqual(state.sources.first?.domain, "a.example")
        state.apply(decode(#"{"type":"search_sources","sources":[{"n":1,"title":"B","url":"u","snippet":"","source":"b.example"},{"n":2,"title":"C","url":"u2","snippet":""}]}"#))
        XCTAssertEqual(state.sources.map(\.title), ["B", "C"])
        XCTAssertEqual(state.sources.first?.domain, "b.example")
        state.apply(decode(#"{"type":"search_sources","sources":[]}"#))
        XCTAssertEqual(state.sources.count, 2)
        state.begin()
        XCTAssertTrue(state.sources.isEmpty)
    }

    func testContractRefRoundTrip() {
        let item = ChatSourceItem(n: 3, title: "T", url: "https://x.example", snippet: "s", source: nil)
        XCTAssertEqual(ChatSourceItem(item.contractRef), item)
        let www = ChatSourceItem(n: 4, title: "T", url: "https://www.x.example/a", snippet: "s", source: "label.example")
        XCTAssertEqual(ChatSourceItem(www.contractRef), www)
    }

    /// 2026-12-05 운영 라이브 — 원문 기사 링크(huffingtonpost.kr)인데 출처 목록 도메인만 검색 provider 라벨이었다.
    /// 스트리밍(WS)·저장된 대화(REST) 둘 다 실제 열리는 주소의 도메인을 보인다.
    func testDomainComesFromOpenedUrlNotProviderLabel() {
        let liveUrl = "https://www.huffingtonpost.kr/article/261995"
        var state = ChatStreamState()
        state.begin()
        state.apply(decode(#"{"type":"search_sources","sources":[{"n":86,"title":"철도노조 총파업 예고","url":"https://www.huffingtonpost.kr/article/261995","snippet":"","source":"naver.com"}]}"#))
        XCTAssertEqual(state.sources.first?.url, liveUrl)
        XCTAssertEqual(state.sources.first?.domain, "huffingtonpost.kr")

        let stored = Components.Schemas.SearchSourceRef(n: 86, title: "철도노조 총파업 예고", url: liveUrl, snippet: "", source: "naver.com")
        XCTAssertEqual(ChatSourceItem(stored).domain, "huffingtonpost.kr")
    }

    func testDomainRuleMatchesWebAndServer() {
        func domain(_ url: String, _ source: String? = nil) -> String {
            ChatSourceItem(n: 1, title: "T", url: url, snippet: "", source: source).domain
        }
        XCTAssertEqual(domain("https://WWW.Example.COM/a"), "example.com")
        XCTAssertEqual(domain("https://n.news.example.com/x", "label.example"), "n.news.example.com")
        XCTAssertEqual(domain("http://www2.example.com/"), "www2.example.com")
        // 주소에 호스트가 없으면 source(앱 상대 딥링크의 라벨), 그것도 없으면 주소 그대로
        XCTAssertEqual(domain("/knowledge/s1?doc=d&chunk=c", "사내 규정"), "사내 규정")
        XCTAssertEqual(domain("mailto:a@example.com", "메일"), "메일")
        XCTAssertEqual(domain("not-a-url"), "not-a-url")
    }

    /// 2026-12-05 운영 v1.162.9 라이브 — Google News 기사(칩 65, `… - 조선일보`)의 도메인이 `news.google.com` 이었다.
    /// 서버가 RSS `<source url>` 의 언론사 도메인을 `source` 에 싣는다 — 주소가 중계 호스트일 때만 그것을 보이고, 링크는 그대로다.
    func testRelayUrlShowsPublisherDomainFromSource() {
        let liveUrl = "https://news.google.com/rss/articles/CBMihwFBVV95cUxOZDk3?oc=5"
        var state = ChatStreamState()
        state.begin()
        state.apply(decode(#"{"type":"search_sources","sources":[{"n":65,"title":"尹 ‘평양 무인기 침투’ 2심 - 조선일보","url":"https://news.google.com/rss/articles/CBMihwFBVV95cUxOZDk3?oc=5","snippet":"출처: 조선일보","source":"chosun.com"}]}"#))
        XCTAssertEqual(state.sources.first?.url, liveUrl)
        XCTAssertEqual(state.sources.first?.domain, "chosun.com")

        let stored = Components.Schemas.SearchSourceRef(n: 65, title: "尹 ‘평양 무인기 침투’ 2심 - 조선일보", url: liveUrl, snippet: "", source: "chosun.com")
        let item = ChatSourceItem(stored)
        XCTAssertEqual(item.domain, "chosun.com")
        XCTAssertEqual(ChatSourceItem(item.contractRef), item)
    }

    /// 저장된 옛 대화의 Google News 출처 `source` 는 언론사 이름 글자(이름에 점이 있으면 그 이름)·`news.google.com` — 도메인처럼 보이지 않게 폴백한다.
    /// 중계 호스트가 아닌 주소는 #2287 규칙 그대로(주소 호스트가 먼저). 서버 `relayOriginDomain`·웹 `sourceDomain` 과 같은 입력·같은 결과.
    func testRelayRuleMatchesWebAndServer() {
        func domain(_ url: String, _ source: String? = nil) -> String {
            ChatSourceItem(n: 1, title: "T", url: url, snippet: "", source: source).domain
        }
        let g = "https://news.google.com/rss/articles/CBMi1?oc=5"
        XCTAssertEqual(domain(g, "chosun.com"), "chosun.com")
        XCTAssertEqual(domain(g, "www.hani.co.kr"), "hani.co.kr")
        XCTAssertEqual(domain(g, "조선일보"), "news.google.com")
        XCTAssertEqual(domain(g, "Chosun.com"), "news.google.com")
        XCTAssertEqual(domain(g, "news.google.com"), "news.google.com")
        XCTAssertEqual(domain(g), "news.google.com")
        XCTAssertEqual(domain("https://www.huffingtonpost.kr/article/261995", "naver.com"), "huffingtonpost.kr")
        XCTAssertEqual(domain("https://example.com/a", "chosun.com"), "example.com")
        XCTAssertEqual(ChatSourceItem.relayHosts, ["news.google.com"])
    }
}
