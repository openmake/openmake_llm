/**
 * 적어 둔 환경변수 값 중 실제 값이 아닌 것을 입력 칸으로 바꾼다. 순수 함수.
 *
 * @module install/env-inputs
 */
import { EXAMPLE_ENV_VALUE_RE, SECRET_ENV_KEY_RE } from '../config/install-source';
import { usesExpandablePluginVar } from '../runtime-ports/plugin-path-vars';
import type { UserConfigEntry } from '../tool-contract/env-placeholder';

export interface EnvInputs {
    /** 입력 칸은 `${user_config.이름}` */
    env: Record<string, string>;
    userConfig: Record<string, UserConfigEntry>;
}

const isSecret = (key: string): boolean => SECRET_ENV_KEY_RE.test(key);
const isExample = (value: string): boolean => EXAMPLE_ENV_VALUE_RE.test(value.trim()) && !usesExpandablePluginVar([value]);

/**
 * 채울 값이 하나로 정해질 때만 꼭 필요한 값으로 본다 — 접속 키가 하나면 그것, 키가 없으면 하나뿐인 빈 자리.
 * 여럿이면(서비스마다 하나씩 적은 예시일 수 있어) 어느 것이 필요한지 정하지 않는다.
 */
function toInputs(env: Record<string, string>, isInput: (key: string) => boolean, isSensitive: (key: string) => boolean): EnvInputs {
    const keys = Object.keys(env).filter(isInput);
    const secrets = keys.filter(isSecret);
    const [only, ...others] = secrets.length > 0 ? secrets : keys;
    return {
        env: { ...env, ...Object.fromEntries(keys.map((k) => [k, `\${user_config.${k}}`])) },
        userConfig: Object.fromEntries(keys.map((k) => [k, { title: k, sensitive: isSensitive(k), required: k === only && others.length === 0 }])),
    };
}

/** 문서에 적힌 값 — 비밀 값 자리는 모두 예시로 본다 */
export const documentedEnv = (env: Record<string, string> = {}): EnvInputs => toInputs(env, (k) => isSecret(k) || isExample(env[k]), isSecret);

/** 사용자가 붙여 넣은 값 — 예시로 보이지 않으면 실제 값이고, 무엇을 넣을지 모르므로 모두 비밀로 다룬다 */
export const pastedEnv = (env: Record<string, string> = {}): EnvInputs => toInputs(env, (k) => isExample(env[k]), () => true);
