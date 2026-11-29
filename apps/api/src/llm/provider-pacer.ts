/**
 * provider 키 단위 호출 조절 — 분당 횟수 예산과 일시 차단 기간을 기억해, 보내기 전에 기다릴 시간을 알려 준다.
 *
 * 왜: 동시 요청 세마포어(external-throttle)는 "한 번에 몇 건" 만 막아서, 한 건씩 보내도 짧은 시간에 몰리면 분당 한도에 걸린다
 * (2026-11-29 staging: 검색 임베딩 + 딥리서치 요약이 같은 키로 1분에 10건을 넘기자 이후 단계가 전부 403).
 * 한도는 키에 붙으므로 키별로 센다 — 한 사용자의 대기가 다른 사용자의 키를 막지 않는다. 키를 모르는 호출은 세지 않는다.
 * 프로세스 안에서만 센다(여러 프로세스가 같은 키를 쓰면 합산되지 않는다).
 */
import { createHash } from 'crypto';
import { EXTERNAL_PROVIDER_THROTTLE } from '../config/runtime-limits';
import { getProviderCatalogEntry } from '../config/external-providers';

const WINDOW_MS = 60_000;

interface KeyState { sentAt: number[]; blockedUntil: number }
const states = new Map<string, KeyState>();

/** 키 원문을 메모리 맵에 두지 않기 위한 지문 — provider 와 키가 있을 때만 */
export function pacerKey(providerId: string, apiKey: string | undefined): string | undefined {
    if (!apiKey) return undefined;
    return `${providerId}:${createHash('sha256').update(apiKey).digest('hex').slice(0, 16)}`;
}

/** 분당 호출 한도 — env 재정의(EXTERNAL_PROVIDER_RPM_JSON) > 카탈로그. 0·미지정은 제한 없음 */
export function providerRpm(providerId: string): number {
    const n = EXTERNAL_PROVIDER_THROTTLE.RPM_OVERRIDES[providerId] ?? getProviderCatalogEntry(providerId)?.maxRequestsPerMinute ?? 0;
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function stateOf(key: string, now: number): KeyState {
    let s = states.get(key);
    if (!s) { s = { sentAt: [], blockedUntil: 0 }; states.set(key, s); }
    while (s.sentAt.length > 0 && s.sentAt[0] <= now - WINDOW_MS) s.sentAt.shift();
    return s;
}

/** 지금 보내도 되는 때까지 남은 ms(0 = 지금 가능) */
export function paceWaitMs(providerId: string, key: string | undefined, now: number): number {
    if (!key) return 0;
    const s = stateOf(key, now);
    const rpm = providerRpm(providerId);
    const byRate = rpm > 0 && s.sentAt.length >= rpm ? s.sentAt[s.sentAt.length - rpm] + WINDOW_MS - now : 0;
    return Math.max(0, byRate, s.blockedUntil - now);
}

/** 요청을 내보내기 직전에 부른다 */
export function noteSent(providerId: string, key: string | undefined, now: number): void {
    if (key && providerRpm(providerId) > 0) stateOf(key, now).sentAt.push(now);
}

/** provider 가 이 키를 잠시 막았다 — 그때까지 같은 키의 호출을 내보내지 않는다 */
export function noteBlocked(key: string | undefined, untilMs: number): void {
    if (!key) return;
    const s = stateOf(key, Date.now());
    s.blockedUntil = Math.max(s.blockedUntil, untilMs);
}

/** 테스트용 */
export function __resetPacerForTest(): void { states.clear(); }
