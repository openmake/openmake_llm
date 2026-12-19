// 배정한 모델을 쓸 수 없을 때 — 웹 settings/role-model-fallback-row.tsx 대응(모델 배정 화면 맨 위 한 줄).
// 배정한 외부 역할 모델을 못 쓸 때(크레딧·한도·키·무응답) 로컬로 바꿀지 정한다. 저장은 앱 설정(PUT /api/users/me/preferences
// `roleModelFallback`), 규칙은 백엔드 config/role-model-fallback.ts. 슬롯처럼 고르면 바로 저장하고 "{time} 저장됨" 을 남긴다.
// 조직 하한보다 느슨한 값은 고를 수 없다(목록에는 보이되 고를 수 없게 — 웹 select 의 disabled option 과 같다).
import SwiftUI
import OpenMakeKit

struct RoleModelFallbackSection: View {
    @Environment(AppModel.self) private var model
    @State private var settings: RoleModelFallbackSettings?
    @State private var loadFailed = false
    /// 고르고 저장 중이거나 막 저장한 값 — 실패하면 비워 서버 값으로 돌아간다(웹 `picked`).
    @State private var picked: RoleModelFallbackMode?
    @State private var saving = false
    @State private var savedAt: String?
    @State private var saveError: String?

    var body: some View {
        Section {
            if let settings {
                Picker(selection: Binding(
                    get: { picked ?? settings.shown },
                    set: { mode in Task { await save(mode) } }
                )) {
                    ForEach(RoleModelFallbackMode.allCases, id: \.self) { mode in
                        Text(RoleModelFallbackText.title(mode))
                            .tag(mode)
                            .selectionDisabled(!mode.isAllowed(orgMin: settings.orgMin))
                    }
                } label: {
                    HStack(spacing: 6) {
                        Text(RoleModelFallbackText.label)
                            .font(.system(size: 14))
                        if saving { ProgressView().controlSize(.small) }
                    }
                }
                .disabled(saving)
            } else if loadFailed {
                Text(RoleModelFallbackText.label)
                    .font(.system(size: 14))
            } else {
                HStack(spacing: 6) {
                    Text(RoleModelFallbackText.label)
                        .font(.system(size: 14))
                    Spacer()
                    ProgressView().controlSize(.small)
                }
            }
        } footer: {
            VStack(alignment: .leading, spacing: 4) {
                Text(RoleModelFallbackText.hint)
                if let settings {
                    if settings.own == nil, picked == nil {
                        Text(RoleModelFallbackText.defaultLine(settings.defaultMode))
                    }
                    if let orgMin = settings.orgMin {
                        Text(RoleModelFallbackText.orgMinLine(orgMin))
                    }
                }
                if saving {
                    Text(RoleModelFallbackText.saving)
                } else if let savedAt {
                    Text(RoleModelFallbackText.savedAt(savedAt))
                        .foregroundStyle(Instrument.success)
                }
                if let saveError {
                    Text(saveError)
                        .foregroundStyle(Instrument.danger)
                } else if loadFailed {
                    Text("전환 방식을 불러오지 못했습니다.")
                        .foregroundStyle(Instrument.danger)
                }
            }
        }
        .task { await load() }
    }

    private func load() async {
        do {
            settings = try await model.client.roleModelFallbackSettings()
            loadFailed = false
        } catch {
            loadFailed = settings == nil
        }
    }

    private func save(_ mode: RoleModelFallbackMode) async {
        guard mode != (picked ?? settings?.shown) else { return }
        picked = mode
        saving = true
        savedAt = nil
        saveError = nil
        defer { saving = false }
        do {
            try await model.client.setRoleModelFallback(mode)
            savedAt = Date().formatted(date: .omitted, time: .standard)
            await load()
        } catch let error as OpenMakeAPIError {
            picked = nil
            if case .server(_, _, let message) = error, let message, !message.isEmpty {
                saveError = message
            } else {
                saveError = RoleModelFallbackText.saveFailed
            }
        } catch {
            picked = nil
            saveError = RoleModelFallbackText.saveFailed
        }
    }
}
