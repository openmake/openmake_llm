/**
 * 채팅 모드(토론) 스모크 E2E — 요청의 `modes` 로 켠 모드가 턴을 가져가 토론 결과를 SSE 로 돌려주는지 본다.
 *
 * - 답의 내용은 보지 않는다. 고정 응답 모델(CI 의 dev 점검)과 실제 모델 어느 쪽에서도 돈다(실제 모델이면 수 분).
 * - 동시 실행 상한 같은 엔진 내부 동작은 단위 시험(apps/api/src/addons/discussion/__tests__)이 검증한다.
 * - 토론은 근거 수집으로 웹 검색을 한 번 부른다 — 실패하거나 0건이어도 근거 없이 끝까지 간다.
 *
 * 실행:
 *   PW_TEST_BASE_URL=http://localhost:52418 npx playwright test tests/e2e/discussion-smoke.spec.ts --project=chromium
 *   (TEST_DATABASE_URL 은 tests/e2e/.env.e2e 또는 셸 — 이름이 _test 로 끝나는 격리 DB, 사용자 정리용)
 *
 * CSRF: 서버 기본값(enforce)에서도 돌도록 쿠키 인증 요청에 Double-Submit 토큰을 붙인다(e2e-account).
 */

import { test, expect } from '@playwright/test';
import { deleteUser } from './helpers/gdpr-fixtures';
import { signupE2eAccount, type E2eAccount } from './helpers/e2e-account';

const DISCUSSION_TIMEOUT_MS = 5 * 60 * 1000; // 토론은 다수 LLM 호출 → 넉넉한 타임아웃
const TEST_PW = 'DiscussionE2E!2026';

// 토론 결과 본문의 제목(addons/discussion/format.ts) — 이것이 있어야 일반 채팅이 아니라 토론이 답한 것이다.
const DISCUSSION_RESULT_HEADING = '멀티 에이전트 토론 결과';

test.describe('채팅 모드(토론) 스모크', () => {
    let user: E2eAccount | undefined;

    test.beforeAll(async ({ baseURL }) => {
        user = await signupE2eAccount(baseURL, { prefix: 'e2e-discussion', password: TEST_PW });
    });

    test.afterAll(async () => {
        if (user) await deleteUser(user.userId);
    });

    test('modes.discussion 요청이 에러 없이 토론 결과를 스트리밍한다', async ({ request }) => {
        test.setTimeout(DISCUSSION_TIMEOUT_MS);

        const resp = await request.post('/api/chat/stream', {
            headers: user!.headers,
            data: {
                message: '원격 근무와 사무실 근무 중 무엇이 팀 생산성에 더 유리한가?',
                modes: { discussion: true },
            },
            timeout: DISCUSSION_TIMEOUT_MS,
        });

        expect(resp.status()).toBe(200);

        const body = await resp.text();

        // SSE data 이벤트 파싱: 각 라인은 `data: {json}` 형식
        const events = body
            .split('\n')
            .filter(line => line.startsWith('data:'))
            .map(line => {
                try {
                    return JSON.parse(line.slice('data:'.length).trim()) as Record<string, unknown>;
                } catch {
                    return null;
                }
            })
            .filter((e): e is Record<string, unknown> => e !== null);

        expect(events.length).toBeGreaterThan(0);

        // 1) 에러 이벤트가 없어야 함
        const errorEvent = events.find(e => typeof e.error === 'string');
        expect(errorEvent, `토론 중 에러 이벤트 발생: ${JSON.stringify(errorEvent)}`).toBeUndefined();

        // 2) 정상 완료 시그널(done:true)이 와야 함
        const doneEvent = events.find(e => e.done === true);
        expect(doneEvent, '완료(done:true) 이벤트가 수신되지 않음').toBeDefined();

        // 3) 토론이 답해야 하고(일반 채팅·토론 실패 안내가 아님) 산출물이 의미 있는 길이여야 함
        const fullText = events
            .filter(e => typeof e.token === 'string')
            .map(e => e.token as string)
            .join('');
        expect(fullText).toContain(DISCUSSION_RESULT_HEADING);
        expect(fullText.length).toBeGreaterThan(200);

        // 4) 세션이 생성되어야 함 (DB 기록 확인)
        const sessionEvent = events.find(e => typeof e.sessionId === 'string');
        expect(sessionEvent, 'sessionId 이벤트가 수신되지 않음').toBeDefined();
    });
});
