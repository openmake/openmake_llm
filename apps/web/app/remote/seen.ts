/**
 * 카드가 정말 보였는지 — 문서가 보이는 동안 카드의 위에서 아래까지 이어서 화면 안에 들었는지를 본다(규격 5.1).
 * 화면보다 긴 카드는 끝까지 내려야 다 본 것이다. 건너뛴 곳이 있으면 거기로 돌아가야 이어진다.
 */

/** 소수 자리까지 나오는 높이를 견줄 때의 어림 */
const SLACK = 1;

/**
 * 다 보이고 그 그림이 나간 뒤 `tell` 을 부른다. `tell` 은 보내는 순간에 `isSeen` 을 다시 보고, 보냈는지를 답한다.
 * 보내지 못했거나 그 전에 문서가 가려지면 처음부터 다시 본다. 돌려주는 것은 그만두는 함수다.
 */
export function watchSeen(card: Element, tell: (isSeen: () => boolean) => Promise<boolean>): () => void {
  let [height, upTo] = [0, 0];
  let isOn = false;
  let isTelling = false;
  let isOver = false;
  let frame = 0;

  const isSeen = () => !isOver && isOn && document.visibilityState === "visible";
  const again = () => {
    watcher.unobserve(card);
    if (!isOver) watcher.observe(card);
  };
  const restart = () => {
    cancelAnimationFrame(frame);
    upTo = 0;
    isOn = false;
    isTelling = false;
    again();
  };
  const send = async () => {
    if (!isSeen()) return restart();
    if (await tell(isSeen)) return stop();
    if (!isOver) restart();
  };
  const watcher = new IntersectionObserver((seen) => {
    const last = seen.at(-1);
    if (!last || isOver) return;
    const [all, part] = [last.boundingClientRect, last.intersectionRect];
    isOn = last.isIntersecting && part.height > 0;
    if (Math.abs(all.height - height) > SLACK) [height, upTo] = [all.height, 0];
    if (!isSeen()) return;
    if (part.top - all.top <= upTo + SLACK) upTo = Math.max(upTo, part.bottom - all.top);
    if (isTelling || upTo < height - SLACK) return;
    isTelling = true;
    // 두 번째 그리기 차례에는 첫 번째에 그린 것이 화면에 나가 있다
    frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => void send()); });
  });
  const stop = () => {
    isOver = true;
    cancelAnimationFrame(frame);
    watcher.disconnect();
    document.removeEventListener("scroll", again, true);
    document.removeEventListener("visibilitychange", restart);
  };

  // 화면보다 긴 카드는 내리는 동안 보이는 비율이 그대로여서, 움직일 때마다 다시 묻는다. 안쪽 칸이 구르므로 잡는 차례에서 듣는다
  document.addEventListener("scroll", again, { capture: true, passive: true });
  document.addEventListener("visibilitychange", restart);
  watcher.observe(card);
  return stop;
}
