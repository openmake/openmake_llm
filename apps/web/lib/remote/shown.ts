/**
 * 물음에서 보일 것의 틀(규격 5.1). 이것이 전부다.
 */
import { text } from './bytes';
import { readJson } from './json';
import type { Ask } from './messages';

export interface Shown {
    v: 1;
    id: number;
    title: string;
    body: string;
    command: { text: string; notes: string[]; skill: string | null; folder: string; sandbox: true; sandboxNote: string } | null;
    detail: { notes: string[]; lines: string[]; blocks: { mark: string; text: string }[] } | null;
}

type Is = (x: unknown) => boolean;
const isString: Is = (x) => typeof x === 'string';
const orNull = (is: Is): Is => (x) => x === null || is(x);
const listOf = (is: Is): Is => (x) => Array.isArray(x) && x.every(is);
/** 칸이 딱 이것뿐인 객체 */
const only = (fields: Record<string, Is>): Is => (x) =>
    typeof x === 'object' && x !== null && !Array.isArray(x)
    && Object.keys(x).length === Object.keys(fields).length
    && Object.entries(fields).every(([name, is]) => is((x as Record<string, unknown>)[name]));

const isCommand = only({
    text: isString, notes: listOf(isString), skill: orNull(isString), folder: isString,
    // 명령의 원격 허락은 샌드박스가 켜진 PC 에서만 된다(규격 5.4) — 꺼졌다는 명령은 폰에서 답할 물음이 아니다
    sandbox: (x) => x === true, sandboxNote: isString,
});
const isDetail = only({
    notes: listOf(isString), lines: listOf(isString), blocks: listOf(only({ mark: isString, text: isString })),
});

/** 그릴 것. 틀과 한 칸이라도 다르면 `null` 이고, 그때는 단추를 내지 않는다("PC 에서 답하세요") */
export function readShown(ask: Ask): Shown | null {
    let x: unknown;
    try {
        x = readJson(text(ask.shown, 'shown'), true);
    } catch {
        return null;
    }
    const fits = only({
        v: (v) => v === 1, id: (id) => id === ask.id, title: isString, body: isString,
        command: orNull(isCommand), detail: orNull(isDetail),
    })(x);
    const shown = x as Shown;
    return fits && (shown.command === null) !== (shown.detail === null) ? shown : null;
}
