/**
 * 런타임 제한값 — 외부 LLM 도구 노출 정책: 모델 사용 가능 프로브, 채팅 내부 폴백, 외부 도구 판정·전환(하네스 P1).
 * 공개 진입점은 config/runtime-limits(이 파일을 re-export) — 소비처는 그쪽에서 import 한다.
 *
 * @module config/runtime-limits-external-tools
 */

export const MODEL_AVAILABILITY_PROBE = {
    /** 모델 1건당 상한 — 초과 시 '판정 보류'(기록 안 함). MODEL_PROBE_TIMEOUT_MS */
    TIMEOUT_MS: parseInt(process.env.MODEL_PROBE_TIMEOUT_MS || '20000', 10),
    /** 동시 프로브 수 — upstream rate limit 회피. MODEL_PROBE_CONCURRENCY */
    CONCURRENCY: parseInt(process.env.MODEL_PROBE_CONCURRENCY || '6', 10),
} as const;

export const EXTERNAL_CHAT_FALLBACK = {
    /** 기능 게이트 — 끄려면 EXTERNAL_CHAT_LOCAL_FALLBACK=false */
    ENABLED: process.env.EXTERNAL_CHAT_LOCAL_FALLBACK !== 'false',
    /** status 코드가 없을 때 폴백 대상으로 볼 ProviderError code (CSV 오버라이드 가능) */
    RETRYABLE_CODES: (process.env.EXTERNAL_CHAT_FALLBACK_CODES
        || 'INVALID_API_KEY,QUOTA_EXCEEDED,INSUFFICIENT_CREDIT,SUBSCRIPTION_REQUIRED,MODEL_ACCESS_RESTRICTED,MODEL_NOT_FOUND,UPSTREAM_ERROR,UPSTREAM_TIMEOUT')
        .split(',').map((s) => s.trim()).filter(Boolean),
} as const;

/** 외부 도구 판정·전환(하네스 P1, llm/external-tool-policy) — 기본 off. observe 는 판정만 기록, enforce 는 도구 생략·내부 전환까지.
 * 빈 응답 전환은 enforce + EXTERNAL_EMPTY_FALLBACK=true 둘 다 필요. 배정 보호는 EXTERNAL_TOOL_REQUIRED_SLOTS 에 적은 슬롯만. 호출 시점에 읽는다. */
export type ExternalToolPolicyMode = 'off' | 'observe' | 'enforce';
/** EXTERNAL_EMPTY_FALLBACK 스위치 값 그대로(모드 무관) — 빈 응답 전환 동작은 enforce 에서만 켜진다(externalToolPolicy().emptyFallback).
 * observe 는 "enforce 였다면" 의 빈 응답 판정을 기록할 때만 이 값을 본다. 호출 시점에 읽는다. */
export function externalEmptyFallbackSwitch(): boolean {
    return process.env.EXTERNAL_EMPTY_FALLBACK === 'true';
}
export function externalToolPolicy() {
    const raw = (process.env.EXTERNAL_TOOL_POLICY ?? '').trim().toLowerCase();
    const mode: ExternalToolPolicyMode = raw === 'observe' || raw === 'enforce' ? raw : 'off';
    const pos = (v: string | undefined, d: number) => { const n = Math.floor(Number(v)); return Number.isFinite(n) && n > 0 ? n : d; }; // 0·음수·문자는 기본값
    return {
        mode,
        emptyFallback: mode === 'enforce' && externalEmptyFallbackSwitch(),
        evidenceMaxEntries: pos(process.env.EXTERNAL_TOOL_EVIDENCE_MAX, 2048),
        unsupportedTtlMs: pos(process.env.EXTERNAL_TOOL_UNSUPPORTED_TTL_MS, 10 * 60_000),
        supportedTtlMs: pos(process.env.EXTERNAL_TOOL_SUPPORTED_TTL_MS, 60 * 60_000),
        requiredSlots: (process.env.EXTERNAL_TOOL_REQUIRED_SLOTS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
    };
}
