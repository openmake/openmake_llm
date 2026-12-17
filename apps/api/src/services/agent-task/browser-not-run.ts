/**
 * PURE: 공유 브라우저가 실행하지 않은 호출의 결과 알아보기 — 호출 횟수·실행 증거·반복 감지에서 뺄 때 대화 기록만 보고 판정한다.
 *
 * @module services/agent-task/browser-not-run
 */
import { BROWSER_NOT_RUN_PREFIX } from '../../prompts/agent-task-browser-session';

const escaped = BROWSER_NOT_RUN_PREFIX.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/**
 * 도구 결과 글(formatExec)의 미실행 표지. 오류 접두(Error: )와 결과 래퍼(<tool_output …>) 안쪽도 알아본다.
 * 액션 JSON 은 줄바꿈 없이 실리므로 줄 머리의 [stderr] 는 표지뿐이다.
 */
const NOT_RUN_RE = new RegExp(`(?:^|\\n)(?:Error: )?\\[stderr\\]\\n${escaped}`);

export function isBrowserNotRunResult(content: string | null | undefined): boolean {
    return typeof content === 'string' && NOT_RUN_RE.test(content);
}
