/**
 * 저장된 답 본문에 남은 아티팩트 태그 원문 — 화면은 원문 대신 "저장 안 됨" 카드로 그린다(2026-12-12).
 *
 * 서버는 끝까지 받은 답의 아티팩트를 `[[artifact:id]]` 로 바꿔 저장하고, 오류로 끊긴 답도 이제 태그를 걷어 내 저장한다.
 * 그 전에 저장된 행(오류로 끊긴 답의 부분 응답)과 닫는 태그 없이 끝난 답(출력 한도 등)에는 `<artifact …>` 원문이
 * 그대로 남아 있다 — DB 는 고치지 않으므로 다시 연 대화에서 이 함수가 나눈다.
 * iOS `OpenMakeKit/RawArtifactTags.split` 과 같은 판정이다 — 같은 입력에 같은 결과(시험 사례를 맞춰 둔다).
 *
 * 문법은 서버 llm/artifact-parser 와 같다 — 여는 태그 `<artifact 속성>`(대소문자 무시), 닫는 태그 `</artifact>`, 속성 id · kind · title · lang.
 * - 닫히지 않은 블록은 서버 오류 경로가 덧붙인 안내 인용(`\n\n> ⚠️ ` + 한 줄, 본문 맨 끝) 앞까지, 없으면 끝까지가 받은 본문이다.
 * - 받은 끝(안내 앞, 없으면 본문 끝)까지 `>` 없이 이어지는 잘린 여는 태그(`<artifact id="q3" ki`)는 본문이 없어 카드 없이 뺀다.
 *   여는 태그는 받은 끝 안에서만 찾는다 — 안내 인용의 `>` 를 여는 태그의 끝으로 읽어 안내가 본문으로 먹히지 않게.
 *   안내가 붙은 끊긴 행이면 `<arti` 같은 앞부분 조각(2자 이상)도 뺀다(서버 stripArtifactMarkup 과 같은 판정).
 * - 코드 펜스 · 인라인 코드 안의 글자는 건드리지 않는다 — 태그 문법을 적은 예시다. 코드 영역 판정은 서버 스트리밍 파서 · 저장 후처리와
 *   같은 @openmake/config MarkdownCodeTracker(``` · ~~~ 펜스와 길이 · 들여쓴 펜스 · CommonMark 코드 스팬)다 — 서버가 글로 남긴 예시를
 *   여기서 카드로 나누지 않게(2026-12-12). iOS RawArtifactTags 는 아직 줄 머리 ``` · 백틱 수 홀짝 판정이다.
 */
import { MarkdownCodeTracker } from "@openmake/config";
import type { Artifact } from "./store";

/** 서버 오류 경로가 부분 응답 뒤에 붙이는 안내 인용의 머리(ws-chat-handler — `\n\n> ⚠️ 안내`) */
const PARTIAL_NOTICE_MARK = "\n\n> ⚠️ ";
const OPEN_WORD = "<artifact";
const CLOSE_TAG = "</artifact>";
/** 서버 OPEN_TAG_PATTERN 과 같다(속성은 줄을 넘을 수 있다) — 받은 끝까지 자른 조각의 머리에서만 찾는다 */
const OPEN_TAG = /^<artifact\s+([^>]*)>/i;
/** 서버 parseAttrs 와 같다 — 큰따옴표 · 작은따옴표 · 따옴표 없는 값 */
const ATTR = /(\w+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g;
/** 안내 인용이 한 줄인지 볼 때의 줄바꿈 글자 — iOS Character.isNewline 과 같은 묶음(LF · VT · FF · CR · NEL · LS · PS) */
const NEWLINE_CHARS = new Set([0x0a, 0x0b, 0x0c, 0x0d, 0x85, 0x2028, 0x2029].map((code) => String.fromCharCode(code)));
const MAX_ID = 80;
const MAX_KIND = 20;
const MAX_TITLE = 200;

/** `closed` — 닫는 태그까지 받았다(false 면 받다가 끊긴 것) */
export type RawArtifactSegment = { text: string } | { artifact: Artifact; closed: boolean };

function parseAttrs(s: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of s.matchAll(ATTR)) out[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? "";
  return out;
}

/** 서버 안내 인용의 시작 — 마지막 `\n\n> ⚠️ ` 뒤가 한 줄로 끝날 때만(모델이 쓴 경고 인용과 가른다) */
function partialNoticeStart(content: string): number | null {
  const at = content.lastIndexOf(PARTIAL_NOTICE_MARK);
  if (at < 0) return null;
  for (let i = at + PARTIAL_NOTICE_MARK.length; i < content.length; i += 1) {
    if (NEWLINE_CHARS.has(content[i])) return null;
  }
  return at;
}

/**
 * `content[index, end)` 가 받은 끝까지 `>` 없이 이어지는 여는 태그인지 — `<artifact` + 공백 + 속성 조각.
 * 안내가 붙은 끊긴 행이면 `<artifact` 의 앞부분(2자 이상)도. 머리 몇 글자만 소문자로 바꿔 본다(긴 본문에서 `<` 마다 복사하지 않게).
 */
function isCutOpenTag(content: string, index: number, end: number, beforeNotice: boolean): boolean {
  const head = content.slice(index, Math.min(end, index + OPEN_WORD.length + 1)).toLowerCase();
  if (head.startsWith(OPEN_WORD)) {
    if (head.length > OPEN_WORD.length) {
      if (!/\s/.test(head[OPEN_WORD.length])) return false;
      const gt = content.indexOf(">", index);
      return gt < 0 || gt >= end;
    }
    return beforeNotice;
  }
  const length = end - index;
  return beforeNotice && length >= 2 && length <= OPEN_WORD.length && OPEN_WORD.startsWith(head);
}

function toArtifact(attributes: string, body: string, ordinal: number): Artifact {
  const attrs = parseAttrs(attributes);
  return {
    id: (attrs.id || "").slice(0, MAX_ID) || `raw-artifact-${ordinal}`,
    kind: (attrs.kind || "").toLowerCase().slice(0, MAX_KIND) || "code",
    title: (attrs.title || "").slice(0, MAX_TITLE),
    lang: attrs.lang || attrs.language || null,
    content: body.trim(),
    unsaved: true,
  };
}

/**
 * 본문을 글 · 태그 원문 아티팩트로 나눈다. 태그 원문이 없으면 null(그대로 그린다).
 * 공백뿐인 글 조각은 넣지 않고, 이웃한 글 조각은 하나로 잇는다.
 * 나온 아티팩트는 서버에 없다는 뜻으로 `unsaved` — 카드는 "저장 안 됨", 패널은 서버가 필요한 동작을 감춘다.
 */
export function splitRawArtifacts(content: string): RawArtifactSegment[] | null {
  if (!/<a/i.test(content)) return null;
  const noticeStart = partialNoticeStart(content);
  const receivedEnd = (index: number) => (noticeStart !== null && noticeStart >= index ? noticeStart : content.length);

  const segments: RawArtifactSegment[] = [];
  const code = new MarkdownCodeTracker();
  /** 태그일 수 있는 자리 — `<` 다음이 a/A(긴 답의 `<b>` · `a < b` 마다 정규식을 돌리지 않게) */
  const candidate = /<a/gi;
  let textStart = 0;
  let scanned = 0;
  let artifacts = 0;
  let changed = false;

  const flushText = (end: number) => {
    const text = content.slice(textStart, end);
    if (!text.trim()) return;
    const last = segments[segments.length - 1];
    if (last && "text" in last) segments[segments.length - 1] = { text: last.text + text };
    else segments.push({ text });
  };
  /** `index` 부터 `next` 까지를 태그 · 잘린 태그로 건너뛴다 — 코드 판정엔 그 줄의 내용으로만 친다 */
  const skipTo = (next: number) => {
    code.skipBlock(next - scanned);
    scanned = next;
    textStart = next;
    candidate.lastIndex = next;
    changed = true;
  };

  for (let m = candidate.exec(content); m !== null; m = candidate.exec(content)) {
    const index = m.index;
    const end = receivedEnd(index);
    const match = OPEN_TAG.exec(content.slice(index, end));
    const cut = !match && isCutOpenTag(content, index, end, end === noticeStart);
    if (!match && !cut) continue;
    code.advance(content, scanned, index);
    scanned = index;
    if (code.check(content, index, true) === "code") continue;
    flushText(index);
    if (match) {
      const bodyStart = index + match[0].length;
      const closeAt = content.indexOf(CLOSE_TAG, bodyStart);
      const closed = closeAt >= 0 && closeAt + CLOSE_TAG.length <= end;
      const bodyEnd = closed ? closeAt : end;
      artifacts += 1;
      segments.push({ artifact: toArtifact(match[1] ?? "", content.slice(bodyStart, bodyEnd), artifacts), closed });
      skipTo(closed ? closeAt + CLOSE_TAG.length : bodyEnd);
    } else {
      skipTo(end);
    }
  }
  if (!changed) return null;
  flushText(content.length);
  return segments;
}
