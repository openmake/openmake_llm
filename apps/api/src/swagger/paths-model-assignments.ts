/**
 * OpenAPI Paths: Model Assignments — 통합 모델 배정(슬롯)
 *
 * @module swagger/paths-model-assignments
 * @description 사용자 `controllers/model-assignments.controller.ts`(마운트 `/api/users/me/model-assignments`) +
 * 관리자 전역 `routes/admin-model-assignments.routes.ts`(마운트 `/api/admin/model-assignments`).
 * 역할별·기능별 모델을 하나의 슬롯 배정으로 합친다(2026-09-24). 스키마는 `packages/shared-types/src/model-assignments.ts` 계약과 짝.
 */
import { envelope, failureResponse } from './schemas-core';

const slotParam = {
    name: 'slot',
    in: 'path',
    required: true,
    schema: { type: 'string' },
    description: '슬롯 id (config/model-slots)',
};

const putBody = {
    required: true,
    content: { 'application/json': { schema: { $ref: '#/components/schemas/ModelAssignmentInput' } } },
};

const putResponses = {
    '200': {
        description: '성공',
        content: {
            'application/json': {
                schema: envelope({
                    type: 'object',
                    required: ['assignment'],
                    properties: { assignment: { $ref: '#/components/schemas/ModelSlotAssignment' } },
                }),
            },
        },
    },
    '400': failureResponse('검증 실패 — error.code: MODEL_KIND_MISMATCH(서버 모델의 갈래가 자리와 다름 — error.details 의 modelKind 는 모델의 갈래, acceptedKinds 는 자리가 받는 갈래들), UNKNOWN_SLOT, SLOT_NOT_ASSIGNABLE, ASSIGNMENT_INVALID(그 밖: 모델·키). '
        + 'ASSIGNMENT_INVALID 의 까닭은 error.details.reason 이다 — 실효(effective)의 code 와 같은 이름이거나 MODEL_ID_INVALID(id 를 읽을 수 없음), MODEL_NOT_SERVED(서버에 없음), '
        + 'MODEL_TIMEOUT(error.details.timeoutSeconds 초 안에 답하지 않음), MODEL_CALL_FAILED(이 키로 부르지 못함 — error.details.detail 은 공급자가 준 글), TOOLS_UNSUPPORTED(도구가 필요한 자리). error.details 의 provider·keyOwner·oauth 는 effective 의 errorParams 와 같다. '
        + '옛 배정 API(이 문서에 없는 `PUT /api/users/me/model-roles/{role}`·`PUT /api/users/me/capability-models/{capability}` 와 그 관리자용, 커스텀 에이전트의 모델)도 400 에 같은 error.details 를 싣는다 — 그쪽의 error.code 는 BAD_REQUEST 다'),
    '401': failureResponse('인증 필요'),
};

const deleteResponses = {
    '200': {
        description: '성공',
        content: {
            'application/json': {
                schema: envelope({ type: 'object', required: ['deleted'], properties: { deleted: { type: 'boolean' } } }),
            },
        },
    },
    '401': failureResponse('인증 필요'),
    '404': failureResponse('배정 없음'),
};

const listResponse = {
    '200': {
        description: '성공',
        content: {
            'application/json': { schema: envelope({ $ref: '#/components/schemas/ModelAssignmentsResponse' }) },
        },
    },
    '401': failureResponse('인증 필요'),
};

export const modelAssignmentPaths = {
    '/api/users/me/model-assignments': {
        get: {
            tags: ['Model Assignments'],
            summary: '내 모델 배정 목록',
            description: '슬롯 목록 + 본인 배정 + 실효(effective) 해석을 반환합니다.',
            security: [{ bearerAuth: [] }],
            responses: listResponse,
        },
    },
    '/api/users/me/model-assignments/{slot}': {
        put: {
            tags: ['Model Assignments'],
            summary: '슬롯 배정',
            description: 'text 슬롯은 역할 규칙(BYOK·채팅 가능 모델), modality 슬롯은 기능 규칙으로 검증합니다.',
            security: [{ bearerAuth: [] }],
            parameters: [slotParam],
            requestBody: putBody,
            responses: putResponses,
        },
        delete: {
            tags: ['Model Assignments'],
            summary: '슬롯 배정 해제',
            security: [{ bearerAuth: [] }],
            parameters: [slotParam],
            responses: deleteResponses,
        },
    },
    '/api/admin/model-assignments': {
        get: {
            tags: ['Model Assignments'],
            summary: '전역 모델 배정 목록 (admin)',
            description: 'scope=__global__. 슬롯 목록 + 전역 배정 + 전역 티어 실효 해석.',
            security: [{ bearerAuth: [] }],
            responses: listResponse,
        },
    },
    '/api/admin/model-assignments/{slot}': {
        put: {
            tags: ['Model Assignments'],
            summary: '전역 슬롯 배정 (admin)',
            description: '전역은 서버 공용 키 규칙으로 검증. 비배정 슬롯(chat·router)도 허용.',
            security: [{ bearerAuth: [] }],
            parameters: [slotParam],
            requestBody: putBody,
            responses: putResponses,
        },
        delete: {
            tags: ['Model Assignments'],
            summary: '전역 슬롯 배정 해제 (admin)',
            security: [{ bearerAuth: [] }],
            parameters: [slotParam],
            responses: deleteResponses,
        },
    },
};
