// 서버 미디어 표시 — 생성 이미지(`/generated/…`)와 사용자 메시지 첨부 이미지를 앱의 로그인(Bearer)으로 받는다.
//
// 서버는 2026-09-23 부터 생성 산출물을 소유자에게만 내려준다(쿠키·Bearer·전달 티켓). 종전 `AsyncImage(url:)` 는
// 인증을 싣지 못해 401 을 받고 "이미지를 불러오지 못했습니다" 만 보였다(2026-12-05 TestFlight 보고).
// 캐시는 메모리에만 둔다 — 디스크에 남기지 않아 로그아웃·계정 전환 뒤 다른 계정에 보이지 않는다.
import SwiftUI
import UIKit
import OpenMakeKit

@MainActor
final class ServerMediaLoader {
    static let shared = ServerMediaLoader()

    enum LoaderError: Error {
        case notBound
        case undecodable
    }

    private var client: OpenMakeClient?
    private let images = NSCache<NSURL, UIImage>()
    private var inFlight: [URL: Task<UIImage, Error>] = [:]
    /// 로그아웃 뒤 끝난 이전 계정의 요청이 캐시에 들어가지 않게 세대를 센다
    private var generation = 0

    private init() {
        images.countLimit = 120
    }

    func bind(client: OpenMakeClient) {
        self.client = client
        reset()
    }

    /// 로그아웃·로그인 때 부른다 — 받아 둔 이미지와 진행 중 요청을 버린다
    func reset() {
        generation += 1
        images.removeAllObjects()
        inFlight.values.forEach { $0.cancel() }
        inFlight = [:]
    }

    func cachedImage(for url: URL) -> UIImage? {
        images.object(forKey: url as NSURL)
    }

    /// Bearer 로 받아 이미지로 읽는다(같은 주소 동시 요청은 하나로 합친다)
    func image(for url: URL) async throws -> UIImage {
        if let cached = cachedImage(for: url) { return cached }
        if let running = inFlight[url] { return try await running.value }
        guard let client else { throw LoaderError.notBound }
        let started = generation
        let task = Task<UIImage, Error> {
            let data = try await client.mediaData(at: url)
            guard let image = UIImage(data: data) else { throw LoaderError.undecodable }
            return image
        }
        inFlight[url] = task
        defer { if generation == started { inFlight[url] = nil } }
        let image = try await task.value
        if generation == started { images.setObject(image, forKey: url as NSURL) }
        return image
    }

    /// 헤더를 실을 수 없는 곳(AVPlayer·Safari·파일 저장)에 넘길 전달 티켓 주소 — 서버 기본 10분 유효
    func deliveryURL(for url: URL) async throws -> URL {
        try await delivery(for: url).url
    }

    /// 전달 티켓 주소 + 만료 시각 — 재생기(TicketedMediaPlayer)가 만료·재생 실패 때 다시 받는다
    func delivery(for url: URL) async throws -> GeneratedDelivery {
        guard let client else { throw LoaderError.notBound }
        return try await client.generatedDelivery(for: url)
    }

    static func failure(of error: Error) -> MediaLoadFailure {
        if case LoaderError.undecodable = error { return .undecodable }
        if case LoaderError.notBound = error { return .signedOut }
        return MediaLoadFailure(error)
    }
}

/// 서버 이미지 한 장 — 받는 중·실패(까닭 + 다시 시도)를 보인다
struct ServerImageView<Success: View>: View {
    enum Style {
        /// 답변 본문 폭 — 실패하면 안내 카드
        case inline
        /// 말풍선 썸네일 — 실패하면 작은 칸(눌러서 다시 시도)
        case thumbnail(CGFloat)
    }

    let url: URL
    var style: Style = .inline
    @ViewBuilder let success: (UIImage) -> Success

    private enum Phase {
        case loading
        case loaded(UIImage)
        case failed(MediaLoadFailure)
    }

    @State private var phase: Phase = .loading
    @State private var attempt = 0

    var body: some View {
        content
            .task(id: TaskKey(url: url, attempt: attempt)) { await load() }
    }

    private struct TaskKey: Equatable {
        let url: URL
        let attempt: Int
    }

    @ViewBuilder
    private var content: some View {
        switch phase {
        case .loaded(let image):
            success(image)
        case .loading:
            placeholder { ProgressView().tint(Instrument.accent) }
        case .failed(let failure):
            failureView(failure)
        }
    }

    @ViewBuilder
    private func placeholder<Overlay: View>(@ViewBuilder _ overlay: () -> Overlay) -> some View {
        switch style {
        case .inline:
            RoundedRectangle(cornerRadius: 12)
                .fill(Instrument.surface2)
                .aspectRatio(4 / 3, contentMode: .fit)
                .overlay { overlay() }
        case .thumbnail(let side):
            RoundedRectangle(cornerRadius: 10)
                .fill(Instrument.surface2)
                .frame(width: side, height: side)
                .overlay { overlay() }
        }
    }

    @ViewBuilder
    private func failureView(_ failure: MediaLoadFailure) -> some View {
        switch style {
        case .inline:
            VStack(spacing: 8) {
                Image(systemName: "photo.badge.exclamationmark")
                    .font(.system(size: 26))
                    .foregroundStyle(Instrument.muted)
                Text("이미지를 불러오지 못했습니다")
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(Instrument.fg)
                Text(failure.message)
                    .font(.system(size: 12.5))
                    .foregroundStyle(Instrument.muted)
                    .multilineTextAlignment(.center)
                if failure.isRetryable {
                    Button {
                        retry()
                    } label: {
                        Label("다시 시도", systemImage: "arrow.clockwise")
                            .font(.system(size: 12.5, weight: .medium))
                    }
                    .buttonStyle(.bordered)
                    .tint(Instrument.accent)
                }
            }
            .padding(16)
            .frame(maxWidth: .infinity, minHeight: 160)
            .background(Instrument.surface2, in: RoundedRectangle(cornerRadius: 12))
            .accessibilityElement(children: .combine)
        case .thumbnail:
            Button {
                retry()
            } label: {
                placeholder {
                    Image(systemName: failure.isRetryable ? "arrow.clockwise" : "photo.badge.exclamationmark")
                        .font(.system(size: 16))
                        .foregroundStyle(Instrument.muted)
                }
            }
            .buttonStyle(.plain)
            .disabled(!failure.isRetryable)
            .accessibilityLabel("이미지를 불러오지 못했습니다. \(failure.message)")
            .accessibilityHint(failure.isRetryable ? "다시 시도" : "")
        }
    }

    private func retry() {
        phase = .loading
        attempt += 1
    }

    private func load() async {
        if let cached = ServerMediaLoader.shared.cachedImage(for: url) {
            phase = .loaded(cached)
            return
        }
        phase = .loading
        do {
            let image = try await ServerMediaLoader.shared.image(for: url)
            phase = .loaded(image)
        } catch {
            // 화면에서 사라지며 취소됨 — 실패로 보이지 않고 다음에 보일 때 다시 받는다
            if Task.isCancelled || error is CancellationError { return }
            phase = .failed(ServerMediaLoader.failure(of: error))
        }
    }
}

/// 사용자 말풍선의 첨부 사진 — 방금 보낸 사진(data URL)은 바로, 다시 연 대화의 사진(서버 저장 경로, 225)은
/// 로그인으로 받아 썸네일로 그린다. 웹(`user-message-images.tsx`)과 같이 서버 밖 주소는 그리지 않는다.
/// 그릴 수 있는 것이 하나도 없으면 종전처럼 "사진 N장" 만 보인다.
struct UserMessageImageStrip: View {
    let sources: [String]
    var side: CGFloat = 88

    private enum Item {
        case local(UIImage)
        case server(URL)
    }

    var body: some View {
        let items = sources.compactMap(item(for:))
        if items.isEmpty {
            Label("사진 \(sources.count)장", systemImage: "photo.on.rectangle")
                .font(.caption2)
                .foregroundStyle(Instrument.muted)
        } else {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                        thumbnail(item)
                    }
                }
            }
            .frame(maxWidth: side * 3 + 12, alignment: .trailing)
            .fixedSize(horizontal: items.count <= 3, vertical: false)
            .accessibilityElement(children: .contain)
            .accessibilityLabel("첨부 사진 \(items.count)장")
        }
    }

    @ViewBuilder
    private func thumbnail(_ item: Item) -> some View {
        switch item {
        case .local(let image):
            thumbnailImage(image)
        case .server(let url):
            ServerImageView(url: url, style: .thumbnail(side)) { image in
                thumbnailImage(image)
            }
        }
    }

    private func thumbnailImage(_ image: UIImage) -> some View {
        Image(uiImage: image)
            .resizable()
            .scaledToFill()
            .frame(width: side, height: side)
            .clipShape(RoundedRectangle(cornerRadius: 10))
            .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Instrument.border))
    }

    private func item(for source: String) -> Item? {
        if let data = DataURL.decode(source), let image = UIImage(data: data) {
            return .local(image)
        }
        if let url = ServerMediaURLResolver.resolve(source: source, serverURL: AppConfig.serverURL) {
            return .server(url)
        }
        return nil
    }
}
