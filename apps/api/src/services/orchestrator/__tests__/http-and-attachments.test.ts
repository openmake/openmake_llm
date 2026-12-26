/** http-call(크기 상한·type 거절·슬롯 안 본문 소비·취소) · safeFetch 리다이렉트 자격증명 제거 · 첨부 수집 계약 */
jest.mock('../../../data/models/unified-database', () => ({ getPool: () => ({}) }));
const slot = { active: 0, maxActive: 0 };
jest.mock('../../../llm/external-throttle', () => ({
    withProviderSlot: async (_p: string, fn: () => Promise<unknown>, signal?: AbortSignal) => {
        if (signal?.aborted) throw new Error('취소됨');
        slot.active++; slot.maxActive = Math.max(slot.maxActive, slot.active);
        try { return await fn(); } finally { slot.active--; }
    },
}));
const safeFetchMock = jest.fn();
jest.mock('../../../security/ssrf-guard', () => ({ ...jest.requireActual('../../../security/ssrf-guard'), safeFetch: (...a: unknown[]) => safeFetchMock(...a) }));

import { callJson, callBinary, downloadProviderUrl, HttpCallError } from '../http-call';
import { collectAttachments } from '../orchestrate';
import { collectMediaFiles } from '../../chat-service/attach-context';
import { stripCredentialHeaders } from '../../../security/ssrf-guard';
import { MEDIA_DURATION_PATTERN } from '../../../config/capabilities';

const target = { capability: 'text.reason', fullId: 'hasa:m', providerId: 'hasa', model: 'hasa/m', baseUrl: 'http://gw', endpoint: '/v1/chat/completions', headers: { Authorization: 'Bearer m', 'x-api-key': 'k' }, params: {}, source: 'user', transport: 'gateway' } as const;
const realFetch = global.fetch;
afterEach(() => { global.fetch = realFetch; safeFetchMock.mockReset(); slot.active = 0; slot.maxActive = 0; });

function resp(body: string | Buffer, init: { status?: number; headers?: Record<string, string> } = {}): Response {
    return new Response(typeof body === 'string' ? body : new Uint8Array(body), { status: init.status ?? 200, headers: init.headers ?? {} });
}

describe('callJson', () => {
    it('본문 소비까지 슬롯 안에서 끝나고 JSON 을 돌려준다', async () => {
        let bodyReadInsideSlot = false;
        global.fetch = (async () => {
            const stream = new ReadableStream({ start(c) { setTimeout(() => { bodyReadInsideSlot = slot.active === 1; c.enqueue(new TextEncoder().encode('{"ok":1}')); c.close(); }, 10); } });
            return new Response(stream, { status: 200 });
        }) as unknown as typeof fetch;
        const r = await callJson<{ ok: number }>(target as never, { body: { a: 1 }, timeoutMs: 5000 });
        expect(r.ok).toBe(1); expect(bodyReadInsideSlot).toBe(true);
    });
    it('content-length 초과·스트림 초과는 size 오류, 비-JSON 은 type 오류, HTTP 오류는 상태 포함', async () => {
        process.env.ORCHESTRATOR_JSON_MAX_BYTES = '10';
        jest.resetModules();
        const { callJson: cj, HTTP_CALL_LIMITS } = await import('../http-call');
        expect(HTTP_CALL_LIMITS.JSON_MAX_BYTES).toBe(10);
        global.fetch = (async () => resp('x'.repeat(50), { headers: { 'content-length': '50' } })) as unknown as typeof fetch;
        await expect(cj(target as never, { timeoutMs: 1000 })).rejects.toMatchObject({ kind: 'size' });
        global.fetch = (async () => resp('not json')) as unknown as typeof fetch;
        await expect(cj(target as never, { timeoutMs: 1000 })).rejects.toMatchObject({ kind: 'type' });
        global.fetch = (async () => resp('nope', { status: 502 })) as unknown as typeof fetch;
        await expect(cj(target as never, { timeoutMs: 1000 })).rejects.toMatchObject({ status: 502 });
        delete process.env.ORCHESTRATOR_JSON_MAX_BYTES;
    });
    it('provider 가 API 키를 거절하면 사유를 그대로 알린다 — 앞 160자에서 잘려 "보안 차단"으로 읽히지 않게', async () => {
        // 2026-10-03 실측 본문(hasa → LiteLLM): 핵심 문구가 160자 뒤에 있었다
        const body = JSON.stringify({ error: { message: "litellm.APIError: APIError: OpenAIException - Error code: 403 - {'error': 'security_policy_blocked', 'message': '[경고 8/10] 유효하지 않거나 만료된 API Key를 사용했습니다. 10회 초과부터 차단 시간이 1→2→4→16→32분 으로 늘어납니다. (model=Qwen-Image)', 'violation_code': 'invalid_api_key'}" } });
        global.fetch = (async () => resp(body, { status: 403 })) as unknown as typeof fetch;
        const err = await callJson(target as never, { timeoutMs: 1000 }).catch((e: Error) => e) as Error & { status?: number };
        expect(err.status).toBe(403);
        expect(err.message).toContain('API 키를 거절');
        expect(err.message).toContain(String((target as { providerId: string }).providerId));
    });
    it('키와 무관한 HTTP 오류는 종전 문구 그대로', async () => {
        global.fetch = (async () => resp('upstream exploded', { status: 502 })) as unknown as typeof fetch;
        const err = await callJson(target as never, { timeoutMs: 1000 }).catch((e: Error) => e) as Error;
        expect(err.message).toBe('HTTP 502 upstream exploded');
    });
    it('keyRejected 플래그 — 401·무효 키 본문이면 true, 그 밖의 HTTP 오류는 false(문구 종전)', async () => {
        global.fetch = (async () => resp('unauthorized', { status: 401 })) as unknown as typeof fetch;
        const e401 = await callJson(target as never, { timeoutMs: 1000 }).catch((e: unknown) => e) as HttpCallError;
        expect(e401).toBeInstanceOf(HttpCallError);
        expect(e401).toMatchObject({ status: 401, kind: 'http', keyRejected: true });
        expect(e401.message).toContain('API 키를 거절');
        global.fetch = (async () => resp('{"error":{"code":"invalid_api_key"}}', { status: 403 })) as unknown as typeof fetch;
        expect(await callJson(target as never, { timeoutMs: 1000 }).catch((e: unknown) => e)).toMatchObject({ status: 403, keyRejected: true });
        global.fetch = (async () => resp('rate limited', { status: 429 })) as unknown as typeof fetch;
        const e429 = await callJson(target as never, { timeoutMs: 1000 }).catch((e: unknown) => e) as HttpCallError;
        expect(e429).toMatchObject({ status: 429, keyRejected: false });
        expect(e429.message).toBe('HTTP 429 rate limited');
        global.fetch = (async () => resp('not json')) as unknown as typeof fetch;
        expect(await callJson(target as never, { timeoutMs: 1000 }).catch((e: unknown) => e)).toMatchObject({ kind: 'type', keyRejected: false });
    });
    it('callBinary 도 같은 keyRejected 판정', async () => {
        global.fetch = (async () => resp('unauthorized', { status: 401 })) as unknown as typeof fetch;
        expect(await callBinary(target as never, { timeoutMs: 1000 }).catch((e: unknown) => e)).toMatchObject({ status: 401, keyRejected: true });
        global.fetch = (async () => resp('boom', { status: 500 })) as unknown as typeof fetch;
        expect(await callBinary(target as never, { timeoutMs: 1000 }).catch((e: unknown) => e)).toMatchObject({ status: 500, keyRejected: false });
    });
    it('이미 취소된 signal 이면 호출하지 않는다', async () => {
        const ac = new AbortController(); ac.abort();
        global.fetch = jest.fn() as unknown as typeof fetch;
        await expect(callJson(target as never, { timeoutMs: 1000, signal: ac.signal })).rejects.toBeInstanceOf(Error);
        expect(global.fetch).not.toHaveBeenCalled();
    });
});

describe('downloadProviderUrl — 항상 safeFetch, 형식·크기 검증', () => {
    it('허용 타입만 통과, 거부 시 본문 cancel', async () => {
        let cancelled = false;
        safeFetchMock.mockResolvedValue(new Response(new ReadableStream({ cancel() { cancelled = true; } }), { status: 200, headers: { 'content-type': 'text/html' } }));
        await expect(downloadProviderUrl('https://x/y.png', { timeoutMs: 1000, allowTypes: ['image/'] })).rejects.toMatchObject({ kind: 'type' });
        expect(cancelled).toBe(true);
        safeFetchMock.mockResolvedValue(resp(Buffer.from([1, 2, 3]), { headers: { 'content-type': 'image/png' } }));
        const r = await downloadProviderUrl('https://x/y.png', { timeoutMs: 1000, allowTypes: ['image/'] });
        expect(r.bytes.length).toBe(3); expect(r.contentType).toBe('image/png');
        expect(safeFetchMock).toHaveBeenCalled();
    });
    it('HttpCallError 계약', () => {
        const e = new HttpCallError('x', 500, 'http');
        expect(e.status).toBe(500); expect(e.kind).toBe('http');
    });
});

describe('safeFetch 리다이렉트 — 자격증명 헤더 제거', () => {
    it('stripCredentialHeaders 는 authorization·x-api-key·cookie 를 제거하고 나머지는 유지', () => {
        expect(stripCredentialHeaders({ Authorization: 'Bearer a', 'X-Api-Key': 'k', Cookie: 'c=1', Accept: 'image/*' })).toEqual({ Accept: 'image/*' });
        expect(stripCredentialHeaders(new Headers({ authorization: 'x', 'content-type': 'a/b' }))).toEqual({ 'content-type': 'a/b' });
    });
});

describe('첨부 계약', () => {
    it('collectMediaFiles — 오디오·영상·이미지 원본만, dataURL 접두 제거', () => {
        const out = collectMediaFiles([
            { id: '1', name: 'a.wav', type: 'audio/wav', data: 'data:audio/wav;base64,AAAA' },
            { id: '2', name: 'doc.pdf', type: 'application/pdf', data: 'BBBB' },
            { id: '3', name: 'clip.mp4', type: '', data: 'CCCC' },
            { id: '4', name: 'notes.txt', type: 'text/plain', content: 'hello' },
        ]);
        expect(out.map((f) => f.name)).toEqual(['a.wav', 'clip.mp4']);
        expect(out[0].data).toBe('AAAA');
    });
    it('collectAttachments — images→a*, mediaFiles→a*, history 의 /generated 링크→m*(최신 우선·중복 제거)', () => {
        const map = collectAttachments({
            message: 'x',
            images: ['data:image/png;base64,QUJD'],
            mediaFiles: [{ id: 'f', name: 'v.wav', type: 'audio/wav', data: 'ZZ' }],
            history: [
                { role: 'assistant', content: 'old ![a](/generated/img-1.png)' },
                { role: 'user', content: 'q' },
                { role: 'assistant', content: 'new ![b](/generated/img-2.png) [듣기](/generated/tts-1.wav) again ![b](/generated/img-2.png)' },
            ],
        } as never);
        expect([...map.keys()]).toEqual(['a1', 'a2', 'm1', 'm2', 'm3']);
        expect(map.get('a2')).toMatchObject({ kind: 'audio', base64: 'ZZ' });
        expect(map.get('m1')).toMatchObject({ kind: 'image', urlPath: '/generated/img-2.png' });
        expect(map.get('m2')).toMatchObject({ kind: 'audio', urlPath: '/generated/tts-1.wav' });
        expect(map.get('m3')).toMatchObject({ urlPath: '/generated/img-1.png' });
    });
});

describe('coerceJobFollowup — Planner 가 simple 로 답해도 영상 job 첨부 + 영상 발화면 재조회 1작업으로 보정', () => {
    // 주제어는 소유 handler 의 jobFollowupTopic(P08) — Base 스텁으로 video.generate 를 세운다. 이 파일은 중간에 resetModules 를 하므로
    // Registry·orchestrate 를 호출 시점에 같은 모듈 세대에서 불러온다
    const coerceJobFollowup: typeof import('../orchestrate').coerceJobFollowup = (...a) => {
        (jest.requireActual('./helpers/media-stub') as typeof import('./helpers/media-stub')).registerMediaStubForTest();
        return (jest.requireActual('../orchestrate') as typeof import('../orchestrate')).coerceJobFollowup(...a);
    };
    const simple = { complexity: 'simple' as const, synthesis: false, tasks: [], levels: [] } as unknown as import('../plan-schema').ValidatedPlan;
    const jobAtt = new Map([['j1', { id: 'j1', kind: 'job' as const, name: 'video.generate 완료·저장됨', mime: '', job: { capability: 'video.generate' as const, providerId: 'hasa', jobId: 'vid_1', resultPath: '/generated/v.webm' } }]]);
    it('영상 발화 + job 첨부 → multi/video.generate(job id 첨부)', () => {
        const p = coerceJobFollowup(simple, jobAtt, '아까 영상 다 됐어? 보여줘');
        expect(p.complexity).toBe('multi'); expect(p.tasks[0].capability).toBe('video.generate'); expect(p.tasks[0].attachments).toEqual(['j1']);
    });
    it('영상 언급이 없거나 job 첨부가 없으면 계획 그대로', () => {
        expect(coerceJobFollowup(simple, jobAtt, '한국의 수도는?')).toBe(simple);
        expect(coerceJobFollowup(simple, new Map(), '영상 보여줘')).toBe(simple);
    });
    it('multi 로 video.generate 를 골랐는데 job 첨부를 빠뜨렸으면 그 작업에 job 을 붙인다 (새 영상 제출 방지)', () => {
        const orphan = () => {
            (jest.requireActual('./helpers/media-stub') as typeof import('./helpers/media-stub')).registerMediaStubForTest();
            const { validatePlan } = jest.requireActual('../plan-schema') as typeof import('../plan-schema');
            const v = validatePlan({ complexity: 'multi', tasks: [{ id: 't1', capability: 'video.generate', input: { instruction: 'Show the previously created video' } }] }, new Set(['j1']));
            if (!v.ok) throw new Error(v.reason);
            return v.plan;
        };
        expect(coerceJobFollowup(orphan(), jobAtt, '아까 만든 영상 다시 보여줘').tasks[0].attachments).toEqual(['j1']);
        // 새 생성 발화·job 없음은 Planner 판단 그대로
        expect(coerceJobFollowup(orphan(), jobAtt, '파도치는 바다 영상 새로 만들어줘').tasks[0].attachments).toEqual([]);
        expect(coerceJobFollowup(orphan(), new Map(), '아까 만든 영상 다시 보여줘').tasks[0].attachments).toEqual([]);
    });
});

describe('statedDurationSec·계획 인자 hook — Planner 가 duration 을 비워 전부 30초가 되던 결함 (2026-09-23)', () => {
    const { statedDurationSec } = jest.requireActual('../orchestrate') as typeof import('../orchestrate');
    // 이 파일은 중간에 resetModules 를 한다 — Registry·orchestrate·plan-schema 를 호출 시점의 같은 모듈 세대에서 불러온다
    const mods = () => ({
        ...(jest.requireActual('../orchestrate') as typeof import('../orchestrate')),
        ...(jest.requireActual('../plan-schema') as typeof import('../plan-schema')),
        ...(jest.requireActual('../../../runtime-ports/capability-runtime') as typeof import('../../../runtime-ports/capability-runtime')),
        ...(jest.requireActual('../../../addon-host/legacy-capability-bridge') as typeof import('../../../addon-host/legacy-capability-bridge')),
    });
    // Base 테스트는 add-on 을 import 하지 않는다 — 소유 handler 의 normalizePlanInput hook 이 계획에 적용되는 배선만 검증(규칙 자체는 music-runtime 테스트)
    const stubMusic = () => {
        const { getCapabilityRegistry, ensureLegacyCapabilityBridge, resetCapabilityRuntimeForTest, resetLegacyCapabilityBridgeForTest } = mods();
        resetCapabilityRuntimeForTest(); resetLegacyCapabilityBridgeForTest(); ensureLegacyCapabilityBridge();
        const registry = getCapabilityRegistry();
        const tx = registry.beginRegistration({ addonId: 'test-music', addonVersion: '1', source: 'builtin' });
        const base = registry.list()[0].definition;
        tx.register({ ...base, id: 'music.generate', plannable: true }, {
            execute: async () => ({ ok: true, text: '', media: [] }),
            normalizePlanInput: (t, msg) => { const s = statedDurationSec(msg); return s === undefined ? t : { ...t, extra: { ...t.extra, duration: String(s) } }; },
        });
        tx.commit(['music.generate']);
    };
    const music = (message: string, input: Record<string, unknown> = {}) => {
        stubMusic();
        const { validatePlan, applyPlanInputHooks } = mods();
        const v = validatePlan({ complexity: 'multi', tasks: [{ id: 't1', capability: 'music.generate', input: { instruction: 'x', ...input } }] }, new Set());
        if (!v.ok) throw new Error(v.reason);
        return applyPlanInputHooks(v.plan, message).tasks[0].extra;
    };

    it('분·분초·초·영문 표기를 초로 읽고 여러 개면 가장 큰 값', () => {
        expect(statedDurationSec('5분짜리 노래')).toBe(300);
        expect(statedDurationSec('3분 30초 길이')).toBe(210);
        expect(statedDurationSec('5~6분 정도 전체곡')).toBe(360);
        expect(statedDurationSec('90초')).toBe(90);
        expect(statedDurationSec('a 4 minute song')).toBe(240);
        expect(statedDurationSec('intro 10 seconds, total 3 mins')).toBe(180);
        expect(statedDurationSec('신나는 노래 만들어줘')).toBeUndefined();
        // 음표 길이는 시간이 아니다 — 곡 설계서가 8분(480초) 곡이 된 결함 (2026-09-24)
        expect(statedDurationSec('경쾌한 8분 리듬, 8분 음표의 바운스, 16분음표, 4분의 3박자, 2분 쉼표')).toBeUndefined();
        expect(statedDurationSec('8분 음표 리듬으로 3분짜리 노래')).toBe(180);
        for (const text of ['a 6-second clip', 'a 6 - second clip', 'a 6  -second clip', 'a 6 -\nsecs clip']) expect([text, statedDurationSec(text)]).toEqual([text, 6]);
        expect(statedDurationSec('3 - min 30 - sec')).toBe(210);
    });
    it('숫자와 단위 사이의 공백·붙임표가 어떻게 놓여도 풀어 쓴 규칙과 같은 자리를 읽는다', () => {
        const plain = /(\d+(?:\.\d+)?)\s*(?:분(?!\s*(?:음표|쉼표|음|리듬|박|의))|-?\s*min(?:ute)?s?\b)(?:\s*(\d+(?:\.\d+)?)\s*(?:초|-?\s*sec(?:ond)?s?\b))?|(\d+(?:\.\d+)?)\s*(?:초|秒|-?\s*sec(?:ond)?s?\b)/gi;
        const words = ['1', '12', '3.5', '.', '분', '초', '秒', 'min', 'minutes', '-', '-', 'sec', 'seconds', '음표', '박', 'x'];
        const gaps = ['', '', ' ', '  ', '\n', '\t'];
        const read = (rule: RegExp, text: string) => [...text.matchAll(rule)].map((m) => [m.index, ...m]);
        let seed = 7;
        const next = (n: number): number => (seed = (seed * 48271) % 2147483647) % n;
        let found = 0;
        for (let i = 0; i < 5000; i++) {
            const text = Array.from({ length: 2 + next(8) }, () => words[next(words.length)] + gaps[next(gaps.length)]).join('');
            const expected = read(plain, text);
            found += expected.length;
            if (JSON.stringify(read(MEDIA_DURATION_PATTERN, text)) !== JSON.stringify(expected)) throw new Error(`다르다: ${JSON.stringify(text)}`);
        }
        expect(found).toBeGreaterThan(1000);
    });
    it('숫자 뒤의 공백이나 숫자 줄이 아주 길어도 금방 읽는다', () => {
        statedDurationSec('3분 30초'); // 정규식을 처음 쓰는 시간은 재지 않는다
        for (const lead of ['1', '3분 30', '3분', '1 -']) for (const gap of [' ', '\t', '\u3000']) {
            const started = performance.now();
            statedDurationSec(`${lead}${gap.repeat(100_000)}`);
            expect([lead, gap, performance.now() - started < 1_000]).toEqual([lead, gap, true]);
        }
        const started = performance.now();
        statedDurationSec('1'.repeat(200_000));
        expect(performance.now() - started).toBeLessThan(1_000);
    });
    it('소유 handler 의 hook 이 계획 인자에 적용된다 — 원문 길이 우선, 없으면 계획값 그대로', () => {
        expect(music('5분짜리 발라드 만들어줘')).toEqual({ duration: '300' });
        expect(music('3분 곡', { duration: '30' })).toEqual({ duration: '180' });
        expect(music('발라드 만들어줘', { duration: '60' })).toEqual({ duration: '60' });
    });
});

describe('게이트웨이 재시도 끄기 — 한 번 호출 = upstream 한 번(2026-11-11 hasa concurrent_limit 경고 누적 회귀)', () => {
    const headerOf = (init: RequestInit | undefined, name: string) => new Headers(init?.headers).get(name);
    it('gateway 경로는 JSON·FormData·binary 모두 x-litellm-num-retries: 0 을 싣는다', async () => {
        const seen: Array<RequestInit | undefined> = [];
        global.fetch = (async (_u: string, init?: RequestInit) => { seen.push(init); return resp('{"ok":1}'); }) as unknown as typeof fetch;
        await callJson(target as never, { body: { a: 1 }, timeoutMs: 1000 });
        const form = new FormData(); form.append('prompt', 'x');
        await callJson(target as never, { body: form, timeoutMs: 1000 });
        await callBinary(target as never, { body: { a: 1 }, timeoutMs: 1000 });
        expect(seen.map((i) => headerOf(i, 'x-litellm-num-retries'))).toEqual(['0', '0', '0']);
        expect(headerOf(seen[0], 'x-api-key')).toBe('k');
    });
    it('provider 직결(direct)에는 게이트웨이 전용 헤더를 보내지 않는다', async () => {
        safeFetchMock.mockResolvedValue(resp('{"ok":1}'));
        await callJson({ ...target, transport: 'direct' } as never, { body: { a: 1 }, timeoutMs: 1000 });
        expect(headerOf(safeFetchMock.mock.calls[0][1] as RequestInit, 'x-litellm-num-retries')).toBeNull();
    });
});
