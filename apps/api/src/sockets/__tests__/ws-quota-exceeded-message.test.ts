/**
 * WS 사용량 한도 초과 안내 — 한도 종류(영문 키 그대로 내지 않기)·단위·다시 시도할 수 있는 시점을 담고,
 * 7개 언어 모두 빠짐없이 갖춘다.
 */
import {
    quotaExceededMessage,
    WS_ERROR_MESSAGES,
    WS_PROVIDER_ERROR_MESSAGES,
    WS_QUOTA_EXCEEDED_MESSAGES,
} from '../ws-chat-locales';
import { sendChatError } from '../ws-chat-errors';
import { QuotaExceededError, QUOTA_TYPES, QUOTA_TYPE_UNIT } from '../../errors/quota-exceeded.error';
import type { createLogger } from '../../utils/logger';

const LANGS = Object.keys(WS_QUOTA_EXCEEDED_MESSAGES);

describe('WS_QUOTA_EXCEEDED_MESSAGES 누락', () => {
    it('다른 WS 안내와 같은 7개 언어를 모두 갖춘다', () => {
        expect(LANGS).toHaveLength(7);
        expect([...LANGS].sort()).toEqual(Object.keys(WS_PROVIDER_ERROR_MESSAGES).sort());
        expect([...LANGS].sort()).toEqual(Object.keys(WS_ERROR_MESSAGES).sort());
    });

    it.each(LANGS)('%s: 모든 한도 종류의 문장과 템플릿이 비어 있지 않고 자리표시자를 갖는다', (lang) => {
        const t = WS_QUOTA_EXCEEDED_MESSAGES[lang];
        expect(Object.keys(t.exceeded).sort()).toEqual([...QUOTA_TYPES].sort());
        for (const type of QUOTA_TYPES) expect(t.exceeded[type].trim()).not.toBe('');
        expect(t.template).toEqual(expect.stringContaining('{exceeded}'));
        expect(t.template).toEqual(expect.stringContaining('{usage}'));
        expect(t.template).toEqual(expect.stringContaining('{retryAfter}'));
        for (const usage of [t.tokenUsage, t.costUsage]) {
            expect(usage).toEqual(expect.stringContaining('{used}'));
            expect(usage).toEqual(expect.stringContaining('{limit}'));
        }
        expect(t.retryAfter).toEqual(expect.stringContaining('{duration}'));
        expect(() => new Intl.NumberFormat(t.locale)).not.toThrow();
    });
});

describe('quotaExceededMessage', () => {
    it('ko: 한도 종류·토큰 단위·다시 시도할 수 있는 시점', () => {
        expect(quotaExceededMessage('ko', { quotaType: 'hourly', used: 1200, limit: 1000, retryAfterSeconds: 3600 }))
            .toBe('시간당 토큰 사용 한도를 초과했습니다 (1,200 / 1,000 토큰). 약 1시간 후 다시 시도할 수 있습니다.');
        expect(quotaExceededMessage('ko', { quotaType: 'weekly', used: 50000, limit: 40000, retryAfterSeconds: 86400 }))
            .toBe('주간 토큰 사용 한도를 초과했습니다 (50,000 / 40,000 토큰). 약 1일 후 다시 시도할 수 있습니다.');
    });

    it('비용 예산은 USD micros 를 통화로 표시한다', () => {
        const m = quotaExceededMessage('en', { quotaType: 'cost_monthly', used: 1_200_000, limit: 1_000_000, retryAfterSeconds: 86400 });
        expect(m).toBe('You have exceeded your monthly cost budget ($1.20 / $1.00). You can try again in about 1 day.');
    });

    it('retryAfter 가 없으면 시점 문장을 붙이지 않는다', () => {
        expect(quotaExceededMessage('ko', { quotaType: 'hourly', used: 10, limit: 5 }))
            .toBe('시간당 토큰 사용 한도를 초과했습니다 (10 / 5 토큰).');
        expect(quotaExceededMessage('ja', { quotaType: 'hourly', used: 10, limit: 5, retryAfterSeconds: 0 }))
            .toBe('1時間あたりのトークン使用上限を超えました（10 / 5 トークン）。');
    });

    it('시점은 분·시간·일 중 알맞은 단위로', () => {
        expect(quotaExceededMessage('ko', { quotaType: 'hourly', used: 1, limit: 1, retryAfterSeconds: 300 })).toContain('약 5분 후');
        expect(quotaExceededMessage('ko', { quotaType: 'hourly', used: 1, limit: 1, retryAfterSeconds: 7200 })).toContain('약 2시간 후');
        expect(quotaExceededMessage('ko', { quotaType: 'weekly', used: 1, limit: 1, retryAfterSeconds: 3 * 86400 })).toContain('약 3일 후');
        expect(quotaExceededMessage('ko', { quotaType: 'hourly', used: 1, limit: 1, retryAfterSeconds: 10 })).toContain('약 1분 후');
    });

    it.each(LANGS.flatMap((lang) => QUOTA_TYPES.map((type) => [lang, type] as const)))(
        '%s / %s: 영문 키를 그대로 내지 않고 사용량·시점을 담는다',
        (lang, type) => {
            const m = quotaExceededMessage(lang, { quotaType: type, used: 1200, limit: 1000, retryAfterSeconds: 3600 });
            const t = WS_QUOTA_EXCEEDED_MESSAGES[lang];
            expect(m).not.toContain(`(${type})`);
            if (type.includes('_') || lang !== 'en') expect(m).not.toContain(type);
            expect(m).toContain(t.exceeded[type]);
            expect(m).not.toMatch(/\{\w+\}/); // 남은 자리표시자 없음
            if (QUOTA_TYPE_UNIT[type] === 'tokens') {
                expect(m).toContain(new Intl.NumberFormat(t.locale).format(1200));
            } else {
                expect(m).toContain('$');
            }
            expect(m).toContain(new Intl.NumberFormat(t.locale, { style: 'unit', unit: 'hour', unitDisplay: 'long' }).format(1));
        },
    );

    it('미지원 언어는 en', () => {
        expect(quotaExceededMessage('xx', { quotaType: 'weekly', used: 2, limit: 1 }))
            .toBe(quotaExceededMessage('en', { quotaType: 'weekly', used: 2, limit: 1 }));
    });
});

describe('sendChatError — QuotaExceededError', () => {
    it('다듬은 안내 문구와 기존 필드(errorType·retryAfter·approvalRequestId)를 보낸다', () => {
        const out = jest.fn();
        const log = { warn: jest.fn(), error: jest.fn() } as unknown as ReturnType<typeof createLogger>;
        const err = new QuotaExceededError('hourly', 1200, 1000, 1800);
        err.approvalRequestId = 'req-1';
        sendChatError(err, {
            out, log, userLang: 'ko', validSessionId: undefined, message: 'hi',
            authenticatedUserId: '1', selectedModel: undefined, tokenCount: 0, partialAssistantResponse: '',
        });
        expect(out).toHaveBeenCalledWith({
            type: 'error',
            message: `⚠️ ${quotaExceededMessage('ko', err)}`,
            errorType: 'quota_exceeded',
            retryAfter: err.retryAfterSeconds,
            approvalRequestId: 'req-1',
        });
        expect(out.mock.calls[0][0].message).not.toContain('(hourly)');
    });
});
