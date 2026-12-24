// 대화 목록 — LUMEN 시안 ② : 워드마크 네비 · 도트 메타 · accent FAB
import SwiftUI
import OpenMakeKit

struct ConversationListView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var sessions: [OpenMakeClient.SessionSummary] = []
    @State private var isLoading = false
    @State private var errorMessage: String?
    @State private var showNewChat = false
    @State private var showSettings = false
    @State private var showDrawer = false
    @State private var showAgentTasks = false
    @State private var showCompare = false
    @State private var selectedSession: OpenMakeClient.SessionSummary?
    @State private var searchText = ""
    @State private var autoChatFired = false
    @State private var folders: [OpenMakeClient.ConversationFolder] = []
    /// 필터 메뉴의 태그 후보 — 전체 목록을 불러올 때만 갱신(필터 중엔 목록이 좁아지므로)
    @State private var knownTags: [String] = []
    @State private var filter: SessionListFilter = .all
    @State private var organizingSession: OpenMakeClient.SessionSummary?

    private var filtered: [OpenMakeClient.SessionSummary] {
        let query = searchText.trimmingCharacters(in: .whitespaces)
        guard !query.isEmpty else { return sessions }
        return sessions.filter { $0.title.localizedCaseInsensitiveContains(query) }
    }

    var body: some View {
        NavigationStack {
            ZStack(alignment: .bottomTrailing) {
                Group {
                    if let errorMessage {
                        ContentUnavailableView(
                            "불러오기 실패", systemImage: "wifi.exclamationmark",
                            description: Text(errorMessage))
                    } else if sessions.isEmpty && !isLoading && filter != .all {
                        ContentUnavailableView(
                            "해당하는 대화가 없습니다", systemImage: "line.3.horizontal.decrease.circle",
                            description: Text("필터를 바꾸거나 전체 대화로 돌아가세요"))
                    } else if sessions.isEmpty && !isLoading {
                        ContentUnavailableView(
                            "대화가 없습니다", systemImage: "bubble.left.and.bubble.right",
                            description: Text("웹에서 시작한 대화도 여기 표시됩니다"))
                    } else {
                        List {
                            ForEach(filtered, id: \.id) { session in
                                NavigationLink(value: session) {
                                    VStack(alignment: .leading, spacing: 4) {
                                        Text(session.title)
                                            .font(.system(size: 15, weight: .semibold))
                                            .foregroundStyle(Instrument.fg)
                                            .lineLimit(1)
                                        HStack(spacing: 6) {
                                            LumenDot(size: 6)
                                            Text(rowMeta(session))
                                                .font(.caption)
                                                .foregroundStyle(Instrument.muted)
                                                .lineLimit(1)
                                        }
                                    }
                                    .padding(.vertical, 4)
                                }
                                .contextMenu {
                                    Button("폴더·태그 정리", systemImage: "folder.badge.gearshape") {
                                        organizingSession = session
                                    }
                                }
                                .listRowBackground(Instrument.bg)
                                .listRowSeparatorTint(Instrument.border)
                            }
                            .onDelete { offsets in
                                Task { await delete(at: offsets) }
                            }
                        }
                        .listStyle(.plain)
                        .scrollContentBackground(.hidden)
                    }
                }

                Button {
                    showNewChat = true
                } label: {
                    Image(systemName: "plus")
                        .font(.system(size: 21, weight: .medium))
                        .foregroundStyle(Instrument.accentFg)
                        .frame(width: 52, height: 52)
                        .background(Instrument.accent, in: Circle())
                        .shadow(color: Instrument.accent.opacity(0.35), radius: 10, y: 4)
                }
                .padding(.trailing, 18)
                .padding(.bottom, 10)
                .accessibilityLabel("새 대화")
            }
            // NavigationStack 밖에서 감싸면 메뉴 줄을 덮거나(safeAreaInset) 화면이 두 번 줄어든다(VStack)
            .safeAreaInset(edge: .top, spacing: 0) {
                if let notice = model.accountProtectionNotice {
                    AccountProtectionBanner(notice: notice) {
                        Task { await model.dismissAccountProtectionNotice() }
                    }
                }
            }
            .background(Instrument.bg)
            .toolbar {
                ToolbarItem(placement: .principal) {
                    Wordmark(size: 18)
                }
                ToolbarItem(placement: .topBarLeading) {
                    Button("메뉴", systemImage: "line.3.horizontal") {
                        setDrawerPresented(true)
                    }
                    .tint(Instrument.fg2)
                }
                ToolbarItem(placement: .topBarTrailing) {
                    filterMenu
                }
            }
            .navigationBarTitleDisplayMode(.inline)
            .searchable(text: $searchText, prompt: "대화 검색")
            .navigationDestination(for: OpenMakeClient.SessionSummary.self) { session in
                ConversationDetailView(session: session)
            }
            .navigationDestination(isPresented: $showNewChat) {
                ConversationDetailView(session: nil)
            }
            .navigationDestination(isPresented: $showAgentTasks) {
                AgentTaskListView()
            }
            .navigationDestination(isPresented: $showCompare) {
                CompareView()
            }
            .navigationDestination(isPresented: Binding(
                get: { selectedSession != nil },
                set: { if !$0 { selectedSession = nil } }
            )) {
                if let selectedSession {
                    ConversationDetailView(session: selectedSession)
                }
            }
            .sheet(isPresented: $showSettings) {
                SettingsSheet()
            }
            .sheet(isPresented: Binding(
                get: { organizingSession != nil },
                set: { if !$0 { organizingSession = nil } }
            )) {
                if let organizingSession {
                    SessionOrganizeSheet(session: organizingSession, folders: folders) {
                        await load()
                    }
                }
            }
            .refreshable { await load() }
            .task {
                await load()
                await model.loadCatalog()
                #if DEBUG
                // 시뮬레이터 스모크: 자동으로 새 대화 진입 (Release 미포함)
                if ProcessInfo.processInfo.environment["OPENMAKE_UITEST_MESSAGE"]?.isEmpty == false,
                   !autoChatFired {
                    autoChatFired = true
                    showNewChat = true
                }
                // 시뮬레이터 스모크: 최신 대화 자동 열기 (기존 대화 렌더 검증용)
                if let raw = ProcessInfo.processInfo.environment["OPENMAKE_UITEST_OPEN_LATEST"],
                   let index = Int(raw), !autoChatFired, sessions.indices.contains(index) {
                    autoChatFired = true
                    selectedSession = sessions[index]
                }
                // 시뮬레이터 스모크: 에이전트 작업 화면 자동 열기 (승인·질문 카드 렌더 검증용)
                if ProcessInfo.processInfo.environment["OPENMAKE_UITEST_AGENT_TASKS"] == "1", !autoChatFired {
                    autoChatFired = true
                    showAgentTasks = true
                }
                #endif
            }
            .onReceive(NotificationCenter.default.publisher(for: .openMakeNotificationURL)) { notification in
                guard let url = notification.object as? String else { return }
                handleNotificationURL(url)
            }
        }
        .tint(Instrument.accent)
        .overlay {
            if showDrawer {
                LumenDrawer(
                    sessions: sessions,
                    email: accountEmail,
                    onDismiss: { setDrawerPresented(false) },
                    onNewChat: {
                        showDrawer = false
                        showNewChat = true
                    },
                    onAgentTasks: {
                        showDrawer = false
                        showAgentTasks = true
                    },
                    onCompare: {
                        showDrawer = false
                        showCompare = true
                    },
                    onDeepResearch: {
                        model.modes.deepResearch = true
                        model.modes.agentTask = false
                        showDrawer = false
                        showNewChat = true
                    },
                    onConversation: { session in
                        showDrawer = false
                        selectedSession = session
                    },
                    onSettings: {
                        showDrawer = false
                        showSettings = true
                    })
            }
        }
    }

    /// 폴더·태그 필터 (F19.5) — 선택하면 서버 목록 쿼리로 다시 불러온다
    private var filterMenu: some View {
        Menu {
            Picker("필터", selection: Binding(
                get: { filter },
                set: { newValue in
                    filter = newValue
                    Task { await load() }
                }
            )) {
                Label("전체 대화", systemImage: "tray.full").tag(SessionListFilter.all)
                Label("미분류", systemImage: "tray").tag(SessionListFilter.unfiled)
                ForEach(folders, id: \.id) { folder in
                    Label("\(folder.name) (\(folder.sessionCount))", systemImage: "folder")
                        .tag(SessionListFilter.folder(folder.id))
                }
                ForEach(knownTags, id: \.self) { tag in
                    Label("#\(tag)", systemImage: "number").tag(SessionListFilter.tag(tag))
                }
            }
        } label: {
            Image(systemName: filter == .all
                ? "line.3.horizontal.decrease.circle"
                : "line.3.horizontal.decrease.circle.fill")
        }
        .tint(filter == .all ? Instrument.fg2 : Instrument.accent)
        .accessibilityLabel("폴더·태그 필터")
    }

    /// "모델 · 메시지 N · 폴더 · #태그"
    private func rowMeta(_ session: OpenMakeClient.SessionSummary) -> String {
        var parts = [shortModel(session.model), "메시지 \(session.messageCount)"]
        if let folderId = session.folderId, let folder = folders.first(where: { $0.id == folderId }) {
            parts.append(folder.name)
        }
        if let tags = session.tags, !tags.isEmpty {
            parts.append(tags.map { "#\($0)" }.joined(separator: " "))
        }
        return parts.joined(separator: " · ")
    }

    private var accountEmail: String? {
        if case .loggedIn(let user) = model.authState { return user.email }
        return nil
    }

    private func setDrawerPresented(_ presented: Bool) {
        if reduceMotion {
            showDrawer = presented
        } else {
            withAnimation(.easeOut(duration: 0.2)) {
                showDrawer = presented
            }
        }
    }

    private func handleNotificationURL(_ url: String) {
        showDrawer = false
        if url.hasPrefix("/agent-tasks") {
            selectedSession = nil
            showNewChat = false
            showAgentTasks = true
            return
        }
        let chatPrefix = "/chat/"
        guard url.hasPrefix(chatPrefix) else { return }
        let sessionId = String(url.dropFirst(chatPrefix.count))
        guard !sessionId.isEmpty else { return }
        showAgentTasks = false
        showNewChat = false
        if let session = sessions.first(where: { $0.id == sessionId }) {
            selectedSession = session
            return
        }
        Task {
            // 필터 중이면 알림 대상 대화가 목록에 없을 수 있다
            filter = .all
            await load()
            selectedSession = sessions.first { $0.id == sessionId }
        }
    }

    /// "local-llm:qwen3.6-35b-a3b" → "qwen3.6-35b-a3b" (provider prefix 제거)
    private func shortModel(_ model: String) -> String {
        model.split(separator: ":").last.map(String.init) ?? model
    }

    private func load() async {
        isLoading = true
        defer { isLoading = false }
        errorMessage = nil
        do {
            sessions = try await model.client.sessions(folderId: filter.folderQuery, tag: filter.tagQuery)
            if filter == .all {
                knownTags = Array(Set(sessions.flatMap { $0.tags ?? [] })).sorted()
            }
            // 폴더는 부가 정보 — 실패해도 목록은 보인다
            if let loaded = try? await model.client.folders() {
                folders = loaded
            }
        } catch let error as OpenMakeAPIError {
            if error == .notAuthenticated {
                await model.logout()
                return
            }
            errorMessage = "목록을 불러오지 못했습니다"
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func delete(at offsets: IndexSet) async {
        let targets = offsets.map { filtered[$0] }
        for target in targets {
            do {
                try await model.client.deleteSession(id: target.id)
                sessions.removeAll { $0.id == target.id }
            } catch {
                errorMessage = "삭제에 실패했습니다"
            }
        }
    }
}
