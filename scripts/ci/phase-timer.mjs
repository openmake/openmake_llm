// 차례로 이어지는 구간마다 걸린 시간을 잰다. 새 구간을 시작하면 앞 구간이 끝난다 — 실패해도 어디서 얼마나 걸렸는지 남는다.
// 동시에 도는 묶음은 타이머를 따로 두고 seconds 를 함께 쓴다.
export function phaseTimer({ now = () => performance.now(), log = (line) => console.error(line), seconds = {} } = {}) {
  let current, started;
  const end = () => {
    if (current === undefined) return;
    seconds[current] = Math.round((now() - started) / 100) / 10;
    log(`[phase] ${current}: ${seconds[current]}s`);
    current = undefined;
  };
  return { seconds, end, start(name) { end(); current = name; started = now(); } };
}
