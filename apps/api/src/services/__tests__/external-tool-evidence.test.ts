/**
 * 외부 도구 판정 기록(하네스 P1 작업 2) — R5(범위 분리·만료·교체·늦은 응답), R7(내부 전용·내부 장애에서 외부 호출 0).
 * 키·사용자 값은 합성 값이다.
 */
import {
    keyRefOf, lookup, observe, invalidate, verifyToolSupportOnce, resetToolEvidenceForTest, toolEvidenceSize,
    SYNTHETIC_ECHO_TOOL, CHAT_COMPLETIONS_PATH, type ToolEvidenceScope,
} from '../external-tool-evidence';

const KEY_A = 'sk-synthetic-user-a';
const KEY_A2 = 'sk-synthetic-user-a-rotated';
const KEY_B = 'sk-synthetic-user-b';
const KEY_SERVER = 'sk-synthetic-server';

const scope = (over: Partial<ToolEvidenceScope> = {}): ToolEvidenceScope => ({
    owner: 'user:101', keyRef: keyRefOf({ key: KEY_A }), fullId: 'vendor-x:model-y', endpoint: 'https://api.example.com/v1',
    pathVersion: CHAT_COMPLETIONS_PATH, via: 'direct', stream: false, choice: 'implicit-auto', ...over,
});
const MIN = 60_000;
const T0 = 1_000_000;

const savedMax = process.env.EXTERNAL_TOOL_EVIDENCE_MAX;
beforeEach(() => { resetToolEvidenceForTest(); delete process.env.EXTERNAL_TOOL_EVIDENCE_MAX; });
afterAll(() => { if (savedMax === undefined) delete process.env.EXTERNAL_TOOL_EVIDENCE_MAX; else process.env.EXTERNAL_TOOL_EVIDENCE_MAX = savedMax; });

describe('keyRefOf — 키 지문', () => {
    it('버전이 있으면 버전, 없으면 HMAC — 원문 키를 담지 않는다', () => {
        expect(keyRefOf({ keyVersion: 7, key: KEY_A })).toBe('v:7');
        const ref = keyRefOf({ key: KEY_A })!;
        expect(ref.startsWith('h:')).toBe(true);
        expect(ref).not.toContain(KEY_A);
        expect(keyRefOf({ key: KEY_A })).toBe(ref);
        expect(keyRefOf({ key: KEY_B })).not.toBe(ref);
    });
    it('식별할 수 없으면 null — 기억하지 않는다', () => {
        expect(keyRefOf({})).toBeNull();
        const anon = scope({ keyRef: null });
        expect(observe(anon, 'unsupported', T0)).toBe(false);
        expect(lookup(anon, T0)).toBe('unknown');
        expect(toolEvidenceSize()).toBe(0);
    });
});

describe('R5 — 같은 범위에서만 재사용', () => {
    it('같은 사용자·키·경로는 재사용, 사용자 B·전역 키는 빌려 쓰지 않는다', () => {
        observe(scope(), 'unsupported', T0);
        expect(lookup(scope(), T0 + 1)).toBe('unsupported');
        expect(lookup(scope({ owner: 'user:202', keyRef: keyRefOf({ key: KEY_B }) }), T0 + 1)).toBe('unknown');
        expect(lookup(scope({ owner: 'global', keyRef: keyRefOf({ key: KEY_SERVER }) }), T0 + 1)).toBe('unknown');
    });

    it.each([
        ['다른 엔드포인트', { endpoint: 'https://other.example.com/v1' }],
        ['게이트웨이 경유', { via: 'gateway' as const }],
        ['스트림', { stream: true }],
        ['다른 선택 방식', { choice: 'auto' as const }],
        ['다른 경로 버전', { pathVersion: 'responses' }],
        ['다른 모델', { fullId: 'vendor-x:model-z' }],
    ])('%s 는 별도 범위', (_label, over) => {
        observe(scope(), 'unsupported', T0);
        expect(lookup(scope(over), T0 + 1)).toBe('unknown');
    });

    it('만료: 미지원 10분, 지원 60분 뒤 다시 평가(unknown)', () => {
        observe(scope(), 'unsupported', T0);
        observe(scope({ stream: true }), 'supported', T0);
        expect(lookup(scope(), T0 + 10 * MIN - 1)).toBe('unsupported');
        expect(lookup(scope(), T0 + 10 * MIN)).toBe('unknown');
        expect(lookup(scope({ stream: true }), T0 + 60 * MIN - 1)).toBe('supported');
        expect(lookup(scope({ stream: true }), T0 + 60 * MIN)).toBe('unknown');
    });

    it('키 교체: 새 키로 조회하면 이전 항목을 지우고 재평가, 교체 전에 시작한 요청의 늦은 응답은 무시', () => {
        observe(scope(), 'unsupported', T0);
        const rotated = scope({ keyRef: keyRefOf({ key: KEY_A2 }) });
        expect(lookup(rotated, T0 + 100)).toBe('unknown');
        expect(toolEvidenceSize()).toBe(0);
        // 교체(T0+100) 전에 시작한 옛 키 요청의 응답이 늦게 도착
        expect(observe(scope(), 'unsupported', T0 + 200, T0 + 50)).toBe(false);
        expect(lookup(rotated, T0 + 300)).toBe('unknown');
        // 새 키로 시작한 요청의 관찰은 기록
        expect(observe(rotated, 'supported', T0 + 400, T0 + 350)).toBe(true);
        expect(lookup(rotated, T0 + 500)).toBe('supported');
    });

    it('무효화(OAuth 갱신·엔드포인트 변경 등) 뒤에는 그 전에 시작한 요청의 관찰을 버린다', () => {
        observe(scope(), 'unsupported', T0);
        observe(scope({ stream: true }), 'unsupported', T0);
        invalidate(scope(), T0 + 100);
        expect(lookup(scope(), T0 + 101)).toBe('unknown');
        expect(lookup(scope({ stream: true }), T0 + 101)).toBe('unknown');
        expect(observe(scope(), 'unsupported', T0 + 150, T0 + 90)).toBe(false);
        expect(observe(scope(), 'unsupported', T0 + 160, T0 + 120)).toBe(true);
    });

    it('unknown 은 저장하지 않는다(R2·R3 의 미확정 판정이 캐시에 0건)', () => {
        expect(observe(scope(), 'unknown', T0)).toBe(false);
        expect(toolEvidenceSize()).toBe(0);
    });

    it('상한을 넘으면 오래된 항목부터 내보낸다', () => {
        process.env.EXTERNAL_TOOL_EVIDENCE_MAX = '3';
        for (let i = 0; i < 5; i++) observe(scope({ fullId: `vendor-x:m${i}` }), 'unsupported', T0 + i);
        expect(toolEvidenceSize()).toBe(3);
        expect(lookup(scope({ fullId: 'vendor-x:m0' }), T0 + 10)).toBe('unknown');
        expect(lookup(scope({ fullId: 'vendor-x:m4' }), T0 + 10)).toBe('unsupported');
    });
});

describe('관리자 수동 검증 — 합성 echo 도구, 동시 검증 합치기', () => {
    it('같은 범위의 동시 검증은 한 번만 보내고 결과를 기록한다(도구는 실행하지 않는다)', async () => {
        let release!: (v: 'supported') => void;
        const probe = jest.fn((tool: typeof SYNTHETIC_ECHO_TOOL) => {
            expect(tool.function.name).toBe('echo_probe');
            return new Promise<'supported'>((r) => { release = r; });
        });
        const a = verifyToolSupportOnce(scope(), probe, () => T0);
        const b = verifyToolSupportOnce(scope(), probe, () => T0);
        release('supported');
        await expect(Promise.all([a, b])).resolves.toEqual(['supported', 'supported']);
        expect(probe).toHaveBeenCalledTimes(1);
        expect(lookup(scope(), T0 + 1)).toBe('supported');
    });
});

describe('R7 — 판정 기록은 아무것도 보내지 않는다', () => {
    it('조회·기록·무효화·지문 계산 중 fetch 호출 0회', () => {
        const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(() => { throw new Error('외부 전송 금지'); });
        try {
            keyRefOf({ key: KEY_A });
            observe(scope(), 'unsupported', T0);
            lookup(scope(), T0);
            invalidate(scope(), T0 + 1);
            expect(fetchSpy).not.toHaveBeenCalled();
        } finally {
            fetchSpy.mockRestore();
        }
    });
});
