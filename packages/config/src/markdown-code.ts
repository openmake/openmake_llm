/**
 * 답 본문의 마크다운 코드 영역 판정 — `<artifact …>` 가 진짜 태그인지, 코드 안에 글자로 적은 예시인지 가른다(2026-12-12).
 *
 * 서버 스트리밍 파서(apps/api `llm/artifact-parser` — 토큰 조각) · 저장 후처리(같은 파일) · 웹 `lib/raw-artifacts`(다시 연 대화)의
 * **단일 출처**다. 세 곳이 같은 판정을 써야 생성 중 화면 · 저장본 · 다시 연 화면 · 다음 턴 이력이 같다.
 *
 * 코드 영역(이 안의 `<artifact` 는 글이다):
 * - 펜스 코드 블록: 줄 머리(앞 공백 · 인용 `>` · 목록 표시 `-`·`*`·`+`·`1.`·`1)` 허용)의 ``` 또는 ~~~ 3개 이상으로 열고,
 *   같은 글자를 연 길이 이상 늘어놓고 뒤에 공백뿐인 줄로 닫는다(CommonMark — 안쪽의 짧은 펜스는 닫지 못한다).
 *   백틱 펜스는 여는 줄 나머지(정보 문자열)에 백틱이 있으면 펜스가 아니다. 여는 줄의 정보 문자열도 코드다.
 *   닫히지 않은 펜스는 끝까지 간다.
 * - 인라인 코드: 같은 줄 안에서 같은 길이의 백틱 묶음으로 닫히는 백틱 묶음 사이(CommonMark 코드 스팬 — 이 판정은 줄을 넘지 않는다).
 *   닫히지 않는 백틱 묶음은 글자다.
 * 코드 영역으로 보지 않는 것: 들여쓰기(4칸) 코드 블록 — 목록 이어쓰기와 갈리지 않아 진짜 아티팩트를 잃을 수 있다. HTML 블록.
 * 줄바꿈은 LF · CR · CRLF 다(CommonMark — 웹 react-markdown 과 같다).
 *
 * 아티팩트 본문은 지나가지 않는다(skipBlock) — 본문 속 펜스가 바깥 펜스 상태를 뒤집지 않게.
 * 펜스 상태는 줄이 끝날 때 바뀐다(여는 줄 · 닫는 줄인지는 줄 전체를 봐야 안다).
 */

/** `code` 코드 안 · `text` 코드 밖 · `wait` 줄의 나머지가 와야 안다(스트리밍에서만 — final 이면 나오지 않는다) */
export type MarkdownCodeCheck = "code" | "text" | "wait";

interface Fence {
  char: string;
  length: number;
}

/** 펜스 여는 줄 머리 — 앞 공백 · 인용 · 목록 표시 뒤 ``` 또는 ~~~ 3개 이상 */
const FENCE_OPEN_HEAD = /^[ \t]*(?:>[ \t]?)*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)?[ \t]*(`{3,}|~{3,})/;
/** 펜스 닫는 줄 — 앞 공백 · 인용 뒤 같은 글자 묶음, 뒤엔 공백뿐 */
const FENCE_CLOSE_LINE = /^[ \t]*(?:>[ \t]?)*[ \t]*(`{3,}|~{3,})[ \t]*$/;

/** 줄이 펜스를 여는지 — 열면 펜스 글자와 길이 */
function fenceOpener(line: string): Fence | null {
  const m = FENCE_OPEN_HEAD.exec(line);
  if (!m) return null;
  const run = m[1];
  if (run[0] === "`" && line.includes("`", m[0].length)) return null;
  return { char: run[0], length: run.length };
}

function closesFence(line: string, fence: Fence): boolean {
  const m = FENCE_CLOSE_LINE.exec(line);
  return !!m && m[1][0] === fence.char && m[1].length >= fence.length;
}

/**
 * 한 줄의 코드 스팬 — 백틱 묶음마다 뒤에서 같은 길이의 묶음을 찾아 닫는다(CommonMark). 닫히지 않는 묶음은 글자다.
 * `unresolved` — 닫는 묶음을 이 글 안에서 찾지 못한 묶음이 있었다(뒤에 글이 더 오면 그 뒤에서 닫힐 수 있다).
 */
function codeSpans(line: string): { spans: Array<[number, number]>; unresolved: boolean } {
  const runs: Array<{ at: number; length: number }> = [];
  for (let i = line.indexOf("`"); i >= 0; ) {
    let j = i;
    while (j < line.length && line[j] === "`") j += 1;
    runs.push({ at: i, length: j - i });
    i = line.indexOf("`", j);
  }
  // 같은 길이의 다음 묶음 — 뒤에서부터 한 번에 채운다(묶음이 많은 긴 줄에서도 선형)
  const next = new Array<number>(runs.length).fill(-1);
  const lastByLength = new Map<number, number>();
  for (let k = runs.length - 1; k >= 0; k -= 1) {
    next[k] = lastByLength.get(runs[k].length) ?? -1;
    lastByLength.set(runs[k].length, k);
  }
  const spans: Array<[number, number]> = [];
  let unresolved = false;
  for (let k = 0; k < runs.length; ) {
    const close = next[k];
    if (close < 0) {
      unresolved = true;
      k += 1;
      continue;
    }
    spans.push([runs[k].at, runs[close].at + runs[close].length]);
    k = close + 1;
  }
  return { spans, unresolved };
}

/** `text[from]` 부터 줄 끝(줄바꿈 앞)까지 — 줄바꿈이 아직 안 왔으면 final 일 때만 끝까지, 아니면 null */
function restOfLine(text: string, from: number, final: boolean): string | null {
  for (let i = from; i < text.length; i += 1) {
    const ch = text.charCodeAt(i);
    if (ch === 0x0a || ch === 0x0d) return text.slice(from, i);
  }
  return final ? text.slice(from) : null;
}

/**
 * 바깥 글(아티팩트 본문이 아닌 글)을 앞에서부터 지나가며 지금 자리가 코드 안인지 답한다.
 * 스트리밍은 조각마다 advance, 다 받은 글은 한 번에 advance — 같은 글이면 어떻게 나눠 넣어도 같은 판정이 나온다.
 */
export class MarkdownCodeTracker {
  /** 지금 줄이 시작될 때 열려 있던 펜스 */
  private fence: Fence | null = null;
  /** 지금 줄에서 지나간 글(아티팩트 블록이 있었으면 그 뒤부터) */
  private line = "";
  /** 지금 줄에 아티팩트 블록이 있었다 — 그 줄은 펜스를 열거나 닫지 않는다 */
  private lineHasBlock = false;
  /** 바로 앞 글자가 CR — CRLF 의 LF 는 줄을 한 번 더 끝내지 않는다 */
  private afterCR = false;
  private pos = 0;
  private lineStart = 0;
  private fenceStart = 0;

  /** 지나간 글자 수(advance 와 skipBlock 의 길이 합) */
  get position(): number {
    return this.pos;
  }

  /** 닫히지 않은 펜스 안이면 그 여는 줄이 시작된 위치(position 기준), 아니면 null */
  get openFenceStart(): number | null {
    return this.fence ? this.fenceStart : null;
  }

  /** `text[from, to)` 를 지나간다 */
  advance(text: string, from = 0, to = text.length): void {
    let i = from;
    while (i < to) {
      let nl = -1;
      for (let k = i; k < to; k += 1) {
        const ch = text.charCodeAt(k);
        if (ch === 0x0a || ch === 0x0d) {
          nl = k;
          break;
        }
      }
      if (nl < 0) {
        this.line += text.slice(i, to);
        this.afterCR = false;
        this.pos += to - i;
        return;
      }
      if (nl > i) {
        this.line += text.slice(i, nl);
        this.afterCR = false;
        this.pos += nl - i;
      }
      const isLF = text.charCodeAt(nl) === 0x0a;
      if (isLF && this.afterCR) {
        // CRLF 의 LF — 줄은 CR 에서 이미 끝났다
        this.afterCR = false;
      } else {
        this.endLine();
        this.afterCR = !isLF;
      }
      this.pos += 1;
      this.lineStart = this.pos;
      i = nl + 1;
    }
  }

  /** 글 끝 — 마지막 줄을 끝낸다(줄바꿈 없이 끝난 닫는 펜스도 닫는다). 그 뒤 openFenceStart 가 닫히지 않은 펜스다 */
  finish(): void {
    this.endLine();
  }

  /** 아티팩트 블록(여는 태그부터 닫는 태그까지, length 글자)을 지나간다 — 본문은 보지 않고 줄 안의 내용으로만 친다 */
  skipBlock(length = 0): void {
    this.line = "";
    this.lineHasBlock = true;
    this.afterCR = false;
    this.pos += length;
  }

  /**
   * `text[from]` 의 글자(지금까지 지나간 자리 바로 다음)가 코드 안인지.
   * 줄의 나머지가 있어야 아는 경우(앞에 닫히지 않은 백틱 묶음 · 백틱 펜스 여는 줄 후보)는 `text` 에서 줄 끝을 찾고,
   * 줄 끝이 아직 없고 final 이 아니면 `wait`.
   */
  check(text: string, from: number, final: boolean): MarkdownCodeCheck {
    if (this.fence) return "code";
    let rest: string | null | undefined;
    const lineRest = (): string | null => {
      if (rest === undefined) rest = restOfLine(text, from, final);
      return rest;
    };
    if (!this.lineHasBlock) {
      const head = FENCE_OPEN_HEAD.exec(this.line);
      if (head) {
        if (head[1][0] === "~") return "code";
        if (!this.line.includes("`", head[0].length)) {
          const r = lineRest();
          if (r === null) return "wait";
          if (!r.includes("`")) return "code";
        }
      }
    }
    if (!this.line.includes("`") || !codeSpans(this.line).unresolved) return "text";
    const r = lineRest();
    if (r === null) return "wait";
    const at = this.line.length;
    return codeSpans(this.line + r).spans.some(([start, end]) => start < at && at < end) ? "code" : "text";
  }

  private endLine(): void {
    if (!this.lineHasBlock) {
      if (this.fence) {
        if (closesFence(this.line, this.fence)) this.fence = null;
      } else {
        const opened = fenceOpener(this.line);
        if (opened) {
          this.fence = opened;
          this.fenceStart = this.lineStart;
        }
      }
    }
    this.line = "";
    this.lineHasBlock = false;
  }
}
