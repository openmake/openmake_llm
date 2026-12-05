/**
 * 주기 작업 한 회차씩 — 앞 회차가 끝나지 않았거나 종료 신호가 왔으면 이번 발화는 건너뛴다(schedulers/index.ts).
 * 회차가 주기보다 길어져도 겹쳐 돌지 않고, stopAllSchedulers 가 signal 을 중단한 뒤 남은 발화가 와도 새 회차를 열지 않는다.
 *
 * @module schedulers/single-flight
 */
export function singleFlight(run: () => Promise<unknown>, signal: AbortSignal, onError: (err: unknown) => void): () => void {
    let running = false;
    return () => {
        if (running || signal.aborted) return;
        running = true;
        void run().catch(onError).finally(() => { running = false; });
    };
}
