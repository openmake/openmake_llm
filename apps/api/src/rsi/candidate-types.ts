/**
 * RSI 후보의 모양 — 마이그레이션 246 의 CHECK 와 같은 목록.
 *
 * @module rsi/candidate-types
 */
import { createHash } from 'node:crypto';
import { withoutToolName } from '../prompts/rsi-proposal';
import type { EvidenceScopeType, EvidenceSurface } from './evidence-types';

export const CANDIDATE_KINDS = ['prompt', 'skill', 'procedural', 'tool_guide', 'code_patch'] as const;
export type CandidateKind = (typeof CANDIDATE_KINDS)[number];
/** 제안기가 만드는 종류 — 코드 패치는 자리만 있고 만들지 않는다 */
export const PROPOSABLE_KINDS = ['prompt', 'tool_guide', 'procedural', 'skill'] as const;
export type ProposableKind = (typeof PROPOSABLE_KINDS)[number];

/** 아직 결정되지 않은 후보 */
export const PENDING_STATUSES = ['draft', 'pilot', 'sealed', 'gated'] as const;
/** 게이트가 판정할 수 있는 후보 — 판정이 끝난 것(gated)은 관리자가 결정한다 */
export const JUDGEABLE_STATUSES = ['draft', 'pilot', 'sealed'] as const;
/** 관리자가 승인해 적용 중인 후보 */
export const LIVE_STATUSES = ['approved', 'canary', 'active'] as const;
/** 끝난 후보 */
export const CLOSED_STATUSES = ['demoted', 'rejected', 'expired'] as const;
export const CANDIDATE_STATUSES = [...PENDING_STATUSES, ...LIVE_STATUSES, ...CLOSED_STATUSES] as const;

export interface CandidateContent {
    kind: CandidateKind;
    surface: EvidenceSurface;
    scopeType: EvidenceScopeType;
    scopeId: string;
    target: string | null;
    replaces: string;
    content: string;
}

/** 관리자가 직접 쓴 후보의 비평 결과(258) — 아직 비평하지 않았으면 null 로 적는다. 사이클이 낸 후보는 비평을 통과해야 저장되므로 따로 적지 않는다 */
export type CritiqueResult = 'passed' | 'rejected';

/** 저장할 후보 */
export interface CandidateRecord extends CandidateContent {
    rubricId: string;
    cycleId: string | null;
    parentVersion: string | null;
    hypothesis: string;
    editorId: string;
    generatorModel: string | null;
    budgetUsed: number;
    candidateHash: string;
}

/**
 * PURE: 짝 평가에 넘길 후보 — 평가 실행기(evaluation/rsi/candidate)가 읽는 모양이다. 계보(루브릭·부모)를 함께 넘겨야 실행기가 같은 계보의
 * 봉인 열람 횟수를 세고, 게이트는 평가 기록의 계보가 후보와 같은지 확인한다.
 */
export function evaluationInput(c: Pick<CandidateRecord, 'rubricId' | 'parentVersion' | 'surface' | 'content'> & { id: string }) {
    return { id: c.id, rubricId: c.rubricId, ...(c.parentVersion ? { parentVersion: c.parentVersion } : {}), surfaces: [c.surface], instruction: c.content };
}

/** 글을 견줄 때의 모양 — 띄어쓰기·문장부호·대소문자만 다른 글은 같은 글이다 */
export const normalizeText = (text: string): string => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** PURE: 같은 범위의 같은 제안이면 같은 값. 도구 안내의 이름은 target 으로 견준다 — 글에 이름을 붙이기 전에 물린 것과도 같은 값이다 */
export function candidateHash(c: CandidateContent): string {
    const content = c.kind === 'tool_guide' ? withoutToolName(c.content) : c.content;
    const identity = [c.kind, c.surface, c.scopeType, c.scopeId, c.target ?? '', normalizeText(c.replaces), normalizeText(content)];
    return createHash('sha256').update(JSON.stringify(identity)).digest('hex');
}
