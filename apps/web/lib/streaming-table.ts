/**
 * 흐르는 답의 덜 온 표 감추기 — 표 머리 줄만 오고 구분 줄(`|---|---|`)이 아직 오지 않은 동안엔
 * 마크다운이 그 줄을 원문(`| 상황 | 첫 토큰 지연 |`)으로 그렸다가 구분 줄이 오는 순간 표로 바꾼다.
 * 그 사이 끝의 `|` 줄 묶음만 잠깐 감춘다(시안은 표 앞에서 끊긴 장면).
 *
 * 건드리지 않는 것
 * - 흐르기가 끝난 답 — 부르는 쪽이 흐르는 중에만 부른다. 멈춤·오류로 끝나도 원문이 그대로 다 보인다.
 * - 이미 표가 된 묶음(머리 + 끝난 구분 줄) — 다음 줄이 덜 왔어도 표의 행으로 그린다.
 * - 표가 아닌 것으로 정해진 `|` 줄 — 둘째 줄이 구분 줄이 아니면 그대로 보인다.
 * - 코드 블록(``` · ~~~) 안의 `|` 줄.
 * - 끝 묶음이 아닌 줄 — 본문 중간은 이미 다음 줄이 와서 표인지 아닌지 정해졌다.
 * 첫 줄이 `|` 로 시작하는 표만 다룬다(앞뒤 `|` 없는 표는 GFM 에서 드물다).
 */

const FENCE_RE = /^\s{0,3}(`{3,}|~{3,})/;
const PIPE_LINE_RE = /^\s{0,3}\|/;
/** 구분 줄이 될 수 있는 글자만(덜 온 구분 줄 포함) */
const DELIMITER_CHARS_RE = /^\s*[|:\-\s]+$/;
/** 구분 칸 하나 — `---` · `:--` · `--:` · `:-:` */
const DELIMITER_CELL_RE = /^\s*:?-+:?\s*$/;

/** 표 줄의 칸들 — 앞뒤 `|` 를 떼고 이스케이프되지 않은 `|` 로 나눈다 */
function cellsOf(line: string): string[] {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
  return s.split(/(?<!\\)\|/);
}

/** 끝난 구분 줄인가 — 칸마다 `-` 가 있고 칸 수가 머리와 같다 */
function isDelimiterFor(header: string, line: string): boolean {
  const cells = cellsOf(line);
  return cells.length === cellsOf(header).length && cells.every((c) => DELIMITER_CELL_RE.test(c));
}

/** 끝 줄 앞까지 코드 펜스가 열려 있는가 */
function insideFence(lines: readonly string[], end: number): boolean {
  let open: string | null = null;
  for (let i = 0; i < end; i++) {
    const m = FENCE_RE.exec(lines[i]);
    if (!m) continue;
    const marker = m[1];
    if (open === null) open = marker;
    else if (marker[0] === open[0] && marker.length >= open.length) open = null;
  }
  return open !== null;
}

/** 흐르는 중인 본문에서 아직 표가 되지 않은 끝의 `|` 줄 묶음을 뺀다. 감출 것이 없으면 받은 글 그대로 */
export function hidePendingTableTail(content: string): string {
  const lines = content.split("\n");
  // 마지막 줄바꿈 뒤의 빈 조각 — 그 앞 줄은 끝난 줄이다
  const endsWithNewline = lines.length > 1 && lines[lines.length - 1] === "";
  const end = endsWithNewline ? lines.length - 1 : lines.length;
  let start = end;
  while (start > 0 && PIPE_LINE_RE.test(lines[start - 1])) start -= 1;
  if (start === end) return content;
  if (insideFence(lines, start)) return content;

  const run = lines.slice(start, end);
  if (run.length >= 2) {
    const delimiterDone = run.length > 2 || endsWithNewline;
    if (delimiterDone) {
      // 끝난 둘째 줄이 구분 줄이면 이미 표, 아니면 표가 아닌 `|` 글 — 어느 쪽이든 그대로
      return content;
    }
    // 둘째 줄이 오는 중 — 구분 줄이 될 수 없는 글자가 섞였으면 표가 아니다
    if (!DELIMITER_CHARS_RE.test(run[1])) return content;
    // 칸 수까지 다 온 구분 줄 — 줄바꿈 전이라도 마크다운이 표로 그린다
    if (isDelimiterFor(run[0], run[1])) return content;
  }
  // 감출 묶음이 시작하는 자리까지의 원문 그대로(앞 줄들과 그 줄바꿈)
  const offset = lines.slice(0, start).reduce((n, line) => n + line.length + 1, 0);
  return content.slice(0, offset);
}
