/**
 * JSON 글 읽기 — PC 쪽(openmake_code 의 crates/omk-remote/src/json.rs)이 받는 것만 받는다.
 *
 * `JSON.parse` 가 더 너그러운 곳을 글에서 직접 본다: 묻힌 깊이, 홀로 남은 대리 글자, 같은 칸이 두 번 나온 객체(앞의 값은 읽은 값에
 * 남지 않는다), 수의 범위와 적은 꼴.
 *
 * 수는 정수로 적은 것만 받는다(규격 11.1): ±(2^53-1) 안이고, 소수점도 지수도 없고, `-0` 도 아니다. 나머지(`1.5`, `1e3`, `1.0`)는
 * 거절한다. 언어마다 소수를 읽는 법이 조금씩 달라, 받아들이면 같은 글이 두 쪽에서 다르게 읽힐 수 있다.
 */
import { ID_MAX, isText, need, RemoteError } from './bytes';

/** serde_json 이 들어가는 깊이 */
const DEPTH_MAX = 127;
const NUMBER = /-?[\d.eE+-]+/y;

/**
 * 글 하나를 값 하나로 읽는다. `exact` 면 칸이 정해진 틀을 읽는 것이고, 같은 칸이 두 번 나온 객체도 거절한다.
 */
export function readJson(said: string, exact = false): unknown {
    let value: unknown;
    try {
        value = JSON.parse(said);
    } catch {
        throw new RemoteError('json');
    }
    look(said, exact);
    return value;
}

/** 이미 JSON 인 글을 앞에서부터 본다 */
function look(said: string, exact: boolean): void {
    /** 들어온 괄호마다 하나. 객체면 나온 칸의 이름, 배열이면 null */
    const inside: (Set<string> | null)[] = [];
    let isName = false;
    for (let at = 0; at < said.length; at++) {
        const c = said[at];
        if (c === '{' || c === '[') {
            inside.push(c === '{' ? new Set() : null);
            need(inside.length <= DEPTH_MAX, 'json');
            isName = c === '{';
        } else if (c === '}' || c === ']') {
            inside.pop();
            isName = false;
        } else if (c === ',') {
            isName = !!inside.at(-1);
        } else if (c === '"') {
            const from = at++;
            while (said[at] !== '"') at += said[at] === '\\' ? 2 : 1;
            const text: string = JSON.parse(said.slice(from, at + 1));
            need(isText(text), 'json');
            if (!isName) continue;
            isName = false;
            const names = inside.at(-1);
            need(!exact || !names?.has(text), 'json');
            names?.add(text);
        } else if (c === '-' || (c >= '0' && c <= '9')) {
            NUMBER.lastIndex = at;
            const digits = NUMBER.exec(said)?.[0] ?? '';
            need(/^(0|-?[1-9]\d*)$/.test(digits) && Math.abs(Number(digits)) <= ID_MAX, 'json');
            at += digits.length - 1;
        }
    }
}

/** 보낼 JSON. 실제로 나갈 글을 읽어 본다. `NaN` 처럼 글로 적으면 말없이 바뀌는 수도 거절한다 */
export function writeJson(value: unknown): string {
    let said: string | undefined;
    try {
        said = JSON.stringify(value, (_name, x: unknown) => {
            need(typeof x !== 'number' || Number.isFinite(x), 'json');
            return x;
        });
    } catch {
        throw new RemoteError('json');
    }
    need(said !== undefined, 'json');
    readJson(said);
    return said;
}
