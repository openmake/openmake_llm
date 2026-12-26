/**
 * OpenAPI Paths: RSI — 클라이언트가 증거를 올리고 승격된 지침을 받는 계약, 사용자 본인의 카나리 참여
 *
 * @module swagger/paths-rsi
 * @description `routes/rsi.routes.ts`(마운트 `/api/rsi`). 관리자 라우트(`/api/admin/rsi`)는 `swagger/paths-rsi-admin.ts` 에 있다.
 * 값 목록의 출처는 `rsi/evidence-types`·`rsi/client-evidence`·`rsi/guidance` 다. swagger 는 폴더 밖을 import 하지 않으므로 여기에 다시 적고,
 * 같은지는 `__tests__/contracts/rsi-contract.test.ts` 가 고정한다.
 */
import { envelope, failureResponse } from './schemas-core';

export const SWAGGER_RSI = {
    signalTypes: ['task_outcome', 'tool_error', 'approval_denied', 'user_feedback', 'turn_interrupted', 'reasoning_only'],
    outcomes: ['success', 'failure', 'cancelled', 'denied', 'timeout', 'unknown'],
    scopeTypes: ['agent', 'task_type', 'repo', 'model'],
    surfaces: ['code_agent'],
    agentIds: ['build', 'plan'],
    reasons: [
        'answered', 'length_limit', 'empty_answer', 'step_limit', 'same_failure', 'api_error',
        'denied', 'timeout', 'bad_call', 'exit_code', 'no_file', 'edit_no_match', 'edit_ambiguous', 'other',
    ],
    guidanceKinds: ['prompt', 'tool_guide'],
    guidanceStages: ['canary', 'active'],
    guidanceScopeTypes: ['agent', 'task_type', 'model'],
    canaryBlockedBy: ['not_open', 'collection_off', 'notice_unseen'],
    batchMax: 100,
    idMaxChars: 200,
};

const reference = (description: string) => ({ type: 'string', nullable: true, maxLength: SWAGGER_RSI.idMaxChars, description });
const scope = (types: string[], description: string) => ({
    type: 'object',
    required: ['type', 'id'],
    properties: { type: { type: 'string', enum: types }, id: { type: 'string', maxLength: SWAGGER_RSI.idMaxChars, description } },
});

const count = (description: string) => ({ type: 'integer', minimum: 0, description });
const name = (description: string) => ({ type: 'string', pattern: '^[\\w.:-]{1,64}$', description });
const hash = '^(?:sha256:)?[0-9a-f]{16,64}$';

/** 요약에 실을 수 있는 필드 — rsi/client-evidence 의 clientDetailSchema 와 같은 이름이다 */
export const evidenceDetail = {
    type: 'object',
    description: '정해진 낱말·수·해시만 담은 요약. 여기 없는 필드와 모양이 틀린 값은 서버가 버린다. 대화·코드·오류의 원문은 넣지 않는다',
    properties: {
        question: count('세션 안의 몇째 질문'),
        n: count('그 질문 안의 몇째 이벤트'),
        tool: name('도구 이름'),
        program: name('명령이 부른 프로그램 — 허용 목록에 있는 이름이거나 `other`'),
        target: { type: 'string', pattern: hash, description: '다룬 파일의 해시' },
        reason: { type: 'string', enum: SWAGGER_RSI.reasons, description: '끝난 까닭·실패의 갈래 — 모르는 낱말은 `other` 로 적는다' },
        exit_code: { type: 'integer' },
        interactive: { type: 'boolean', description: '허용을 물을 수 있는 실행이었는가' },
        during: name('멈춘 때 하던 일 — 도구 이름이거나 `model`'),
        http_status: count('모델 API 의 상태 코드'),
        turns: count('모델을 부른 횟수'),
        tool_calls: count('도구를 부른 횟수'),
        tool_errors: count('실패한 도구 호출 수'),
        denied: count('거절된 도구 호출 수'),
        seconds: { type: 'integer', minimum: 0, maximum: 604800, nullable: true, description: '그 일을 시작한 때부터 `ts` 까지의 시간(초). 서버는 `ts` 에서 이만큼 뺀 때를 시작한 때로 보고, 사용자가 고지를 본 뒤에 시작한 것만 모은다. 없으면 `ts` 가 시작한 때다. 값이 틀리면 이벤트를 버린다' },
        guidance_ids: { type: 'array', maxItems: 30, items: { type: 'string', pattern: '^[\\w.:-]{1,64}$' }, description: '이 턴에 넣은 지침의 `id`' },
        guidance_dropped_ids: { type: 'array', maxItems: 8, items: { type: 'string', pattern: '^[\\w.:-]{1,64}$' }, description: '받았지만 상한을 넘어 넣지 못한 지침의 `id`' },
        guidance_revision: name('그 지침들을 받은 답의 `revision`'),
    },
};

const evidenceEvent = {
    type: 'object',
    required: ['ts', 'signal_type', 'outcome', 'surface', 'scope'],
    properties: {
        id: { type: 'string', format: 'uuid', description: '이벤트를 만들 때 정한 UUID. 다시 보낼 때도 같은 값을 쓴다 — 서버는 (사용자, id)로 겹침을 거른다. 없으면 내용으로 거른다' },
        ts: { type: 'string', format: 'date-time', description: '신호가 난 때 — 앞선 시각이면 서버 시각으로 바꾼다' },
        signal_type: { type: 'string', enum: SWAGGER_RSI.signalTypes },
        outcome: { type: 'string', enum: SWAGGER_RSI.outcomes },
        surface: { type: 'string', enum: SWAGGER_RSI.surfaces, description: '에이전트 작업·채팅은 서버가 직접 모으므로 받지 않는다' },
        scope: scope(SWAGGER_RSI.scopeTypes, '해시 또는 식별자(빈칸·절대 경로는 안 된다). type 이 repo 면 16~64자리 16진수 해시, agent 면 `build`·`plan` 만 받는다'),
        agent_id: { type: 'string', nullable: true, enum: [...SWAGGER_RSI.agentIds, null], description: '에이전트 id — 모르는 값은 버린다' },
        model_id: reference('모델 이름 — 로컬 경로로 부르는 모델이면 `local`'),
        task_ref: reference('클라이언트 쪽 세션·작업 식별자의 해시'),
        detail: evidenceDetail,
    },
};

const guidanceItem = {
    type: 'object',
    required: ['id', 'kind', 'scope', 'text', 'expires_at', 'stage'],
    properties: {
        id: { type: 'string' },
        kind: { type: 'string', enum: SWAGGER_RSI.guidanceKinds },
        scope: scope(SWAGGER_RSI.guidanceScopeTypes, '이 지침이 적용되는 범위 — 저장소로는 주지 않는다'),
        text: { type: 'string', description: '신뢰도 낮은 조언 — 도구 권한의 근거로 쓰지 않는다' },
        expires_at: { type: 'string', format: 'date-time' },
        stage: { type: 'string', enum: SWAGGER_RSI.guidanceStages },
    },
};

const query = (name: string, required: boolean, schema: Record<string, unknown>, description: string) => ({ name, in: 'query', required, schema, description });
const security = [{ bearerAuth: [] }, { apiKeyAuth: [] }];

const canaryState = envelope({
    type: 'object',
    required: ['opted_in', 'available', 'blocked_by'],
    properties: {
        opted_in: { type: 'boolean', description: '시험 중인 지침을 먼저 받아 보는가' },
        available: { type: 'boolean', description: '지금 참여할 수 있는가' },
        blocked_by: { type: 'string', nullable: true, enum: [...SWAGGER_RSI.canaryBlockedBy, null], description: '참여할 수 없는 까닭 — `not_open` 은 주입이 꺼져 있거나 참여자 단계가 없는 것, `collection_off` 는 본인이 신호 수집을 끈 것, `notice_unseen` 은 지금 판의 고지를 보지 않은 것' },
    },
});
const collection = {
    collecting: { type: 'boolean', description: '로그인 토큰으로 부르면 이 사용자가 수집을 끄지 않았는가 — 바꾼 적이 없으면 true 이고, true 라도 지금 판의 고지를 보기 전에는 모으지 않는다. API 키로 부르면 이 사용자의 신호를 지금 모으는가 — 수집을 껐거나, 지금 판의 고지를 보지 않았거나, 서버가 기능을 껐으면 false 다' },
    active: { type: 'boolean', description: '서버가 지금 신호를 모으고 있는가 — false 면 아무에게서도 모으지 않는다. 그래도 선택은 바꿀 수 있다' },
    retention_days: { type: 'integer', minimum: 1, description: '모은 신호를 며칠 보관하는가 — 지침이나 그 초안의 근거로 쓰인 신호는 그것이 끝날 때까지 더 남는다. 수집을 끄거나 계정을 지우면 그것도 바로 지운다' },
    notice: {
        type: 'object', required: ['version', 'seen_at'], description: '마지막으로 본 고지 — 본 적이 없으면 둘 다 null',
        properties: { version: { type: 'integer', nullable: true }, seen_at: { type: 'string', format: 'date-time', nullable: true } },
    },
    notice_enabled: { type: 'boolean', description: '관리자가 고지를 켰는가(RSI_NOTICE_ENABLED) — false 면 보았다고 적을 수 없다. 화면은 고지를 읽기만 하게 연다' },
    current_notice_version: { type: 'integer', minimum: 1, description: '지금 고지의 판 — 이 판을 본 사용자의 신호만, 본 뒤에 난 것부터 모은다' },
    notice_due: { type: 'boolean', description: '지금 고지를 띄워야 하는가 — 관리자가 고지를 켰고(RSI_NOTICE_ENABLED) 이 사용자가 지금 판을 보지 않았다' },
};
const collectionResponse = (properties: Record<string, unknown>) => ({
    description: '수집 상태', content: { 'application/json': { schema: envelope({ type: 'object', required: Object.keys(properties), properties }) } },
});
const canaryResponse = { description: '참여 상태', content: { 'application/json': { schema: canaryState } } };

export const rsiPaths = {
    '/api/rsi/canary': {
        get: {
            tags: ['RSI'],
            summary: '카나리 참여 보기',
            security: [{ bearerAuth: [] }],
            responses: { '200': canaryResponse, '401': failureResponse('인증 필요') },
        },
        put: {
            tags: ['RSI'],
            summary: '카나리 참여 바꾸기',
            description: '본인의 참여만 바꾼다. API 키로는 바꿀 수 없다. 지금 참여를 받지 않거나, 신호 수집을 껐거나 고지를 보지 않았으면 켤 수 없고, 끄기는 언제나 된다.',
            security: [{ bearerAuth: [] }],
            requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['opted_in'], properties: { opted_in: { type: 'boolean' } } } } } },
            responses: { '200': canaryResponse, '400': failureResponse('형식이 틀림'), '401': failureResponse('인증 필요'), '409': failureResponse('RSI_CANARY_NOT_OPEN(지금은 참여를 받지 않음) · RSI_CANARY_COLLECTION_OFF(신호 수집을 꺼 둠) · RSI_CANARY_NOTICE_UNSEEN(고지를 보지 않음) — 켤 때만') },
        },
    },
    '/api/rsi/collection': {
        get: {
            tags: ['RSI'],
            summary: '개선용 신호 수집 보기',
            description: '클라이언트는 이벤트를 보내기 전에 이것으로 지금 모으는지 묻는다. API 키는 `bridge` 스코프가 필요하고, 바꾸기는 받지 않는다.',
            security,
            responses: { '200': collectionResponse(collection), '401': failureResponse('인증 필요'), '403': failureResponse('API 키 스코프 부족') },
        },
        put: {
            tags: ['RSI'],
            summary: '개선용 신호 수집 켜고 끄기',
            description: '본인의 것만 바꾼다. API 키로는 바꿀 수 없다. 끄면 새 신호를 저장하지 않고(코드 에이전트가 올리는 것 포함) 이미 모은 것도 바로 지운다. 답변에 반응해 저장된 질문과 답의 사본도 함께 지우고 더 저장하지 않는다(누른 반응은 남는다). '
                + '이 사용자의 신호만을 근거로 만든 지침은 한 시간 안에 적용에서 빠지고(지침의 글과 승인 기록은 남지만 누구의 신호였는지는 남지 않는다), 시험 중인 지침도 받지 않는다. 다시 켜도 꺼 둔 동안의 신호는 모으지 않는다.',
            security: [{ bearerAuth: [] }],
            requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['collecting'], properties: { collecting: { type: 'boolean' } } } } } },
            responses: {
                '200': collectionResponse({ ...collection, deleted: { type: 'integer', minimum: 0, description: '지운 신호와, 답변에 반응해 저장된 질문과 답의 사본의 수' } }),
                '400': failureResponse('형식이 틀림'), '401': failureResponse('인증 필요'),
            },
        },
    },
    '/api/rsi/collection/notice-seen': {
        post: {
            tags: ['RSI'],
            summary: '신호 수집의 고지를 보았다고 적기',
            description: '본인의 것만 적는다. API 키로는 적을 수 없다. 이 뒤에 시작한 일의 신호부터 모은다. 고지를 띄우고 있지 않으면(`RSI_NOTICE_ENABLED`) 적지 않는다. 같은 판을 또 적어도 처음 본 때가 그대로고, 꺼 둔 수집을 켜지 않는다.',
            security: [{ bearerAuth: [] }],
            requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['version'], properties: { version: { type: 'integer', minimum: 1, description: '사용자가 본 글의 판' } } } } } },
            responses: {
                '200': collectionResponse(collection), '400': failureResponse('형식이 틀림'), '401': failureResponse('인증 필요'),
                '409': failureResponse('RSI_NOTICE_OUTDATED — 지금 판이 아니다. 화면을 새로 고쳐 다시 읽는다. RSI_NOTICE_OFF — 고지를 띄우고 있지 않다'),
            },
        },
    },
    '/api/rsi/evidence': {
        post: {
            tags: ['RSI'],
            summary: '증거 올리기',
            description: '클라이언트가 난 실패·거절·중단 신호를 묶어 올린다. 이벤트는 하나씩 검사해 모양이 틀린 것만 버린다. '
                + '같은 이벤트를 다시 보내도 한 번만 저장한다. 서버가 기능을 껐거나, 사용자가 수집을 껐거나 고지를 보지 않았으면(`/api/rsi/collection`) 저장하지 않고 `accepted: 0` 으로 답한다(오류가 아니다). '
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
                                sent_at: { type: 'string', format: 'date-time', nullable: true, description: '묶음을 보낸 때 — 이벤트의 `ts` 와 같은 시계로 적는다. 서버의 지금보다 앞서면 그 차이만큼 모든 이벤트의 `ts` 를 당긴다. 늦으면 그대로 둔다. 없으면 당기지 않는다. 형식이 틀리면 묶음을 거절한다(400)' },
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
                                    collecting: { type: 'boolean', description: '이 사용자의 신호를 지금 모으는가 — 수집을 껐거나 지금 판의 고지를 보지 않았으면 false 다(`/api/rsi/collection`). false 면 클라이언트도 쌓지 않는다. 서버가 기능을 껐으면 싣지 않는다' },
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
                query('agent', false, { type: 'string', maxLength: SWAGGER_RSI.idMaxChars }, '에이전트 id(`build`·`plan`)'),
                query('model', false, { type: 'string', maxLength: SWAGGER_RSI.idMaxChars }, '모델 이름 — 증거의 `model_id` 와 같은 방식으로 가린 값'),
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
