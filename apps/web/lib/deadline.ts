/**
 * 요청이 `ms` 안에 끝나지 않으면 끊고 오류로 돌려준다 — 연결이 멎으면 `fetch` 는 끝나지 않아, 답을 기다리는 화면이 함께 멎는다.
 * 신호만 넘기지 않고 따로 재는 것은, 보내기 앞의 단계(CSRF 토큰·로그인 갱신)가 신호를 보지 않아서다.
 * 끊긴 요청도 서버에서는 처리됐을 수 있다 — 다시 보내도 되는 요청에만 쓴다.
 */
export function withDeadline<T>(ms: number, send: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      const late = new Error(`no response in ${ms}ms`);
      reject(late);
      controller.abort(late);
    }, ms);
    send(controller.signal).then(resolve, reject).finally(() => clearTimeout(timer));
  });
}
