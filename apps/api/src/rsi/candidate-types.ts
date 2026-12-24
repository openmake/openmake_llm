/**
 * RSI 후보의 모양 — 마이그레이션 246 의 CHECK 와 같은 목록.
 *
 * @module rsi/candidate-types
 */
import { createHash } from 'node:crypto';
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

export interface CandidateContent {
    kind: CandidateKind;
    surface: EvidenceSurface;
    scopeType: EvidenceScopeType;
    scopeId: string;
    target: string | null;
    replaces: string;
    content: string;
}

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

/** 글을 견줄 때의 모양 — 띄어쓰기·문장부호·대소문자만 다른 글은 같은 글이다 */
export const normalizeText = (text: string): string => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** PURE: 같은 범위의 같은 제안이면 같은 값 */
export function candidateHash(c: CandidateContent): string {
    const identity = [c.kind, c.surface, c.scopeType, c.scopeId, c.target ?? '', normalizeText(c.replaces), normalizeText(c.content)];
    return createHash('sha256').update(JSON.stringify(identity)).digest('hex');
}
