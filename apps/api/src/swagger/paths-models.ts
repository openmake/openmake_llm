/**
 * OpenAPI Paths: Models — 모델 카탈로그 (iOS MVP 계약 표면)
 *
 * @module swagger/paths-models
 * @description `routes/model.routes.ts` 의 `GET /api/models`.
 * 단수형 `GET /api/model` 은 중복 표면이라 계약 비노출 (paths-platform 의 기존 문서만 잔존).
 */
import { envelope, failureResponse } from './schemas-core';

export const modelPaths = {
    '/api/models': {
        get: {
            tags: ['Models'],
            summary: '사용 가능 모델 목록',
            description: '로컬 모델 카탈로그(기본 모델이 첫 entry) + 인증 사용자의 외부 provider 등록 모델을 반환합니다. 비인증도 로컬 카탈로그는 조회 가능.',
            security: [{ bearerAuth: [] }, {}],
            parameters: [
                {
                    name: 'usableOnly',
                    in: 'query',
                    schema: { type: 'string', enum: ['1'] },
                    description: '1 이면 대화형 자리에 배정할 수 있는 모델(`roleAssignable`)만 — 채팅에 쓸 수 없는 것과 소형 모델을 뺀다'
                },
                {
                    name: 'chatOnly',
                    in: 'query',
                    schema: { type: 'string', enum: ['1'] },
                    description: '1 이면 채팅에 쓸 수 있는 모델(`chatCapable`)만. `usableOnly` 와 함께 주면 `usableOnly` 를 따른다'
                },
                {
                    name: 'fields',
                    in: 'query',
                    schema: { type: 'string', enum: ['basic'] },
                    description: '`basic` 이면 모델마다 `description`·`capabilities`·`pricing` 을 뺀다. 이 스키마로 해석하는 클라이언트는 쓰지 않는다(앞의 둘이 필수 필드다)'
                }
            ],
            responses: {
                '200': {
                    description: '성공',
                    content: {
                        'application/json': {
                            schema: envelope({
                                type: 'object',
                                required: ['defaultModel', 'models'],
                                properties: {
                                    defaultModel: { type: 'string', description: '기본 chat 모델 full id' },
                                    models: {
                                        type: 'array',
                                        items: { $ref: '#/components/schemas/ModelEntry' }
                                    },
                                    imageModel: {
                                        type: 'string',
                                        nullable: true,
                                        description: '이미지 생성 모델 id (미설정 시 null)'
                                    },
                                    defaultModelSelection: {
                                        type: 'object',
                                        nullable: true,
                                        description: '저장된 기본 모델 판정 — 비로그인은 auto, 로그인 사용자의 선호·키 조회 실패 시 null',
                                        required: ['saved', 'effective', 'status'],
                                        properties: {
                                            saved: { type: 'string', nullable: true, description: '선호 defaultModel 원문 (저장한 적 없으면 null)' },
                                            effective: { type: 'string', description: "지금 보낼 값 — saved 또는 'default'(자동)" },
                                            status: {
                                                type: 'string',
                                                enum: ['auto', 'ok', 'key_disabled', 'key_missing', 'unusable', 'not_listed'],
                                                description: 'auto·ok 외에는 저장한 모델을 못 써 자동으로 답한다(사유)'
                                            }
                                        }
                                    }
                                }
                            })
                        }
                    }
                },
                '500': failureResponse('모델 카탈로그 조회 실패')
            }
        }
    }
};
