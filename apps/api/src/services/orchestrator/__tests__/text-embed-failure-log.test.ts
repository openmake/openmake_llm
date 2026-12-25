/**
 * 임베딩 실패 로그(logTextEmbedFailure) — upstream 이 무엇이라고 했는지 남긴다.
 * 운영 — `[RerankShadow]`·`[AgentTaskToolEmbed]` 의 HTTP 실패 로그가 오류 문구(앞 160자)에서 끊겨 403 의 원인이 어디에도 남지 않았다.
 * 상태·단서 헤더(retry-after·x-ratelimit-*)는 매번, 본문 앞부분은 같은 본문이면 TTL 에 한 번 남긴다. 출력은 로거의 자격증명 마스킹을 지난다.
 */
jest.mock('../../../data/models/unified-database', () => ({ getPool: () => ({}) }));

import { clearTextEmbedFailureLogMemo, EmbedSkippedError, logTextEmbedFailure } from '../text-embed';
import { HttpCallError, httpErrorDetail } from '../http-call';
import { CapabilityUnavailableError } from '../capability-resolver';
import { redactForLog } from '../../../utils/logger';
import { CAPABILITY_HTTP_ERROR_LOG } from '../../../config/capabilities';

const UPSTREAM_REASON = 'upstream said: organization quota exhausted for embeddings';
const BODY = `{"error":{"message":"litellm.PermissionDeniedError: OpenAIException - Error code: 403\\n\\nLiteLLM: model group 'hasa/nemotron-embed-8b' failed with the error above. ${UPSTREAM_REASON}"}}`;

const http403 = (body = BODY, headers: Record<string, string> = { 'retry-after': '30', 'x-ratelimit-remaining-requests': '0' }) =>
    new HttpCallError(`HTTP 403 ${body.slice(0, 160)}`, 403, 'http', false, httpErrorDetail(Buffer.from(body), new Headers(headers)));

const fakeLog = () => {
    const warn = jest.fn();
    const debug = jest.fn();
    const info = jest.fn();
    return { log: { warn, debug, info, error: jest.fn() } as never, info, warn, debug };
};

let now = 1_000_000;
beforeEach(() => {
    clearTextEmbedFailureLogMemo();
    now = 1_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
});
afterEach(() => { jest.restoreAllMocks(); });

describe('logTextEmbedFailure — 부르지 않은 실패', () => {
    it('최근 실패 기억으로 부르지 않은 것은 경고하지 않는다 — 첫 실패가 이미 남아 있다', () => {
        const { log, warn, debug } = fakeLog();
        logTextEmbedFailure(log, 'p', new EmbedSkippedError('최근 막힘', 403));
        expect(warn).not.toHaveBeenCalled();
        expect(debug).toHaveBeenCalledWith('p: 최근 막힘');
    });
});

describe('logTextEmbedFailure — HTTP 실패의 upstream 사유', () => {
    it('오류 문구 뒤에 상태·단서 헤더·본문 앞부분을 붙인다 — 160자 뒤의 사유가 남는다', () => {
        const { log, warn } = fakeLog();
        logTextEmbedFailure(log, '리랭킹 skip(기존 랭킹 유지)', http403());
        const line = warn.mock.calls[0][0] as string;
        expect(line.startsWith(`리랭킹 skip(기존 랭킹 유지): HTTP 403 ${BODY.slice(0, 160)}`)).toBe(true);
        expect(line).toContain('upstream status=403');
        expect(line).toContain('headers: retry-after=30, x-ratelimit-remaining-requests=0');
        expect(line).toContain(UPSTREAM_REASON);
    });

    it('같은 호출처·상태·본문은 TTL 안에 본문을 한 번만 남기고, 그 사이는 상태·헤더만 한 줄로 남긴다', () => {
        const { log, warn } = fakeLog();
        logTextEmbedFailure(log, 'p', http403());
        now += 1000;
        logTextEmbedFailure(log, 'p', http403(BODY, { 'retry-after': '29' }));
        expect(warn).toHaveBeenCalledTimes(2);
        const second = warn.mock.calls[1][0] as string;
        expect(second).not.toContain(UPSTREAM_REASON);
        expect(second).toContain('headers: retry-after=29');
        expect(second).toContain('같은 본문을 최근');

        now += CAPABILITY_HTTP_ERROR_LOG.BODY_REPEAT_TTL_MS;
        logTextEmbedFailure(log, 'p', http403());
        expect(warn.mock.calls[2][0]).toContain(UPSTREAM_REASON);
    });

    it('다른 본문·다른 호출처는 따로 센다', () => {
        const { log, warn } = fakeLog();
        logTextEmbedFailure(log, 'p', http403());
        logTextEmbedFailure(log, 'q', http403());
        logTextEmbedFailure(log, 'p', http403(BODY.replace('quota exhausted', 'model not allowed')));
        expect(warn.mock.calls.map((c) => (c[0] as string).includes('upstream said'))).toEqual([true, true, true]);
    });

    it('본문에 섞인 자격증명은 로거의 마스킹(redactForLog)에서 가려진다', () => {
        const { log, warn } = fakeLog();
        const leaked = `${BODY} key=sk-abcdefghijklmnopqrstuvwxyz012345 auth Bearer abcdefghijklmnop123`;
        logTextEmbedFailure(log, 'p', http403(leaked));
        const line = warn.mock.calls[0][0] as string;
        expect(line).toContain('sk-abcdefghijklmnopqrstuvwxyz012345');
        const printed = redactForLog(line);
        expect(printed).not.toContain('sk-abcdefghijklmnopqrstuvwxyz012345');
        expect(printed).not.toContain('abcdefghijklmnop123');
        expect(printed).toContain(UPSTREAM_REASON);
    });

    it('진단 정보가 없는 오류(시간 초과 등)는 종전 문구 그대로다', () => {
        const { log, warn } = fakeLog();
        const timeout = new Error('The operation was aborted due to timeout');
        logTextEmbedFailure(log, 'p', timeout);
        logTextEmbedFailure(log, 'p', new HttpCallError('취소됨', undefined, 'aborted'));
        expect(warn.mock.calls.map((c) => c[0])).toEqual(['p: The operation was aborted due to timeout', 'p: 취소됨']);
    });

    it('배정이 없는 것은 고장이 아니므로 호출처마다 한 번 info, 그 뒤 debug — 경고하지 않는다', () => {
        const { log, info, warn, debug } = fakeLog();
        const unassigned = new CapabilityUnavailableError('text.embed 미배정', 'CAPABILITY_UNASSIGNED');
        logTextEmbedFailure(log, 'p-none', unassigned);
        logTextEmbedFailure(log, 'p-none', unassigned);
        expect(info).toHaveBeenCalledTimes(1);
        expect(warn).not.toHaveBeenCalled();
        expect(debug).toHaveBeenCalledTimes(1);
    });

    it('배정했는데 쓸 수 없는 설정 상태(키 없음 등)는 호출처·코드별 한 번 warn, 그 뒤 debug', () => {
        const { log, warn, debug } = fakeLog();
        const unassigned = new CapabilityUnavailableError('text.embed 키 없음', 'CAPABILITY_KEY_MISSING');
        logTextEmbedFailure(log, 'p-unassigned', unassigned);
        logTextEmbedFailure(log, 'p-unassigned', unassigned);
        expect(warn).toHaveBeenCalledTimes(1);
        expect(debug).toHaveBeenCalledTimes(1);
    });
});
