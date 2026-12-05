// 생성 영상·음성 재생기 — AVPlayer 는 요청 헤더를 실을 수 없어 서버 전달 티켓 주소(`?t=`, 서버 기본 10분)로 재생한다.
// 티켓이 끝나면 그 주소는 401 이다. 그래서
//  - 재생을 시작하기 전에 티켓이 곧 끝나면 먼저 새로 받는다(오래 열어 둔 카드),
//  - 재생 중·시작 때 실패하면 새 티켓을 받아 같은 자리에서 잇는다 — 재생이 준비될 때마다 1회(Kit `PlaybackRecoveryBudget`),
//    새 티켓으로도 안 되면 더 돌지 않고 실패 칸(까닭 + 다시 시도)으로 넘긴다.
import AVFoundation
import Observation
import OpenMakeKit

@MainActor
@Observable
final class TicketedMediaPlayer {
    let sourceURL: URL
    private(set) var player: AVPlayer?
    private(set) var failure: MediaLoadFailure?
    private(set) var isPreparing = false
    private(set) var isPlaying = false

    @ObservationIgnored private var delivery: GeneratedDelivery?
    @ObservationIgnored private var budget = PlaybackRecoveryBudget()
    @ObservationIgnored private var refreshing = false
    /// 사용자가 재생 중이었는가 — 실패로 멈춘 것은 지우지 않는다(새 티켓으로 이어 재생할지 판단)
    @ObservationIgnored private var playbackIntent = false
    @ObservationIgnored private var itemStatusObservation: NSKeyValueObservation?
    @ObservationIgnored private var timeControlObservation: NSKeyValueObservation?
    @ObservationIgnored private let itemObservers = NotificationObserverBag()

    init(sourceURL: URL) {
        self.sourceURL = sourceURL
    }

    /// 티켓을 받아 재생기를 만든다(이미 있으면 그대로)
    func prepare() async {
        guard player == nil, !isPreparing else { return }
        isPreparing = true
        defer { isPreparing = false }
        do {
            let fresh = try await ServerMediaLoader.shared.delivery(for: sourceURL)
            failure = nil
            install(fresh, resumeAt: nil, autoplay: false)
        } catch {
            if Task.isCancelled || error is CancellationError { return }
            failure = ServerMediaLoader.failure(of: error)
        }
    }

    func togglePlayback() async {
        if isPlaying {
            pause()
        } else {
            await play()
        }
    }

    func play() async {
        if player == nil { await prepare() }
        guard let player else { return }
        if let delivery, delivery.needsRefresh() {
            // 오래 열어 둔 카드 — 끝나 가는 티켓으로 시작하지 않는다
            await refreshTicket(autoplay: true)
            return
        }
        try? AVAudioSession.sharedInstance().setCategory(.playback)
        playbackIntent = true
        player.play()
        isPlaying = true
    }

    func pause() {
        playbackIntent = false
        player?.pause()
        isPlaying = false
    }

    /// 실패 칸의 "다시 시도" — 자동 재시도 한도를 처음으로 되돌리고 새 티켓으로
    func retry() async {
        budget = PlaybackRecoveryBudget()
        failure = nil
        if player == nil {
            await prepare()
        } else {
            await refreshTicket(autoplay: false)
        }
    }

    /// 화면에 다시 보일 때 — 멈춰 있는 재생기의 티켓이 끝나 가면 미리 바꿔 둔다(시스템 컨트롤로 누르는 영상용)
    func refreshIfExpiring() async {
        guard player != nil, !isPlaying, let delivery, delivery.needsRefresh() else { return }
        await refreshTicket(autoplay: false)
    }

    // MARK: - 티켓 교체

    private func refreshTicket(autoplay: Bool) async {
        guard !refreshing else { return }
        refreshing = true
        defer { refreshing = false }
        let resumeAt = player?.currentTime()
        do {
            let fresh = try await ServerMediaLoader.shared.delivery(for: sourceURL)
            failure = nil
            install(fresh, resumeAt: resumeAt, autoplay: autoplay)
        } catch {
            if Task.isCancelled || error is CancellationError { return }
            pause()
            failure = ServerMediaLoader.failure(of: error)
        }
    }

    /// 새 티켓 주소로 재생 항목을 만든다 — 재생기는 그대로 두고 항목만 바꿔 VideoPlayer 화면이 이어진다
    private func install(_ fresh: GeneratedDelivery, resumeAt: CMTime?, autoplay: Bool) {
        delivery = fresh
        let item = AVPlayerItem(url: fresh.url)
        observe(item)
        if let player {
            player.replaceCurrentItem(with: item)
        } else {
            let created = AVPlayer(playerItem: item)
            timeControlObservation = created.observe(\.timeControlStatus, options: [.new]) { [weak self] observed, _ in
                let status = observed.timeControlStatus
                Task { @MainActor [weak self] in self?.timeControlChanged(status) }
            }
            player = created
        }
        if let resumeAt, resumeAt.isValid, resumeAt.seconds > 0 {
            player?.seek(to: resumeAt, toleranceBefore: .zero, toleranceAfter: .zero)
        }
        if autoplay {
            try? AVAudioSession.sharedInstance().setCategory(.playback)
            playbackIntent = true
            player?.play()
            isPlaying = true
        }
    }

    private func observe(_ item: AVPlayerItem) {
        itemObservers.removeAll()
        itemStatusObservation = item.observe(\.status, options: [.new]) { [weak self, weak item] observed, _ in
            let status = observed.status
            Task { @MainActor [weak self] in self?.itemStatusChanged(status, item: item) }
        }
        let center = NotificationCenter.default
        itemObservers.add(center.addObserver(forName: .AVPlayerItemFailedToPlayToEndTime, object: item, queue: .main) { [weak self, weak item] _ in
            Task { @MainActor [weak self] in await self?.playbackFailed(item: item) }
        })
        itemObservers.add(center.addObserver(forName: .AVPlayerItemPlaybackStalled, object: item, queue: .main) { [weak self, weak item] _ in
            Task { @MainActor [weak self] in await self?.playbackStalled(item: item) }
        })
        itemObservers.add(center.addObserver(forName: .AVPlayerItemDidPlayToEndTime, object: item, queue: .main) { [weak self] _ in
            Task { @MainActor [weak self] in self?.playedToEnd() }
        })
    }

    // MARK: - 재생 상태

    private func itemStatusChanged(_ status: AVPlayerItem.Status, item: AVPlayerItem?) {
        guard let item, item === player?.currentItem else { return }
        switch status {
        case .readyToPlay:
            budget.markReady()
        case .failed:
            Task { await playbackFailed(item: item) }
        default:
            break
        }
    }

    private func timeControlChanged(_ status: AVPlayer.TimeControlStatus) {
        switch status {
        case .playing, .waitingToPlayAtSpecifiedRate:
            // 시스템 컨트롤(영상)로 누른 재생도 같다
            playbackIntent = true
            isPlaying = true
        case .paused:
            isPlaying = false
            // 실패로 멈춘 것은 사용자가 멈춘 것이 아니다 — 새 티켓으로 이어 재생할 수 있게 남긴다
            let item = player?.currentItem
            if item?.status != .failed, item?.error == nil { playbackIntent = false }
        @unknown default:
            break
        }
    }

    /// 재생 실패 — 티켓이 끝났을 가능성이 가장 크다. 한도 안이면 새 티켓으로 같은 자리에서 잇는다.
    /// 같은 실패가 상태 변화와 알림으로 겹쳐 오거나 이미 바꾼 옛 항목의 알림이면 넘긴다.
    private func playbackFailed(item: AVPlayerItem?) async {
        guard let item, item === player?.currentItem, !refreshing else { return }
        if budget.shouldRefreshAfterFailure() {
            await refreshTicket(autoplay: playbackIntent)
        } else {
            pause()
            failure = .network
        }
    }

    /// 끊김 — 네트워크일 수도 있으니 티켓이 이미 끝났을 때만 실패로 다룬다
    private func playbackStalled(item: AVPlayerItem?) async {
        guard let delivery, delivery.needsRefresh(margin: 0) else { return }
        await playbackFailed(item: item)
    }

    private func playedToEnd() {
        playbackIntent = false
        isPlaying = false
        player?.seek(to: .zero)
    }
}

/// 재생 항목 알림 구독 묶음 — 항목을 바꾸거나 재생기가 사라지면 함께 해제한다
private final class NotificationObserverBag {
    private var tokens: [NSObjectProtocol] = []

    func add(_ token: NSObjectProtocol) {
        tokens.append(token)
    }

    func removeAll() {
        tokens.forEach { NotificationCenter.default.removeObserver($0) }
        tokens = []
    }

    deinit {
        removeAll()
    }
}
