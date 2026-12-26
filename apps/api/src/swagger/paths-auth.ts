/**
 * OpenAPI Paths: Auth — 로그인/로그아웃/me/refresh/OAuth/CSRF
 *
 * @module swagger/paths-auth
 * @description
 * `controllers/auth.controller.ts`·`auth-oauth.controller.ts`·`auth-oauth-signup.controller.ts` 표면 (마운트 `/api/auth`).
 * 응답은 `utils/api-response.ts` envelope (`{ success, data, meta }`) — schemas-core 참조.
 *
 * ⚠️ CSRF 클라이언트 규약 (비브라우저 클라이언트 필수):
 * `/api/*` 의 mutating 요청은 Double-Submit CSRF 검증 대상 (기본 enforce).
 * Bearer 헤더 요청은 면제되므로 인증 후에는 추가 작업이 없다. 단 **사전 인증
 * POST(login·register·refresh)** 는 `GET /api/csrf-token` 으로 부트스트랩한 뒤
 * 발급 쿠키 + `X-CSRF-Token` 헤더를 함께 보내야 한다 (`middlewares/csrf-protection.ts`).
 */
import { envelope, failureResponse } from './schemas-core';

export const authPaths = {
    '/api/auth/login': {
        post: {
            tags: ['Auth'],
            summary: '로그인',
            description: '이메일과 비밀번호로 로그인합니다. 웹(쿠키 모드)은 access·refresh token 을 HttpOnly 쿠키로만 발급하고 응답 body 에는 싣지 않습니다. `returnRefreshToken: true`(모바일) 지정 시 쿠키를 설정하지 않고 access·refresh token 을 body 로 반환합니다 (앱은 Keychain 저장). 사전 인증 POST 이므로 CSRF 부트스트랩 필요 (모듈 설명 참고).',
            security: [],
            requestBody: {
                required: true,
                content: {
                    'application/json': {
                        schema: {
                            type: 'object',
                            required: ['email', 'password'],
                            properties: {
                                email: { type: 'string', format: 'email' },
                                password: { type: 'string' },
                                returnRefreshToken: { type: 'boolean', description: '모바일 신호 — true 면 쿠키 미설정, refresh token body 반환' }
                            }
                        }
                    }
                }
            },
            responses: {
                '200': {
                    description: '로그인 성공',
                    content: {
                        'application/json': {
                            schema: envelope({
                                type: 'object',
                                required: ['success'],
                                properties: {
                                    success: { type: 'boolean', enum: [true] },
                                    token: { type: 'string', description: 'JWT access token — returnRefreshToken=true 요청에만 존재 (웹은 HttpOnly 쿠키)' },
                                    refreshToken: { type: 'string', description: 'returnRefreshToken=true 요청에만 존재' },
                                    user: { $ref: '#/components/schemas/PublicUser' }
                                }
                            })
                        }
                    }
                },
                '401': failureResponse('인증 실패 (이메일/비밀번호 불일치) — details.reason 은 INVALID_CREDENTIALS'),
                '403': failureResponse('CSRF 검증 실패 (CSRF_TOKEN_MISMATCH)')
            }
        }
    },
    '/api/auth/register': {
        post: {
            tags: ['Auth'],
            summary: '회원가입',
            description: '새로운 사용자 계정을 생성합니다. 사전 인증 POST 이므로 CSRF 부트스트랩 필요.',
            security: [],
            requestBody: {
                required: true,
                content: {
                    'application/json': {
                        schema: {
                            type: 'object',
                            required: ['email', 'password'],
                            properties: {
                                email: { type: 'string', format: 'email' },
                                password: { type: 'string', description: '비밀번호 (8자 이상, 대소문자/숫자/특수문자 포함)' }
                            }
                        }
                    }
                }
            },
            responses: {
                '200': {
                    description: '회원가입 성공',
                    content: {
                        'application/json': {
                            schema: envelope({
                                type: 'object',
                                required: ['success'],
                                properties: {
                                    success: { type: 'boolean', enum: [true] },
                                    user: { $ref: '#/components/schemas/PublicUser' }
                                }
                            })
                        }
                    }
                },
                '400': failureResponse('유효성 검사 실패 — details.reason 은 INVALID_FIELDS · PASSWORD_POLICY · GUARDIAN_EMAIL_REQUIRED 등'),
                '409': failureResponse('이미 존재하는 이메일 — details.reason 은 EMAIL_ALREADY_REGISTERED')
            }
        }
    },
    '/api/auth/logout': {
        post: {
            tags: ['Auth'],
            summary: '로그아웃',
            description: 'access token (Bearer 헤더 + 쿠키) 과 refresh token (쿠키 + 모바일 `body.refreshToken`) 을 블랙리스트에 추가하고 인증 쿠키를 제거합니다. access token 이 없거나 만료돼도 200 입니다.',
            security: [{ bearerAuth: [] }, {}],
            responses: {
                '200': {
                    description: '로그아웃 성공',
                    content: {
                        'application/json': {
                            schema: envelope({
                                type: 'object',
                                required: ['message'],
                                properties: { message: { type: 'string' } }
                            })
                        }
                    }
                }
            }
        }
    },
    '/api/auth/me': {
        get: {
            tags: ['Auth'],
            summary: '현재 사용자 정보',
            description: '인증 상태 확인 규약: 토큰이 아예 없으면(순수 게스트) 200 + `{user: null}`, 토큰이 있었으나 만료/무효면 401 (클라이언트는 refresh 흐름으로 세션 복구).',
            security: [{ bearerAuth: [] }, {}],
            responses: {
                '200': {
                    description: '성공 (미인증 게스트는 user=null)',
                    content: {
                        'application/json': {
                            schema: envelope({
                                type: 'object',
                                required: ['user'],
                                properties: {
                                    user: {
                                        oneOf: [
                                            { $ref: '#/components/schemas/PublicUser' },
                                            { type: 'object', nullable: true, enum: [null] }
                                        ],
                                        nullable: true
                                    }
                                }
                            })
                        }
                    }
                },
                '401': failureResponse('토큰 만료/무효 — refresh 필요')
            }
        }
    },
    '/api/auth/refresh': {
        post: {
            tags: ['Auth'],
            summary: '토큰 갱신 (rotation)',
            description: 'refresh token 으로 새 access token 을 발급합니다 — 웹은 쿠키(`path=/api/auth` — refresh·logout 에 전송, 새 토큰도 HttpOnly 쿠키로만 발급하고 body 에는 싣지 않음), 모바일은 `body.refreshToken`(존재 자체가 모바일 신호 — 쿠키 미설정, 새 access·refresh token 을 body 로 반환). 구 refresh token 은 블랙리스트 처리(rotation). 사전 인증 POST 이므로 CSRF 부트스트랩 필요.',
            security: [],
            requestBody: {
                required: false,
                content: {
                    'application/json': {
                        schema: {
                            type: 'object',
                            properties: {
                                refreshToken: { type: 'string', description: '모바일 모드 — 쿠키 대신 body 로 전달' }
                            }
                        }
                    }
                }
            },
            responses: {
                '200': {
                    description: '갱신 성공',
                    content: {
                        'application/json': {
                            schema: envelope({
                                type: 'object',
                                required: ['user'],
                                properties: {
                                    token: { type: 'string', description: '모바일 모드 요청에만 존재 — 새 JWT access token (웹은 HttpOnly 쿠키)' },
                                    refreshToken: { type: 'string', description: '모바일 모드 요청에만 존재 — 새 refresh token' },
                                    user: { $ref: '#/components/schemas/PublicUser' }
                                }
                            })
                        }
                    }
                },
                '401': failureResponse('refresh token 없음/만료/무효 — 재로그인 필요'),
                '403': failureResponse('CSRF 검증 실패 (CSRF_TOKEN_MISMATCH)'),
                '429': failureResponse('갱신 요청 과다 — 세션은 그대로다. 토큰을 지우지 말고 잠시 뒤 다시 시도한다')
            }
        }
    },
    '/api/auth/providers': {
        get: {
            tags: ['Auth'],
            summary: 'OAuth 프로바이더 목록',
            description: '서버에 설정된 OAuth 프로바이더 id 목록을 반환합니다.',
            security: [],
            responses: {
                '200': {
                    description: '성공',
                    content: {
                        'application/json': {
                            schema: envelope({
                                type: 'object',
                                required: ['providers'],
                                properties: {
                                    providers: {
                                        type: 'array',
                                        items: { type: 'string', enum: ['google', 'github', 'kakao'] }
                                    }
                                }
                            })
                        }
                    }
                }
            }
        }
    },
    '/api/auth/login/google': {
        get: {
            tags: ['Auth'],
            summary: 'Google OAuth 시작',
            description: 'Google 인가 페이지로 302 리다이렉트합니다. 완료 시 서버 콜백(`/api/auth/callback/google` — 서버↔IdP 표면이라 본 계약 비노출)이 웹은 인증 쿠키 + 웹 리다이렉트, `?client=ios` 는 일회성 exchange code 를 app scheme(`openmake://auth/callback?code=...`)으로 전달합니다. 앱은 `/api/auth/mobile/exchange` 로 교환. 처음 온 사람은 그 전에 같은 브라우저 창에서 가입 확인 화면(`/register/social`)을 거칩니다.',
            security: [],
            parameters: [
                {
                    name: 'client',
                    in: 'query',
                    required: false,
                    schema: { type: 'string', enum: ['ios'] },
                    description: '모바일 클라이언트 식별 — 지정 시 콜백이 exchange code 흐름으로 분기'
                }
            ],
            responses: {
                '302': { description: 'Google 인가 URL 로 리다이렉트' },
                '503': failureResponse('OAuth 미설정 (client id 없음)')
            }
        }
    },
    '/api/auth/oauth/signup': {
        get: {
            tags: ['Auth'],
            summary: '진행 중인 소셜 첫 가입',
            description: '처음 온 소셜 신원(또는 이메일 주인이 확인된 적 없는 계정)은 OAuth 콜백이 계정을 만들지 않고 가입 확인 화면(`/register/social`)으로 보냅니다. 그 화면이 어느 계정으로 가입하는지 읽습니다. 콜백이 심은 HttpOnly 쿠키(`oauth_signup`, 15분)로만 찾습니다.',
            security: [],
            responses: {
                '200': {
                    description: '진행 중인 가입',
                    content: {
                        'application/json': {
                            schema: envelope({
                                type: 'object',
                                required: ['id', 'provider', 'email'],
                                properties: {
                                    id: { type: 'string', description: '이 가입의 번호 — POST 에 되돌려 보낸다' },
                                    provider: { type: 'string', enum: ['google', 'github', 'kakao'] },
                                    email: { type: 'string', nullable: true, description: '제공자가 확인한 이메일. 카카오가 인증된 이메일을 주지 않았으면 null' }
                                }
                            })
                        }
                    }
                },
                '404': failureResponse('진행 중인 가입이 없음(만료 또는 이미 마침)')
            }
        },
        post: {
            tags: ['Auth'],
            summary: '소셜 첫 가입 마치기',
            description: '생년월일과 약관·개인정보 처리방침 동의를 받아 계정을 만들고 로그인합니다. 이메일은 받지 않고 콜백에서 제공자가 확인한 값을 씁니다. 웹은 인증 쿠키를 심고, iOS 앱(`?client=ios`)과 웹 SSO 로 시작했으면 쿠키 대신 일회성 exchange code 를 실은 주소를 `next` 로 줍니다. 사전 인증 POST 이므로 CSRF 부트스트랩 필요.',
            security: [],
            requestBody: {
                required: true,
                content: {
                    'application/json': {
                        schema: {
                            type: 'object',
                            required: ['id', 'birthDate', 'agreedToTerms', 'agreedToPrivacy'],
                            properties: {
                                id: { type: 'string', description: 'GET 이 준 번호. 그사이 다른 창에서 새 가입을 시작했으면 404' },
                                birthDate: { type: 'string', format: 'date' },
                                agreedToTerms: { type: 'boolean', enum: [true] },
                                agreedToPrivacy: { type: 'boolean', enum: [true] },
                                consentLocale: { type: 'string', description: '동의할 때의 화면 언어 (기본 ko)' }
                            }
                        }
                    }
                }
            },
            responses: {
                '200': {
                    description: '가입과 로그인 완료 — `next` 로 이동',
                    content: {
                        'application/json': {
                            schema: envelope({ type: 'object', required: ['next'], properties: { next: { type: 'string' } } })
                        }
                    }
                },
                '400': failureResponse('유효성 검사 실패 — 기준 나이보다 어리면 details.reason 은 GUARDIAN_EMAIL_REQUIRED. 가입 확인은 남아 있어 고쳐 다시 낼 수 있음'),
                '404': failureResponse('진행 중인 가입이 없음(만료, 이미 마침, 다른 창에서 새로 시작함)'),
                '409': failureResponse('이 이메일의 계정에 같은 제공자의 다른 신원이 연결돼 있음'),
                '429': failureResponse('요청 과다 (authLimiter)')
            }
        }
    },
    '/api/auth/mobile/exchange': {
        post: {
            tags: ['Auth'],
            summary: '모바일 exchange code → 토큰 교환',
            description: 'OAuth 콜백(`?client=ios`)이 app scheme 으로 전달한 일회성 코드(TTL 60s)를 access/refresh token 으로 교환합니다. 응답은 body 전용 — 쿠키 미설정 (앱은 Keychain 저장). 코드는 소비 즉시 무효화(재사용 불가). 사전 인증 POST 이므로 CSRF 부트스트랩 필요.',
            security: [],
            requestBody: {
                required: true,
                content: {
                    'application/json': {
                        schema: {
                            type: 'object',
                            required: ['code'],
                            properties: {
                                code: { type: 'string', pattern: '^[0-9a-f]{64}$', description: '일회성 hex 코드 (64자)' }
                            }
                        }
                    }
                }
            },
            responses: {
                '200': {
                    description: '교환 성공',
                    content: {
                        'application/json': {
                            schema: envelope({
                                type: 'object',
                                required: ['token', 'refreshToken', 'user'],
                                properties: {
                                    token: { type: 'string', description: 'JWT access token' },
                                    refreshToken: { type: 'string', description: 'refresh token (Keychain 저장)' },
                                    user: { $ref: '#/components/schemas/PublicUser' }
                                }
                            })
                        }
                    }
                },
                '400': failureResponse('코드 형식 오류'),
                '401': failureResponse('유효하지 않거나 만료/재사용된 코드'),
                '429': failureResponse('요청 과다 (authLimiter)')
            }
        }
    },
    '/api/csrf-token': {
        get: {
            tags: ['Auth'],
            summary: 'CSRF 토큰 발급 (Double-Submit 부트스트랩)',
            description: 'non-HttpOnly 쿠키와 응답 body 로 CSRF 토큰을 발급합니다. 이후 사전 인증 mutating 요청에 쿠키 + `X-CSRF-Token` 헤더를 함께 보냅니다. ⚠️ 이 응답은 envelope 미적용 raw JSON 입니다.',
            security: [],
            responses: {
                '200': {
                    description: '발급 성공 (envelope 미적용)',
                    content: {
                        'application/json': {
                            schema: {
                                type: 'object',
                                required: ['token'],
                                properties: { token: { type: 'string' } }
                            }
                        }
                    }
                }
            }
        }
    }
};
