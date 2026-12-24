// 확인하지 않은 보안 알림 — 닫을 때까지 대화 목록 위에 남는다(웹 components/account-protection-notice.tsx 대응)
import SwiftUI
import OpenMakeKit

struct AccountProtectionBanner: View {
    let notice: AccountProtectionNotice
    let onClose: () -> Void

    /// 글자를 크게 쓰는 사람의 화면을 알림이 다 덮지 않게 한다 — 넘치면 알림 안에서 굴린다.
    private static let maxTextHeight: CGFloat = 260

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: "exclamationmark.shield.fill")
                .foregroundStyle(Instrument.danger)
                .padding(.top, 12)
                .accessibilityHidden(true)
            ViewThatFits(in: .vertical) {
                text
                ScrollView { text }
            }
            .frame(maxHeight: Self.maxTextHeight)
            .fixedSize(horizontal: false, vertical: true)
            Button("보안 알림 닫기", systemImage: "xmark", action: onClose)
                .labelStyle(.iconOnly)
                .font(.system(size: 14, weight: .semibold))
                .foregroundStyle(Instrument.fg2)
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .padding(.leading, 16)
        .padding(.trailing, 4)
        .background(Instrument.surface)
        .overlay(alignment: .bottom) {
            Rectangle().fill(Instrument.danger).frame(height: 1)
        }
        .accessibilityElement(children: .contain)
        .onAppear { AccessibilityNotification.Announcement(AccountProtectionText.title).post() }
    }

    private var text: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(AccountProtectionText.title)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Instrument.fg)
            Text(AccountProtectionText.detail(notice))
                .font(.footnote)
                .foregroundStyle(Instrument.fg2)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.vertical, 12)
    }
}
