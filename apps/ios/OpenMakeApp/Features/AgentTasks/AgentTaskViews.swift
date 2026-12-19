import SwiftUI
import OpenMakeKit

struct AgentTaskCard: View {
    let task: AgentTask
    var latestStep: AgentTaskStep?
    var onOpen: (() -> Void)? = nil

    var body: some View {
        Group {
            if let onOpen {
                Button(action: onOpen) { cardContent }
                    .buttonStyle(.plain)
                    .accessibilityHint("작업 상세 열기")
            } else {
                cardContent
                    .accessibilityElement(children: .combine)
            }
        }
        .accessibilityLabel("\(task.goal), \(statusTitle)")
        .accessibilityValue("\(Int(task.progress))%")
    }

    private var cardContent: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                LumenDot(color: statusColor, size: 7, pulsing: isActive)
                Text(statusTitle)
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(statusColor)
                Spacer()
                Text("\(task.currentTurn)/\(task.maxTurns) 단계")
                    .font(.caption2)
                    .foregroundStyle(Instrument.muted)
            }
            Text(task.goal)
                .font(.system(size: 15, weight: .semibold))
                .foregroundStyle(Instrument.fg)
                .lineLimit(2)
                .frame(maxWidth: .infinity, alignment: .leading)
            ProgressView(value: min(max(task.progress, 0), 100), total: 100)
                .tint(statusColor)
            if let detailText {
                Text(detailText)
                    .font(.caption)
                    .foregroundStyle(task.status == .failed ? .red : Instrument.muted)
                    .lineLimit(2)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .padding(14)
        .background(Instrument.surface, in: RoundedRectangle(cornerRadius: 14))
        .overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(Instrument.border))
    }

    private var isActive: Bool {
        [.pending, .queued, .running].contains(task.status)
    }

    private var statusTitle: String {
        switch task.status {
        case .pending: "준비 중"
        case .queued: "실행 대기"
        case .running: "작업 중"
        case .paused: "승인 대기"
        case .completed: "완료"
        case .failed: "실패"
        case .cancelled: "취소됨"
        }
    }

    private var statusColor: Color {
        switch task.status {
        case .completed: Instrument.success
        case .failed, .cancelled: .red
        case .paused: Instrument.warn
        default: Instrument.accent
        }
    }

    private var detailText: String? {
        if task.status == .failed { return task.error }
        if task.status == .completed {
            guard let result = task.result else { return nil }
            let cleaned = MarkdownContentParser.strippingArtifactPlaceholders(result)
            return cleaned.isEmpty ? nil : cleaned
        }
        guard let latestStep else { return nil }
        return AgentTaskStepPresenter.body(
            stepType: latestStep.stepType,
            toolName: latestStep.toolName,
            content: latestStep.content)
    }
}

struct AgentTaskListView: View {
    @Environment(AppModel.self) private var model
    @State private var tasks: [AgentTask] = []
    @State private var approvals: [AgentTaskApproval] = []
    @State private var showNewTask = false
    @State private var errorMessage: String?
    @State private var selectedTaskId: String?

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 12) {
                if !approvals.isEmpty {
                    Text("승인 대기")
                        .font(.headline)
                        .foregroundStyle(Instrument.fg)
                    ForEach(approvals) { approval in
                        AgentTaskApprovalCard(approval: approval) {
                            await load()
                        }
                    }
                }

                if tasks.isEmpty && errorMessage == nil {
                    ContentUnavailableView(
                        "에이전트 작업이 없습니다",
                        systemImage: "wand.and.stars",
                        description: Text("목표를 적으면 앱을 닫아도 서버에서 계속 작업합니다"))
                        .padding(.top, 80)
                } else {
                    ForEach(tasks) { task in
                        AgentTaskCard(task: task, latestStep: nil) {
                            selectedTaskId = task.id
                        }
                    }
                }
            }
            .padding(16)
        }
        .background(Instrument.bg)
        .navigationTitle("에이전트 작업")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button("새 작업", systemImage: "plus") {
                    showNewTask = true
                }
            }
        }
        .overlay(alignment: .bottom) {
            if let errorMessage {
                Text(errorMessage)
                    .font(.footnote)
                    .foregroundStyle(.red)
                    .padding(12)
                    .background(.regularMaterial, in: Capsule())
                    .padding(.bottom, 12)
            }
        }
        .sheet(isPresented: $showNewTask) {
            NewAgentTaskSheet {
                await load()
            }
        }
        .navigationDestination(isPresented: Binding(
            get: { selectedTaskId != nil },
            set: { if !$0 { selectedTaskId = nil } }
        )) {
            if let selectedTaskId {
                AgentTaskDetailView(taskId: selectedTaskId)
            }
        }
        .task {
            while !Task.isCancelled {
                await load()
                let hasActive = tasks.contains { [.pending, .queued, .running, .paused].contains($0.status) }
                do {
                    try await Task.sleep(for: .seconds(hasActive ? 2 : 8))
                } catch {
                    return
                }
            }
        }
    }

    private func load() async {
        do {
            async let taskRequest = model.client.agentTasks()
            async let approvalRequest = model.client.pendingAgentTaskApprovals()
            tasks = try await taskRequest
            approvals = (try? await approvalRequest) ?? []
            errorMessage = nil
        } catch {
            errorMessage = "작업 목록을 불러오지 못했습니다"
        }
    }
}

/// 도구 승인 정책 고르기 — 새 작업 화면과 채팅 "에이전트 작업" 모드의 정책 시트가 함께 쓴다.
struct AgentTaskApprovalPolicySection: View {
    @Binding var policy: AgentTaskApprovalPolicy

    var body: some View {
        Section {
            // 펼친 목록(inline) — 메뉴형은 큰 글자에서 고른 값이 "고위…확인"처럼 잘리고, 셋을 한눈에 비교할 수도 없다.
            Picker("정책", selection: $policy) {
                ForEach(AgentTaskApprovalText.policyOrder, id: \.self) { option in
                    Text(AgentTaskApprovalText.title(option)).tag(option)
                }
            }
            .pickerStyle(.inline)
            .labelsHidden()
        } header: {
            Text(AgentTaskApprovalText.policyHeader)
        } footer: {
            // 고른 정책이 실제로 무엇을 묻고 막는지 — 서버 판정과 같은 말(AgentTaskApprovalText).
            Text(AgentTaskApprovalText.summary(policy))
                .foregroundStyle(Instrument.muted)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}

/// 채팅 "에이전트 작업" 모드의 정책 시트 — 각주가 메뉴 항목의 보조 줄로는 세 줄에서 잘려서 시트로 띄운다.
/// 고른 값은 앱 상태(`AppModel.ChatModes.agentApprovalPolicy`)에만 두고 저장하지 않는다(웹 작성창과 같다).
struct AgentTaskApprovalPolicySheet: View {
    @Binding var policy: AgentTaskApprovalPolicy
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var body: some View {
        NavigationStack {
            Form {
                AgentTaskApprovalPolicySection(policy: $policy)
            }
            .navigationTitle("에이전트 작업")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("완료") { dismiss() }
                }
            }
        }
        // 큰 접근성 글자에서는 반 높이에 정책 하나도 다 들어가지 않는다 — 처음부터 전체 높이로
        .presentationDetents(dynamicTypeSize.isAccessibilitySize ? [.large] : [.medium, .large])
    }
}

private struct NewAgentTaskSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var goal = ""
    @State private var policy = AgentTaskApprovalText.defaultPolicy
    @State private var isSubmitting = false
    @State private var errorMessage: String?
    let onCreated: () async -> Void

    var body: some View {
        NavigationStack {
            Form {
                Section("목표") {
                    TextEditor(text: $goal)
                        .frame(minHeight: 130)
                }
                AgentTaskApprovalPolicySection(policy: $policy)
                if let errorMessage {
                    Section {
                        Text(errorMessage).foregroundStyle(.red)
                    }
                }
            }
            .navigationTitle("새 에이전트 작업")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("취소") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("시작") {
                        Task { await submit() }
                    }
                    .disabled(goal.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || isSubmitting)
                }
            }
        }
    }

    private func submit() async {
        let trimmed = goal.trimmingCharacters(in: .whitespacesAndNewlines)
        // 버튼 disabled 반영 전에 탭이 두 번 들어오면 같은 시트에서 작업이 두 건 생성된다
        // (조각 goal 이 별도 작업으로 남은 과거 기록의 유력한 경로).
        guard !trimmed.isEmpty, !isSubmitting else { return }
        isSubmitting = true
        defer { isSubmitting = false }
        do {
            let creation = try await model.client.createAgentTask(goal: trimmed)
            if !creation.alreadyStarted {
                _ = try await model.client.executeAgentTask(id: creation.task.id, approvalPolicy: policy)
            }
            await NotificationManager.shared.requestAuthorization()
            await onCreated()
            dismiss()
        } catch let error as OpenMakeAPIError {
            if case .server(_, _, let message) = error {
                errorMessage = message ?? "작업을 시작하지 못했습니다"
            } else {
                errorMessage = "작업을 시작하지 못했습니다"
            }
        } catch {
            errorMessage = "작업을 시작하지 못했습니다"
        }
    }
}

struct AgentTaskDetailView: View {
    let taskId: String
    @Environment(AppModel.self) private var model
    @State private var detail: AgentTaskDetail?
    @State private var approvals: [AgentTaskApproval] = []
    /// 병렬 서브에이전트 진행 — 없으면 패널 숨김
    @State private var subagents: [SubagentTrace] = []
    @State private var steering = ""
    @State private var errorMessage: String?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                if let detail {
                    AgentTaskCard(task: detail.task, latestStep: detail.steps.last)

                    ForEach(approvals.filter { $0.taskId == taskId }) { approval in
                        AgentTaskApprovalCard(approval: approval) {
                            await load()
                        }
                    }

                    SubagentPanel(traces: subagents)

                    if let result = detail.task.result, !result.isEmpty {
                        VStack(alignment: .leading, spacing: 8) {
                            Text("결과")
                                .font(.headline)
                            MarkdownText(content: result)
                        }
                    }

                    if !detail.steps.isEmpty {
                        VStack(alignment: .leading, spacing: 10) {
                            Text("작업 기록")
                                .font(.headline)
                            ForEach(detail.steps.suffix(20)) { step in
                                HStack(alignment: .top, spacing: 8) {
                                    LumenDot(color: Instrument.faint, size: 5)
                                        .padding(.top, 6)
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(AgentTaskStepPresenter.label(
                                            stepType: step.stepType,
                                            toolName: step.toolName))
                                            .font(.caption.weight(.semibold))
                                            .foregroundStyle(Instrument.fg2)
                                        if let content = AgentTaskStepPresenter.body(
                                            stepType: step.stepType,
                                            toolName: step.toolName,
                                            content: step.content) {
                                            Text(content)
                                                .font(.caption)
                                                .foregroundStyle(Instrument.muted)
                                                .lineLimit(4)
                                        }
                                    }
                                }
                            }
                        }
                    }

                    if [.pending, .queued, .running, .paused].contains(detail.task.status) {
                        VStack(alignment: .leading, spacing: 8) {
                            Text("중간 지시")
                                .font(.headline)
                            HStack {
                                TextField("다음 단계에 반영할 내용", text: $steering)
                                    .textFieldStyle(.roundedBorder)
                                Button("보내기") {
                                    Task { await steer() }
                                }
                                .disabled(steering.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                            }
                            Button("작업 취소", role: .destructive) {
                                Task { await cancel() }
                            }
                        }
                    } else if detail.task.resumable {
                        Button("중단 지점에서 이어하기") {
                            Task { await resume() }
                        }
                        .buttonStyle(.borderedProminent)
                    }
                } else {
                    ProgressView("작업을 불러오고 있어요")
                        .frame(maxWidth: .infinity)
                        .padding(.top, 80)
                }
            }
            .padding(16)
        }
        .background(Instrument.bg)
        .navigationTitle("작업 상세")
        .navigationBarTitleDisplayMode(.inline)
        .overlay(alignment: .bottom) {
            if let errorMessage {
                Text(errorMessage)
                    .font(.footnote)
                    .foregroundStyle(.red)
                    .padding(10)
                    .background(.regularMaterial, in: Capsule())
                    .padding(.bottom, 12)
            }
        }
        .task {
            while !Task.isCancelled {
                await load()
                let isActive = detail.map { [.pending, .queued, .running, .paused].contains($0.task.status) } ?? true
                do {
                    try await Task.sleep(for: .seconds(isActive ? 2 : 10))
                } catch {
                    return
                }
            }
        }
    }

    private func load() async {
        do {
            async let detailRequest = model.client.agentTask(id: taskId)
            async let approvalRequest = model.client.pendingAgentTaskApprovals()
            async let subagentRequest = model.client.agentTaskSubagents(id: taskId)
            detail = try await detailRequest
            approvals = (try? await approvalRequest) ?? []
            // 서브에이전트 조회 실패는 상세를 막지 않는다(fail-open — 패널만 비움)
            subagents = (try? await subagentRequest) ?? []
            errorMessage = nil
        } catch {
            errorMessage = "작업 상태를 불러오지 못했습니다"
        }
    }

    private func steer() async {
        let value = steering.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !value.isEmpty else { return }
        do {
            try await model.client.steerAgentTask(id: taskId, message: value)
            steering = ""
        } catch {
            errorMessage = "지시를 보내지 못했습니다"
        }
    }

    private func cancel() async {
        do {
            try await model.client.cancelAgentTask(id: taskId)
            await load()
        } catch {
            errorMessage = "작업을 취소하지 못했습니다"
        }
    }

    private func resume() async {
        do {
            _ = try await model.client.resumeAgentTask(id: taskId)
            await load()
        } catch {
            errorMessage = "작업을 이어서 시작하지 못했습니다"
        }
    }
}

private struct AgentTaskApprovalCard: View {
    let approval: AgentTaskApproval
    let onResolved: () async -> Void
    @Environment(AppModel.self) private var model
    @State private var answer = ""
    @State private var isBusy = false

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Label(
                headerTitle,
                systemImage: approval.isQuestion ? "questionmark.bubble" : "checkmark.shield")
                .font(.system(size: 14, weight: .semibold))
                .foregroundStyle(Instrument.warn)
            // 역할 모델 전환 질문 — 웹 카드처럼 도구 이름·질문 줄글 대신 역할·지금 모델·사유·바꿀 모델을 보인다
            // (줄글은 구조를 모르는 클라이언트용이라 "번호나 선택지 이름으로 답하세요"로 끝난다).
            if let modelSwitch = approval.modelSwitch {
                AgentTaskModelSwitchSummary(question: modelSwitch)
            } else {
                Text(approval.toolName)
                    .font(Instrument.mono(size: 12))
                    .foregroundStyle(Instrument.muted)
            }
            // 무엇을 승인하는지 — bash 는 실행할 명령, 질문(ask_human·mcp_elicit)은 질문 본문.
            // 구조화 질문(선택지·권장안)은 버튼으로 — 누르면 아래 답변 입력란이 채워진다. 구조가 없거나 답변 입력란이 없는
            // 질문(승인·거절, 넘겨받기)이면 줄글 그대로(서버 줄글에 질문과 선택지가 다 적혀 있다).
            if approval.modelSwitch != nil {
                EmptyView()
            } else if !approval.questions.isEmpty && approval.answerKind == .text {
                AgentTaskQuestionChoices(intro: approval.intro, questions: approval.questions) { answer = $0 }
            } else if let summary = approval.argumentSummary {
                Text(summary)
                    .font(.system(
                        size: approval.isQuestion ? 15 : 13,
                        weight: approval.isQuestion ? .semibold : .regular,
                        design: approval.isQuestion ? .default : .monospaced))
                    .foregroundStyle(Instrument.fg)
                    .lineLimit(6)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(10)
                    .background(Instrument.bg, in: RoundedRectangle(cornerRadius: 10))
                    .textSelection(.enabled)
            }
            switch approval.answerKind {
            case .choices:
                // 선택지가 정해진 질문 — 버튼이 곧 답(id 를 답변으로 보낸다). 웹처럼 답변 입력란·거절은 없다('작업 중단'이 거절을 대신한다).
                AgentTaskAnswerChoiceButtons(choices: approval.answerChoices) { choice in
                    Task { await answer(choice) }
                }
                .disabled(isBusy)
            case .approval:
                // 승인·거절로 답하는 질문 — 웹처럼 답변 입력란 없이 두 버튼. 글을 보내지 않고 승인·거절로 결정한다
                // (글 답은 서버가 거절로 읽는다). 질문이라 작업 자동 승인은 없다.
                AgentTaskAnswerChoiceButtons(
                    choices: AgentTaskQuestionText.approvalChoices,
                    destructiveChoiceID: AgentTaskQuestionText.rejectChoice.id
                ) { choice in
                    Task { await decide(approve: choice == AgentTaskQuestionText.approveChoice) }
                }
                .disabled(isBusy)
            case .browserHandoff:
                // 브라우저 넘겨받기 질문 — 앱에는 넘겨받기 창이 없다. 웹에서 이어 달라고 알리고 거절만 남긴다
                // (승인은 질문을 닫아 웹의 돌려주기를 막고, 글 답은 하지 않은 일을 한 것으로 에이전트에 알린다).
                Text(AgentTaskQuestionText.browserHandoffNotice)
                    .font(.caption)
                    .foregroundStyle(Instrument.fg2)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .fixedSize(horizontal: false, vertical: true)
                HStack {
                    rejectButton
                    Spacer()
                }
                .disabled(isBusy)
            case .text:
                TextField("에이전트에게 답변", text: $answer)
                    .textFieldStyle(.roundedBorder)
                HStack {
                    Button("거절", role: .destructive) {
                        Task { await decide(approve: false) }
                    }
                    Spacer()
                    Button("답변 보내기") {
                        Task { await sendAnswer() }
                    }
                    .buttonStyle(.borderedProminent)
                    .disabled(answer.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || isBusy)
                }
            case nil:
                // 좁은 화면·큰 글자에서는 세 버튼이 한 줄에 들어가지 않는다 — 글자를 쪼개지 않고 세로로 쌓는다.
                ViewThatFits(in: .horizontal) {
                    HStack {
                        rejectButton
                        Spacer()
                        if approval.offersAutoApprove { autoApproveButton }
                        approveButton
                    }
                    VStack(alignment: .leading, spacing: 10) {
                        rejectButton
                        if approval.offersAutoApprove { autoApproveButton }
                        approveButton
                    }
                }
                .disabled(isBusy)
                // 웹은 버튼 말풍선으로 보이는 설명 — iOS 는 말풍선이 없어 보조 줄로 그린다(질문 카드에는 이 버튼이 없다).
                if approval.offersAutoApprove {
                    Text(AgentTaskApprovalText.autoApproveSummary)
                        .font(.caption)
                        .foregroundStyle(Instrument.muted)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
        .padding(14)
        .background(Instrument.surface, in: RoundedRectangle(cornerRadius: 14))
        .overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(Instrument.warn.opacity(0.5)))
    }

    private var headerTitle: String {
        if approval.modelSwitch != nil { return AgentTaskModelSwitchText.title }
        return approval.isQuestion ? "에이전트 질문" : "도구 실행 승인"
    }

    private var rejectButton: some View {
        Button("거절", role: .destructive) {
            Task { await decide(approve: false) }
        }
    }

    private var autoApproveButton: some View {
        Button(AgentTaskApprovalText.autoApproveButton) {
            Task { await autoApprove() }
        }
    }

    private var approveButton: some View {
        Button("승인") {
            Task { await decide(approve: true) }
        }
        .buttonStyle(.borderedProminent)
    }

    private func decide(approve: Bool) async {
        isBusy = true
        defer { isBusy = false }
        try? await model.client.resolveAgentTaskApproval(id: approval.id, approve: approve)
        await onResolved()
    }

    private func sendAnswer() async {
        let value = answer.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !value.isEmpty else { return }
        isBusy = true
        defer { isBusy = false }
        try? await model.client.answerAgentTaskApproval(id: approval.id, text: value)
        await onResolved()
    }

    private func answer(_ choice: AgentTaskAnswerChoice) async {
        isBusy = true
        defer { isBusy = false }
        try? await model.client.answerAgentTaskApproval(id: approval.id, choice: choice)
        await onResolved()
    }

    private func autoApprove() async {
        isBusy = true
        defer { isBusy = false }
        try? await model.client.autoApproveAgentTask(id: approval.taskId)
        await onResolved()
    }
}
