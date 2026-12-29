/**
 * 승인 요청의 "보이는 사본" 가림 — PURE.
 *
 * 승인 행의 인자·미리보기는 승인함에 그대로 보이고, 이관·에스컬레이션하면 다른 조직원이 본다.
 * 실행은 체크포인트의 원래 호출에서 오고 호출 결속은 원래 인자의 해시(args_hash)라, 사본을 가려도
 * 실행·재시작 이어받기에는 영향이 없다(테스트가 고정).
 *
 * - 비밀을 뜻하는 키의 값: 키 이름을 낱말로 나눠 판정한다(`isSecretArgKey`). 스텝 기록의 조각 일치보다 좁다 —
 *   사용자가 읽고 결정하는 사본이라 `keywords`·`max_tokens`·브라우저 `key: "Enter"` 는 보여야 한다.
 * - 그 밖의 문자열 값에 섞인 자격증명(셸 명령·파일 본문): `utils/redact` 의 값 패턴.
 * - 질문 도구(ask_human·mcp_elicit)는 키를 가리지 않는다 — 입력 양식의 필드 이름이 민감 키와 겹쳐 양식이 깨진다.
 *
 * @module services/task-sandbox/approval-redact
 */
import { maskSensitiveKeys } from '../agent-task/tool-args';
import { redactSecrets } from '../../utils/redact';
import { HITL_ALWAYS_WAIT_TOOLS } from '../../config/tool-policy';
import { APPROVAL_REDACT_STORED_ARGS, APPROVAL_SECRET_KEY_WORDS as W } from '../../config/agent-task-approval';

const has = (list: readonly string[], word: string) => list.includes(word);

function isKeyboardKey(value: unknown): boolean {
    return typeof value === 'string' && value.length > 0
        && value.split('+').every((part) => part.length === 1 || /^f\d{1,2}$/i.test(part) || has(W.keyboardKeys, part.toLowerCase()));
}

/** PURE: 승인 저장본에서 이 키의 값을 가릴지 — 낱말 경계(스네이크·케밥·카멜)로 나눠 비밀을 뜻하는 낱말일 때만. */
export function isSecretArgKey(key: string, value: unknown): boolean {
    const words = (key.match(/[A-Z]+(?![a-z])|[A-Z]?[a-z]+|\d+/g) ?? []).map((w) => w.toLowerCase());
    if (words.some((w) => has(W.exact, w) || W.stems.some((stem) => w.includes(stem)))) return true;
    const others = (word: string) => words.filter((w) => w !== word);
    if (words.includes('session') && (words.length === 1 || others('session').some((w) => has(W.sessionWith, w)))) return true;
    const token = words.find((w) => w === 'tokens' || w.endsWith('token'));
    if (token && !others(token).some((w) => has(W.tokenPlain, w)) && typeof value !== 'number' && typeof value !== 'boolean') return true;
    const keyWord = words.find((w) => w === 'key' || w === 'keys');
    if (keyWord && !others(keyWord).some((w) => has(W.keyPlain, w))) return !(words.length === 1 && isKeyboardKey(value));
    return false;
}

function redactStrings(value: unknown): unknown {
    if (typeof value === 'string') return redactSecrets(value);
    if (Array.isArray(value)) return value.map(redactStrings);
    if (value && typeof value === 'object') {
        // 이름도 값과 같은 길로 본다. 가린 이름이 겹치면 번호를 붙여 인자가 하나도 빠지지 않게 한다.
        const used = new Set<string>();
        const last = new Map<string, number>();
        return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => {
            const shown = redactSecrets(k);
            let name = shown;
            let n = last.get(shown) ?? 1;
            while (used.has(name)) name = `${shown} (${++n})`;
            last.set(shown, n);
            used.add(name);
            return [name, redactStrings(v)];
        }));
    }
    return value;
}

/** 승인함에 보일 인자 사본. 원래 객체는 바꾸지 않는다. 가림에 실패하면 원문 대신 표식만 남긴다(fail-closed). */
export function redactApprovalArgs(toolName: string, args: Record<string, unknown>): Record<string, unknown> {
    if (!APPROVAL_REDACT_STORED_ARGS) return args;
    try {
        const keyed = HITL_ALWAYS_WAIT_TOOLS.has(toolName) ? args : maskSensitiveKeys(args, isSecretArgKey);
        return redactStrings(keyed) as Record<string, unknown>;
    } catch {
        return { _redacted: true };
    }
}

/** 승인 카드 미리보기(diff·절차 본문)에 섞인 자격증명 값 가림. */
export function redactApprovalPreview(preview: string | undefined): string | undefined {
    return preview && APPROVAL_REDACT_STORED_ARGS ? redactSecrets(preview) : preview;
}
