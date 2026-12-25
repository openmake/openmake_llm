/**
 * RSI 의 주기 회차 — 끝난 에이전트 작업을 증거로 옮기고 보존 정리를 한 뒤 카나리를 본다. 회차마다 RSI_ENABLED 를 읽는다(꺼짐 = 옮기지 않음).
 * 진단·제안 사이클의 타이머도 이 회차가 맞춘다 — 꺼져 있는 동안에는 만들지 않는다.
 *
 * @module schedulers/rsi-rounds
 */
import { RSI_EVIDENCE } from '../config/rsi';
import { getPool } from '../data/models/unified-database';
import { createCanaryTick } from '../rsi/canary-watch';
import { createCycleTimer } from '../rsi/cycle';
import { createEvidenceTick } from '../rsi/evidence-scheduler';
import { singleFlight } from './single-flight';

export function startRsiRounds(track: (timer: NodeJS.Timeout) => void, signal: AbortSignal): void {
    const cycle = createCycleTimer(getPool, signal);
    const tick = createEvidenceTick(getPool);
    // 카나리 감시는 증거를 옮긴 뒤에 본다 — 주입이 꺼져 있으면 DB 를 읽지 않는다
    const watch = createCanaryTick(getPool);
    track(setInterval(singleFlight(async () => { cycle.sync(); await tick(); await watch(); }, signal, () => { /* 회차 안에서 이미 로그 */ }), RSI_EVIDENCE.SWEEP_MS));
}
