import { RAW_HEADER_PARAMETER, RAW_MODE_DESCRIPTION, RAW_STREAM_EXAMPLE } from './openai-compat-raw-doc';

/** 채팅 한 번의 요청 본문 — 한 번에 받는 길과 스트림이 같다 */
const chatRequestBody = {
    required: true,
    content: {
        'application/json': {
            schema: {
                type: 'object',
                required: ['message'],
                properties: {
                    message: {
                        type: 'string',
                        description: '사용자 메시지'
                    },
                    sessionId: {
                        type: 'string',
                        description: '이어 갈 대화 — 없으면 새 대화를 만든다. 프로젝트에 연결된 대화면 그 프로젝트의 문서와 지침을 쓴다(`tools` 를 실은 요청은 제외)'
                    },
                    model: {
                        type: 'string',
                        description: '사용할 모델',
                        default: 'default'
                    },
                    memory: {
                        type: 'array',
                        description: '대화 히스토리',
                        items: {
                            type: 'object',
                            properties: {
                                role: { type: 'string' },
                                content: { type: 'string' }
                            }
                        }
                    },
                    webSearch: {
                        type: 'boolean',
                        description: '웹 검색 활성화',
                        default: false
                    },
                    thinking: {
                        type: 'boolean',
                        description: 'Sequential Thinking 활성화',
                        default: true
                    }
                }
            }
        }
    }
};

/**
 * OpenAPI Paths: Chat REST, Documents, OpenAI-compat
 *
 * (Auth 는 paths-auth.ts, 세션 목록/이력은 paths-sessions.ts 로 분리 —
 *  구 '/api/sessions' 문서는 실존 경로가 아니어서 '/api/chat/sessions' 로 정정 이동, 축 1 Step 2)
 */
export const chatPaths = {
    '/api/chat': {
        post: {
            tags: ['Chat'],
            summary: '채팅 메시지 전송',
            description: 'AI에게 메시지를 전송하고 응답을 받습니다.',
            requestBody: chatRequestBody,
            responses: {
                '200': {
                    description: '성공',
                    content: {
                        'application/json': {
                            schema: {
                                type: 'object',
                                properties: {
                                    response: { type: 'string' },
                                    messageId: { type: 'string', description: '이 답변의 메시지 id — POST /api/chat/feedback 의 messageId 로 보낸다' },
                                    model: { type: 'string' },
                                    sources: { type: 'array', items: { $ref: '#/components/schemas/SearchSourceRef' }, description: '이 답변의 출처 — 본문 [N] 과 같은 번호. 프로젝트에 연결된 대화의 문서와 검색 도구가 찾은 페이지다. 없으면 필드가 없다' },
                                    tokensUsed: { type: 'integer' }
                                }
                            }
                        }
                    }
                },
                '400': { description: '잘못된 요청' },
                '401': { description: '인증 필요' },
                '500': { description: '서버 오류' }
            }
        }
    },
    '/api/chat/stream': {
        post: {
            tags: ['Chat'],
            summary: '채팅 메시지 전송(스트리밍)',
            description: '답을 SSE(`data: <JSON>`)로 보낸다. 이벤트마다 아래 필드 가운데 일부만 있다 — 모르는 필드는 무시한다.\n\n'
                + '- `token` · `thinking`: 이어 붙일 글\n'
                + '- `sources`: 이 답변의 출처 전체. 답을 쓰기 전에 오고, 도구가 출처를 더하면 다시 온다(마지막 것을 쓴다). 프로젝트에 연결된 대화의 문서와 검색 도구가 찾은 페이지다\n'
                + '- `tool_calls`, `finish_reason`: 요청에 `tools` 를 실었을 때\n'
                + '- `sessionId`, `messageId`: 저장된 대화와 답변의 id\n'
                + '- `error`(있으면 `code`, `status`, `retryAfter`): 실패\n'
                + '- `done`: 끝',
            requestBody: chatRequestBody,
            responses: {
                '200': { description: 'SSE 스트림', content: { 'text/event-stream': { schema: { type: 'string' } } } },
                '400': { description: '잘못된 요청' },
                '401': { description: '인증 필요' },
                '403': { description: '다른 사용자의 대화' }
            }
        }
    },
    '/api/upload': {
        post: {
            tags: ['Documents'],
            summary: '파일 업로드',
            description: '문서 파일을 업로드하고 분석합니다.',
            requestBody: {
                required: true,
                content: {
                    'multipart/form-data': {
                        schema: {
                            type: 'object',
                            properties: {
                                file: {
                                    type: 'string',
                                    format: 'binary',
                                    description: '업로드할 파일'
                                }
                            }
                        }
                    }
                }
            },
            responses: {
                '200': {
                    description: '업로드 성공',
                    content: {
                        'application/json': {
                            schema: {
                                type: 'object',
                                properties: {
                                    documentId: { type: 'string' },
                                    filename: { type: 'string' },
                                    textLength: { type: 'integer' }
                                }
                            }
                        }
                    }
                },
                '413': { description: '파일 크기 초과' },
                '415': { description: '지원하지 않는 파일 형식' }
            }
        }
    },
    '/api/v1/chat/completions': {
        post: {
            tags: ['Chat'],
            summary: 'OpenAI-compatible chat completions',
            description: 'OpenAI Python SDK compatible endpoint. Supports streaming (SSE) and non-streaming responses. '
                + 'Project conversations are not supported: project documents, instructions and memory are not used here. Use `POST /api/chat` or `/api/chat/stream` with the `sessionId` of a project conversation instead.\n\n' + RAW_MODE_DESCRIPTION,
            security: [{ apiKeyAuth: [] }],
            parameters: [RAW_HEADER_PARAMETER],
            requestBody: {
                required: true,
                content: {
                    'application/json': {
                        schema: {
                            type: 'object',
                            required: ['model', 'messages'],
                            properties: {
                                model: { type: 'string', description: 'Model ID (e.g., openmake_llm)' },
                                messages: {
                                    type: 'array',
                                    items: {
                                        type: 'object',
                                        properties: {
                                            role: { type: 'string', enum: ['system', 'user', 'assistant', 'tool'] },
                                            content: { type: 'string' },
                                            tool_calls: {
                                                type: 'array',
                                                description: 'Tool calls of an earlier assistant turn. Forwarded to the model only in raw mode.',
                                                items: { type: 'object' }
                                            },
                                            tool_call_id: {
                                                type: 'string',
                                                description: 'For role=tool: the id of the assistant tool call this result answers. Forwarded to the model only in raw mode.'
                                            }
                                        }
                                    }
                                },
                                stream: { type: 'boolean', default: false },
                                temperature: { type: 'number' },
                                max_tokens: { type: 'integer' },
                                tools: { type: 'array', items: { type: 'object' } },
                                tool_choice: { type: 'string' }
                            }
                        }
                    }
                }
            },
            responses: {
                '200': {
                    description: 'Chat completion response (OpenAI format). With `stream: true` the body is `text/event-stream`; raw-mode example:\n\n'
                        + '```\n' + RAW_STREAM_EXAMPLE + '\n```'
                },
                '400': { description: 'Invalid request' },
                '401': { description: 'API Key required' },
                '403': { description: 'The API key lacks the `chat` scope, or no key is registered for the requested external provider' },
                '404': { description: 'Unknown model' },
                '429': { description: 'Rate limit or user quota exceeded. `error.details` carries `reason` (`TOO_MANY_REQUESTS` or `QUOTA_EXCEEDED`) and `retryAfter` in seconds; a quota that runs out mid-stream arrives as an SSE error event with the same `error` object' },
                '502': { description: 'Raw mode only, non-streaming: the model call failed (`error.code` = `raw_upstream_failed`). No fallback model is tried' },
                '503': { description: 'Quota storage or model cluster unavailable' }
            }
        }
    }
};
