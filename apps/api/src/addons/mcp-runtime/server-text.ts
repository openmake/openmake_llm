/**
 * 서버가 쓴 글 → 한 줄 데이터 — 연결 때 저장하는 서버 소개와 채팅의 서버 목록이 같은 규칙을 쓴다.
 *
 * 외부 서버가 보낸 문자열은 믿을 수 없는 입력이다: 제어 문자·줄 구분·보이지 않는 방향 제어를 공백으로 바꾸고, 목록 경계를
 * 흉내 낼 수 있는 꺾쇠를 지우고, 이어진 공백을 하나로 줄이고, 길이 상한에서 자른다. 저장할 때와 실을 때 두 번 거친다.
 *
 * @module addons/mcp-runtime/server-text
 */
import { MCP_SERVER_TEXT as T } from '../../config/mcp-connected-servers';

/** PURE: 문자열이 아니거나 비면 null */
export function oneLine(raw: unknown, maxChars: number): string | null {
    if (typeof raw !== 'string') return null;
    const text = raw.replace(T.INVISIBLE_RE, ' ').replace(T.ANGLE_RE, ' ').replace(T.SPACES_RE, ' ').trim();
    if (!text) return null;
    if (text.length <= maxChars) return text;
    return `${text.slice(0, Math.max(maxChars - T.ELLIPSIS.length, 1)).trimEnd()}${T.ELLIPSIS}`;
}

/** PURE: 여러 줄 글의 첫 내용 줄 — 앞의 마크다운 표지(제목·인용·목록)를 뗀다 */
export function firstLine(raw: unknown, maxChars: number): string | null {
    if (typeof raw !== 'string') return null;
    for (const line of raw.split(T.LINE_BREAK_RE)) {
        const text = oneLine(line.replace(T.LEADING_MARKS_RE, ''), maxChars);
        if (text) return text;
    }
    return null;
}
