import SwiftUI
import UIKit
import WebKit
import OpenMakeKit

struct ArtifactDocument: Identifiable, Equatable {
    let id: String
    let kind: String
    let title: String
    let language: String?
    let content: String
    let isComplete: Bool
    /// 받던 중에 답이 끝나 본문이 받은 데까지만 있다(ChatArtifact.isPartial) — 카드에 작게 알린다
    let isPartial: Bool

    init(
        id: String,
        kind: String,
        title: String,
        language: String?,
        content: String,
        isComplete: Bool,
        isPartial: Bool = false
    ) {
        self.id = id
        self.kind = kind
        self.title = title
        self.language = language
        self.content = content
        self.isComplete = isComplete
        self.isPartial = isPartial
    }

    init(streamed: ChatArtifact) {
        self.init(
            id: streamed.id,
            kind: streamed.kind,
            title: streamed.title,
            language: streamed.language,
            content: streamed.content,
            isComplete: streamed.isComplete,
            isPartial: streamed.isPartial)
    }

    init(stored: SessionArtifact) {
        self.init(
            id: stored.id,
            kind: stored.kind,
            title: stored.title,
            language: stored.language,
            content: stored.content,
            isComplete: true)
    }

    /// 저장된 답 본문에 남은 태그 원문에서 꺼낸 것(RawArtifactTags) — 서버에 없고 받은 본문만 있다.
    /// 받다가 끊긴 카드와 같이 "받은 데까지만" 으로 보이고, 눌러 받은 본문을 연다(웹 "저장 안 됨" 카드와 같은 뜻).
    init(raw: RawArtifact) {
        self.init(
            id: raw.id,
            kind: raw.kind,
            title: raw.title.isEmpty ? "아티팩트" : raw.title,
            language: raw.language,
            content: raw.content,
            isComplete: true,
            isPartial: true)
    }
}

struct ArtifactCard: View {
    let document: ArtifactDocument
    let onOpen: () -> Void

    var body: some View {
        Button(action: onOpen) {
            HStack(spacing: 12) {
                Image(systemName: symbol)
                    .font(.system(size: 18, weight: .medium))
                    .foregroundStyle(Instrument.accent)
                    .frame(width: 34, height: 34)
                    .background(Instrument.accentSoft, in: RoundedRectangle(cornerRadius: 9))
                VStack(alignment: .leading, spacing: 3) {
                    Text(document.title)
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundStyle(Instrument.fg)
                        .lineLimit(1)
                    Text(subtitle)
                        .font(.caption2)
                        .foregroundStyle(Instrument.muted)
                }
                Spacer(minLength: 8)
                if document.isComplete {
                    Image(systemName: "chevron.right")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(Instrument.faint)
                } else {
                    ProgressView()
                        .controlSize(.small)
                        .tint(Instrument.accent)
                }
            }
            .padding(12)
            .background(Instrument.surface, in: RoundedRectangle(cornerRadius: 12))
            .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(Instrument.border))
        }
        .buttonStyle(.plain)
        .disabled(!document.isComplete)
        .accessibilityLabel("아티팩트 \(document.title)")
        .accessibilityValue(document.isComplete ? (document.isPartial ? "열기, 받은 데까지만" : "열기") : "생성 중")
    }

    /// 종류 — 받던 중에 끊긴 것은 "받은 데까지만" 을 덧붙인다(웹 카드의 "저장 안 됨" 자리)
    private var subtitle: String {
        let kind = document.language ?? document.kind.uppercased()
        return document.isPartial ? "\(kind) · 받은 데까지만" : kind
    }

    private var symbol: String {
        switch document.kind.lowercased() {
        case "code", "react": "chevron.left.forwardslash.chevron.right"
        case "html": "safari"
        case "svg", "chart", "excalidraw": "chart.xyaxis.line"
        case "csv": "tablecells"
        case "slide": "rectangle.on.rectangle"
        default: "doc.richtext"
        }
    }
}

struct ArtifactViewer: View {
    let document: ArtifactDocument
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Group {
                switch document.kind.lowercased() {
                case "markdown":
                    ScrollView {
                        MarkdownText(content: document.content)
                            .padding(16)
                    }
                case "html", "svg":
                    SafeArtifactWebView(document: document)
                default:
                    ScrollView {
                        CodeBlockView(
                            language: document.language ?? document.kind,
                            code: document.content)
                            .padding(16)
                    }
                }
            }
            .background(Instrument.bg)
            .navigationTitle(document.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("완료") { dismiss() }
                }
            }
        }
    }
}

private struct SafeArtifactWebView: UIViewRepresentable {
    let document: ArtifactDocument
    @Environment(\.colorScheme) private var colorScheme

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.defaultWebpagePreferences.allowsContentJavaScript = false
        return WKWebView(frame: .zero, configuration: configuration)
    }

    func updateUIView(_ webView: WKWebView, context: Context) {
        let source: String
        if document.kind.lowercased() == "svg" {
            source = "<main>\(document.content)</main>"
        } else {
            source = document.content
        }
        let traits = UITraitCollection(
            userInterfaceStyle: colorScheme == .dark ? .dark : .light)
        let foreground = UIColor(Instrument.fg).resolvedColor(with: traits).cssColor
        let background = UIColor(Instrument.bg).resolvedColor(with: traits).cssColor
        let html = """
        <!doctype html><html><head>
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
        <style>body{font:16px -apple-system;margin:16px;color:\(foreground);background:\(background)}img,svg{max-width:100%;height:auto}</style>
        </head><body>\(source)</body></html>
        """
        webView.isOpaque = false
        webView.backgroundColor = UIColor(Instrument.bg).resolvedColor(with: traits)
        webView.loadHTMLString(html, baseURL: nil)
    }
}

private extension UIColor {
    var cssColor: String {
        var red: CGFloat = 0
        var green: CGFloat = 0
        var blue: CGFloat = 0
        var alpha: CGFloat = 0
        guard getRed(&red, green: &green, blue: &blue, alpha: &alpha) else {
            return "rgba(0,0,0,1)"
        }
        return String(
            format: "rgba(%d,%d,%d,%.3f)",
            Int(red * 255), Int(green * 255), Int(blue * 255), alpha)
    }
}
