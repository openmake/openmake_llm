// 대화 화면 — LUMEN 시안 ③④ : 도트 헤더 · user 버블(테일) · 캡슐 컴포저 · 모드 칩
import SwiftUI
import PhotosUI
import UniformTypeIdentifiers
import OpenMakeKit

struct ConversationDetailView: View {
    /// nil = 새 대화 (첫 전송 시 session_created 로 sessionId 채택)
    let session: OpenMakeClient.SessionSummary?

    @Environment(AppModel.self) private var model
    @State private var chat: ChatSessionModel?
    @State private var draft = ""
    /// 분기로 전환한 세션의 제목 — 없으면 진입 세션 제목
    @State private var branchedTitle: String?

    var body: some View {
        Group {
            if let chat {
                ChatTranscriptView(chat: chat, draft: $draft, onBranched: switchToBranch)
                    .id(ObjectIdentifier(chat))
            } else {
                ProgressView()
            }
        }
        .background(Instrument.bg)
        .toolbar {
            ToolbarItem(placement: .principal) {
                VStack(spacing: 1) {
                    Text(branchedTitle ?? session?.title ?? "새 대화")
                        .font(.system(size: 15, weight: .semibold))
                        .foregroundStyle(Instrument.fg)
                        .lineLimit(1)
                    Text(activeModelName)
                        .font(.system(size: 10.5))
                        .foregroundStyle(Instrument.muted)
                }
            }
            ToolbarItem(placement: .topBarTrailing) {
                ModelAgentMenu()
                    .tint(Instrument.fg2)
            }
        }
        .navigationBarTitleDisplayMode(.inline)
        .task {
            if chat == nil {
                let chatModel = ChatSessionModel(
                    client: model.client,
                    serverURL: AppConfig.serverURL,
                    sessionId: session?.id)
                chat = chatModel
                await chatModel.loadHistory()
                #if DEBUG
                // 시뮬레이터 스모크: 새 대화에 자동 전송 (Release 미포함)
                if session == nil,
                   let message = ProcessInfo.processInfo.environment["OPENMAKE_UITEST_MESSAGE"],
                   !message.isEmpty, chatModel.messages.isEmpty {
                    await chatModel.send(message, model: model.selectedModelId, modes: model.modes)
                }
                #endif
            }
        }
        .onDisappear {
            chat?.teardown()
        }
    }

    /// 분기한 새 세션으로 화면을 전환한다 — 웹과 같이 원본 세션은 그대로 남는다
    private func switchToBranch(_ cloned: OpenMakeClient.ClonedSession) {
        chat?.teardown()
        let chatModel = ChatSessionModel(
            client: model.client,
            serverURL: AppConfig.serverURL,
            sessionId: cloned.id)
        chat = chatModel
        branchedTitle = cloned.title
        Task { await chatModel.loadHistory() }
    }

    private var activeModelName: String {
        let full = model.selectedModelId ?? model.modelCatalog?.defaultModel ?? ""
        let short = full.split(separator: ":").last.map(String.init) ?? full
        if model.selectedAgentId != nil,
           let agent = model.agents.first(where: { $0.id == model.selectedAgentId }) {
            return "\(short) · \(agent.name)"
        }
        return short.isEmpty ? "OpenMake" : short
    }
}

/// 모델/에이전트 선택 메뉴 — nil 선택 = 서버 기본/에이전트 미지정
struct ModelAgentMenu: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        Menu {
            if let catalog = model.chatModelCatalog {
                Section("모델") {
                    ForEach(catalog.models.filter { $0.available != false }, id: \.modelId) { entry in
                        Button {
                            model.selectedModelId = entry.modelId
                        } label: {
                            if isSelected(entry.modelId, catalog: catalog) {
                                Label(entry.name, systemImage: "checkmark")
                            } else {
                                Text(entry.name)
                            }
                        }
                    }
                }
            }
            if !model.agents.isEmpty {
                Section("에이전트") {
                    Button {
                        model.selectedAgentId = nil
                    } label: {
                        if model.selectedAgentId == nil {
                            Label("없음", systemImage: "checkmark")
                        } else {
                            Text("없음")
                        }
                    }
                    ForEach(model.agents.filter(\.is_active), id: \.id) { agent in
                        Button {
                            model.selectedAgentId = agent.id
                        } label: {
                            if model.selectedAgentId == agent.id {
                                Label(agentTitle(agent), systemImage: "checkmark")
                            } else {
                                Text(agentTitle(agent))
                            }
                        }
                    }
                }
            }
        } label: {
            Image(systemName: "slider.horizontal.3")
        }
    }

    private func isSelected(_ modelId: String, catalog: ModelCatalog) -> Bool {
        (model.selectedModelId ?? catalog.defaultModel) == modelId
    }

    private func agentTitle(_ agent: OpenMakeClient.UserAgent) -> String {
        [agent.icon, agent.name].compactMap { $0 }.joined(separator: " ")
    }
}

private struct ChatTranscriptView: View {
    @Environment(AppModel.self) private var model
    @Bindable var chat: ChatSessionModel
    @Binding var draft: String
    let onBranched: (OpenMakeClient.ClonedSession) -> Void

    @State private var photoItems: [PhotosPickerItem] = []
    @State private var pendingImages: [String] = []
    @State private var pendingFiles: [WsAttachedFile] = []
    @State private var showFileImporter = false
    @State private var attachError: String?
    @State private var selectedArtifact: ArtifactDocument?
    @State private var selectedAgentTaskId: String?

    var body: some View {
        VStack(spacing: 0) {
            transcript

            if let notice = chat.noticeText, chat.errorMessage == nil, attachError == nil {
                Text(notice)
                    .font(.footnote)
                    .foregroundStyle(Instrument.muted)
                    .padding(.horizontal, 16)
                    .padding(.bottom, 4)
            }
            if let error = chat.errorMessage ?? attachError {
                Text(error)
                    .font(.footnote)
                    .foregroundStyle(.red)
                    .padding(.horizontal, 16)
                    .padding(.bottom, 4)
            }

            if !chat.activeSkills.isEmpty {
                ActiveSkillBar(skills: chat.activeSkills)
                    .transition(.opacity)
            }

            ChatComposer(
                draft: $draft,
                photoItems: $photoItems,
                pendingImages: $pendingImages,
                pendingFiles: $pendingFiles,
                showFileImporter: $showFileImporter,
                isStreaming: chat.isStreaming,
                onSubmit: submit)
        }
        .fileImporter(
            isPresented: $showFileImporter,
            allowedContentTypes: [.pdf, .plainText, .commaSeparatedText, .json, .data],
            allowsMultipleSelection: false
        ) { result in
            if case .success(let urls) = result, let url = urls.first {
                importFile(at: url)
            }
        }
        .onChange(of: photoItems) {
            Task { await loadPhotos() }
        }
        .sheet(item: $selectedArtifact) { artifact in
            ArtifactViewer(document: artifact)
        }
        .navigationDestination(isPresented: Binding(
            get: { selectedAgentTaskId != nil },
            set: { if !$0 { selectedAgentTaskId = nil } }
        )) {
            if let selectedAgentTaskId {
                AgentTaskDetailView(taskId: selectedAgentTaskId)
            }
        }
    }

    private var transcript: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 18) {
                    ForEach(Array(chat.messages.enumerated()), id: \.offset) { _, message in
                        MessageRow(
                            message: message,
                            onBranch: branchAction(for: message),
                            onOpenArtifact: { selectedArtifact = $0 })
                    }

                    if let task = chat.activeAgentTask {
                        AgentTaskCard(task: task.task, latestStep: task.steps.last) {
                            selectedAgentTaskId = task.task.id
                        }
                    }

                    ForEach(chat.artifacts) { artifact in
                        ArtifactCard(document: artifact) {
                            selectedArtifact = artifact
                        }
                    }

                    if !chat.streamingText.isEmpty {
                        VStack(alignment: .leading, spacing: 6) {
                            AssistantHead()
                            MarkdownText(content: chat.streamingText + " ▍")
                            if let served = chat.streamingModel { ServedModelCaption(model: served) }
                            SourcesDisclosure(content: chat.streamingText, sources: chat.streamingSources)
                        }
                    }
                    // 멀티모달 작업 목록 — 이미지·영상·음성 capability 작업의 상태(웹 진행 배너 대응)
                    if chat.isStreaming, let progress = chat.orchestrator {
                        OrchestratorProgressCard(progress: progress)
                    }
                    // 진행 카드 — 스트리밍 중에는 본문 아래에도 계속 보여 "살아있음" 을 알린다
                    if chat.isStreaming {
                        ActivityProgressCard(
                            statusText: chat.statusText ?? (chat.isThinking ? "답변을 생각하고 있어요" : "응답을 기다리고 있어요"),
                            kind: chat.activityKind,
                            startedAt: chat.streamStartedAt,
                            log: chat.activityLog,
                            onStop: { Task { await chat.stopStreaming() } })
                    }
                    Color.clear.frame(height: 1).id("bottom")
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 12)
            }
            .scrollDismissesKeyboard(.interactively)
            .onChange(of: chat.streamingText) {
                withAnimation(.easeOut(duration: 0.1)) { proxy.scrollTo("bottom", anchor: .bottom) }
            }
            .onChange(of: chat.messages.count) {
                proxy.scrollTo("bottom", anchor: .bottom)
            }
        }
    }

    /// 이력에서 불러온(DB id 가 있는) 답변에서만, 생성 중이 아닐 때 분기를 제공한다(웹 동작 줄과 같은 조건)
    private func branchAction(for message: OpenMakeClient.ChatMessage) -> (() -> Void)? {
        guard message.role == .assistant, !chat.isStreaming,
              let raw = message.id, let messageId = Int(raw) else { return nil }
        return {
            Task {
                if let cloned = await chat.branch(uptoMessageId: messageId) {
                    onBranched(cloned)
                }
            }
        }
    }

    private func submit() {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        draft = ""
        attachError = nil
        let images = pendingImages
        let files = pendingFiles
        pendingImages = []
        pendingFiles = []
        let wantsLocation = model.modes.attachLocation
        Task {
            // 위치 첨부 ON 이면 이 턴에 한해 GPS 1회 획득 (거부/실패 시 위치 없이 진행)
            var location: UserLocation?
            if wantsLocation, let coord = await LocationProvider.shared.currentLocation() {
                location = UserLocation(lat: coord.lat, lng: coord.lng)
            }
            await chat.send(
                text,
                model: model.selectedModelId,
                userAgentId: model.selectedAgentId,
                images: images,
                files: files,
                modes: model.modes,
                userLocation: location)
        }
    }

    private func loadPhotos() async {
        for item in photoItems {
            // HEIC 등 서버가 저장하지 않는 형식은 JPEG 로 바꿔 보낸다(PhotoAttachmentEncoder)
            if let data = try? await item.loadTransferable(type: Data.self),
               let dataURL = PhotoAttachmentEncoder.dataURL(for: data) {
                pendingImages.append(dataURL)
            } else {
                attachError = "사진을 읽지 못했습니다"
            }
        }
        photoItems = []
    }

    private func importFile(at url: URL) {
        let accessing = url.startAccessingSecurityScopedResource()
        defer { if accessing { url.stopAccessingSecurityScopedResource() } }
        guard let data = try? Data(contentsOf: url) else {
            attachError = "파일을 읽지 못했습니다"
            return
        }
        let type = UTType(filenameExtension: url.pathExtension)
        if type?.conforms(to: .text) == true, let text = String(data: data, encoding: .utf8) {
            pendingFiles.append(.text(
                name: url.lastPathComponent,
                mimeType: type?.preferredMIMEType ?? "text/plain",
                content: text))
            return
        }
        do {
            pendingFiles.append(try .binaryDocument(
                name: url.lastPathComponent,
                mimeType: type?.preferredMIMEType ?? "application/octet-stream",
                data: data))
        } catch {
            attachError = "파일이 너무 큽니다 (최대 20MB)"
        }
    }
}

/// assistant 응답 헤더 — 시그니처 도트 + 워드마크 캡션
private struct AssistantHead: View {
    var pulsing = true

    var body: some View {
        HStack(spacing: 6) {
            LumenDot(pulsing: pulsing)
            Text("OpenMake")
                .font(.system(size: 11, weight: .semibold))
                .foregroundStyle(Instrument.muted)
        }
    }
}

/// LUMEN 메시지 행 — user 는 테일 버블(우측), assistant 는 도트 헤더 + 전체폭 마크다운
private struct MessageRow: View {
    let message: OpenMakeClient.ChatMessage
    var onBranch: (() -> Void)?
    var onOpenArtifact: (ArtifactDocument) -> Void = { _ in }

    var body: some View {
        if message.role == .user {
            HStack(alignment: .bottom) {
                Spacer(minLength: 48)
                VStack(alignment: .trailing, spacing: 4) {
                    if let images = message.images, !images.isEmpty {
                        UserMessageImageStrip(sources: images)
                    }
                    Text(message.content)
                        .font(.system(size: 15))
                        .textSelection(.enabled)
                        .foregroundStyle(Instrument.fg)
                        .padding(.horizontal, 14)
                        .padding(.vertical, 9)
                        .background(
                            Instrument.surface2,
                            in: UnevenRoundedRectangle(
                                topLeadingRadius: 18, bottomLeadingRadius: 18,
                                bottomTrailingRadius: 4, topTrailingRadius: 18))
                }
            }
        } else {
            VStack(alignment: .leading, spacing: 6) {
                AssistantHead(pulsing: false)
                assistantBody
                // 끝까지 받지 못하고 중단된 답(241) — 본문이 비어 있을 수 있어 까닭을 적는다
                if message.interrupted == true {
                    Text("중단됨")
                        .font(.system(size: 12))
                        .foregroundStyle(Instrument.muted)
                }
                // 이 답변을 실제로 생성한 모델(히스토리는 저장된 응답 model, 방금 받은 답은 served_model)
                if let served = message.model, !served.isEmpty { ServedModelCaption(model: served) }
                SourcesDisclosure(content: message.content, sources: (message.sources ?? []).map(ChatSourceItem.init))
                // 본문은 길게 누르면 텍스트 선택이라 메뉴를 겹치지 않고 답변 아래 작은 메뉴로 둔다
                if let onBranch {
                    Menu {
                        Button("여기서 분기", systemImage: "arrow.triangle.branch", action: onBranch)
                    } label: {
                        Image(systemName: "ellipsis")
                            .font(.system(size: 14, weight: .medium))
                            .foregroundStyle(Instrument.muted)
                            .frame(width: 44, height: 28, alignment: .leading)
                            .contentShape(Rectangle())
                    }
                    .accessibilityLabel("답변 메뉴")
                }
            }
        }
    }

    /// 답 본문 — 예전 행에 남은 아티팩트 태그 원문은 그 자리에 끊긴 카드("받은 데까지만")로 그린다(RawArtifactTags).
    /// 원문이 없으면 종전대로 마크다운 하나. 저장된 아티팩트(placeholder)는 종전대로 대화 아래 카드 목록에 있다.
    @ViewBuilder
    private var assistantBody: some View {
        if let segments = RawArtifactTags.split(message.content) {
            ForEach(Array(segments.enumerated()), id: \.offset) { _, segment in
                switch segment {
                case .text(let text):
                    MarkdownText(content: text)
                case .artifact(let raw):
                    let document = ArtifactDocument(raw: raw)
                    ArtifactCard(document: document) { onOpenArtifact(document) }
                }
            }
        } else {
            MarkdownText(content: message.content)
        }
    }
}

/// 답변 웹검색 출처(F19.4) — 본문 [N] 과 같은 번호의 접이식 목록. 웹의 인용 팝오버 대신 목록으로 보인다.
/// 저장된 sources 전체가 아니라 본문이 쓴 것(인용 마커가 가리킨 번호 · 본문에 주소가 나온 출처)만 보이고, 걸러서 0개면 숨긴다
/// (`ChatSourceFilter` — 웹 인용 칩과 같은 판정). 스트리밍 중엔 지금까지 도착한 본문으로 거른다 — 마커·끝 목록이 오는 만큼 늘고,
/// 끝나면 저장된 답과 같은 목록이 된다(전체를 보였다가 끝에 줄어드는 일이 없다).
private struct SourcesDisclosure: View {
    let items: [ChatSourceItem]
    @State private var expanded = false

    init(content: String, sources: [ChatSourceItem]) {
        items = ChatSourceFilter.visibleSources(in: content, from: sources)
    }

    var body: some View {
        if !items.isEmpty {
            DisclosureGroup(isExpanded: $expanded) {
                VStack(alignment: .leading, spacing: 10) {
                    ForEach(items) { item in
                        VStack(alignment: .leading, spacing: 2) {
                            if let url = URL(string: item.url) {
                                Link(destination: url) {
                                    Text("[\(item.n)] \(item.title)")
                                        .font(.footnote.weight(.medium))
                                        .foregroundStyle(Instrument.accent)
                                        .multilineTextAlignment(.leading)
                                }
                            } else {
                                Text("[\(item.n)] \(item.title)").font(.footnote.weight(.medium))
                            }
                            Text(item.domain)
                                .font(.caption2.monospaced())
                                .foregroundStyle(Instrument.muted)
                            if !item.snippet.isEmpty {
                                Text(item.snippet)
                                    .font(.caption)
                                    .foregroundStyle(Instrument.fg)
                                    .lineLimit(3)
                            }
                        }
                        .accessibilityElement(children: .combine)
                    }
                }
                .padding(.top, 6)
            } label: {
                Label("출처 \(items.count)", systemImage: "link")
                    .font(.caption)
                    .foregroundStyle(Instrument.muted)
            }
            .tint(Instrument.muted)
        }
    }
}

/// LUMEN 컴포저 — accent-soft + 버튼, surface 입력 카드, 모드 칩(도트)
private struct ChatComposer: View {
    @Environment(AppModel.self) private var model
    /// 카메라 촬영 시트 (폰 기능 3단계) — 촬영 결과는 pendingImages(vision 채널)로
    @State private var showCamera = false
    /// 음성 입력 (폰 기능 3단계) — 녹음 중 실시간 전사를 draft 에 반영
    @State private var speech = SpeechRecognizer()
    /// 녹음 시작 시점의 기존 입력 — 실시간 전사가 이어붙도록 보존(덮어쓰기 방지)
    @State private var draftBeforeRecording = ""
    /// 에이전트 작업 승인 정책 시트 — "+" 메뉴 항목·정책 칩에서 연다
    @State private var showApprovalPolicy = false
    @Binding var draft: String
    @Binding var photoItems: [PhotosPickerItem]
    @Binding var pendingImages: [String]
    @Binding var pendingFiles: [WsAttachedFile]
    @Binding var showFileImporter: Bool
    let isStreaming: Bool
    let onSubmit: () -> Void

    private var canSend: Bool {
        !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !isStreaming
    }

    var body: some View {
        @Bindable var model = model
        VStack(spacing: 8) {
            attachmentChips
            modeChips

            HStack(alignment: .bottom, spacing: 8) {
                Menu {
                    Section("첨부") {
                        PhotosPicker(selection: $photoItems, maxSelectionCount: 3, matching: .images) {
                            Label("사진", systemImage: "photo")
                        }
                        if CameraPicker.isCameraAvailable {
                            Button { showCamera = true } label: {
                                Label("카메라", systemImage: "camera")
                            }
                        }
                        Button { showFileImporter = true } label: {
                            Label("파일", systemImage: "doc")
                        }
                    }
                    Section("모드") {
                        Toggle("웹 검색", systemImage: "globe", isOn: $model.modes.webSearch)
                        Toggle("추론", systemImage: "brain", isOn: $model.modes.thinking)
                        Toggle("이미지 생성", systemImage: "photo.badge.plus", isOn: $model.modes.imageGen)
                        Toggle("아티팩트", systemImage: "doc.richtext", isOn: $model.modes.artifact)
                        Toggle("토론", systemImage: "person.2.wave.2", isOn: $model.modes.discussion)
                        Toggle("딥리서치", systemImage: "magnifyingglass.circle", isOn: $model.modes.deepResearch)
                        Toggle("에이전트 작업", systemImage: "wand.and.stars", isOn: $model.modes.agentTask)
                        if model.modes.agentTask {
                            approvalPolicyMenuItem
                        }
                        Toggle("위치 첨부", systemImage: "location", isOn: $model.modes.attachLocation)
                    }
                    Picker("응답 스타일", systemImage: "text.alignleft", selection: $model.modes.style) {
                        Text("간결").tag(Style.concise)
                        Text("기본").tag(Style.styleDefault)
                        Text("상세").tag(Style.verbose)
                    }
                } label: {
                    Image(systemName: "plus")
                        .font(.system(size: 17, weight: .medium))
                        .foregroundStyle(Instrument.accent)
                        .frame(width: 36, height: 36)
                        .background(Instrument.accentSoft, in: Circle())
                }

                HStack(alignment: .bottom, spacing: 6) {
                    TextField("무엇이든 물어보세요", text: $draft, axis: .vertical)
                        .font(.system(size: 15))
                        .lineLimit(1...5)
                        .padding(.leading, 14)
                        .padding(.vertical, 9)

                    Button {
                        if speech.isRecording {
                            speech.stop() // 실시간 반영이 이미 draft 를 채움 — 종료만
                        } else {
                            draftBeforeRecording = draft
                            Task { await speech.start() }
                        }
                    } label: {
                        Image(systemName: speech.isRecording ? "mic.fill" : "mic")
                            .font(.system(size: 14, weight: .semibold))
                            .foregroundStyle(speech.isRecording ? Color.red : Instrument.faint)
                            .frame(width: 30, height: 30)
                            .symbolEffect(.pulse, isActive: speech.isRecording)
                    }
                    .padding(.bottom, 3)

                    Button(action: onSubmit) {
                        Image(systemName: "arrow.up")
                            .font(.system(size: 14, weight: .semibold))
                            .foregroundStyle(canSend ? Instrument.accentFg : Instrument.faint)
                            .frame(width: 30, height: 30)
                            .background(canSend ? Instrument.accent : Instrument.surface3, in: Circle())
                    }
                    .disabled(!canSend)
                    .padding(.trailing, 4)
                    .padding(.bottom, 3)
                }
                .background(Instrument.surface, in: RoundedRectangle(cornerRadius: 22))
                .overlay(RoundedRectangle(cornerRadius: 22).strokeBorder(Instrument.border))
                .shadow(color: .black.opacity(0.06), radius: 8, y: 2)
            }
        }
        .padding(.horizontal, 12)
        .padding(.top, 6)
        .padding(.bottom, 8)
        .background(Instrument.bg)
        .sheet(isPresented: $showCamera) {
            CameraPicker { data in
                pendingImages.append(DataURL.encode(data, mimeType: "image/jpeg"))
            }
            .ignoresSafeArea()
        }
        .sheet(isPresented: $showApprovalPolicy) {
            AgentTaskApprovalPolicySheet(policy: $model.modes.agentApprovalPolicy)
        }
        .onChange(of: speech.transcript) { _, text in
            // 실시간 전사 — 녹음 시작 시점 입력 뒤에 이어붙인다(기존 입력 덮어쓰기 방지)
            guard speech.isRecording, !text.isEmpty else { return }
            draft = draftBeforeRecording.isEmpty ? text : draftBeforeRecording + " " + text
        }
    }

    @ViewBuilder
    private var modeChips: some View {
        let labels = model.modes.activeLabels
        if !labels.isEmpty {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    ForEach(labels, id: \.self) { label in
                        ModeChip(label: label, systemImage: modeSymbol(label))
                    }
                    // 에이전트 작업으로 보낼 때 쓰일 승인 정책 — 눌러서 바로 바꿀 수 있다(웹 작성창의 "승인:" 선택과 같은 자리).
                    if model.modes.agentTask {
                        Button { showApprovalPolicy = true } label: {
                            ModeChip(label: AgentTaskApprovalText.title(model.modes.agentApprovalPolicy), systemImage: "checkmark.shield")
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("\(AgentTaskApprovalText.policyHeader): \(AgentTaskApprovalText.title(model.modes.agentApprovalPolicy))")
                    }
                }
                .padding(.horizontal, 4)
            }
        }
    }

    /// "+" 메뉴 안의 승인 정책 항목 — 이름 아래에 지금 고른 정책을 보이고, 누르면 정책 시트(세 정책 + 각주)를 연다.
    /// 메뉴 하위 항목의 보조 줄은 세 줄에서 잘려 각주를 다 보일 수 없어서 시트로 띄운다.
    private var approvalPolicyMenuItem: some View {
        Button { showApprovalPolicy = true } label: {
            Label(AgentTaskApprovalText.policyHeader, systemImage: "checkmark.shield")
            Text(AgentTaskApprovalText.title(model.modes.agentApprovalPolicy))
        }
    }

    @ViewBuilder
    private var attachmentChips: some View {
        if !pendingImages.isEmpty || !pendingFiles.isEmpty {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    if !pendingImages.isEmpty {
                        chip(label: "사진 \(pendingImages.count)장", systemImage: "photo.on.rectangle") {
                            pendingImages.removeAll()
                        }
                    }
                    ForEach(pendingFiles, id: \.id) { file in
                        chip(label: file.name, systemImage: "doc") {
                            pendingFiles.removeAll { $0.id == file.id }
                        }
                    }
                }
                .padding(.horizontal, 4)
            }
        }
    }

    private func chip(label: String, systemImage: String, onRemove: @escaping () -> Void) -> some View {
        HStack(spacing: 4) {
            Image(systemName: systemImage).font(.caption)
            Text(label).font(.caption)
            Button(action: onRemove) {
                Image(systemName: "xmark.circle.fill").font(.caption)
            }
        }
        .foregroundStyle(Instrument.fg2)
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .background(Instrument.surface2, in: Capsule())
    }

    private func modeSymbol(_ label: String) -> String? {
        switch label {
        case "웹 검색": "globe"
        case "추론": "brain"
        case "이미지": "photo.badge.plus"
        case "아티팩트": "doc.richtext"
        case "토론": "person.2.wave.2"
        case "딥리서치": "magnifyingglass.circle"
        case "에이전트 작업": "wand.and.stars"
        default: nil
        }
    }
}
