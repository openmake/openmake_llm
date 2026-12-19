/**
 * 실행 전 거절 문구와 분류 표지가 따로 놀지 않는지 (2026-12-19)
 *
 * 문구를 만드는 곳(prompts/tool-denial-notices·egress-notices)과 분류기(tool-contract/tool-error-classifier)는 같은 표지 상수를 본다.
 * 문구를 고치다 표지가 빠지거나, 분류기가 표지를 읽지 않게 되면 여기서 실패한다.
 */
import {
    TOOL_CIRCUIT_OPEN_MARK, TOOL_POLICY_DENIAL_MARKS, circuitOpenNotice, hookDeniedNotice, roleDeniedNotice,
} from '../tool-denial-notices';
import { getEgressToolBlockedMessage } from '../egress-notices';
import { TOOL_ARG_BLOCK_HEADS } from '../tool-arg-block-notices';
import { classifyToolError } from '../../tool-contract/tool-error-classifier';
import { SSRF_BLOCKED_PREFIX } from '../../config/security';
import { resolveOutboundUrl } from '../../security/ssrf-guard';
import { isSsrfBlockedError } from '../../security/security-audit';
import { sourceReadError } from '../../errors/install.error';

/** 낱말 규칙에 걸리기 쉬운 이름 — 표지가 아니면 다른 범주로 읽힌다 */
const NAME = 'srv::fetch_network_timeout_forbidden';

const BUILT: ReadonlyArray<readonly [string, string, string]> = [
    ['역할 게이트', roleDeniedNotice(NAME, 'user'), TOOL_POLICY_DENIAL_MARKS.role],
    ['정책 훅', hookDeniedNotice(NAME, '사유'), TOOL_POLICY_DENIAL_MARKS.hook],
    ['반출 관문', getEgressToolBlockedMessage(NAME), TOOL_POLICY_DENIAL_MARKS.egress],
    ['서킷 차단', circuitOpenNotice(NAME), TOOL_CIRCUIT_OPEN_MARK],
];

describe('문구에 분류 표지가 들어 있다', () => {
    it.each(BUILT)('%s', (_label, text, mark) => {
        expect(text).toContain(mark);
    });

    it('표지는 첫 줄(머리) 안에 있다 — 분류가 보는 앞머리, 사용자 화면이 쓰는 줄', () => {
        for (const [, text, mark] of BUILT) expect(text.split('\n')[0]).toContain(mark);
    });
});

describe('SSRF 가드가 던지는 차단 — 같은 머리를 감사·설치 원본 오류·분류기가 함께 알아본다', () => {
    const blocked = async (url: string, address = '93.184.216.34'): Promise<Error> => {
        try {
            await resolveOutboundUrl(url, async () => ({ address }));
        } catch (e) {
            return e as Error;
        }
        throw new Error('막히지 않았다');
    };

    it.each([
        ['scheme', 'file:///etc/hosts', undefined],
        ['내부 IP', 'http://intranet.example/', '10.0.0.7'],
    ])('%s', async (_label, url, address) => {
        const e = await blocked(url, address);
        expect(e.message.startsWith(`${SSRF_BLOCKED_PREFIX}: `)).toBe(true);
        expect(isSsrfBlockedError(e)).toBe(true);
        expect(classifyToolError(e.message).category).toBe('permission');
        expect((sourceReadError(e, url) as { code?: string }).code).toBe('SOURCE_BLOCKED');
    });
});

describe('분류기가 표지를 읽는다', () => {
    it.each(BUILT.slice(0, 3))('%s → permission(재시도 불가)', (_label, text) => {
        expect(classifyToolError(text)).toMatchObject({ category: 'permission', retryable: false });
    });

    it('서킷 차단 → provider(재시도 가능)', () => {
        expect(classifyToolError(circuitOpenNotice(NAME))).toMatchObject({ category: 'provider', retryable: true });
    });

    it.each(Object.entries(TOOL_POLICY_DENIAL_MARKS))('정책 거절 표지 %s 만 있어도 permission', (_key, mark) => {
        expect(classifyToolError(`x ${mark} y`).category).toBe('permission');
    });

    it.each(Object.entries(TOOL_ARG_BLOCK_HEADS))('인자 차단 머리 %s 도 그대로 permission(#2657)', (_key, head) => {
        expect(classifyToolError(`${head}: k`).category).toBe('permission');
    });

    it('서킷 차단 표지만 있어도 provider', () => {
        expect(classifyToolError(`x ${TOOL_CIRCUIT_OPEN_MARK} y`).category).toBe('provider');
    });

    it('SSRF 가드의 차단 머리만 있어도 permission', () => {
        expect(classifyToolError(`스크래핑 실패: ${SSRF_BLOCKED_PREFIX}: x`).category).toBe('permission');
    });

    it('표지가 빠지면 이름 속 낱말로 읽힌다(표지가 분류를 정한다는 확인 — 종전 결함의 모양)', () => {
        const circuit = circuitOpenNotice('srv::validate_schema');
        const role = roleDeniedNotice('Playwright Browser::browser_network_requests', 'guest');
        expect(classifyToolError(circuit.replace(TOOL_CIRCUIT_OPEN_MARK, '')).category).toBe('invalid_args');
        expect(classifyToolError(role.replace(TOOL_POLICY_DENIAL_MARKS.role, '')).category).toBe('provider');
        expect([classifyToolError(circuit).category, classifyToolError(role).category]).toEqual(['provider', 'permission']);
    });
});
