import Foundation

public enum AgentTaskStatus: String, Codable, Sendable, CaseIterable {
    case pending
    case queued
    case running
    case paused
    case completed
    case failed
    case cancelled
}

public enum AgentTaskApprovalPolicy: String, Codable, Sendable, CaseIterable {
    case all
    case highRisk = "high-risk"
    case none
}

public struct AgentTask: Codable, Identifiable, Sendable, Equatable {
    public let id: String
    public let goal: String
    public let status: AgentTaskStatus
    public let progress: Double
    public let currentTurn: Int
    public let maxTurns: Int
    public let model: String?
    public let result: String?
    public let error: String?
    public let executor: String?
    public let totalTokens: Int?
    public let gitPrURL: String?
    public let gitPushedBranch: String?
    public let resumable: Bool
    public let createdAt: Date
    public let updatedAt: Date
    public let completedAt: Date?

    public init(
        id: String,
        goal: String,
        status: AgentTaskStatus,
        progress: Double,
        currentTurn: Int,
        maxTurns: Int,
        model: String? = nil,
        result: String? = nil,
        error: String? = nil,
        executor: String? = nil,
        totalTokens: Int? = nil,
        gitPrURL: String? = nil,
        gitPushedBranch: String? = nil,
        resumable: Bool = false,
        createdAt: Date = Date(),
        updatedAt: Date = Date(),
        completedAt: Date? = nil
    ) {
        self.id = id
        self.goal = goal
        self.status = status
        self.progress = progress
        self.currentTurn = currentTurn
        self.maxTurns = maxTurns
        self.model = model
        self.result = result
        self.error = error
        self.executor = executor
        self.totalTokens = totalTokens
        self.gitPrURL = gitPrURL
        self.gitPushedBranch = gitPushedBranch
        self.resumable = resumable
        self.createdAt = createdAt
        self.updatedAt = updatedAt
        self.completedAt = completedAt
    }

    enum CodingKeys: String, CodingKey {
        case id
        case goal
        case status
        case progress
        case currentTurn = "current_turn"
        case maxTurns = "max_turns"
        case model
        case result
        case error
        case executor
        case totalTokens = "total_tokens"
        case gitPrURL = "git_pr_url"
        case gitPushedBranch = "git_pushed_branch"
        case resumable
        case createdAt = "created_at"
        case updatedAt = "updated_at"
        case completedAt = "completed_at"
    }
}

public struct AgentTaskStep: Codable, Identifiable, Sendable, Equatable {
    public let id: Int
    public let taskId: String
    public let stepNumber: Int
    public let stepType: String
    public let toolName: String?
    public let content: String?
    public let status: String
    public let createdAt: Date

    public init(
        id: Int,
        taskId: String,
        stepNumber: Int,
        stepType: String,
        toolName: String? = nil,
        content: String? = nil,
        status: String,
        createdAt: Date = Date()
    ) {
        self.id = id
        self.taskId = taskId
        self.stepNumber = stepNumber
        self.stepType = stepType
        self.toolName = toolName
        self.content = content
        self.status = status
        self.createdAt = createdAt
    }

    enum CodingKeys: String, CodingKey {
        case id
        case taskId = "task_id"
        case stepNumber = "step_number"
        case stepType = "step_type"
        case toolName = "tool_name"
        case content
        case status
        case createdAt = "created_at"
    }
}

public struct AgentTaskDetail: Sendable, Equatable {
    public let task: AgentTask
    public let steps: [AgentTaskStep]

    public init(task: AgentTask, steps: [AgentTaskStep]) {
        self.task = task
        self.steps = steps
    }
}

public struct AgentTaskCreation: Sendable, Equatable {
    public let task: AgentTask
    public let concurrentActive: Int
    public let warnings: [String]
    /// 같은 Idempotency-Key 로 이미 만든 작업을 서버가 돌려줬다(새로 만들지 않음)
    public let deduplicated: Bool

    /// 서버가 기존 작업을 돌려줬고 그 작업이 이미 시작됐다 — 다시 execute 하면 400 이므로 건너뛴다
    public var alreadyStarted: Bool { deduplicated && task.status != .pending }
}

public struct AgentTaskExecution: Sendable, Equatable {
    public let taskId: String
    public let message: String
    public let queued: Bool
}

public struct AgentTaskCheckpoint: Decodable, Sendable, Equatable {
    public let turn: Int
    public let messages: Int
    public let createdAt: String?

    enum CodingKeys: String, CodingKey {
        case turn, messages
        case createdAt = "created_at"
    }
}

public struct AgentTaskApproval: Decodable, Identifiable, Sendable, Equatable {
    public let id: String
    public let taskId: String
    public let toolName: String
    /// 승인 대상 도구의 인자 — 스칼라 값만 문자열로 평탄화해 보관한다.
    /// 서버(approval-gate PendingApproval.args)는 예전부터 내려주고 있었는데 앱이 버려서,
    /// bash 가 무엇을 실행하는지·ask_human 이 무엇을 묻는지 모른 채 승인해야 했다.
    public let args: [String: String]
    /// ask_human 구조화 질문(질문 여러 개·선택지·권장안) — 없으면 빈 배열이고 `args["question"]` 줄글을 보여 준다.
    public let questions: [AgentTaskQuestion]
    /// 구조화 질문 앞의 설명 — 서버가 줄 때만.
    public let intro: String?
    /// 선택지가 정해진 질문의 선택지 — 있으면 카드는 답변 입력란·거절 대신 이 버튼을 그리고, 누르면 id 를 답으로 보낸다.
    /// 질문 도구(`isQuestion`)일 때만 읽는다. 일반 도구 인자에 같은 이름이 있어도 버리므로 도구 승인이 질문 카드로 보이지 않는다.
    public let answerChoices: [AgentTaskAnswerChoice]
    /// 역할 모델 전환 질문의 구조(역할·지금 모델·사유·바꿀 모델) — `model_switch` 이고 아는 선택지가 있을 때만.
    public let modelSwitch: AgentTaskModelSwitchQuestion?
    /// 이관·에스컬레이션(HITL2, 2026-09-17) — 담당자가 바뀐 승인은 assigneeUserId 가 요청자와 다르다. 서버가 안 주면 nil.
    public let assigneeUserId: String?
    public let escalatedAt: String?
    /// 위험 등급·민감 표시(정책 계층 #899) — 카드에 사유를 보여줄 때.
    public let riskClass: String?

    public init(id: String, taskId: String, toolName: String, args: [String: String] = [:],
                assigneeUserId: String? = nil, escalatedAt: String? = nil, riskClass: String? = nil,
                questions: [AgentTaskQuestion] = [], intro: String? = nil,
                answerChoices: [AgentTaskAnswerChoice] = [], modelSwitch: AgentTaskModelSwitchQuestion? = nil) {
        self.id = id
        self.taskId = taskId
        self.toolName = toolName
        self.args = args
        self.assigneeUserId = assigneeUserId
        self.escalatedAt = escalatedAt
        self.riskClass = riskClass
        self.questions = questions
        self.intro = intro
        self.answerChoices = answerChoices
        self.modelSwitch = modelSwitch
    }

    enum CodingKeys: String, CodingKey {
        case id = "approvalId"
        case taskId
        case toolName
        case args
        case assigneeUserId
        case escalatedAt
        case riskClass
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        taskId = try container.decode(String.self, forKey: .taskId)
        toolName = try container.decode(String.self, forKey: .toolName)
        args = (try? container.decode(ScalarDictionary.self, forKey: .args).values) ?? [:]
        assigneeUserId = try? container.decodeIfPresent(String.self, forKey: .assigneeUserId)
        escalatedAt = try? container.decodeIfPresent(String.self, forKey: .escalatedAt)
        riskClass = try? container.decodeIfPresent(String.self, forKey: .riskClass)
        let structured = toolName == Self.askHumanToolName ? try? container.decode(StructuredQuestionArgs.self, forKey: .args) : nil
        questions = structured?.questions ?? []
        intro = questions.isEmpty ? nil : structured?.intro
        let fixed = Self.questionToolNames.contains(toolName) ? try? container.decode(FixedChoiceArgs.self, forKey: .args) : nil
        if toolName == AgentTaskModelSwitchQuestion.toolName {
            // 웹 modelSwitchQuestion 과 같은 규칙 — 아는 선택지만 정해진 순서로, 글자는 웹 문구. 하나도 없으면 구조 없는 질문
            // (줄글 + 답변 입력란)으로 떨어진다: 서버 줄글이 "번호나 선택지 이름으로 답하세요"이고 답변 라우트가 그것도 받는다.
            let offered = Set(fixed?.choices.map(\.id) ?? [])
            let known = AgentTaskModelSwitchChoice.allCases.filter { offered.contains($0.rawValue) }
            answerChoices = known.map { AgentTaskAnswerChoice(id: $0.rawValue, label: AgentTaskModelSwitchText.choiceTitle($0)) }
            modelSwitch = known.isEmpty ? nil : AgentTaskModelSwitchQuestion(
                role: args["role"] ?? "",
                fromModel: args["fromModel"] ?? "",
                toModel: args["toModel"] ?? "",
                reason: args["reason"] ?? "")
        } else {
            answerChoices = fixed?.choices ?? []
            modelSwitch = nil
        }
    }

    /// 사람의 답을 기다리는 질문 도구 — 서버 `config/tool-policy.ts` 의 `HITL_ALWAYS_WAIT_TOOLS`·웹 `lib/hitl-question.ts` 의
    /// `HITL_QUESTION_TOOLS` 와 같은 목록이어야 한다(시험이 고정한다). 서버는 승인 행에 "질문인지"를 따로 싣지 않아서
    /// 도구 이름으로 가린다. 빠지면 질문이 "도구 실행 승인" 카드로 보이고 승인·자동 승인 버튼이 붙는다.
    /// - mcp_elicit(2026-09-17): 외부 MCP 서버가 도구 실행 중 요청한 입력(args: server·question).
    /// - model_switch(2026-12-18): 역할 모델 전환 질문 — 모델에게 주는 도구가 아니다(`AgentTaskModelSwitchQuestion`).
    public static let questionToolNames: Set<String> = ["ask_human", "mcp_elicit", AgentTaskModelSwitchQuestion.toolName]

    /// 도구 승인이 아니라 사람의 답을 기다리는 질문.
    public var isQuestion: Bool {
        Self.questionToolNames.contains(toolName)
    }

    /// 카드에 "이후 자동 승인"을 보일지 — 질문은 작업 자동 승인으로 풀리지 않는다(서버 `ApprovalRegistry.autoApproves`).
    /// 질문 카드에서 누르면 질문은 그대로 남고 이 작업의 이후 도구 실행만 승인 없이 진행된다.
    public var offersAutoApprove: Bool {
        !isQuestion
    }

    /// 사용자에게 보여줄 인자 요약 — 도구별 핵심 키를 우선하고, 없으면 첫 스칼라 인자.
    public var argumentSummary: String? {
        for key in ["question", "command", "code", "path", "url", "query", "topic", "op"] {
            if let value = args[key]?.trimmingCharacters(in: .whitespacesAndNewlines), !value.isEmpty {
                return value
            }
        }
        return args.sorted { $0.key < $1.key }.first.map { "\($0.key): \($0.value)" }
    }
}

/// JSON 오브젝트에서 스칼라(문자열/숫자/불리언) 값만 문자열로 뽑는 경량 디코더.
/// 중첩 오브젝트·배열은 표시 목적상 불필요하므로 버린다(서드파티 AnyCodable 도입 회피).
struct ScalarDictionary: Decodable {
    let values: [String: String]

    private struct AnyKey: CodingKey {
        let stringValue: String
        var intValue: Int? { nil }
        init?(stringValue: String) { self.stringValue = stringValue }
        init?(intValue: Int) { nil }
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: AnyKey.self)
        var result: [String: String] = [:]
        for key in container.allKeys {
            if let text = try? container.decode(String.self, forKey: key) {
                result[key.stringValue] = text
            } else if let number = try? container.decode(Double.self, forKey: key) {
                result[key.stringValue] = number == number.rounded()
                    ? String(Int(number))
                    : String(number)
            } else if let flag = try? container.decode(Bool.self, forKey: key) {
                result[key.stringValue] = flag ? "true" : "false"
            }
        }
        values = result
    }
}

public extension OpenMakeClient {
    func agentTasks() async throws -> [AgentTask] {
        struct Payload: Decodable {
            let tasks: [AgentTask]
        }
        struct Envelope: Decodable {
            let data: Payload
        }
        let (data, _) = try await authorizedSend(method: "GET", path: "/api/agent-tasks")
        return try decodeContract(Envelope.self, from: data).data.tasks
    }

    func agentTask(id: String) async throws -> AgentTaskDetail {
        struct Payload: Decodable {
            let task: AgentTask
            let steps: [AgentTaskStep]
        }
        struct Envelope: Decodable {
            let data: Payload
        }
        let (data, _) = try await authorizedSend(method: "GET", path: "/api/agent-tasks/\(id)")
        let payload = try decodeContract(Envelope.self, from: data).data
        return AgentTaskDetail(task: payload.task, steps: payload.steps)
    }

    func createAgentTask(
        goal: String,
        maxTurns: Int? = nil,
        files: [WsAttachedFile] = [],
        images: [String] = []
    ) async throws -> AgentTaskCreation {
        struct Request: Encodable {
            let goal: String
            let maxTurns: Int?
            let files: [WsAttachedFile]?
            let images: [String]?
        }
        struct Payload: Decodable {
            let task: AgentTask
            let concurrentActive: Int
            let warnings: [String]
            let deduplicated: Bool?
        }
        struct Envelope: Decodable {
            let data: Payload
        }
        let request = Request(
            goal: goal,
            maxTurns: maxTurns,
            files: files.isEmpty ? nil : files,
            images: images.isEmpty ? nil : images)
        // 중복 생성 방지 — 재전송(401 갱신 뒤 재시도 등)돼도 서버는 작업을 한 번만 만든다
        let (data, _) = try await authorizedSend(
            method: "POST", path: "/api/agent-tasks", body: request,
            extraHeaders: ["Idempotency-Key": UUID().uuidString])
        let payload = try decodeContract(Envelope.self, from: data).data
        return AgentTaskCreation(
            task: payload.task,
            concurrentActive: payload.concurrentActive,
            warnings: payload.warnings,
            deduplicated: payload.deduplicated ?? false)
    }

    /// 작업 실행 — 승인 정책은 늘 본문에 싣는다. 빼면 서버가 설치본 기본값(`TASK_SANDBOX_APPROVAL_POLICY`)을 써서 화면에 보인
    /// 정책과 다르게 실행될 수 있다. 기본값 all 은 웹 작성창의 기본값(`agentApprovalMode` "all")과 같다(2026-12-20, 이전 high-risk).
    func executeAgentTask(
        id: String,
        approvalPolicy: AgentTaskApprovalPolicy = AgentTaskApprovalText.defaultPolicy
    ) async throws -> AgentTaskExecution {
        struct Request: Encodable {
            let approvalPolicy: AgentTaskApprovalPolicy
        }
        return try await taskExecution(
            path: "/api/agent-tasks/\(id)/execute",
            body: Request(approvalPolicy: approvalPolicy))
    }

    func resumeAgentTask(id: String) async throws -> AgentTaskExecution {
        struct Empty: Encodable {}
        return try await taskExecution(path: "/api/agent-tasks/\(id)/resume", body: Empty())
    }

    func cancelAgentTask(id: String) async throws {
        struct Empty: Encodable {}
        _ = try await authorizedSend(
            method: "POST", path: "/api/agent-tasks/\(id)/cancel", body: Empty())
    }

    func steerAgentTask(id: String, message: String) async throws {
        struct Request: Encodable {
            let message: String
        }
        _ = try await authorizedSend(
            method: "POST", path: "/api/agent-tasks/\(id)/steer", body: Request(message: message))
    }

    func pendingAgentTaskApprovals() async throws -> [AgentTaskApproval] {
        struct Payload: Decodable {
            let pending: [AgentTaskApproval]
        }
        struct Envelope: Decodable {
            let data: Payload
        }
        let (data, _) = try await authorizedSend(
            method: "GET", path: "/api/agent-tasks/approvals/pending")
        return try decodeContract(Envelope.self, from: data).data.pending
    }

    func resolveAgentTaskApproval(id: String, approve: Bool) async throws {
        struct Empty: Encodable {}
        let decision = approve ? "approve" : "reject"
        _ = try await authorizedSend(
            method: "POST",
            path: "/api/agent-tasks/approvals/\(id)/\(decision)",
            body: Empty())
    }

    /// 미소비 결정 철회(138) — 살아 있는 대기는 즉시 실행돼 409(ALREADY_CONSUMED).
    func revokeAgentTaskApproval(id: String) async throws {
        struct Empty: Encodable {}
        _ = try await authorizedSend(method: "POST", path: "/api/agent-tasks/approvals/\(id)/revoke", body: Empty())
    }

    /// 담당자 이관(같은 조직 멤버만)
    func reassignAgentTaskApproval(id: String, toUserId: String) async throws {
        struct Request: Encodable { let toUserId: String }
        _ = try await authorizedSend(method: "POST", path: "/api/agent-tasks/approvals/\(id)/reassign", body: Request(toUserId: toUserId))
    }

    /// 조직 관리자에게 에스컬레이션
    func escalateAgentTaskApproval(id: String, reason: String? = nil) async throws {
        struct Request: Encodable { let reason: String? }
        _ = try await authorizedSend(method: "POST", path: "/api/agent-tasks/approvals/\(id)/escalate", body: Request(reason: reason))
    }

    /// 턴 체크포인트 이력(141)
    func agentTaskCheckpoints(id: String) async throws -> [AgentTaskCheckpoint] {
        struct Payload: Decodable { let checkpoints: [AgentTaskCheckpoint] }
        struct Envelope: Decodable { let data: Payload }
        let (data, _) = try await authorizedSend(method: "GET", path: "/api/agent-tasks/\(id)/checkpoints")
        return try decodeContract(Envelope.self, from: data).data.checkpoints
    }

    /// 체크포인트에서 분기 — pending 작업 id 반환. 이어서 resumeAgentTask 를 호출해야 실행된다.
    func forkAgentTask(id: String, fromTurn: Int, goal: String? = nil) async throws -> String {
        struct Request: Encodable { let fromTurn: Int; let goal: String? }
        struct Payload: Decodable { let taskId: String }
        struct Envelope: Decodable { let data: Payload }
        let (data, _) = try await authorizedSend(method: "POST", path: "/api/agent-tasks/\(id)/fork", body: Request(fromTurn: fromTurn, goal: goal))
        return try decodeContract(Envelope.self, from: data).data.taskId
    }

    func answerAgentTaskApproval(id: String, text: String) async throws {
        struct Request: Encodable {
            let text: String
        }
        _ = try await authorizedSend(
            method: "POST",
            path: "/api/agent-tasks/approvals/\(id)/answer",
            body: Request(text: text))
    }

    /// 선택지가 정해진 질문(역할 모델 전환 등)에 답한다 — 선택지 id 를 답변 글로 보낸다(웹 카드와 같은 본문 `{text: id}`).
    /// 승인(`approve`)으로 보내면 서버는 글 없는 승인을 "이번만 로컬로"로 읽으므로, 선택지는 반드시 이 길로 보낸다.
    func answerAgentTaskApproval(id: String, choice: AgentTaskAnswerChoice) async throws {
        try await answerAgentTaskApproval(id: id, text: choice.id)
    }

    func autoApproveAgentTask(id: String) async throws {
        struct Request: Encodable {
            let enabled: Bool
        }
        _ = try await authorizedSend(
            method: "POST",
            path: "/api/agent-tasks/\(id)/approvals/auto-approve",
            body: Request(enabled: true))
    }

    private func taskExecution(
        path: String,
        body: any Encodable
    ) async throws -> AgentTaskExecution {
        struct Payload: Decodable {
            let message: String
            let taskId: String
            let queued: Bool
        }
        struct Envelope: Decodable {
            let data: Payload
        }
        let (data, _) = try await authorizedSend(method: "POST", path: path, body: body)
        let payload = try decodeContract(Envelope.self, from: data).data
        return AgentTaskExecution(
            taskId: payload.taskId,
            message: payload.message,
            queued: payload.queued)
    }
}
