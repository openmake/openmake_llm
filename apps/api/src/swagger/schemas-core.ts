/**
 * OpenAPI 공통 컴포넌트 — ApiResponse envelope 및 iOS MVP 계약 도메인 스키마
 *
 * @module swagger/schemas-core
 * @description
 * `utils/api-response.ts` 의 success()/error() envelope 과
 * `@openmake/shared-types` 의 계약 타입(PublicUser·ConversationSession·ChatMessage)을
 * OpenAPI components.schemas 로 표현한다. 백엔드 실응답과의 일치는
 * 계약 테스트(express-openapi-validator)가 검증한다 (축 1 Step 4).
 */
import { apiErrorDetailsSchema, apiErrorReasonDetailsSchema } from './api-error-reasons';

/**
 * 폴더 색 이름(227) — 계약 문서의 설명에 적는 목록. 값의 출처는 `@openmake/config` 의 CONVERSATION_FOLDER_COLORS 다.
 * 그쪽을 import 하지 않는 이유: CI Gate 0(계약 drift)이 패키지를 빌드하기 **전에** `contracts:export` 로 swagger 를 읽어,
 * 빌드된 dist 가 필요한 import 는 거기서 죽는다. 그래서 swagger 는 swagger 폴더 밖을 import 하지 않는다.
 * 두 목록이 같은지(순서까지)는 `__tests__/contracts/swagger-self-contained.test.ts` 가 고정한다.
 */
export const SWAGGER_FOLDER_COLOR_NAMES = ['blue', 'green', 'amber', 'purple', 'teal', 'pink', 'gray'] as const;

/** components.schemas 에 병합되는 공통 스키마 */
export const coreSchemas = {
    ApiMeta: {
        type: 'object',
        required: ['timestamp'],
        properties: {
            timestamp: { type: 'string', format: 'date-time' },
            requestId: { type: 'string' }
        }
    },
    ApiErrorReasonDetails: apiErrorReasonDetailsSchema,
    ApiFailure: {
        type: 'object',
        required: ['success', 'error', 'meta'],
        properties: {
            success: { type: 'boolean', enum: [false] },
            error: {
                type: 'object',
                required: ['code', 'message'],
                properties: {
                    code: { type: 'string' },
                    message: { type: 'string' },
                    details: apiErrorDetailsSchema
                }
            },
            meta: { $ref: '#/components/schemas/ApiMeta' }
        }
    },
    PublicUser: {
        type: 'object',
        required: ['id', 'email', 'role', 'created_at', 'is_active'],
        properties: {
            id: { type: 'string' },
            username: { type: 'string' },
            email: { type: 'string', format: 'email' },
            role: { type: 'string', enum: ['admin', 'user', 'guest'] },
            created_at: { type: 'string' },
            last_login: { type: 'string' },
            is_active: { type: 'boolean' }
        }
    },
    SessionSummary: {
        type: 'object',
        required: ['id', 'title', 'createdAt', 'updatedAt', 'messageCount', 'model'],
        properties: {
            id: { type: 'string' },
            userId: { type: 'string', nullable: true },
            anonSessionId: { type: 'string', nullable: true },
            title: { type: 'string' },
            createdAt: { type: 'string' },
            updatedAt: { type: 'string' },
            metadata: { type: 'object', nullable: true },
            messageCount: { type: 'integer' },
            model: { type: 'string', description: '첫 메시지의 모델명 (없으면 기본 표시명)' },
            snippet: { type: 'string', description: '본문 검색(?q=) 매칭 발췌 — 검색 응답에만 존재' },
            folderId: { type: 'string', nullable: true, description: '폴더(157) — null 이면 미분류' },
            tags: { type: 'array', items: { type: 'string' }, description: '태그(157)' },
            pinnedAt: { type: 'string', nullable: true, description: '고정 시각(227, ISO) — null 이면 고정 안 함. 목록은 고정 대화를 먼저 골라 담지만 순서는 최신순 그대로다' }
        }
    },
    ConversationFolder: {
        type: 'object',
        required: ['id', 'name', 'position', 'sessionCount', 'createdAt', 'updatedAt'],
        properties: {
            id: { type: 'string' },
            name: { type: 'string' },
            position: { type: 'integer' },
            sessionCount: { type: 'integer' },
            // enum 으로 두지 않는다 — 이름을 더하면 생성 클라이언트(iOS Kit)의 열거형 디코딩이 깨진다
            color: { type: 'string', nullable: true, description: `폴더 색 이름(227) — ${SWAGGER_FOLDER_COLOR_NAMES.join('·')} 중 하나, null 이면 색 없음. 서버가 이름을 더할 수 있으니 모르는 값은 색 없음으로 다룬다` },
            createdAt: { type: 'string' },
            updatedAt: { type: 'string' }
        }
    },
    ChatMessage: {
        type: 'object',
        required: ['role', 'content'],
        properties: {
            id: { type: 'string', description: 'DB 메시지 id(정수 문자열) — 이력 조회에만 있으며 "여기서 분기"(clone uptoMessageId) 기준점' },
            role: { type: 'string', enum: ['user', 'assistant', 'system'] },
            content: { type: 'string' },
            model: { type: 'string' },
            tokens: { type: 'integer' },
            images: { type: 'array', items: { type: 'string' }, description: '사용자 메시지에 붙인 이미지(225) — 같은 출처 경로 목록(`GET /api/chat/sessions/{sessionId}/messages/{messageId}/images/{index}`, 대화 소유자·관리자만). 로그인 사용자의 대화에 저장된 래스터 이미지만 싣고, 없으면 필드가 없다. 요청 history 로 되돌려 보내면 서버가 요청 세션의 것만 저장 파일에서 읽어 모델 입력에 싣는다(이미지 총량 상한 안에서 최신 메시지부터 — 다른 세션의 경로와 현재 턴 images 의 경로는 뺀다)' },
            created_at: { type: 'string' },
            sources: { type: 'array', items: { $ref: '#/components/schemas/SearchSourceRef' }, description: 'assistant 답변의 웹검색 출처(156) — 본문 [N] 과 같은 번호' },
            responseTimeMs: { type: 'integer', description: 'assistant 답변의 생성 소요 시간(ms, 저장된 값) — 이력 조회에만 있고, 저장값이 없으면 필드가 없다. 요청 history 에는 싣지 않는다' },
            clientMessageId: { type: 'string', description: 'assistant 답의 스트림 messageId(WS done 이벤트와 같은 값) — 피드백 POST 의 messageId. 이력 조회에만 있고, 키 없이 저장된 답(REST · 분기로 복사한 답 등)에는 없다' },
            feedback: { type: 'string', enum: ['thumbs_up', 'thumbs_down'], description: '요청한 로그인 사용자가 이 답에 남긴 마지막 피드백(D10) — 이력 조회에만, 남긴 적이 없거나 잇지 못하면 필드가 없다' },
            searchCount: { type: 'integer', minimum: 1, description: '이 답의 웹 검색 횟수(D12) — 사전 검색 1회 + 검색 도구 호출 수, 생성 중 WS search_count 와 같은 값. 검색이 없었거나 이 기능 이전의 답에는 필드가 없다' },
            interrupted: { type: 'boolean', enum: [true], description: '끝까지 받지 못하고 중단된 답(사용자 중지 · 새 요청의 대체 · 연결 끊김) — content 는 그때까지 받은 글이며 없으면 빈 글이다. 끝난 답에는 필드가 없다' }
        }
    },
    SearchSourceRef: {
        type: 'object',
        required: ['n', 'title', 'url', 'snippet'],
        properties: {
            n: { type: 'integer', description: '1부터 — 본문 [N] 번호' },
            title: { type: 'string' },
            url: { type: 'string' },
            snippet: { type: 'string' },
            source: { type: 'string', description: '결과 도메인(표시용)' }
        }
    },
    ModelCapabilities: {
        type: 'object',
        required: ['executionStrategy', 'thinking', 'vision', 'toolCalling', 'streaming'],
        properties: {
            executionStrategy: { type: 'string', enum: ['single'] },
            thinking: { type: 'string', enum: ['off', 'medium'] },
            vision: { type: 'boolean' },
            toolCalling: { type: 'boolean' },
            streaming: { type: 'boolean' }
        }
    },
    ModelEntry: {
        type: 'object',
        required: ['name', 'modelId', 'description', 'provider', 'capabilities'],
        properties: {
            name: { type: 'string' },
            modelId: { type: 'string', description: 'provider prefix 포함 full model id' },
            description: { type: 'string' },
            provider: { type: 'string' },
            kind: {
                type: 'string', enum: ['chat', 'embedding', 'capability'],
                description: '서버 모델(local-llm)의 갈래 — 대화·임베딩·기능 전용(음악·이미지 등). 외부 모델과 옛 서버에는 없다',
            },
            chatCapable: { type: 'boolean', description: '채팅에 쓸 수 있다 — `chatOnly=1` 이 남기는 모델. 옛 서버에는 없다' },
            roleAssignable: { type: 'boolean', description: '대화형 자리(역할·커스텀 에이전트)에 배정할 수 있다 — `usableOnly=1` 이 남기는 모델. 서버가 모르는 갈래의 서버 모델은 기본 대화 모델이어도 false 다. 옛 서버에는 없다' },
            capabilities: { $ref: '#/components/schemas/ModelCapabilities' },
            available: { type: 'boolean', description: 'startup probe 결과 — false 면 UI dimmed' },
            unavailableReason: { type: 'string', description: '비가용 사유의 글 — 한국어이거나 게이트웨이의 원문이다. 화면은 unavailableCode 로 제 언어의 글을 만든다' },
            unavailableCode: {
                type: 'string',
                description: '비가용 사유의 코드(available 이 false 인 서버 모델에만). 늘어날 수 있어 목록으로 고정하지 않는다 — disabled=운영자가 껐다 · license=가중치의 라이선스가 막는다 · not_served=게이트웨이에 없다 · unreachable=불러 봤지만 답하지 않았다(저절로 풀릴 수 있다) · unsupported_kind=서버가 모르는 갈래라 어느 자리에도 배정할 수 없다. 옛 서버에는 없다',
            },
            isFree: { type: 'boolean' },
            pricing: {
                type: 'object',
                properties: {
                    input: { type: 'number' },
                    output: { type: 'number' }
                }
            }
        }
    },
    UserAgent: {
        type: 'object',
        required: ['id', 'name', 'system_prompt', 'visibility', 'is_active', 'created_at', 'updated_at'],
        properties: {
            id: { type: 'string' },
            name: { type: 'string' },
            description: { type: 'string', nullable: true },
            system_prompt: { type: 'string' },
            allowed_tools: { type: 'array', items: { type: 'string' } },
            allowed_skills: { type: 'array', items: { type: 'string' } },
            icon: { type: 'string', nullable: true },
            model: { type: 'string', nullable: true, description: '에이전트 전용 모델 fullId (null=상속)' },
            visibility: { type: 'string', enum: ['private', 'shared'] },
            is_active: { type: 'boolean' },
            usage_count: { type: 'integer' },
            created_at: { type: 'string' },
            updated_at: { type: 'string' }
        }
    },
    // ── 통합 모델 배정(슬롯) — packages/shared-types/src/model-assignments.ts 계약과 짝 (2026-09-24) ──
    ModelSlotInfo: {
        type: 'object',
        required: ['id', 'group', 'kind', 'roles', 'capabilities', 'paramKeys', 'available'],
        properties: {
            id: { type: 'string' },
            group: { type: 'string', enum: ['agents', 'quality', 'multimodal'] },
            kind: { type: 'string', enum: ['text', 'modality'], description: 'text=채팅 가능 모델 · modality=전체 모델' },
            roles: { type: 'array', items: { type: 'string' }, description: '이 슬롯을 읽는 역할' },
            capabilities: { type: 'array', items: { type: 'string' }, description: '이 슬롯을 읽는 기능' },
            paramKeys: { type: 'array', items: { type: 'string' }, description: '저장 가능한 params 키(없으면 빈 배열)' },
            available: { type: 'boolean', description: '실행 가능 여부 — 어댑터 없음/소유 add-on 꺼짐이면 false' }
        }
    },
    ModelSlotAssignment: {
        type: 'object',
        required: ['slot', 'fullId', 'params', 'updatedAt'],
        properties: {
            slot: { type: 'string' },
            fullId: { type: 'string' },
            params: { type: 'object', additionalProperties: true },
            updatedAt: { type: 'string', format: 'date-time' }
        }
    },
    EmbedModelStatus: {
        type: 'object',
        description: '임베딩 모델(text.embed)의 최근 상태 — 답한 서버 프로세스의 메모리 값이라 재시작하면 unknown 부터다',
        required: ['state', 'reason', 'since', 'until', 'fill', 'budget'],
        properties: {
            state: { type: 'string', enum: ['unknown', 'ok', 'blocked', 'resting', 'filling', 'budget_exhausted', 'too_large'] },
            reason: { type: 'string', nullable: true, enum: ['key_rejected', 'forbidden', 'not_found', 'rate_limited', 'timeout', 'upstream_error', null] },
            since: { type: 'string', format: 'date-time', nullable: true },
            until: { type: 'string', format: 'date-time', nullable: true, description: '늘 앞으로 올 시각 — blocked·resting 에서 null 이면 다음에 쓸 때 다시 부른다' },
            fill: { type: 'object', nullable: true, required: ['done', 'total'], properties: { done: { type: 'integer' }, total: { type: 'integer' } } },
            budget: { type: 'object', nullable: true, required: ['used', 'limit'], properties: { used: { type: 'integer' }, limit: { type: 'integer' } } }
        }
    },
    ModelSlotEffective: {
        type: 'object',
        required: ['slot', 'fullId', 'source'],
        properties: {
            slot: { type: 'string' },
            fullId: { type: 'string', nullable: true, description: '지금 실제로 쓰이는 모델 — 해석 실패면 null' },
            source: { type: 'string', enum: ['user', 'global', 'default', 'none'] },
            error: { type: 'string', description: '모델을 정하지 못한 까닭의 한국어 글 — 옛 화면용. 있으면 code 도 있다' },
            code: {
                type: 'string',
                description: '까닭의 코드 — 화면이 제 언어의 글을 만들고, 모르는 코드면 error 를 보인다. 늘어날 수 있어 목록으로 고정하지 않는다 — '
                    + 'CAPABILITY_UNASSIGNED=배정이 없다 · CAPABILITY_DISABLED=관리자가 기능을 껐다 · CAPABILITY_PROVIDER_UNKNOWN=모르는 제공자 · CAPABILITY_PROVIDER_NOT_GATEWAY=서버가 그 제공자를 부르지 못한다 · '
                    + 'CAPABILITY_KEY_MISSING=키가 없다 · CAPABILITY_KEY_INACTIVE=키가 꺼져 있다 · CAPABILITY_KEY_BUDGET=서버 키의 토큰 상한을 다 썼다 · CAPABILITY_LOOKUP_FAILED=배정을 읽지 못했다 · '
                    + 'CAPABILITY_UNSUPPORTED=그 기능에 쓸 수 없다 · CAPABILITY_CUSTOM_ENDPOINT=키의 사용자 지정 주소 때문에 부를 수 없다',
            },
            errorParams: {
                type: 'object',
                description: '까닭의 글에 넣을 값 — 모르거나 필요 없는 것은 없다',
                properties: {
                    provider: { type: 'string', description: '제공자 id' },
                    keyOwner: { type: 'string', enum: ['user', 'server'], description: '문제가 된 키의 주인 — user=본인의 키 · server=관리자가 고치는 서버 공용 키' },
                    oauth: { type: 'boolean', enum: [true], description: 'CAPABILITY_PROVIDER_NOT_GATEWAY 가 OAuth 연결 때문일 때만 — API 키로 등록하면 풀린다' },
                },
            },
            keyPolicy: { type: 'string', enum: ['actor-byok'], description: '외부 모델을 실행하는 사용자 본인의 키로 돌린다(관리자 전역 화면 표시용)' },
            status: { $ref: '#/components/schemas/EmbedModelStatus' }
        }
    },
    ModelAssignmentsResponse: {
        type: 'object',
        required: ['slots', 'assignments', 'effective'],
        properties: {
            slots: { type: 'array', items: { $ref: '#/components/schemas/ModelSlotInfo' } },
            assignments: { type: 'array', items: { $ref: '#/components/schemas/ModelSlotAssignment' } },
            effective: { type: 'array', items: { $ref: '#/components/schemas/ModelSlotEffective' } }
        }
    },
    ModelAssignmentInput: {
        type: 'object',
        required: ['model'],
        properties: {
            model: { type: 'string', description: 'provider:model 또는 로컬 태그' },
            params: { type: 'object', additionalProperties: true }
        }
    }
};

/**
 * success() envelope 스키마 생성 — `{ success: true, data, meta }`
 * @param dataSchema data 필드의 OpenAPI 스키마
 */
export function envelope(dataSchema: Record<string, unknown>): Record<string, unknown> {
    return {
        type: 'object',
        required: ['success', 'data', 'meta'],
        properties: {
            success: { type: 'boolean', enum: [true] },
            data: dataSchema,
            meta: { $ref: '#/components/schemas/ApiMeta' }
        }
    };
}

/** 표준 에러 응답 (ApiFailure envelope) */
export function failureResponse(description: string): Record<string, unknown> {
    return {
        description,
        content: {
            'application/json': {
                schema: { $ref: '#/components/schemas/ApiFailure' }
            }
        }
    };
}
