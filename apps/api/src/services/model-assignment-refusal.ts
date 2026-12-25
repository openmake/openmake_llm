/**
 * 모델 배정을 받지 않는 까닭의 모양 — 검증하는 곳(model-assignment-validation, orchestrator/capability-resolver)이 만들고 배정 API 가 응답에 싣는다.
 *
 * @module services/model-assignment-refusal
 */
import type { ModelAssignmentRefusal, ModelAssignmentRefusalReason } from '@openmake/shared-types';

export interface AssignmentRefusal {
    /** 한국어 글 — 옛 화면과 옛 배정 API 가 그대로 보인다 */
    message: string;
    /** 화면이 제 언어로 옮길 코드와 값 */
    details: ModelAssignmentRefusal;
}

export const refuseAssignment = (reason: ModelAssignmentRefusalReason, message: string, params: Omit<ModelAssignmentRefusal, 'reason'> = {}): AssignmentRefusal =>
    ({ message, details: { reason, ...params } });
