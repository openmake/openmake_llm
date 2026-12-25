/**
 * 봉인을 열 조건 — 봉인은 같은 글에 한 번뿐이다. 열어도 얻을 것이 적은 후보를 사람의 눈이 아니라 여기서 막는다(docs/rsi/protocol.md 3절).
 *
 * 탐색 기록과 지금의 Ring 0 해시만 본다. 봉인 파일은 읽지 않는다. 평가 명령은 봉인 파일의 해시를 내는 점검들보다 이것을 먼저 보고, 봉인 단계(staged-evaluation)는
 * 케이스를 열기 직전에 다시 본다. 하나라도 어긋나면 봉인 파일을 읽지 않고 멈추고, 건너뛰는 길은 없다.
 * 기준값은 config/rsi-gate 한 곳에만 있다. PURE.
 *
 * @module evaluation/rsi/opening-conditions
 */
import { RSI_GATE, RSI_OPENING } from '../../config/rsi-gate';
import type { RsiEvaluationRow } from '../../data/repositories/rsi-evaluation-repository';
import { pilotHeadroom } from './headroom';

export interface OpeningCondition {
    name: string;
    met: boolean;
    /** 잰 값과 기준 */
    detail: string;
}

type PilotRow = Pick<RsiEvaluationRow, 'runId' | 'metrics' | 'caseResults' | 'protocol'>;

export interface OpeningEvidence {
    /** 같은 계획으로 끝낸 탐색 */
    pilot?: PilotRow;
    /** 같은 계획으로 끝낸 탐색의 수. pilot 은 그 가운데 마지막 것이다 */
    finishedPilots?: number;
    /** 탐색이 없거나 통과하지 못한 이유 */
    pilotRefusal: string | null;
    /** 계획이 달라도, 이 후보가 마지막에 끝낸 탐색 — Ring 0 이 바뀌면 같은 계획의 탐색은 없어진다 */
    lastPilot?: PilotRow;
    /** 지금 저장소의 Ring 0 해시 */
    ring0Hash: string | null;
}

export const PILOT_PASSED = '탐색 통과';
const NO_PILOT = '잰 탐색이 없다';
/** 0.85 를 케이스별 비율의 평균으로 내면 0.8499… 가 되기도 한다 — 기준과 같은 값이 아래로 보이지 않게 한다 */
const ROUNDING = 1e-9;
const HASH_SHOWN = 12;

const isBelow = (value: number, limit: number): boolean => Number.isFinite(value) && value < limit - ROUNDING;
const percent = (rate: number): string => (Number.isFinite(rate) ? `${(rate * 100).toFixed(1)}%` : '모름');
const signed = (rate: number): string => `${rate >= 0 ? '+' : ''}${percent(rate)}`;
const mustBeBelow = (limit: number): string => `${Number((limit * 100).toFixed(1))}% 아래여야 한다`;

function baselineAccuracy(pilot: PilotRow | undefined): OpeningCondition {
    const limit = RSI_OPENING.MAX_PILOT_BASELINE_ACCURACY;
    // 탐색을 마칠 때 "고칠 여지" 로 보인 것과 같은 수다
    const measured = pilot ? pilotHeadroom(pilot.caseResults, 0)?.baselineAccuracy ?? NaN : NaN;
    return { name: '탐색 기준 정답률', met: isBelow(measured, limit), detail: `${pilot ? percent(measured) : NO_PILOT} — ${mustBeBelow(limit)}` };
}

/** 양쪽의 비용을 잰 케이스가 있는가 — 하나도 없으면 실행기(paired-runner)가 증가를 0 으로 적는다. 0% 로 읽지 않는다 */
const hasCost = ({ caseResults }: PilotRow, kind: 'Tokens' | 'LatencyMs'): boolean =>
    caseResults.some((c) => Number(c[`baseline${kind}`]) > 0 && Number(c[`candidate${kind}`]) > 0 && Number(c.candidateErrors) === 0);

function costGrowth(pilot: PilotRow | undefined): OpeningCondition {
    const name = '탐색 토큰·지연 증가';
    const { MAX_TOKENS_DELTA: tokens, MAX_LATENCY_DELTA: latency } = RSI_GATE;
    if (!pilot?.metrics) return { name, met: false, detail: `${NO_PILOT} — 토큰은 ${mustBeBelow(tokens)}. 지연은 ${mustBeBelow(latency)}` };
    const tokensDelta = hasCost(pilot, 'Tokens') ? pilot.metrics.tokensDelta : NaN;
    const latencyDelta = hasCost(pilot, 'LatencyMs') ? pilot.metrics.latencyDelta : NaN;
    return {
        name, met: isBelow(tokensDelta, tokens) && isBelow(latencyDelta, latency),
        detail: `토큰 ${signed(tokensDelta)}(${mustBeBelow(tokens)}) · 지연 ${signed(latencyDelta)}(${mustBeBelow(latency)})`,
    };
}

function sameRing0(last: PilotRow | undefined, now: string | null): OpeningCondition {
    const name = 'Ring 0 해시';
    if (!now) return { name, met: false, detail: '지금 해시를 모른다 — 매니페스트를 읽지 못했다' };
    const shown = (hash: unknown): string => (typeof hash === 'string' ? `${hash.slice(0, HASH_SHOWN)}…` : '모름');
    if (!last) return { name, met: false, detail: `${NO_PILOT} — 지금 ${shown(now)}` };
    const then = last.protocol.ring0Hash;
    return then === now
        ? { name, met: true, detail: `탐색 때와 같다(${shown(now)})` }
        : { name, met: false, detail: `탐색 때 ${shown(then)}, 지금 ${shown(now)} — 탐색부터 다시 잰다` };
}

export function openingConditions({ pilot, finishedPilots = 1, pilotRefusal, lastPilot, ring0Hash }: OpeningEvidence): OpeningCondition[] {
    // 여러 번 재면 우연히 맞는 것이 나온다 — 막지는 않고 몇 번 쟀는지 보인다
    const repeated = pilot && finishedPilots > 1 ? ` · 같은 계획으로 끝낸 탐색 ${finishedPilots}번 가운데 마지막 것이다` : '';
    return [
        { name: PILOT_PASSED, met: pilotRefusal === null, detail: `${pilotRefusal ?? `통과했다(실행 ${pilot?.runId})`}${repeated}` },
        baselineAccuracy(pilot),
        costGrowth(pilot),
        sameRing0(pilot ?? lastPilot, ring0Hash),
    ];
}

/** 어긋난 조건과 잰 값. 모두 맞으면 null */
export function openingConditionsRefusal(conditions: readonly OpeningCondition[]): string | null {
    const unmet = conditions.filter((c) => !c.met);
    return unmet.length ? `봉인을 열 조건 ${conditions.length}개 가운데 ${unmet.length}개가 어긋나 봉인을 읽지 않고 멈춘다 — ${unmet.map((c) => `${c.name}: ${c.detail}`).join(' / ')}` : null;
}

/** 사람이 읽는 줄. 조건이 null 이면 이미 연 봉인이다 */
export function renderOpeningConditions(conditions: readonly OpeningCondition[] | null): string[] {
    if (!conditions) return ['이 후보의 봉인 평가는 이미 시작했다 — 조건을 다시 묻지 않는다'];
    const unmet = conditions.filter((c) => !c.met).length;
    return [
        ...conditions.map((c) => `  ${c.met ? '✓' : '✗'} ${c.name}: ${c.detail}`),
        unmet ? `어긋난 조건 ${unmet}개 — --stage holdout 은 봉인을 읽지 않고 멈춘다`
            : '조건이 모두 맞는다. 봉인 횟수·예산·작업 트리는 --stage preflight 가 본다. 승인할 때까지 Ring 0 이 바뀐 판을 서버에 배포하지 않는 것은 사람이 지킨다',
    ];
}
