// This file was generated from JSON Schema using quicktype, do not modify it directly.
// To parse the JSON, add this file to your project and do:
//
//   let wsChatEnvelope = try WsChatEnvelope(json)

import Foundation

// MARK: - WsChatEnvelope
public struct WsChatEnvelope: Codable {
    public let event: WsServerEvent?
    public let request: WsChatRequest?

    public enum CodingKeys: String, CodingKey {
        case event = "event"
        case request = "request"
    }

    public init(event: WsServerEvent?, request: WsChatRequest?) {
        self.event = event
        self.request = request
    }
}

// MARK: WsChatEnvelope convenience initializers and mutators

public extension WsChatEnvelope {
    init(data: Data) throws {
        self = try newJSONDecoder().decode(WsChatEnvelope.self, from: data)
    }

    init(_ json: String, using encoding: String.Encoding = .utf8) throws {
        guard let data = json.data(using: encoding) else {
            throw NSError(domain: "JSONDecoding", code: 0, userInfo: nil)
        }
        try self.init(data: data)
    }

    init(fromURL url: URL) throws {
        try self.init(data: try Data(contentsOf: url))
    }

    func with(
        event: WsServerEvent?? = nil,
        request: WsChatRequest?? = nil
    ) -> WsChatEnvelope {
        return WsChatEnvelope(
            event: event ?? self.event,
            request: request ?? self.request
        )
    }

    func jsonData() throws -> Data {
        return try newJSONEncoder().encode(self)
    }

    func jsonString(encoding: String.Encoding = .utf8) throws -> String? {
        return String(data: try self.jsonData(), encoding: encoding)
    }
}

// MARK: - WsServerEvent
public struct WsServerEvent: Codable {
    public let token: String?
    public let type: WsServerEventType
    public let messageID: String?
    /// 도구 호출 요약 — 채팅의 도구 카드가 보여 준다. 결과 전문이 아니라 앞부분(서버가 자름)이다. denied: 승인을 받지 못했거나 정책·서킷이 막아 실행하지
    /// 않은 호출(ok 는 false · preview 는 모델에게 돌려준 거절 글). deniedReason: 승인 거절의 사유 —
    /// chat_approval_decided.reason 과 같은 어휘(user 사람이 거절 · timeout/parked 무응답 · unattended 승인 창을
    /// 띄울 수 없는 클라이언트 · policy_floor 정책 바닥). 시작 알림 없이 이 결과만 온다(durationMs 0). deniedPolicy: 도구 실행
    /// 안에서 정책이나 서킷이 막은 호출의 종류(ToolPolicyDenialKind, circuit 이면 "일시 차단") — 시작 알림 뒤에 온다(그 "실행 중"
    /// 항목을 닫는다). deniedReason 과 함께 실리지 않는다. deniedRetryAfterMs: 서킷 차단(deniedPolicy circuit)에만 —
    /// 막힌 순간 기준 차단이 풀릴 때까지 남은 시간(ms, 0 이상 정수). 받은 시각 기준으로 "약 N분 뒤 다시"를 붙인다. 모르면 없다.
    /// allowedServerKey·allowedServerName: 사용자가 이 대화에서 계속 허용한 외부 서버의 호출 — 묻지 않고 실행했거나, 방금 카드에서
    /// 계속 허용을 골랐다. 허용 취소(DELETE /api/chat/approvals/allowed/:sessionId/:serverKey)에 쓴다.
    public let summary: SummaryUnion?
    public let issues: String?
    public let sessionID: String?
    public let model: String?
    public let buildID: String?
    public let message: String?
    public let captureID: String?
    /// 무응답 만료 시각(epoch ms) — 지나면 거절(timeout)로 끝난다
    public let expiresAt: ExpiresAt?
    public let ttlHours: Double?
    public let payload: Payload?
    /// 아티팩트가 있으면 raw 코드펜스가 placeholder 로 치환된 본문 — 클라가 누적 본문을 이걸로 reset.
    public let cleanedContent: String?
    /// 같은 clientRequestId 의 재전송이라 새 생성 없이 끝냈음(140)
    public let deduplicated: Bool?
    /// 백엔드 실제 페이로드(ws-chat-handler): 스트리밍 완료 시 토큰 메트릭. tokensPerSec 는 toFixed(2) 문자열.
    public let metrics: Metrics?
    /// 작업 게이트 제안 — 이 요청은 여러 단계의 작업(agent-task)으로 처리하는 편이 낫다는 판정 확률. 서버 설정이 on 이고 기준 이상일 때만 온다
    public let taskSuggestion: TaskSuggestion?
    /// 이 스트림의 식별자(F19.11) — 클라이언트 커서가 다르면 새 스트림으로 본다
    public let streamID: String?
    public let content: String?
    public let finished: Bool?
    /// 재생해야 할 이벤트 일부가 링버퍼에서 밀려났음 — 아티팩트는 done.cleanedContent 로 재구성할 것
    public let gap: Bool?
    /// 스냅샷이 반영한 마지막 순번
    public let lastSeq: Double?
    /// 마지막으로 발행한 served_model 값 — 링에서 밀려났어도 답하는 모델을 알 수 있게 스냅샷에 싣는다
    public let servedModel: String?
    public let thinking: String?
    public let t: Double?
    public let sources: [SearchSourceRef]?
    public let count: Double?
    /// 에러 분류(quota_exceeded / api_keys_exhausted / provider code 등)
    public let errorType: String?
    public let keysInCooldown: Double?
    /// 키 쿨다운 해제 시각(ISO) — api_keys_exhausted.
    public let resetTime: String?
    /// 재시도 가능까지 남은 초(quota/키 소진).
    public let retryAfter: Double?
    public let totalKeys: Double?
    public let capabilities: WsServerCapabilities?
    public let data: JSONAny?
    public let agent: Agent?
    public let skillNames: [String]?
    /// 시스템 시드 스킬의 영어 표시 이름(스킬 이름 → 영어) — 사용자·확장 스킬은 없다
    public let skillNamesEn: [String: String]?
    public let toolName: String?
    /// 승인 이관·에스컬레이션·철회 대상 승인 id(HITL 2단계) — 계획 편집 알림엔 없다
    public let approvalID: String?
    /// 승인 카드에 보일 인자 — 비밀 값을 가린 사본(실행은 원래 인자로 한다)
    public let args: [String: JSONAny]?
    /// 이 대화에서 그 서버를 계속 허용할 수 있는가 — true 일 때만 카드가 선택지를 보인다. 고르면 approve 본문에 `allowServerInChat:
    /// true` 를 싣고, 그 뒤 이 대화에서 그 서버의 모든 도구는 승인을 묻지 않는다. 정책이 모든 호출을 묻게 돼 있거나 다른 까닭으로도 묻는 호출이면 없다.
    public let canAllowServer: Bool?
    public let riskClass: ToolRiskClass?
    /// 이 호출이 갈 외부 서버의 표시 이름 — 외부 서버 도구가 아니거나 서버를 찾지 못하면 없다
    public let serverName: String?
    public let decision: Decision?
    /// 승인·계획 변경 알림 사유 — 받은 클라이언트는 승인함(·계획)을 다시 읽는다. "isolation" 은 종료 뒤 worktree 정리
    /// 결과(isolation.outcome)를 알린다 — 받은 쪽은 격리 표시만 갱신한다
    public let reason: ReasonEnum?
    public let resources: [MCPToolResource]?
    public let modeID: String?
    public let progress: Progress?
    public let artifact: ArtifactMeta?
    public let delta: String?
    public let id: String?
    public let currentTurn: Double?
    /// 로컬 실행의 worktree 격리 상태(200) — 시작 때 한 번, 종료 정리 뒤(reason "isolation") 한 번 실린다
    public let isolation: AgentTaskIsolation?
    /// 사용자별 순번(증가) — 재연결 때 `agent_task_resume{afterSeq}` 로 보내면 그 뒤 이벤트만 다시 받는다
    public let seq: Double?
    public let status: String?
    /// 방금 기록된 스텝 요약(4-5 실시간 스트림) — "현재 단계" 라이브 표시용. denial: 실행하지 않은 호출의 거절 표지 — 거절 스텝에만 실린다(카드는
    /// "실패" 대신 "거절됨 · 사유").
    public let step: Step?
    public let taskID: String?
    /// 서버가 이벤트를 낸 시각(epoch ms)
    public let ts: Double?
    /// 멈춘 작업이 기다리는 것 — "device_wait" 는 로컬 기기 연결 대기, "hitl_parked" 는 사용자 답 대기, "browser_takeover"
    /// 는 사용자가 브라우저를 넘겨받음
    public let waitReason: String?

    public enum CodingKeys: String, CodingKey {
        case token = "token"
        case type = "type"
        case messageID = "messageId"
        case summary = "summary"
        case issues = "issues"
        case sessionID = "sessionId"
        case model = "model"
        case buildID = "buildId"
        case message = "message"
        case captureID = "captureId"
        case expiresAt = "expiresAt"
        case ttlHours = "ttlHours"
        case payload = "payload"
        case cleanedContent = "cleanedContent"
        case deduplicated = "deduplicated"
        case metrics = "metrics"
        case taskSuggestion = "taskSuggestion"
        case streamID = "streamId"
        case content = "content"
        case finished = "finished"
        case gap = "gap"
        case lastSeq = "lastSeq"
        case servedModel = "servedModel"
        case thinking = "thinking"
        case t = "t"
        case sources = "sources"
        case count = "count"
        case errorType = "errorType"
        case keysInCooldown = "keysInCooldown"
        case resetTime = "resetTime"
        case retryAfter = "retryAfter"
        case totalKeys = "totalKeys"
        case capabilities = "capabilities"
        case data = "data"
        case agent = "agent"
        case skillNames = "skillNames"
        case skillNamesEn = "skillNamesEn"
        case toolName = "toolName"
        case approvalID = "approvalId"
        case args = "args"
        case canAllowServer = "canAllowServer"
        case riskClass = "riskClass"
        case serverName = "serverName"
        case decision = "decision"
        case reason = "reason"
        case resources = "resources"
        case modeID = "modeId"
        case progress = "progress"
        case artifact = "artifact"
        case delta = "delta"
        case id = "id"
        case currentTurn = "currentTurn"
        case isolation = "isolation"
        case seq = "seq"
        case status = "status"
        case step = "step"
        case taskID = "taskId"
        case ts = "ts"
        case waitReason = "waitReason"
    }

    public init(token: String?, type: WsServerEventType, messageID: String?, summary: SummaryUnion?, issues: String?, sessionID: String?, model: String?, buildID: String?, message: String?, captureID: String?, expiresAt: ExpiresAt?, ttlHours: Double?, payload: Payload?, cleanedContent: String?, deduplicated: Bool?, metrics: Metrics?, taskSuggestion: TaskSuggestion?, streamID: String?, content: String?, finished: Bool?, gap: Bool?, lastSeq: Double?, servedModel: String?, thinking: String?, t: Double?, sources: [SearchSourceRef]?, count: Double?, errorType: String?, keysInCooldown: Double?, resetTime: String?, retryAfter: Double?, totalKeys: Double?, capabilities: WsServerCapabilities?, data: JSONAny?, agent: Agent?, skillNames: [String]?, skillNamesEn: [String: String]?, toolName: String?, approvalID: String?, args: [String: JSONAny]?, canAllowServer: Bool?, riskClass: ToolRiskClass?, serverName: String?, decision: Decision?, reason: ReasonEnum?, resources: [MCPToolResource]?, modeID: String?, progress: Progress?, artifact: ArtifactMeta?, delta: String?, id: String?, currentTurn: Double?, isolation: AgentTaskIsolation?, seq: Double?, status: String?, step: Step?, taskID: String?, ts: Double?, waitReason: String?) {
        self.token = token
        self.type = type
        self.messageID = messageID
        self.summary = summary
        self.issues = issues
        self.sessionID = sessionID
        self.model = model
        self.buildID = buildID
        self.message = message
        self.captureID = captureID
        self.expiresAt = expiresAt
        self.ttlHours = ttlHours
        self.payload = payload
        self.cleanedContent = cleanedContent
        self.deduplicated = deduplicated
        self.metrics = metrics
        self.taskSuggestion = taskSuggestion
        self.streamID = streamID
        self.content = content
        self.finished = finished
        self.gap = gap
        self.lastSeq = lastSeq
        self.servedModel = servedModel
        self.thinking = thinking
        self.t = t
        self.sources = sources
        self.count = count
        self.errorType = errorType
        self.keysInCooldown = keysInCooldown
        self.resetTime = resetTime
        self.retryAfter = retryAfter
        self.totalKeys = totalKeys
        self.capabilities = capabilities
        self.data = data
        self.agent = agent
        self.skillNames = skillNames
        self.skillNamesEn = skillNamesEn
        self.toolName = toolName
        self.approvalID = approvalID
        self.args = args
        self.canAllowServer = canAllowServer
        self.riskClass = riskClass
        self.serverName = serverName
        self.decision = decision
        self.reason = reason
        self.resources = resources
        self.modeID = modeID
        self.progress = progress
        self.artifact = artifact
        self.delta = delta
        self.id = id
        self.currentTurn = currentTurn
        self.isolation = isolation
        self.seq = seq
        self.status = status
        self.step = step
        self.taskID = taskID
        self.ts = ts
        self.waitReason = waitReason
    }
}

// MARK: WsServerEvent convenience initializers and mutators

public extension WsServerEvent {
    init(data: Data) throws {
        self = try newJSONDecoder().decode(WsServerEvent.self, from: data)
    }

    init(_ json: String, using encoding: String.Encoding = .utf8) throws {
        guard let data = json.data(using: encoding) else {
            throw NSError(domain: "JSONDecoding", code: 0, userInfo: nil)
        }
        try self.init(data: data)
    }

    init(fromURL url: URL) throws {
        try self.init(data: try Data(contentsOf: url))
    }

    func with(
        token: String?? = nil,
        type: WsServerEventType? = nil,
        messageID: String?? = nil,
        summary: SummaryUnion?? = nil,
        issues: String?? = nil,
        sessionID: String?? = nil,
        model: String?? = nil,
        buildID: String?? = nil,
        message: String?? = nil,
        captureID: String?? = nil,
        expiresAt: ExpiresAt?? = nil,
        ttlHours: Double?? = nil,
        payload: Payload?? = nil,
        cleanedContent: String?? = nil,
        deduplicated: Bool?? = nil,
        metrics: Metrics?? = nil,
        taskSuggestion: TaskSuggestion?? = nil,
        streamID: String?? = nil,
        content: String?? = nil,
        finished: Bool?? = nil,
        gap: Bool?? = nil,
        lastSeq: Double?? = nil,
        servedModel: String?? = nil,
        thinking: String?? = nil,
        t: Double?? = nil,
        sources: [SearchSourceRef]?? = nil,
        count: Double?? = nil,
        errorType: String?? = nil,
        keysInCooldown: Double?? = nil,
        resetTime: String?? = nil,
        retryAfter: Double?? = nil,
        totalKeys: Double?? = nil,
        capabilities: WsServerCapabilities?? = nil,
        data: JSONAny?? = nil,
        agent: Agent?? = nil,
        skillNames: [String]?? = nil,
        skillNamesEn: [String: String]?? = nil,
        toolName: String?? = nil,
        approvalID: String?? = nil,
        args: [String: JSONAny]?? = nil,
        canAllowServer: Bool?? = nil,
        riskClass: ToolRiskClass?? = nil,
        serverName: String?? = nil,
        decision: Decision?? = nil,
        reason: ReasonEnum?? = nil,
        resources: [MCPToolResource]?? = nil,
        modeID: String?? = nil,
        progress: Progress?? = nil,
        artifact: ArtifactMeta?? = nil,
        delta: String?? = nil,
        id: String?? = nil,
        currentTurn: Double?? = nil,
        isolation: AgentTaskIsolation?? = nil,
        seq: Double?? = nil,
        status: String?? = nil,
        step: Step?? = nil,
        taskID: String?? = nil,
        ts: Double?? = nil,
        waitReason: String?? = nil
    ) -> WsServerEvent {
        return WsServerEvent(
            token: token ?? self.token,
            type: type ?? self.type,
            messageID: messageID ?? self.messageID,
            summary: summary ?? self.summary,
            issues: issues ?? self.issues,
            sessionID: sessionID ?? self.sessionID,
            model: model ?? self.model,
            buildID: buildID ?? self.buildID,
            message: message ?? self.message,
            captureID: captureID ?? self.captureID,
            expiresAt: expiresAt ?? self.expiresAt,
            ttlHours: ttlHours ?? self.ttlHours,
            payload: payload ?? self.payload,
            cleanedContent: cleanedContent ?? self.cleanedContent,
            deduplicated: deduplicated ?? self.deduplicated,
            metrics: metrics ?? self.metrics,
            taskSuggestion: taskSuggestion ?? self.taskSuggestion,
            streamID: streamID ?? self.streamID,
            content: content ?? self.content,
            finished: finished ?? self.finished,
            gap: gap ?? self.gap,
            lastSeq: lastSeq ?? self.lastSeq,
            servedModel: servedModel ?? self.servedModel,
            thinking: thinking ?? self.thinking,
            t: t ?? self.t,
            sources: sources ?? self.sources,
            count: count ?? self.count,
            errorType: errorType ?? self.errorType,
            keysInCooldown: keysInCooldown ?? self.keysInCooldown,
            resetTime: resetTime ?? self.resetTime,
            retryAfter: retryAfter ?? self.retryAfter,
            totalKeys: totalKeys ?? self.totalKeys,
            capabilities: capabilities ?? self.capabilities,
            data: data ?? self.data,
            agent: agent ?? self.agent,
            skillNames: skillNames ?? self.skillNames,
            skillNamesEn: skillNamesEn ?? self.skillNamesEn,
            toolName: toolName ?? self.toolName,
            approvalID: approvalID ?? self.approvalID,
            args: args ?? self.args,
            canAllowServer: canAllowServer ?? self.canAllowServer,
            riskClass: riskClass ?? self.riskClass,
            serverName: serverName ?? self.serverName,
            decision: decision ?? self.decision,
            reason: reason ?? self.reason,
            resources: resources ?? self.resources,
            modeID: modeID ?? self.modeID,
            progress: progress ?? self.progress,
            artifact: artifact ?? self.artifact,
            delta: delta ?? self.delta,
            id: id ?? self.id,
            currentTurn: currentTurn ?? self.currentTurn,
            isolation: isolation ?? self.isolation,
            seq: seq ?? self.seq,
            status: status ?? self.status,
            step: step ?? self.step,
            taskID: taskID ?? self.taskID,
            ts: ts ?? self.ts,
            waitReason: waitReason ?? self.waitReason
        )
    }

    func jsonData() throws -> Data {
        return try newJSONEncoder().encode(self)
    }

    func jsonString(encoding: String.Encoding = .utf8) throws -> String? {
        return String(data: try self.jsonData(), encoding: encoding)
    }
}

// MARK: - Agent
public struct Agent: Codable {
    public let confidence: Double?
    public let emoji: String?
    public let name: String
    /// 영어 표시 이름 — 한국어 외 UI 는 이것을 쓴다(산업·범용 에이전트만, 커스텀 에이전트는 없음)
    public let nameEn: String?
    public let phase: String?
    public let reason: String?
    public let type: String

    public enum CodingKeys: String, CodingKey {
        case confidence = "confidence"
        case emoji = "emoji"
        case name = "name"
        case nameEn = "nameEn"
        case phase = "phase"
        case reason = "reason"
        case type = "type"
    }

    public init(confidence: Double?, emoji: String?, name: String, nameEn: String?, phase: String?, reason: String?, type: String) {
        self.confidence = confidence
        self.emoji = emoji
        self.name = name
        self.nameEn = nameEn
        self.phase = phase
        self.reason = reason
        self.type = type
    }
}

// MARK: Agent convenience initializers and mutators

public extension Agent {
    init(data: Data) throws {
        self = try newJSONDecoder().decode(Agent.self, from: data)
    }

    init(_ json: String, using encoding: String.Encoding = .utf8) throws {
        guard let data = json.data(using: encoding) else {
            throw NSError(domain: "JSONDecoding", code: 0, userInfo: nil)
        }
        try self.init(data: data)
    }

    init(fromURL url: URL) throws {
        try self.init(data: try Data(contentsOf: url))
    }

    func with(
        confidence: Double?? = nil,
        emoji: String?? = nil,
        name: String? = nil,
        nameEn: String?? = nil,
        phase: String?? = nil,
        reason: String?? = nil,
        type: String? = nil
    ) -> Agent {
        return Agent(
            confidence: confidence ?? self.confidence,
            emoji: emoji ?? self.emoji,
            name: name ?? self.name,
            nameEn: nameEn ?? self.nameEn,
            phase: phase ?? self.phase,
            reason: reason ?? self.reason,
            type: type ?? self.type
        )
    }

    func jsonData() throws -> Data {
        return try newJSONEncoder().encode(self)
    }

    func jsonString(encoding: String.Encoding = .utf8) throws -> String? {
        return String(data: try self.jsonData(), encoding: encoding)
    }
}

/// 아티팩트 메타 — 백엔드 llm/artifact-parser.ts ArtifactInfo 와 동일 계약.
// MARK: - ArtifactMeta
public struct ArtifactMeta: Codable {
    public let id: String
    public let kind: String
    public let lang: String?
    public let title: String

    public enum CodingKeys: String, CodingKey {
        case id = "id"
        case kind = "kind"
        case lang = "lang"
        case title = "title"
    }

    public init(id: String, kind: String, lang: String?, title: String) {
        self.id = id
        self.kind = kind
        self.lang = lang
        self.title = title
    }
}

// MARK: ArtifactMeta convenience initializers and mutators

public extension ArtifactMeta {
    init(data: Data) throws {
        self = try newJSONDecoder().decode(ArtifactMeta.self, from: data)
    }

    init(_ json: String, using encoding: String.Encoding = .utf8) throws {
        guard let data = json.data(using: encoding) else {
            throw NSError(domain: "JSONDecoding", code: 0, userInfo: nil)
        }
        try self.init(data: data)
    }

    init(fromURL url: URL) throws {
        try self.init(data: try Data(contentsOf: url))
    }

    func with(
        id: String? = nil,
        kind: String? = nil,
        lang: String?? = nil,
        title: String? = nil
    ) -> ArtifactMeta {
        return ArtifactMeta(
            id: id ?? self.id,
            kind: kind ?? self.kind,
            lang: lang ?? self.lang,
            title: title ?? self.title
        )
    }

    func jsonData() throws -> Data {
        return try newJSONEncoder().encode(self)
    }

    func jsonString(encoding: String.Encoding = .utf8) throws -> String? {
        return String(data: try self.jsonData(), encoding: encoding)
    }
}

/// init 의 서버 기능 — 연결마다 온다. 구 서버는 필드가 없다(지원하지 않음으로 본다).
// MARK: - WsServerCapabilities
public struct WsServerCapabilities: Codable {
    /// chat 의 클라이언트 streamId 와 `resume{exact:true}` 를 지원한다
    public let exactResume: Bool?

    public enum CodingKeys: String, CodingKey {
        case exactResume = "exactResume"
    }

    public init(exactResume: Bool?) {
        self.exactResume = exactResume
    }
}

// MARK: WsServerCapabilities convenience initializers and mutators

public extension WsServerCapabilities {
    init(data: Data) throws {
        self = try newJSONDecoder().decode(WsServerCapabilities.self, from: data)
    }

    init(_ json: String, using encoding: String.Encoding = .utf8) throws {
        guard let data = json.data(using: encoding) else {
            throw NSError(domain: "JSONDecoding", code: 0, userInfo: nil)
        }
        try self.init(data: data)
    }

    init(fromURL url: URL) throws {
        try self.init(data: try Data(contentsOf: url))
    }

    func with(
        exactResume: Bool?? = nil
    ) -> WsServerCapabilities {
        return WsServerCapabilities(
            exactResume: exactResume ?? self.exactResume
        )
    }

    func jsonData() throws -> Data {
        return try newJSONEncoder().encode(self)
    }

    func jsonString(encoding: String.Encoding = .utf8) throws -> String? {
        return String(data: try self.jsonData(), encoding: encoding)
    }
}

public enum Decision: String, Codable {
    case approved = "approved"
    case rejected = "rejected"
}

public enum ExpiresAt: Codable {
    case double(Double)
    case string(String)

    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if let x = try? container.decode(Double.self) {
            self = .double(x)
            return
        }
        if let x = try? container.decode(String.self) {
            self = .string(x)
            return
        }
        throw DecodingError.typeMismatch(ExpiresAt.self, DecodingError.Context(codingPath: decoder.codingPath, debugDescription: "Wrong type for ExpiresAt"))
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .double(let x):
            try container.encode(x)
        case .string(let x):
            try container.encode(x)
        }
    }
}

/// 로컬 실행의 worktree 격리 상태(200) — 시작 때 한 번, 종료 정리 뒤(reason "isolation") 한 번 실린다
///
/// 에이전트 작업의 worktree 격리 상태 계약 (200, 2026-11-16).
///
/// 로컬 실행(로컬 브리지)에서 서버가 작업 시작 때 정해 `agent_tasks.isolation` 에 남기고, 작업 응답 (`GET
/// /api/agent-tasks/:id` 의 `task.isolation`)과 진행 이벤트(`agent_task_progress.isolation`)로 내려준다.
/// 화면은 값 → 문구 대응만 한다. NULL·없음 = 해당 없음(샌드박스 실행, 옛 행).
///
/// worktree : 작업 폴더(`worktreeRel`, 실행 폴더(연결 폴더 + folder_rel) 기준 상대경로)·브랜치에서 격리
/// 실행.              rootRel 은 같은 작업 폴더의 연결 폴더 기준 상대경로(folder_rel + worktreeRel) — 화면이 위치를 그릴
/// 때 쓴다(옛 행에는 없다).              outcome 은 작업이 끝난 뒤(종료 상태에서만) 정리 결과 — kept = 변경이 남아 보존,
/// removed = 변경 없어 정리.              ignoredOnly 는 kept 일 때만 — git 이 무시하는 파일만 남아 보존했다(기기가 알려
/// 준 경우만, 2026-11-18).   direct   : 격리 없이 연결 폴더에서 직접 작업. reason —              not_repo =
/// git 저장소가 아님, disabled = 서버 설정으로 꺼짐, unavailable = 격리를 시도했으나 실패.
// MARK: - AgentTaskIsolation
public struct AgentTaskIsolation: Codable {
    public let branch: String?
    public let ignoredOnly: Bool?
    public let outcome: AgentTaskIsolationOutcome?
    /// 연결 폴더 기준 작업 폴더 상대경로(folder_rel + worktreeRel). 옛 행에는 없다
    public let rootRel: String?
    public let state: AgentTaskIsolationState
    public let worktreeRel: String?
    public let reason: AgentTaskIsolationDirectReason?

    public enum CodingKeys: String, CodingKey {
        case branch = "branch"
        case ignoredOnly = "ignoredOnly"
        case outcome = "outcome"
        case rootRel = "rootRel"
        case state = "state"
        case worktreeRel = "worktreeRel"
        case reason = "reason"
    }

    public init(branch: String?, ignoredOnly: Bool?, outcome: AgentTaskIsolationOutcome?, rootRel: String?, state: AgentTaskIsolationState, worktreeRel: String?, reason: AgentTaskIsolationDirectReason?) {
        self.branch = branch
        self.ignoredOnly = ignoredOnly
        self.outcome = outcome
        self.rootRel = rootRel
        self.state = state
        self.worktreeRel = worktreeRel
        self.reason = reason
    }
}

// MARK: AgentTaskIsolation convenience initializers and mutators

public extension AgentTaskIsolation {
    init(data: Data) throws {
        self = try newJSONDecoder().decode(AgentTaskIsolation.self, from: data)
    }

    init(_ json: String, using encoding: String.Encoding = .utf8) throws {
        guard let data = json.data(using: encoding) else {
            throw NSError(domain: "JSONDecoding", code: 0, userInfo: nil)
        }
        try self.init(data: data)
    }

    init(fromURL url: URL) throws {
        try self.init(data: try Data(contentsOf: url))
    }

    func with(
        branch: String?? = nil,
        ignoredOnly: Bool?? = nil,
        outcome: AgentTaskIsolationOutcome?? = nil,
        rootRel: String?? = nil,
        state: AgentTaskIsolationState? = nil,
        worktreeRel: String?? = nil,
        reason: AgentTaskIsolationDirectReason?? = nil
    ) -> AgentTaskIsolation {
        return AgentTaskIsolation(
            branch: branch ?? self.branch,
            ignoredOnly: ignoredOnly ?? self.ignoredOnly,
            outcome: outcome ?? self.outcome,
            rootRel: rootRel ?? self.rootRel,
            state: state ?? self.state,
            worktreeRel: worktreeRel ?? self.worktreeRel,
            reason: reason ?? self.reason
        )
    }

    func jsonData() throws -> Data {
        return try newJSONEncoder().encode(self)
    }

    func jsonString(encoding: String.Encoding = .utf8) throws -> String? {
        return String(data: try self.jsonData(), encoding: encoding)
    }
}

/// worktree 정리 결과 — kept = 변경이 남아 보존, removed = 변경 없어 정리.
public enum AgentTaskIsolationOutcome: String, Codable {
    case kept = "kept"
    case removed = "removed"
}

/// 직접 실행 사유 — not_repo = git 저장소 아님, disabled = 서버 설정으로 꺼짐, unavailable = 격리 시도 실패.
public enum AgentTaskIsolationDirectReason: String, Codable {
    case disabled = "disabled"
    case notRepo = "not_repo"
    case unavailable = "unavailable"
}

/// 격리 실행 상태 값.
///
/// 격리 없이 직접 실행한 상태 값.
public enum AgentTaskIsolationState: String, Codable {
    case direct = "direct"
    case worktree = "worktree"
}

/// 백엔드 실제 페이로드(ws-chat-handler): 스트리밍 완료 시 토큰 메트릭. tokensPerSec 는 toFixed(2) 문자열.
// MARK: - Metrics
public struct Metrics: Codable {
    public let tokenCount: Double
    public let tokensPerSEC: String

    public enum CodingKeys: String, CodingKey {
        case tokenCount = "tokenCount"
        case tokensPerSEC = "tokensPerSec"
    }

    public init(tokenCount: Double, tokensPerSEC: String) {
        self.tokenCount = tokenCount
        self.tokensPerSEC = tokensPerSEC
    }
}

// MARK: Metrics convenience initializers and mutators

public extension Metrics {
    init(data: Data) throws {
        self = try newJSONDecoder().decode(Metrics.self, from: data)
    }

    init(_ json: String, using encoding: String.Encoding = .utf8) throws {
        guard let data = json.data(using: encoding) else {
            throw NSError(domain: "JSONDecoding", code: 0, userInfo: nil)
        }
        try self.init(data: data)
    }

    init(fromURL url: URL) throws {
        try self.init(data: try Data(contentsOf: url))
    }

    func with(
        tokenCount: Double? = nil,
        tokensPerSEC: String? = nil
    ) -> Metrics {
        return Metrics(
            tokenCount: tokenCount ?? self.tokenCount,
            tokensPerSEC: tokensPerSEC ?? self.tokensPerSEC
        )
    }

    func jsonData() throws -> Data {
        return try newJSONEncoder().encode(self)
    }

    func jsonString(encoding: String.Encoding = .utf8) throws -> String? {
        return String(data: try self.jsonData(), encoding: encoding)
    }
}

// MARK: - Payload
public struct Payload: Codable {
    public let message: String
    public let metadata: [String: JSONAny]?
    public let type: String

    public enum CodingKeys: String, CodingKey {
        case message = "message"
        case metadata = "metadata"
        case type = "type"
    }

    public init(message: String, metadata: [String: JSONAny]?, type: String) {
        self.message = message
        self.metadata = metadata
        self.type = type
    }
}

// MARK: Payload convenience initializers and mutators

public extension Payload {
    init(data: Data) throws {
        self = try newJSONDecoder().decode(Payload.self, from: data)
    }

    init(_ json: String, using encoding: String.Encoding = .utf8) throws {
        guard let data = json.data(using: encoding) else {
            throw NSError(domain: "JSONDecoding", code: 0, userInfo: nil)
        }
        try self.init(data: data)
    }

    init(fromURL url: URL) throws {
        try self.init(data: try Data(contentsOf: url))
    }

    func with(
        message: String? = nil,
        metadata: [String: JSONAny]?? = nil,
        type: String? = nil
    ) -> Payload {
        return Payload(
            message: message ?? self.message,
            metadata: metadata ?? self.metadata,
            type: type ?? self.type
        )
    }

    func jsonData() throws -> Data {
        return try newJSONEncoder().encode(self)
    }

    func jsonString(encoding: String.Encoding = .utf8) throws -> String? {
        return String(data: try self.jsonData(), encoding: encoding)
    }
}

public enum Progress: Codable {
    case anythingMap([String: JSONAny])
    case double(Double)

    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if let x = try? container.decode(Double.self) {
            self = .double(x)
            return
        }
        if let x = try? container.decode([String: JSONAny].self) {
            self = .anythingMap(x)
            return
        }
        throw DecodingError.typeMismatch(Progress.self, DecodingError.Context(codingPath: decoder.codingPath, debugDescription: "Wrong type for Progress"))
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .anythingMap(let x):
            try container.encode(x)
        case .double(let x):
            try container.encode(x)
        }
    }
}

/// 승인 거절 사유 — 백엔드 approval-gate 의 ApprovalRejectReason 과 같은 값(user: 사람이 거절, timeout: 무응답 만료,
/// abort: 요청 중단 등).
///
/// 승인·계획 변경 알림 사유 — 받은 클라이언트는 승인함(·계획)을 다시 읽는다. "isolation" 은 종료 뒤 worktree 정리
/// 결과(isolation.outcome)를 알린다 — 받은 쪽은 격리 표시만 갱신한다
public enum ReasonEnum: String, Codable {
    case abort = "abort"
    case assigned = "assigned"
    case escalated = "escalated"
    case isolation = "isolation"
    case parked = "parked"
    case planEdited = "plan_edited"
    case policyFloor = "policy_floor"
    case revoked = "revoked"
    case timeout = "timeout"
    case unattended = "unattended"
    case user = "user"
}

/// MCP 도구 결과의 resource content (백엔드 external-tool-exec 가 추출해 emit).
// MARK: - MCPToolResource
public struct MCPToolResource: Codable {
    public let mimeType: String?
    public let text: String?
    public let uri: String

    public enum CodingKeys: String, CodingKey {
        case mimeType = "mimeType"
        case text = "text"
        case uri = "uri"
    }

    public init(mimeType: String?, text: String?, uri: String) {
        self.mimeType = mimeType
        self.text = text
        self.uri = uri
    }
}

// MARK: MCPToolResource convenience initializers and mutators

public extension MCPToolResource {
    init(data: Data) throws {
        self = try newJSONDecoder().decode(MCPToolResource.self, from: data)
    }

    init(_ json: String, using encoding: String.Encoding = .utf8) throws {
        guard let data = json.data(using: encoding) else {
            throw NSError(domain: "JSONDecoding", code: 0, userInfo: nil)
        }
        try self.init(data: data)
    }

    init(fromURL url: URL) throws {
        try self.init(data: try Data(contentsOf: url))
    }

    func with(
        mimeType: String?? = nil,
        text: String?? = nil,
        uri: String? = nil
    ) -> MCPToolResource {
        return MCPToolResource(
            mimeType: mimeType ?? self.mimeType,
            text: text ?? self.text,
            uri: uri ?? self.uri
        )
    }

    func jsonData() throws -> Data {
        return try newJSONEncoder().encode(self)
    }

    func jsonString(encoding: String.Encoding = .utf8) throws -> String? {
        return String(data: try self.jsonData(), encoding: encoding)
    }
}

/// 도구 위험 등급 — 승인 카드가 "왜 승인이 필요한지"를 보여 주는 근거. 백엔드 config/tool-policy 의 ToolRiskClass 와 같은 값.
public enum ToolRiskClass: String, Codable {
    case control = "control"
    case destructive = "destructive"
    case exec = "exec"
    case external = "external"
    case network = "network"
    case read = "read"
    case write = "write"
}

/// 웹검색 구조화 출처(F19.4) — 본문 [N] 인용과 같은 번호. 서버 formatSearchSources 와 같은 순서·캡
// MARK: - SearchSourceRef
public struct SearchSourceRef: Codable {
    public let n: Double
    public let snippet: String
    /// 결과 도메인(표시용)
    public let source: String?
    public let title: String
    public let url: String

    public enum CodingKeys: String, CodingKey {
        case n = "n"
        case snippet = "snippet"
        case source = "source"
        case title = "title"
        case url = "url"
    }

    public init(n: Double, snippet: String, source: String?, title: String, url: String) {
        self.n = n
        self.snippet = snippet
        self.source = source
        self.title = title
        self.url = url
    }
}

// MARK: SearchSourceRef convenience initializers and mutators

public extension SearchSourceRef {
    init(data: Data) throws {
        self = try newJSONDecoder().decode(SearchSourceRef.self, from: data)
    }

    init(_ json: String, using encoding: String.Encoding = .utf8) throws {
        guard let data = json.data(using: encoding) else {
            throw NSError(domain: "JSONDecoding", code: 0, userInfo: nil)
        }
        try self.init(data: data)
    }

    init(fromURL url: URL) throws {
        try self.init(data: try Data(contentsOf: url))
    }

    func with(
        n: Double? = nil,
        snippet: String? = nil,
        source: String?? = nil,
        title: String? = nil,
        url: String? = nil
    ) -> SearchSourceRef {
        return SearchSourceRef(
            n: n ?? self.n,
            snippet: snippet ?? self.snippet,
            source: source ?? self.source,
            title: title ?? self.title,
            url: url ?? self.url
        )
    }

    func jsonData() throws -> Data {
        return try newJSONEncoder().encode(self)
    }

    func jsonString(encoding: String.Encoding = .utf8) throws -> String? {
        return String(data: try self.jsonData(), encoding: encoding)
    }
}

/// 방금 기록된 스텝 요약(4-5 실시간 스트림) — "현재 단계" 라이브 표시용. denial: 실행하지 않은 호출의 거절 표지 — 거절 스텝에만 실린다(카드는
/// "실패" 대신 "거절됨 · 사유").
// MARK: - Step
public struct Step: Codable {
    public let denial: AgentTaskStepDenial?
    public let preview: String?
    public let stepType: String
    public let toolName: String?

    public enum CodingKeys: String, CodingKey {
        case denial = "denial"
        case preview = "preview"
        case stepType = "stepType"
        case toolName = "toolName"
    }

    public init(denial: AgentTaskStepDenial?, preview: String?, stepType: String, toolName: String?) {
        self.denial = denial
        self.preview = preview
        self.stepType = stepType
        self.toolName = toolName
    }
}

// MARK: Step convenience initializers and mutators

public extension Step {
    init(data: Data) throws {
        self = try newJSONDecoder().decode(Step.self, from: data)
    }

    init(_ json: String, using encoding: String.Encoding = .utf8) throws {
        guard let data = json.data(using: encoding) else {
            throw NSError(domain: "JSONDecoding", code: 0, userInfo: nil)
        }
        try self.init(data: data)
    }

    init(fromURL url: URL) throws {
        try self.init(data: try Data(contentsOf: url))
    }

    func with(
        denial: AgentTaskStepDenial?? = nil,
        preview: String?? = nil,
        stepType: String? = nil,
        toolName: String?? = nil
    ) -> Step {
        return Step(
            denial: denial ?? self.denial,
            preview: preview ?? self.preview,
            stepType: stepType ?? self.stepType,
            toolName: toolName ?? self.toolName
        )
    }

    func jsonData() throws -> Data {
        return try newJSONEncoder().encode(self)
    }

    func jsonString(encoding: String.Encoding = .utf8) throws -> String? {
        return String(data: try self.jsonData(), encoding: encoding)
    }
}

/// 에이전트 작업 스텝의 거절 표지 — 도구 호출을 실행하지 않은 까닭(백엔드 agent-task/step-denial 과 같은 값, 스텝의 denial 칸).
/// 어휘는 채팅 도구 카드 요약(mcp_tool_result.summary)과 같고 둘 중 하나만 실린다: deniedReason: 승인을 받지 못했다(사람의
/// 거절·무응답 만료·승인 창 없음·정책 바닥, 중단은 싣지 않는다) · deniedPolicy: 도구 실행 안에서 정책이나 서킷이 막았다(종류 — circuit
/// 이면 "일시 차단"). 거절한 자리가 싣는다 — 일반 실패·성공·옛 스텝에는 없다. deniedRetryAfterMs: 서킷 차단(deniedPolicy
/// circuit)에만 — 막힌 순간 기준 차단이 풀릴 때까지 남은 시간(ms, 0 이상 정수). 스텝은 나중에 다시 열리므로 화면은 스텝 기록
/// 시각(created_at, 진행 알림은 ts) + 이 값으로 지금 기준 남은 시간을 셈하고, 지났으면 시간을 보이지 않는다. 모르면 없다.
// MARK: - AgentTaskStepDenial
public struct AgentTaskStepDenial: Codable {
    public let deniedReason: DeniedReasonEnum?
    public let deniedPolicy: ToolPolicyDenialKind?
    public let deniedRetryAfterMS: Double?

    public enum CodingKeys: String, CodingKey {
        case deniedReason = "deniedReason"
        case deniedPolicy = "deniedPolicy"
        case deniedRetryAfterMS = "deniedRetryAfterMs"
    }

    public init(deniedReason: DeniedReasonEnum?, deniedPolicy: ToolPolicyDenialKind?, deniedRetryAfterMS: Double?) {
        self.deniedReason = deniedReason
        self.deniedPolicy = deniedPolicy
        self.deniedRetryAfterMS = deniedRetryAfterMS
    }
}

// MARK: AgentTaskStepDenial convenience initializers and mutators

public extension AgentTaskStepDenial {
    init(data: Data) throws {
        self = try newJSONDecoder().decode(AgentTaskStepDenial.self, from: data)
    }

    init(_ json: String, using encoding: String.Encoding = .utf8) throws {
        guard let data = json.data(using: encoding) else {
            throw NSError(domain: "JSONDecoding", code: 0, userInfo: nil)
        }
        try self.init(data: data)
    }

    init(fromURL url: URL) throws {
        try self.init(data: try Data(contentsOf: url))
    }

    func with(
        deniedReason: DeniedReasonEnum?? = nil,
        deniedPolicy: ToolPolicyDenialKind?? = nil,
        deniedRetryAfterMS: Double?? = nil
    ) -> AgentTaskStepDenial {
        return AgentTaskStepDenial(
            deniedReason: deniedReason ?? self.deniedReason,
            deniedPolicy: deniedPolicy ?? self.deniedPolicy,
            deniedRetryAfterMS: deniedRetryAfterMS ?? self.deniedRetryAfterMS
        )
    }

    func jsonData() throws -> Data {
        return try newJSONEncoder().encode(self)
    }

    func jsonString(encoding: String.Encoding = .utf8) throws -> String? {
        return String(data: try self.jsonData(), encoding: encoding)
    }
}

/// 도구 실행 안에서 정책이나 서킷이 막아 실행하지 않은 호출의 종류 — 백엔드 tool-contract 의 ToolPolicyDenialKind 와 같은 값.
/// role: 역할 게이트 · hook: 정책 훅 · egress: 반출 관문(내부 전용 작업) · args: 위험 인자·작업 폴더 밖 경로 인자 · ssrf:
/// SSRF 가드에 막힌 주소 · circuit: 서킷 차단(같은 도구가 반복 실패해 잠시 막았다 — 정책 거절이 아니라 잠시 뒤 풀린다, 화면은 "일시 차단").
public enum ToolPolicyDenialKind: String, Codable {
    case args = "args"
    case circuit = "circuit"
    case egress = "egress"
    case hook = "hook"
    case role = "role"
    case ssrf = "ssrf"
}

/// 승인 거절 사유 — 백엔드 approval-gate 의 ApprovalRejectReason 과 같은 값(user: 사람이 거절, timeout: 무응답 만료,
/// abort: 요청 중단 등).
public enum DeniedReasonEnum: String, Codable {
    case abort = "abort"
    case parked = "parked"
    case policyFloor = "policy_floor"
    case timeout = "timeout"
    case unattended = "unattended"
    case user = "user"
}

public enum SummaryUnion: Codable {
    case string(String)
    case summaryClass(SummaryClass)

    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if let x = try? container.decode(String.self) {
            self = .string(x)
            return
        }
        if let x = try? container.decode(SummaryClass.self) {
            self = .summaryClass(x)
            return
        }
        throw DecodingError.typeMismatch(SummaryUnion.self, DecodingError.Context(codingPath: decoder.codingPath, debugDescription: "Wrong type for SummaryUnion"))
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .string(let x):
            try container.encode(x)
        case .summaryClass(let x):
            try container.encode(x)
        }
    }
}

/// 도구 호출 요약 — 채팅의 도구 카드가 보여 준다. 결과 전문이 아니라 앞부분(서버가 자름)이다. denied: 승인을 받지 못했거나 정책·서킷이 막아 실행하지
/// 않은 호출(ok 는 false · preview 는 모델에게 돌려준 거절 글). deniedReason: 승인 거절의 사유 —
/// chat_approval_decided.reason 과 같은 어휘(user 사람이 거절 · timeout/parked 무응답 · unattended 승인 창을
/// 띄울 수 없는 클라이언트 · policy_floor 정책 바닥). 시작 알림 없이 이 결과만 온다(durationMs 0). deniedPolicy: 도구 실행
/// 안에서 정책이나 서킷이 막은 호출의 종류(ToolPolicyDenialKind, circuit 이면 "일시 차단") — 시작 알림 뒤에 온다(그 "실행 중"
/// 항목을 닫는다). deniedReason 과 함께 실리지 않는다. deniedRetryAfterMs: 서킷 차단(deniedPolicy circuit)에만 —
/// 막힌 순간 기준 차단이 풀릴 때까지 남은 시간(ms, 0 이상 정수). 받은 시각 기준으로 "약 N분 뒤 다시"를 붙인다. 모르면 없다.
/// allowedServerKey·allowedServerName: 사용자가 이 대화에서 계속 허용한 외부 서버의 호출 — 묻지 않고 실행했거나, 방금 카드에서
/// 계속 허용을 골랐다. 허용 취소(DELETE /api/chat/approvals/allowed/:sessionId/:serverKey)에 쓴다.
// MARK: - SummaryClass
public struct SummaryClass: Codable {
    public let allowedServerKey: String?
    public let allowedServerName: String?
    public let args: String?
    public let denied: Bool?
    public let deniedPolicy: ToolPolicyDenialKind?
    public let deniedReason: DeniedReasonEnum?
    public let deniedRetryAfterMS: Double?
    public let durationMS: Double
    public let ok: Bool
    public let preview: String?

    public enum CodingKeys: String, CodingKey {
        case allowedServerKey = "allowedServerKey"
        case allowedServerName = "allowedServerName"
        case args = "args"
        case denied = "denied"
        case deniedPolicy = "deniedPolicy"
        case deniedReason = "deniedReason"
        case deniedRetryAfterMS = "deniedRetryAfterMs"
        case durationMS = "durationMs"
        case ok = "ok"
        case preview = "preview"
    }

    public init(allowedServerKey: String?, allowedServerName: String?, args: String?, denied: Bool?, deniedPolicy: ToolPolicyDenialKind?, deniedReason: DeniedReasonEnum?, deniedRetryAfterMS: Double?, durationMS: Double, ok: Bool, preview: String?) {
        self.allowedServerKey = allowedServerKey
        self.allowedServerName = allowedServerName
        self.args = args
        self.denied = denied
        self.deniedPolicy = deniedPolicy
        self.deniedReason = deniedReason
        self.deniedRetryAfterMS = deniedRetryAfterMS
        self.durationMS = durationMS
        self.ok = ok
        self.preview = preview
    }
}

// MARK: SummaryClass convenience initializers and mutators

public extension SummaryClass {
    init(data: Data) throws {
        self = try newJSONDecoder().decode(SummaryClass.self, from: data)
    }

    init(_ json: String, using encoding: String.Encoding = .utf8) throws {
        guard let data = json.data(using: encoding) else {
            throw NSError(domain: "JSONDecoding", code: 0, userInfo: nil)
        }
        try self.init(data: data)
    }

    init(fromURL url: URL) throws {
        try self.init(data: try Data(contentsOf: url))
    }

    func with(
        allowedServerKey: String?? = nil,
        allowedServerName: String?? = nil,
        args: String?? = nil,
        denied: Bool?? = nil,
        deniedPolicy: ToolPolicyDenialKind?? = nil,
        deniedReason: DeniedReasonEnum?? = nil,
        deniedRetryAfterMS: Double?? = nil,
        durationMS: Double? = nil,
        ok: Bool? = nil,
        preview: String?? = nil
    ) -> SummaryClass {
        return SummaryClass(
            allowedServerKey: allowedServerKey ?? self.allowedServerKey,
            allowedServerName: allowedServerName ?? self.allowedServerName,
            args: args ?? self.args,
            denied: denied ?? self.denied,
            deniedPolicy: deniedPolicy ?? self.deniedPolicy,
            deniedReason: deniedReason ?? self.deniedReason,
            deniedRetryAfterMS: deniedRetryAfterMS ?? self.deniedRetryAfterMS,
            durationMS: durationMS ?? self.durationMS,
            ok: ok ?? self.ok,
            preview: preview ?? self.preview
        )
    }

    func jsonData() throws -> Data {
        return try newJSONEncoder().encode(self)
    }

    func jsonString(encoding: String.Encoding = .utf8) throws -> String? {
        return String(data: try self.jsonData(), encoding: encoding)
    }
}

/// 작업 게이트 제안 — 이 요청은 여러 단계의 작업(agent-task)으로 처리하는 편이 낫다는 판정 확률. 서버 설정이 on 이고 기준 이상일 때만 온다
// MARK: - TaskSuggestion
public struct TaskSuggestion: Codable {
    public let pTrue: Double

    public enum CodingKeys: String, CodingKey {
        case pTrue = "pTrue"
    }

    public init(pTrue: Double) {
        self.pTrue = pTrue
    }
}

// MARK: TaskSuggestion convenience initializers and mutators

public extension TaskSuggestion {
    init(data: Data) throws {
        self = try newJSONDecoder().decode(TaskSuggestion.self, from: data)
    }

    init(_ json: String, using encoding: String.Encoding = .utf8) throws {
        guard let data = json.data(using: encoding) else {
            throw NSError(domain: "JSONDecoding", code: 0, userInfo: nil)
        }
        try self.init(data: data)
    }

    init(fromURL url: URL) throws {
        try self.init(data: try Data(contentsOf: url))
    }

    func with(
        pTrue: Double? = nil
    ) -> TaskSuggestion {
        return TaskSuggestion(
            pTrue: pTrue ?? self.pTrue
        )
    }

    func jsonData() throws -> Data {
        return try newJSONEncoder().encode(self)
    }

    func jsonString(encoding: String.Encoding = .utf8) throws -> String? {
        return String(data: try self.jsonData(), encoding: encoding)
    }
}

public enum WsServerEventType: String, Codable {
    case aborted = "aborted"
    case agentSelected = "agent_selected"
    case agentTaskProgress = "agent_task_progress"
    case agentTaskResync = "agent_task_resync"
    case answerVerification = "answer_verification"
    case artifactChunk = "artifact_chunk"
    case artifactEnd = "artifact_end"
    case artifactStart = "artifact_start"
    case buildID = "build_id"
    case chatApprovalDecided = "chat_approval_decided"
    case chatApprovalPending = "chat_approval_pending"
    case chatModeProgress = "chat_mode_progress"
    case debugRetained = "debug_retained"
    case done = "done"
    case error = "error"
    case mcpToolResult = "mcp_tool_result"
    case mcpToolStart = "mcp_tool_start"
    case pong = "pong"
    case resumeNone = "resume_none"
    case searchCount = "search_count"
    case searchSources = "search_sources"
    case servedModel = "served_model"
    case sessionCreated = "session_created"
    case skillsActivated = "skills_activated"
    case streamResume = "stream_resume"
    case systemEvent = "system_event"
    case thinking = "thinking"
    case thinkingSummary = "thinking_summary"
    case token = "token"
    case tokenWarning = "token_warning"
    case typeInit = "init"
}

// MARK: - WsChatRequest
public struct WsChatRequest: Codable {
    /// Browser-scoped anonymous owner id for guest sessions.
    public let anonSessionID: String?
    /// 채팅 도구 승인 카드를 그리는 클라이언트(W3 S3) — true 일 때만 서버가 승인이 필요한 도구 호출에서 `chat_approval_pending` 을
    /// 보내고 결정을 기다린다. 미지정이면(카드를 못 그리는 클라이언트) 그런 호출은 기다리지 않고 거절된다.
    public let approvalCards: Bool?
    /// 아티팩트 모드 — ON 이면 모델이 <artifact> 산출물을 생성하도록 유도
    public let artifactMode: Bool?
    /// 클라이언트 표면 — 좁은 화면(모바일 네이티브)에 맞는 답변 형식을 요청할 때 'ios'. 미지정은 기존 동작(데스크톱 기준). 서버는 이 값으로
    /// answer-format 에 화면 폭 지시를 덧붙일 뿐, 내용/기능 분기는 하지 않는다.
    public let client: Client?
    /// 클라이언트 발급 멱등 키(140) — 같은 id 재전송은 새 생성 없이 이전 messageId 로 done 만 다시 온다
    public let clientRequestID: String?
    /// 통합(add-on)별 외부 컨텍스트 참조 — add-on id → 참조. 컴포저의 컨텍스트 선택기가 보낸다(백엔드가 LLM 전용 채널에 접두 주입)
    public let contextRefs: [String: ContextRef]?
    public let enabledTools: [String: Bool]?
    /// 첨부 텍스트 파일 — 백엔드가 fileContext 채널로 LLM 에 주입
    public let files: [WsAttachedFile]?
    /// images: 이전 턴의 이미지(data URL, 또는 다시 연 대화의 저장 이미지 경로 — 서버가 요청 세션의 것만 읽어 싣는다) — 멀티턴 vision 용,
    /// 요청 전체 data URL 수는 images 와 합쳐 MAX_IMAGES 이하(경로는 세지 않는다)
    public let history: [History]?
    /// 이미지 생성 모드 — ON 이면 메시지를 프롬프트로 이미지를 직접 생성
    public let imageMode: Bool?
    public let images: [String]?
    /// 비교 모드(두 모델 동시 답변) 패널 식별자. 같은 사용자의 스트림 키에 접미사로 붙어 레인별로 독립 스트림을 가진다. 형식
    /// `^[a-z0-9_-]{1,16}$`, 그 외는 무시(레인 없음). (2026-09-09)
    public let lane: String?
    /// 개인정보: false 면 메모리 학습 비활성 (saveHistory 와 독립). 기본 true
    public let memoryLearning: Bool?
    public let message: String
    public let model: String?
    /// 켜진 채팅 모드(add-on) — add-on id → true. 서버가 일반 채팅 대신 그 모드로 턴을 처리한다
    public let modes: [String: Bool]?
    /// 개인정보: false 면 백엔드가 대화 기록 저장을 생략 (설정 페이지 토글). 기본 true
    public let saveHistory: Bool?
    public let sessionID: String?
    /// 이 생성의 이어받기 식별자를 클라이언트가 정한다(UUID v4, 2026-10-29) — 첫 이벤트 전에 끊겨도 `resume{exact:true}` 로 이
    /// 생성을 지정한다. 서버는 형식이 맞을 때만 쓰고, 없거나 틀리면 종전처럼 발급한다(이벤트 봉투의 streamId 로 확인).
    public let streamID: String?
    /// 응답 스타일 — 백엔드 chat/style.ts 가 system prompt 앞에 style guard 를 prepend (concise=간결,
    /// verbose=상세)
    public let style: Style?
    /// 사용자가 작성창에서 고른 에이전트 작업 승인 모드 — 이 턴에 서버가 맡기는 작업에 쓴다(`taskCards` 클라이언트만). 고른 적 없으면 보내지 않고 서버
    /// 기본값을 따른다. 조직 승인 하한이 더 엄격하면 하한이 이기고, 작업 목표를 모델이 쓴 위임에서는 서버 기본값보다 엄격할 때만 쓴다.
    public let taskApprovalPolicy: TaskApprovalPolicy?
    /// 채팅에서 맡긴 에이전트 작업의 카드(진행·승인·결과 파일)를 그리는 클라이언트 — true 일 때만 서버가 문서 파일 제작 요청을 모델 답변 없이 바로 작업으로
    /// 맡기고, 맡긴 턴을 정해진 안내로 끝낸다. 미지정이면 종전대로 모델이 고르고 모델이 답한다.
    public let taskCards: Bool?
    /// Sequential Thinking 모드 (UI thinkingEnabled 토글)
    public let thinkingMode: Bool?
    public let type: RequestType
    /// 화면 언어(UI 로케일, 예: 'ko'·'en') — 서버가 보내는 오류 안내(error 이벤트 message)의 언어만 정한다(2026-12-05). 답변
    /// 언어(설정 언어·메시지 감지)에는 쓰지 않는다. 없거나 서버가 모르는 값이면 종전대로 답변 언어로 안내한다.
    public let uiLanguage: String?
    /// 커스텀 에이전트(user_agents) id — 지정 시 백엔드가 산업 에이전트 자동라우팅을 우회하고 해당 페르소나 system_prompt 를 prepend
    public let userAgentID: String?
    /// 기기 GPS 현재 위치 (폰 기능 2단계, 옵트인) — 클라이언트가 위치 관련 턴에만 첨부. 서버는 주변 장소 질문에 참고할 수 있도록 system 컨텍스트에
    /// 결정적으로 주입한다. 저장하지 않는 턴 단위 값.
    public let userLocation: UserLocation?
    public let webSearch: Bool?

    public enum CodingKeys: String, CodingKey {
        case anonSessionID = "anonSessionId"
        case approvalCards = "approvalCards"
        case artifactMode = "artifactMode"
        case client = "client"
        case clientRequestID = "clientRequestId"
        case contextRefs = "contextRefs"
        case enabledTools = "enabledTools"
        case files = "files"
        case history = "history"
        case imageMode = "imageMode"
        case images = "images"
        case lane = "lane"
        case memoryLearning = "memoryLearning"
        case message = "message"
        case model = "model"
        case modes = "modes"
        case saveHistory = "saveHistory"
        case sessionID = "sessionId"
        case streamID = "streamId"
        case style = "style"
        case taskApprovalPolicy = "taskApprovalPolicy"
        case taskCards = "taskCards"
        case thinkingMode = "thinkingMode"
        case type = "type"
        case uiLanguage = "uiLanguage"
        case userAgentID = "userAgentId"
        case userLocation = "userLocation"
        case webSearch = "webSearch"
    }

    public init(anonSessionID: String?, approvalCards: Bool?, artifactMode: Bool?, client: Client?, clientRequestID: String?, contextRefs: [String: ContextRef]?, enabledTools: [String: Bool]?, files: [WsAttachedFile]?, history: [History]?, imageMode: Bool?, images: [String]?, lane: String?, memoryLearning: Bool?, message: String, model: String?, modes: [String: Bool]?, saveHistory: Bool?, sessionID: String?, streamID: String?, style: Style?, taskApprovalPolicy: TaskApprovalPolicy?, taskCards: Bool?, thinkingMode: Bool?, type: RequestType, uiLanguage: String?, userAgentID: String?, userLocation: UserLocation?, webSearch: Bool?) {
        self.anonSessionID = anonSessionID
        self.approvalCards = approvalCards
        self.artifactMode = artifactMode
        self.client = client
        self.clientRequestID = clientRequestID
        self.contextRefs = contextRefs
        self.enabledTools = enabledTools
        self.files = files
        self.history = history
        self.imageMode = imageMode
        self.images = images
        self.lane = lane
        self.memoryLearning = memoryLearning
        self.message = message
        self.model = model
        self.modes = modes
        self.saveHistory = saveHistory
        self.sessionID = sessionID
        self.streamID = streamID
        self.style = style
        self.taskApprovalPolicy = taskApprovalPolicy
        self.taskCards = taskCards
        self.thinkingMode = thinkingMode
        self.type = type
        self.uiLanguage = uiLanguage
        self.userAgentID = userAgentID
        self.userLocation = userLocation
        self.webSearch = webSearch
    }
}

// MARK: WsChatRequest convenience initializers and mutators

public extension WsChatRequest {
    init(data: Data) throws {
        self = try newJSONDecoder().decode(WsChatRequest.self, from: data)
    }

    init(_ json: String, using encoding: String.Encoding = .utf8) throws {
        guard let data = json.data(using: encoding) else {
            throw NSError(domain: "JSONDecoding", code: 0, userInfo: nil)
        }
        try self.init(data: data)
    }

    init(fromURL url: URL) throws {
        try self.init(data: try Data(contentsOf: url))
    }

    func with(
        anonSessionID: String?? = nil,
        approvalCards: Bool?? = nil,
        artifactMode: Bool?? = nil,
        client: Client?? = nil,
        clientRequestID: String?? = nil,
        contextRefs: [String: ContextRef]?? = nil,
        enabledTools: [String: Bool]?? = nil,
        files: [WsAttachedFile]?? = nil,
        history: [History]?? = nil,
        imageMode: Bool?? = nil,
        images: [String]?? = nil,
        lane: String?? = nil,
        memoryLearning: Bool?? = nil,
        message: String? = nil,
        model: String?? = nil,
        modes: [String: Bool]?? = nil,
        saveHistory: Bool?? = nil,
        sessionID: String?? = nil,
        streamID: String?? = nil,
        style: Style?? = nil,
        taskApprovalPolicy: TaskApprovalPolicy?? = nil,
        taskCards: Bool?? = nil,
        thinkingMode: Bool?? = nil,
        type: RequestType? = nil,
        uiLanguage: String?? = nil,
        userAgentID: String?? = nil,
        userLocation: UserLocation?? = nil,
        webSearch: Bool?? = nil
    ) -> WsChatRequest {
        return WsChatRequest(
            anonSessionID: anonSessionID ?? self.anonSessionID,
            approvalCards: approvalCards ?? self.approvalCards,
            artifactMode: artifactMode ?? self.artifactMode,
            client: client ?? self.client,
            clientRequestID: clientRequestID ?? self.clientRequestID,
            contextRefs: contextRefs ?? self.contextRefs,
            enabledTools: enabledTools ?? self.enabledTools,
            files: files ?? self.files,
            history: history ?? self.history,
            imageMode: imageMode ?? self.imageMode,
            images: images ?? self.images,
            lane: lane ?? self.lane,
            memoryLearning: memoryLearning ?? self.memoryLearning,
            message: message ?? self.message,
            model: model ?? self.model,
            modes: modes ?? self.modes,
            saveHistory: saveHistory ?? self.saveHistory,
            sessionID: sessionID ?? self.sessionID,
            streamID: streamID ?? self.streamID,
            style: style ?? self.style,
            taskApprovalPolicy: taskApprovalPolicy ?? self.taskApprovalPolicy,
            taskCards: taskCards ?? self.taskCards,
            thinkingMode: thinkingMode ?? self.thinkingMode,
            type: type ?? self.type,
            uiLanguage: uiLanguage ?? self.uiLanguage,
            userAgentID: userAgentID ?? self.userAgentID,
            userLocation: userLocation ?? self.userLocation,
            webSearch: webSearch ?? self.webSearch
        )
    }

    func jsonData() throws -> Data {
        return try newJSONEncoder().encode(self)
    }

    func jsonString(encoding: String.Encoding = .utf8) throws -> String? {
        return String(data: try self.jsonData(), encoding: encoding)
    }
}

public enum Client: String, Codable {
    case ios = "ios"
}

// MARK: - ContextRef
public struct ContextRef: Codable {
    public let id: String
    public let title: String

    public enum CodingKeys: String, CodingKey {
        case id = "id"
        case title = "title"
    }

    public init(id: String, title: String) {
        self.id = id
        self.title = title
    }
}

// MARK: ContextRef convenience initializers and mutators

public extension ContextRef {
    init(data: Data) throws {
        self = try newJSONDecoder().decode(ContextRef.self, from: data)
    }

    init(_ json: String, using encoding: String.Encoding = .utf8) throws {
        guard let data = json.data(using: encoding) else {
            throw NSError(domain: "JSONDecoding", code: 0, userInfo: nil)
        }
        try self.init(data: data)
    }

    init(fromURL url: URL) throws {
        try self.init(data: try Data(contentsOf: url))
    }

    func with(
        id: String? = nil,
        title: String? = nil
    ) -> ContextRef {
        return ContextRef(
            id: id ?? self.id,
            title: title ?? self.title
        )
    }

    func jsonData() throws -> Data {
        return try newJSONEncoder().encode(self)
    }

    func jsonString(encoding: String.Encoding = .utf8) throws -> String? {
        return String(data: try self.jsonData(), encoding: encoding)
    }
}

/// 첨부 텍스트 파일 (백엔드 ws-chat-handler files[] · attach-context AttachedFileInput 호환)
// MARK: - WsAttachedFile
public struct WsAttachedFile: Codable {
    /// 텍스트 내용 (바이너리는 미전송). 클라이언트가 캡 초과 시 절단
    public let content: String?
    /// 추출 대상 바이너리 문서(PDF/docx/xlsx/pptx 등)의 base64 원본. 백엔드가 텍스트로 추출해 content 를 채운다
    public let data: String?
    public let id: String
    public let name: String
    public let size: Double?
    /// 전송 전 캡으로 내용을 절단했음
    public let truncated: Bool?
    public let type: String

    public enum CodingKeys: String, CodingKey {
        case content = "content"
        case data = "data"
        case id = "id"
        case name = "name"
        case size = "size"
        case truncated = "truncated"
        case type = "type"
    }

    public init(content: String?, data: String?, id: String, name: String, size: Double?, truncated: Bool?, type: String) {
        self.content = content
        self.data = data
        self.id = id
        self.name = name
        self.size = size
        self.truncated = truncated
        self.type = type
    }
}

// MARK: WsAttachedFile convenience initializers and mutators

public extension WsAttachedFile {
    init(data: Data) throws {
        self = try newJSONDecoder().decode(WsAttachedFile.self, from: data)
    }

    init(_ json: String, using encoding: String.Encoding = .utf8) throws {
        guard let data = json.data(using: encoding) else {
            throw NSError(domain: "JSONDecoding", code: 0, userInfo: nil)
        }
        try self.init(data: data)
    }

    init(fromURL url: URL) throws {
        try self.init(data: try Data(contentsOf: url))
    }

    func with(
        content: String?? = nil,
        data: String?? = nil,
        id: String? = nil,
        name: String? = nil,
        size: Double?? = nil,
        truncated: Bool?? = nil,
        type: String? = nil
    ) -> WsAttachedFile {
        return WsAttachedFile(
            content: content ?? self.content,
            data: data ?? self.data,
            id: id ?? self.id,
            name: name ?? self.name,
            size: size ?? self.size,
            truncated: truncated ?? self.truncated,
            type: type ?? self.type
        )
    }

    func jsonData() throws -> Data {
        return try newJSONEncoder().encode(self)
    }

    func jsonString(encoding: String.Encoding = .utf8) throws -> String? {
        return String(data: try self.jsonData(), encoding: encoding)
    }
}

// MARK: - History
public struct History: Codable {
    public let content: String
    public let images: [String]?
    public let role: ChatRole

    public enum CodingKeys: String, CodingKey {
        case content = "content"
        case images = "images"
        case role = "role"
    }

    public init(content: String, images: [String]?, role: ChatRole) {
        self.content = content
        self.images = images
        self.role = role
    }
}

// MARK: History convenience initializers and mutators

public extension History {
    init(data: Data) throws {
        self = try newJSONDecoder().decode(History.self, from: data)
    }

    init(_ json: String, using encoding: String.Encoding = .utf8) throws {
        guard let data = json.data(using: encoding) else {
            throw NSError(domain: "JSONDecoding", code: 0, userInfo: nil)
        }
        try self.init(data: data)
    }

    init(fromURL url: URL) throws {
        try self.init(data: try Data(contentsOf: url))
    }

    func with(
        content: String? = nil,
        images: [String]?? = nil,
        role: ChatRole? = nil
    ) -> History {
        return History(
            content: content ?? self.content,
            images: images ?? self.images,
            role: role ?? self.role
        )
    }

    func jsonData() throws -> Data {
        return try newJSONEncoder().encode(self)
    }

    func jsonString(encoding: String.Encoding = .utf8) throws -> String? {
        return String(data: try self.jsonData(), encoding: encoding)
    }
}

public enum ChatRole: String, Codable {
    case assistant = "assistant"
    case system = "system"
    case user = "user"
}

/// 응답 스타일 — 백엔드 chat/style.ts 가 system prompt 앞에 style guard 를 prepend (concise=간결,
/// verbose=상세)
public enum Style: String, Codable {
    case concise = "concise"
    case styleDefault = "default"
    case verbose = "verbose"
}

/// 사용자가 작성창에서 고른 에이전트 작업 승인 모드 — 이 턴에 서버가 맡기는 작업에 쓴다(`taskCards` 클라이언트만). 고른 적 없으면 보내지 않고 서버
/// 기본값을 따른다. 조직 승인 하한이 더 엄격하면 하한이 이기고, 작업 목표를 모델이 쓴 위임에서는 서버 기본값보다 엄격할 때만 쓴다.
public enum TaskApprovalPolicy: String, Codable {
    case all = "all"
    case highRisk = "high-risk"
    case none = "none"
}

public enum RequestType: String, Codable {
    case chat = "chat"
}

/// 기기 GPS 현재 위치 (폰 기능 2단계, 옵트인) — 클라이언트가 위치 관련 턴에만 첨부. 서버는 주변 장소 질문에 참고할 수 있도록 system 컨텍스트에
/// 결정적으로 주입한다. 저장하지 않는 턴 단위 값.
// MARK: - UserLocation
public struct UserLocation: Codable {
    public let lat: Double
    public let lng: Double

    public enum CodingKeys: String, CodingKey {
        case lat = "lat"
        case lng = "lng"
    }

    public init(lat: Double, lng: Double) {
        self.lat = lat
        self.lng = lng
    }
}

// MARK: UserLocation convenience initializers and mutators

public extension UserLocation {
    init(data: Data) throws {
        self = try newJSONDecoder().decode(UserLocation.self, from: data)
    }

    init(_ json: String, using encoding: String.Encoding = .utf8) throws {
        guard let data = json.data(using: encoding) else {
            throw NSError(domain: "JSONDecoding", code: 0, userInfo: nil)
        }
        try self.init(data: data)
    }

    init(fromURL url: URL) throws {
        try self.init(data: try Data(contentsOf: url))
    }

    func with(
        lat: Double? = nil,
        lng: Double? = nil
    ) -> UserLocation {
        return UserLocation(
            lat: lat ?? self.lat,
            lng: lng ?? self.lng
        )
    }

    func jsonData() throws -> Data {
        return try newJSONEncoder().encode(self)
    }

    func jsonString(encoding: String.Encoding = .utf8) throws -> String? {
        return String(data: try self.jsonData(), encoding: encoding)
    }
}

// MARK: - Helper functions for creating encoders and decoders

func newJSONDecoder() -> JSONDecoder {
    let decoder = JSONDecoder()
    if #available(iOS 10.0, OSX 10.12, tvOS 10.0, watchOS 3.0, *) {
        decoder.dateDecodingStrategy = .iso8601
    }
    return decoder
}

func newJSONEncoder() -> JSONEncoder {
    let encoder = JSONEncoder()
    if #available(iOS 10.0, OSX 10.12, tvOS 10.0, watchOS 3.0, *) {
        encoder.dateEncodingStrategy = .iso8601
    }
    return encoder
}

// MARK: - Encode/decode helpers

public class JSONNull: Codable, Hashable {

    public static func == (lhs: JSONNull, rhs: JSONNull) -> Bool {
        return true
    }

    public var hashValue: Int {
        return 0
    }

    public func hash(into hasher: inout Hasher) {
        // No-op
    }

    public init() {}

    public required init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if !container.decodeNil() {
            throw DecodingError.typeMismatch(JSONNull.self, DecodingError.Context(codingPath: decoder.codingPath, debugDescription: "Wrong type for JSONNull"))
        }
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encodeNil()
    }
}

class JSONCodingKey: CodingKey {
    let key: String

    required init?(intValue: Int) {
        return nil
    }

    required init?(stringValue: String) {
        key = stringValue
    }

    var intValue: Int? {
        return nil
    }

    var stringValue: String {
        return key
    }
}

public class JSONAny: Codable {

    public let value: Any

    static func decodingError(forCodingPath codingPath: [CodingKey]) -> DecodingError {
        let context = DecodingError.Context(codingPath: codingPath, debugDescription: "Cannot decode JSONAny")
        return DecodingError.typeMismatch(JSONAny.self, context)
    }

    static func encodingError(forValue value: Any, codingPath: [CodingKey]) -> EncodingError {
        let context = EncodingError.Context(codingPath: codingPath, debugDescription: "Cannot encode JSONAny")
        return EncodingError.invalidValue(value, context)
    }

    static func decode(from container: SingleValueDecodingContainer) throws -> Any {
        if let value = try? container.decode(Bool.self) {
            return value
        }
        if let value = try? container.decode(Int64.self) {
            return value
        }
        if let value = try? container.decode(Double.self) {
            return value
        }
        if let value = try? container.decode(String.self) {
            return value
        }
        if container.decodeNil() {
            return JSONNull()
        }
        throw decodingError(forCodingPath: container.codingPath)
    }

    static func decode(from container: inout UnkeyedDecodingContainer) throws -> Any {
        if let value = try? container.decode(Bool.self) {
            return value
        }
        if let value = try? container.decode(Int64.self) {
            return value
        }
        if let value = try? container.decode(Double.self) {
            return value
        }
        if let value = try? container.decode(String.self) {
            return value
        }
        if let value = try? container.decodeNil() {
            if value {
                return JSONNull()
            }
        }
        if var container = try? container.nestedUnkeyedContainer() {
            return try decodeArray(from: &container)
        }
        if var container = try? container.nestedContainer(keyedBy: JSONCodingKey.self) {
            return try decodeDictionary(from: &container)
        }
        throw decodingError(forCodingPath: container.codingPath)
    }

    static func decode(from container: inout KeyedDecodingContainer<JSONCodingKey>, forKey key: JSONCodingKey) throws -> Any {
        if let value = try? container.decode(Bool.self, forKey: key) {
            return value
        }
        if let value = try? container.decode(Int64.self, forKey: key) {
            return value
        }
        if let value = try? container.decode(Double.self, forKey: key) {
            return value
        }
        if let value = try? container.decode(String.self, forKey: key) {
            return value
        }
        if let value = try? container.decodeNil(forKey: key) {
            if value {
                return JSONNull()
            }
        }
        if var container = try? container.nestedUnkeyedContainer(forKey: key) {
            return try decodeArray(from: &container)
        }
        if var container = try? container.nestedContainer(keyedBy: JSONCodingKey.self, forKey: key) {
            return try decodeDictionary(from: &container)
        }
        throw decodingError(forCodingPath: container.codingPath)
    }

    static func decodeArray(from container: inout UnkeyedDecodingContainer) throws -> [Any] {
        var arr: [Any] = []
        while !container.isAtEnd {
            let value = try decode(from: &container)
            arr.append(value)
        }
        return arr
    }

    static func decodeDictionary(from container: inout KeyedDecodingContainer<JSONCodingKey>) throws -> [String: Any] {
        var dict = [String: Any]()
        for key in container.allKeys {
            let value = try decode(from: &container, forKey: key)
            dict[key.stringValue] = value
        }
        return dict
    }

    static func encode(to container: inout UnkeyedEncodingContainer, array: [Any]) throws {
        for value in array {
            if let value = value as? Bool {
                try container.encode(value)
            } else if let value = value as? Int64 {
                try container.encode(value)
            } else if let value = value as? Double {
                try container.encode(value)
            } else if let value = value as? String {
                try container.encode(value)
            } else if value is JSONNull {
                try container.encodeNil()
            } else if let value = value as? [Any] {
                var container = container.nestedUnkeyedContainer()
                try encode(to: &container, array: value)
            } else if let value = value as? [String: Any] {
                var container = container.nestedContainer(keyedBy: JSONCodingKey.self)
                try encode(to: &container, dictionary: value)
            } else {
                throw encodingError(forValue: value, codingPath: container.codingPath)
            }
        }
    }

    static func encode(to container: inout KeyedEncodingContainer<JSONCodingKey>, dictionary: [String: Any]) throws {
        for (key, value) in dictionary {
            let key = JSONCodingKey(stringValue: key)!
            if let value = value as? Bool {
                try container.encode(value, forKey: key)
            } else if let value = value as? Int64 {
                try container.encode(value, forKey: key)
            } else if let value = value as? Double {
                try container.encode(value, forKey: key)
            } else if let value = value as? String {
                try container.encode(value, forKey: key)
            } else if value is JSONNull {
                try container.encodeNil(forKey: key)
            } else if let value = value as? [Any] {
                var container = container.nestedUnkeyedContainer(forKey: key)
                try encode(to: &container, array: value)
            } else if let value = value as? [String: Any] {
                var container = container.nestedContainer(keyedBy: JSONCodingKey.self, forKey: key)
                try encode(to: &container, dictionary: value)
            } else {
                throw encodingError(forValue: value, codingPath: container.codingPath)
            }
        }
    }

    static func encode(to container: inout SingleValueEncodingContainer, value: Any) throws {
        if let value = value as? Bool {
            try container.encode(value)
        } else if let value = value as? Int64 {
            try container.encode(value)
        } else if let value = value as? Double {
            try container.encode(value)
        } else if let value = value as? String {
            try container.encode(value)
        } else if value is JSONNull {
            try container.encodeNil()
        } else {
            throw encodingError(forValue: value, codingPath: container.codingPath)
        }
    }

    public required init(from decoder: Decoder) throws {
        if var arrayContainer = try? decoder.unkeyedContainer() {
            self.value = try JSONAny.decodeArray(from: &arrayContainer)
        } else if var container = try? decoder.container(keyedBy: JSONCodingKey.self) {
            self.value = try JSONAny.decodeDictionary(from: &container)
        } else {
            let container = try decoder.singleValueContainer()
            self.value = try JSONAny.decode(from: container)
        }
    }

    public func encode(to encoder: Encoder) throws {
        if let arr = self.value as? [Any] {
            var container = encoder.unkeyedContainer()
            try JSONAny.encode(to: &container, array: arr)
        } else if let dict = self.value as? [String: Any] {
            var container = encoder.container(keyedBy: JSONCodingKey.self)
            try JSONAny.encode(to: &container, dictionary: dict)
        } else {
            var container = encoder.singleValueContainer()
            try JSONAny.encode(to: &container, value: self.value)
        }
    }
}
