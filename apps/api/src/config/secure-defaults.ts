/**
 * W3 secure/stable-by-default — 안전장치 기본값은 ON 이고, `NODE_ENV` 가 development·test 일 때만 완화한다.
 *
 * 종전에는 production 일 때만 ON 이라, NODE_ENV 를 빠뜨리거나 staging 처럼 다른 이름을 쓴 서버가 조용히 완화된 채 떴다.
 * 모르는 환경은 운영으로 본다(utils/token-crypto·config/env.schema 의 시크릿 강제와 같은 방식).
 *
 * 명시한 `'true'`/`'false'`(대소문자·공백 무시)는 언제나 우선하고, 그 밖(미설정·빈 문자열·다른 값)은
 * 완화 환경이면 devDefault, 아니면 secureDefault 를 따른다. NODE_ENV 는 호출 시점에 읽는다.
 * 보안에 걸린 환경 판정(시크릿 강제·쿠키·CORS·pepper·API 문서·블랙리스트)은 모두 isRelaxedEnv 를 쓴다 — `=== 'production'` 으로 비교하지 않는다.
 *
 * @module config/secure-defaults
 */

/** 안전장치 기본값을 완화하는 환경 — 여기 없는 값(미설정 포함)은 모두 운영으로 본다. */
const RELAXED_ENVS: ReadonlySet<string> = new Set(['development', 'test']);

/** NODE_ENV 가 비었을 때 설정에 채우는 값 — 모르는 환경은 운영으로 본다 */
export const UNSET_NODE_ENV = 'production';

/** 설정 검사로 부팅을 멈출 때 덧붙이는 안내 — 로컬 개발에서 NODE_ENV 를 빠뜨린 경우의 할 일 */
export const RELAXED_ENV_HINT =
    'NODE_ENV 가 development·test 가 아니면(비어 있어도) 운영으로 보고 검사합니다. 로컬 개발이면 .env 에 NODE_ENV=development 를 적으세요.';

/** 안전장치 기본값을 완화하는 환경인가 — `NODE_ENV` 가 development·test. 읽어 둔 설정으로 판정할 때는 그 값을 넘긴다. */
export function isRelaxedEnv(nodeEnv: string = process.env.NODE_ENV ?? ''): boolean {
    return RELAXED_ENVS.has(nodeEnv);
}

/**
 * `NODE_ENV === 'production'` 을 명시했는가 — 되돌릴 수 없는 삭제(보존 정리)처럼 모르는 환경에서 켜지면 안 되는 기본값에만 쓴다.
 * 안전장치 기본값의 판정은 isRelaxedEnv 다.
 */
export function isProductionEnv(): boolean {
    return process.env.NODE_ENV === 'production';
}

/** env 불리언 — 명시 true/false 우선, 아니면 완화 환경은 devDefault·그 밖은 secureDefault. */
export function boolEnvDefault(raw: string | undefined, secureDefault: boolean, devDefault = false): boolean {
    const value = raw?.trim().toLowerCase();
    if (value === 'true') return true;
    if (value === 'false') return false;
    return isRelaxedEnv() ? devDefault : secureDefault;
}
