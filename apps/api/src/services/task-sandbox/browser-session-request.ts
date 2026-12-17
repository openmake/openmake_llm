/**
 * 브라우저 넘겨받기 요청의 입력 검증 — 조작 명령·시작 주소·세대·돌려주기.
 *
 * @module services/task-sandbox/browser-session-request
 */
import { z } from 'zod';
import { AGENT_TASK_LIMITS } from '../../config/runtime-limits';
import { BROWSER_SESSION, BROWSER_URL_GUARD_ENABLED } from '../../config/task-sandbox';
import { validateOutboundUrl } from '../../security/ssrf-guard';

const httpUrl = z.string().max(2048).refine((u) => {
    try { return ['http:', 'https:'].includes(new URL(u).protocol); } catch { return false; }
}, 'http(s) 주소만 열 수 있습니다');

/** 넘겨받기를 시작할 때마다 오르는 세대 — 요청이 지금 세대의 것인지 가린다 */
const epoch = z.number({ error: 'epoch 가 필요합니다' }).int().min(0);

/** 사용자 입력 — 좌표는 화면 안, 주소는 http(s), 키는 Playwright 키 이름(조합은 +). */
export const browserSessionInputSchema = z.discriminatedUnion('op', [
    z.object({
        op: z.literal('click'), epoch,
        x: z.number().min(0).max(BROWSER_SESSION.VIEWPORT.width),
        y: z.number().min(0).max(BROWSER_SESSION.VIEWPORT.height),
    }),
    z.object({ op: z.literal('type'), epoch, text: z.string().min(1).max(BROWSER_SESSION.TEXT_MAX) }),
    z.object({ op: z.literal('key'), epoch, key: z.string().regex(/^[A-Za-z0-9]+(\+[A-Za-z0-9]+){0,3}$/).max(40) }),
    z.object({ op: z.literal('scroll'), epoch, dy: z.number().min(-BROWSER_SESSION.SCROLL_MAX).max(BROWSER_SESSION.SCROLL_MAX) }),
    z.object({ op: z.literal('goto'), epoch, url: httpUrl }),
    z.object({ op: z.literal('back'), epoch }),
]);

/** force — 멈추지 않는 동작을 버리고 새로 연다. 보고 있던 그 세대에만 들어야 하므로 세대가 필수다 */
export const browserSessionStartSchema = z.object({ url: httpUrl.optional(), force: z.boolean().optional(), epoch: epoch.optional() })
    .refine((b) => !b.force || b.epoch !== undefined, 'epoch 가 필요합니다');

/** approvalId — 조작을 부탁한 질문. 함께 보낸 답으로 그 질문을 끝낸다 */
export const browserSessionReleaseSchema = z.object({
    epoch, approvalId: z.string().min(1).max(200).optional(),
    text: z.string().trim().max(AGENT_TASK_LIMITS.HITL_ANSWER_MAX_CHARS, `답변은 ${AGENT_TASK_LIMITS.HITL_ANSWER_MAX_CHARS}자를 넘을 수 없습니다`).optional(),
}).refine((b) => b.approvalId === undefined || !!b.text, 'text 가 필요합니다');

/**
 * 넘겨받은 브라우저가 가면 안 되는 주소인가(내부망·루프백·메타데이터) — 에이전트의 browser 도구와 같은 기준·같은 스위치
 * (browser-url-guard). 사용자가 직접 조작한다고 서버 쪽 망에 더 넓게 닿아서는 안 된다.
 * 여기서는 이동하려는 주소만 본다 — 리다이렉트·하위 요청은 컨테이너 안 검사 프록시가 막는다.
 */
export async function isBlockedSessionUrl(
    url: string, validate: (url: string) => Promise<unknown> = (u) => validateOutboundUrl(u),
): Promise<boolean> {
    if (!BROWSER_URL_GUARD_ENABLED) return false;
    try { await validate(url); return false; } catch { return true; }
}
