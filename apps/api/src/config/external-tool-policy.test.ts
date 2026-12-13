/**
 * 외부 도구 판정·전환 정책 변수(하네스 P1) — 기본 off·false, 빈 응답 전환은 enforce + true 둘 다 필요.
 */
import { externalToolPolicy } from './runtime-limits-tools';

const KEYS = ['EXTERNAL_TOOL_POLICY', 'EXTERNAL_EMPTY_FALLBACK', 'EXTERNAL_TOOL_REQUIRED_SLOTS', 'EXTERNAL_TOOL_EVIDENCE_MAX', 'EXTERNAL_TOOL_UNSUPPORTED_TTL_MS', 'EXTERNAL_TOOL_SUPPORTED_TTL_MS'] as const;
const saved: Record<string, string | undefined> = {};
beforeEach(() => { for (const k of KEYS) { saved[k] = process.env[k]; delete process.env[k]; } });
afterEach(() => { for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });

describe('externalToolPolicy', () => {
    it('기본값: off, 빈 응답 전환 false, 2048건·미지원 10분·지원 60분, 필수 슬롯 없음', () => {
        expect(externalToolPolicy()).toEqual({
            mode: 'off', emptyFallback: false, evidenceMaxEntries: 2048,
            unsupportedTtlMs: 10 * 60_000, supportedTtlMs: 60 * 60_000, requiredSlots: [],
        });
    });

    it('모르는 값은 off — 오타로 enforce 가 켜지지 않는다', () => {
        process.env.EXTERNAL_TOOL_POLICY = 'enforced';
        expect(externalToolPolicy().mode).toBe('off');
        process.env.EXTERNAL_TOOL_POLICY = ' Observe ';
        expect(externalToolPolicy().mode).toBe('observe');
    });

    it('빈 응답 전환은 enforce 와 EXTERNAL_EMPTY_FALLBACK=true 가 모두 있어야 켜진다', () => {
        process.env.EXTERNAL_EMPTY_FALLBACK = 'true';
        expect(externalToolPolicy().emptyFallback).toBe(false);
        process.env.EXTERNAL_TOOL_POLICY = 'observe';
        expect(externalToolPolicy().emptyFallback).toBe(false);
        process.env.EXTERNAL_TOOL_POLICY = 'enforce';
        expect(externalToolPolicy().emptyFallback).toBe(true);
        process.env.EXTERNAL_EMPTY_FALLBACK = 'false';
        expect(externalToolPolicy().emptyFallback).toBe(false);
    });

    it('필수 슬롯은 운영자가 적은 것만(공백 정리)', () => {
        process.env.EXTERNAL_TOOL_REQUIRED_SLOTS = ' agent , ,custom-agent';
        expect(externalToolPolicy().requiredSlots).toEqual(['agent', 'custom-agent']);
    });
});
