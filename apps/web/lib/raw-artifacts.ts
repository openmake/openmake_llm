/**
 * 저장된 답 본문에 남은 아티팩트 태그 원문 — 화면은 원문 대신 "저장 안 됨" 카드로 그린다(2026-12-12).
 *
 * 서버는 끝까지 받은 답의 아티팩트를 `[[artifact:id]]` 로 바꿔 저장하고, 오류로 끊긴 답도 이제 태그를 걷어 내 저장한다.
 * 그 전에 저장된 행(오류로 끊긴 답의 부분 응답)과 닫는 태그 없이 끝난 답(출력 한도 등)에는 `<artifact …>` 원문이
 * 그대로 남아 있다 — DB 는 고치지 않으므로 다시 연 대화에서 이 함수가 나눈다.
 * 문법은 서버 llm/artifact-parser 와 같다(여는 태그 `<artifact 속성>`, 닫는 태그 `</artifact>`, 속성 id·kind·title·lang).
 * 닫히지 않은 블록은 서버 오류 경로가 덧붙인 안내 인용(PARTIAL_NOTICE_MARK) 앞까지, 없으면 끝까지가 받은 본문이다.
 */
import type { Artifact } from "./store";

/** 서버 오류 경로가 부분 응답 뒤에 붙이는 안내 인용의 머리(ws-chat-handler — `\n\n> ⚠️ 안내`) */
const PARTIAL_NOTICE_MARK = "\n\n> ⚠️ ";
const OPEN_TAG = /<artifact\s+([^>]*)>/i;
const CLOSE_TAG = "</artifact>";
const ATTR = /(\w+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g;

export type RawArtifactSegment = { text: string } | { artifact: Artifact };

function parseAttrs(s: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of s.matchAll(ATTR)) out[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? "";
  return out;
}

/**
 * 본문을 글 · 태그 원문 아티팩트로 나눈다. 태그 원문이 없으면 null(그대로 그린다).
 * 나온 아티팩트는 서버에 없다는 뜻으로 `unsaved` — 카드는 "저장 안 됨", 패널은 서버가 필요한 동작을 감춘다.
 */
export function splitRawArtifacts(content: string): RawArtifactSegment[] | null {
  if (!OPEN_TAG.test(content)) return null;
  const segments: RawArtifactSegment[] = [];
  let rest = content;
  let index = 0;
  for (let m = OPEN_TAG.exec(rest); m; m = OPEN_TAG.exec(rest)) {
    if (m.index > 0) segments.push({ text: rest.slice(0, m.index) });
    const afterTag = rest.slice(m.index + m[0].length);
    const closeAt = afterTag.indexOf(CLOSE_TAG);
    const noticeAt = afterTag.lastIndexOf(PARTIAL_NOTICE_MARK);
    const bodyEnd = closeAt >= 0 ? closeAt : noticeAt >= 0 ? noticeAt : afterTag.length;
    const attrs = parseAttrs(m[1] ?? "");
    index += 1;
    segments.push({
      artifact: {
        id: (attrs.id || "").slice(0, 80) || `raw-artifact-${index}`,
        kind: (attrs.kind || "code").toLowerCase().slice(0, 20),
        title: (attrs.title || "").slice(0, 200),
        lang: attrs.lang || attrs.language || null,
        content: afterTag.slice(0, bodyEnd).trim(),
        unsaved: true,
      },
    });
    rest = afterTag.slice(closeAt >= 0 ? closeAt + CLOSE_TAG.length : bodyEnd);
  }
  if (segments.length === 0) return null;
  if (rest) segments.push({ text: rest });
  return segments;
}
