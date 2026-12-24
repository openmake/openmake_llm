/**
 * OpenAPI Paths: RSI — 클라이언트가 증거를 올리고 승격된 지침을 받는 계약
 *
 * @module swagger/paths-rsi
 * @description `routes/rsi.routes.ts`(마운트 `/api/rsi`). 관리자 라우트(`/api/admin/rsi`)는 계약에 싣지 않는다.
 * 값 목록의 출처는 `rsi/evidence-types`·`rsi/client-evidence`·`rsi/guidance` 다. swagger 는 폴더 밖을 import 하지 않으므로 여기에 다시 적고,
 * 같은지는 `__tests__/contracts/rsi-contract.test.ts` 가 고정한다.
 */
import { envelope, failureResponse } from './schemas-core';

export const SWAGGER_RSI = {
    signalTypes: ['task_outcome', 'tool_error', 'approval_denied', 'user_feedback', 'turn_interrupted', 'reasoning_only'],
    outcomes: ['success', 'failure', 'cancelled', 'denied', 'timeout', 'unknown'],
    scopeTypes: ['agent', 'task_type', 'repo', 'model'],
    surfaces: ['code_agent'],
    guidanceKinds: ['prompt', 'tool_guide'],
    guidanceStages: ['canary', 'active'],
    batchMax: 100,
    idMaxChars: 200,
};

const reference = (description: string) => ({ type: 'string', nullable: true, maxLength: SWAGGER_RSI.idMaxChars, description });
const scope = (description: string) => ({
    type: 'object',
    required: ['type', 'id'],
    properties: { type: { type: 'string', enum: SWAGGER_RSI.scopeTypes }, id: { type: 'string', maxLength: SWAGGER_RSI.idMaxChars, description } },
});

const evidenceEvent = {
    type: 'object',
    required: ['ts', 'signal_type', 'outcome', 'surface', 'scope'],
    properties: {
        ts: { type: 'string', format: 'date-time', description: '신호가 난 때 — 앞선 시각이면 서버 시각으로 바꾼다' },
        signal_type: { type: 'string', enum: SWAGGER_RSI.signalTypes },
        outcome: { type: 'string', enum: SWAGGER_RSI.outcomes },
        surface: { type: 'string', enum: SWAGGER_RSI.surfaces, description: '에이전트 작업·채팅은 서버가 직접 모으므로 받지 않는다' },
        scope: scope('해시 또는 식별자(빈칸·절대 경로는 안 된다). type 이 repo 면 16~64자리 16진수 해시만 받는다'),
        agent_id: reference('에이전트 이름'),
        model_id: reference('모델 이름'),
        task_ref: reference('클라이언트 쪽 세션·작업 식별자의 해시'),
        detail: {
            type: 'object',
            additionalProperties: true,
            description: '정해진 낱말·수·해시만 담은 요약. 가린 뒤 2,048바이트를 넘으면 내용을 버리고 넘쳤다는 표시만 남긴다. 대화·코드·오류의 원문은 넣지 않는다',
        },
    },
};

const guidanceItem = {
    type: 'object',
    required: ['id', 'kind', 'scope', 'text', 'expires_at', 'stage'],
    properties: {
        id: { type: 'string' },
        kind: { type: 'string', enum: SWAGGER_RSI.guidanceKinds },
        scope: scope('이 지침이 적용되는 범위'),
        text: { type: 'string', description: '신뢰도 낮은 조언 — 도구 권한의 근거로 쓰지 않는다' },
        expires_at: { type: 'string', format: 'date-time' },
        stage: { type: 'string', enum: SWAGGER_RSI.guidanceStages },
    },
};

const query = (name: string, required: boolean, schema: Record<string, unknown>, description: string) => ({ name, in: 'query', required, schema, description });
const security = [{ bearerAuth: [] }, { apiKeyAuth: [] }];

export const rsiPaths = {
    '/api/rsi/evidence': {
        post: {
            tags: ['RSI'],
            summary: '증거 올리기',
            description: '클라이언트가 난 실패·거절·중단 신호를 묶어 올린다. 이벤트는 하나씩 검사해 모양이 틀린 것만 버린다. '
                + '같은 이벤트를 다시 보내도 한 번만 저장한다. 서버가 기능을 껐으면 저장하지 않고 `accepted: 0` 으로 답한다(오류가 아니다). '
                + 'API 키는 `bridge` 스코프가 필요하다.',
            security,
            requestBody: {
                required: true,
                content: {
                    'application/json': {
                        schema: {
                            type: 'object',
                            required: ['client', 'client_version', 'events'],
                            properties: {
                                client: { type: 'string', pattern: '^[a-z][a-z0-9-]{0,31}$', description: '클라이언트 이름(예: omk-code)' },
                                client_version: { type: 'string', pattern: '^[\\w.+-]{1,64}$' },
                                events: { type: 'array', minItems: 1, maxItems: SWAGGER_RSI.batchMax, items: evidenceEvent },
                            },
                        },
                    },
                },
            },
            responses: {
                '202': {
                    description: '받음',
                    content: {
                        'application/json': {
                            schema: envelope({
                                type: 'object',
                                required: ['accepted', 'dropped'],
                                properties: {
                                    accepted: { type: 'integer', minimum: 0, description: '받아들인 수 — 이미 저장돼 있던 것도 센다' },
                                    dropped: { type: 'integer', minimum: 0, description: '버린 수 — 다시 보내도 받지 않는다. accepted 와 더하면 보낸 수다' },
                                },
                            }),
                        },
                    },
                },
                '400': failureResponse('묶음의 모양이 틀림(개수 초과 포함)'),
                '401': failureResponse('인증 필요'),
                '403': failureResponse('API 키 스코프 부족'),
                '429': failureResponse('요청 한도 초과'),
            },
        },
    },
    '/api/rsi/guidance': {
        get: {
            tags: ['RSI'],
            summary: '승격된 지침 받기',
            description: '이 사용자에게 적용할 지침. 서버가 주입을 껐거나 kill-switch 가 켜져 있으면 `items` 가 비어 있다. '
                + '받은 목록은 가지고 있던 것을 통째로 바꾼다. `kill_switch: true` 면 캐시도 바로 버린다. API 키는 `bridge` 스코프가 필요하다.',
            security,
            parameters: [
                query('client', true, { type: 'string', pattern: '^[a-z][a-z0-9-]{0,31}$' }, '클라이언트 이름(예: omk-code)'),
                query('surface', true, { type: 'string', enum: SWAGGER_RSI.surfaces }, '지침을 쓸 자리'),
                query('agent', false, { type: 'string', maxLength: SWAGGER_RSI.idMaxChars }, '에이전트 이름'),
                query('model', false, { type: 'string', maxLength: SWAGGER_RSI.idMaxChars }, '모델 이름'),
                { name: 'If-None-Match', in: 'header', required: false, schema: { type: 'string' }, description: '가지고 있는 `revision` 을 큰따옴표로 싼 값' },
            ],
            responses: {
                '200': {
                    description: '지침 목록. `ETag` 는 `revision` 을 큰따옴표로 싼 값이다',
                    content: {
                        'application/json': {
                            schema: envelope({
                                type: 'object',
                                required: ['revision', 'kill_switch', 'items'],
                                properties: {
                                    revision: { type: 'string', description: '불투명 문자열 — 내용이나 kill-switch 가 바뀌면 달라진다' },
                                    kill_switch: { type: 'boolean' },
                                    items: { type: 'array', items: guidanceItem },
                                },
                            }),
                        },
                    },
                },
                '304': { description: '`If-None-Match` 와 같음 — 본문 없음' },
                '400': failureResponse('질의가 틀림'),
                '401': failureResponse('인증 필요'),
                '403': failureResponse('API 키 스코프 부족'),
                '429': failureResponse('요청 한도 초과'),
            },
        },
    },
};
