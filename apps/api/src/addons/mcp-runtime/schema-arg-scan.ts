/**
 * 도구의 입력 스키마에 어떤 이름의 글 인자가 있는지 본다 — 인자 검사(tool-execution-guard 의 detectDangerousArgsDeep)가 보는 자리와 같다:
 * 안쪽 객체까지, 배열 원소는 부모 속성 이름으로. 스키마는 서버가 쓴 글이라 모양도 크기도 믿지 않는다. 확정할 수 없거나 예산을 다 쓰면 'maybe' 다.
 *
 * @module addons/mcp-runtime/schema-arg-scan
 */
import { MCP_TOOL_LISTING } from '../../config/mcp-tool-listing';

/** yes 는 그 이름의 글 인자가 있다, maybe 는 스키마만으로는 모른다 */
export type ArgPresence = 'yes' | 'maybe' | 'no';

/** 훑을 수 있는 양 — 도구 목록 하나가 함께 쓴다. spots 는 대기열에 넣는 자리, chars 는 속성 이름과 참조의 글자 */
export interface ScanBudget { spots: number; chars: number }
export const newScanBudget = (): ScanBudget => ({ spots: MCP_TOOL_LISTING.SCHEMA_SCAN_MAX_SPOTS, chars: MCP_TOOL_LISTING.SCHEMA_SCAN_MAX_CHARS });

type Schema = Record<string, unknown>;
/** 볼 자리 하나 — named 는 찾는 이름 아래의 값, part 는 다른 조건과 함께 걸리는 조각(allOf 등)이라 혼자서는 열린 모양으로 보지 않는다 */
type Spot = { schema: unknown; named: boolean; part: boolean };

class BudgetSpent extends Error {}

const isRecord = (v: unknown): v is Schema => !!v && typeof v === 'object' && !Array.isArray(v);
const given = (v: unknown): boolean => v !== undefined && !(Array.isArray(v) && v.length === 0);

/** 쓰기 전에 남은 양과 견준다 — 모자라면 하나도 보지 않고 끝낸다 */
function take(budget: ScanBudget, of: keyof ScanBudget, n: number): void {
    if (n > budget[of]) {
        budget.spots = budget.chars = 0;
        throw new BudgetSpent();
    }
    budget[of] -= n;
}

/** `#/…` 참조가 가리키는 스키마 — 이 스키마 안에 없으면 undefined. 한 마디씩 따라가 없는 마디에서 멈춘다 */
function resolveLocal(root: unknown, ref: unknown, budget: ScanBudget): unknown {
    if (ref === '#') return root;
    if (typeof ref !== 'string' || !ref.startsWith('#/')) return undefined;
    take(budget, 'chars', ref.length);
    let at: unknown = root;
    for (let from = 2; from <= ref.length;) {
        const slash = ref.indexOf('/', from);
        const to = slash < 0 ? ref.length : slash;
        let key = ref.slice(from, to);
        try { key = decodeURIComponent(key); } catch { /* 이스케이프가 아니다 — 적힌 대로 찾는다 */ }
        key = key.replace(/~1/g, '/').replace(/~0/g, '~');
        if (at === null || typeof at !== 'object' || !Object.hasOwn(at, key)) return undefined;
        at = (at as Schema)[key];
        from = to + 1;
    }
    return at;
}

function scan(root: Schema, match: RegExp, budget: ScanBudget): ArgPresence {
    const seen = [0, 1, 2, 3].map(() => new Set<unknown>()); // 같은 자리를 같은 처지로 다시 보지 않는다 — 돌고 도는 참조도 끝난다
    const spots: Spot[] = [];
    const push = (schema: unknown, named: boolean, part: boolean): void => {
        if (schema === undefined) return;
        take(budget, 'spots', 1);
        spots.push({ schema, named, part });
    };
    /** 스키마 하나 또는 배열 */
    const pushAll = (v: unknown, named: boolean, part: boolean): void => {
        if (!Array.isArray(v)) return push(v, named, part);
        if (v.length > budget.spots) take(budget, 'spots', v.length);
        for (const one of v) push(one, named, part);
    };
    /** 이름마다 스키마가 있는 객체 — 키를 하나씩 본다 */
    const pushValues = (v: unknown, named: (key: string) => boolean, part: boolean): void => {
        if (!isRecord(v)) return;
        for (const key in v) if (Object.hasOwn(v, key)) push(v[key], named(key), part);
    };
    const isNamed = (key: string): boolean => {
        take(budget, 'chars', key.length);
        return match.test(key);
    };

    let maybe = false;
    push(root, false, true);
    for (let spot = spots.pop(); spot; spot = spots.pop()) {
        const { named, part } = spot;
        if (spot.schema === false) continue;
        const s = spot.schema === true ? {} : spot.schema;
        if (!isRecord(s)) { maybe = true; continue; }
        const done = seen[(named ? 1 : 0) + (part ? 2 : 0)];
        if (done.has(s)) continue;
        done.add(s);

        if (Array.isArray(s.type)) take(budget, 'spots', s.type.length);
        const is = (type: string): boolean => (Array.isArray(s.type) ? s.type.includes(type) : s.type === type);
        const refs = [s.$ref, s.$dynamicRef, s.$recursiveRef];
        const composed = [...refs, s.anyOf, s.oneOf, s.allOf, s.if, s.then, s.else].some(given);
        const untyped = !given(s.type) && !composed && s.properties === undefined && s.items === undefined;
        if (named && (is('string') || untyped)) return 'yes';

        // 안을 밝히지 않은 객체·배열·아무 값 — 찾는 이름의 인자가 들어올 수 있다
        const openObject = is('object') && s.properties === undefined && s.additionalProperties !== false;
        const openArray = is('array') && s.items === undefined && s.prefixItems === undefined;
        if (!part && !composed && s.enum === undefined && s.const === undefined && (openObject || openArray || untyped)) maybe = true;
        // 이름을 정해 두지 않은 속성
        if (isRecord(s.patternProperties) || isRecord(s.additionalProperties) || isRecord(s.unevaluatedProperties)) maybe = true;

        pushValues(s.properties, isNamed, false);
        pushValues(s.patternProperties, () => false, false);
        for (const v of [s.additionalProperties, s.unevaluatedProperties]) if (isRecord(v)) push(v, false, false);
        for (const v of [s.items, s.prefixItems, s.additionalItems]) pushAll(v, named, false);
        for (const v of [s.anyOf, s.oneOf]) pushAll(v, named, part);
        for (const v of [s.allOf, s.if, s.then, s.else]) pushAll(v, named, true);
        pushValues(s.dependentSchemas, () => named, true);
        for (const ref of refs) {
            if (ref === undefined) continue;
            const target = resolveLocal(root, ref, budget);
            if (target === undefined) maybe = true;
            else push(target, named, part);
        }
    }
    return maybe ? 'maybe' : 'no';
}

/** 이름이 match 에 맞고 글을 받는 인자가 있는가. 예산을 다 쓰면 남은 양을 0 으로 만들고 'maybe' 다 */
export function scanForArg(root: unknown, match: RegExp, budget: ScanBudget = newScanBudget()): ArgPresence {
    if (!isRecord(root)) return 'no';
    try {
        return scan(root, match, budget);
    } catch (e) {
        if (e instanceof BudgetSpent) return 'maybe';
        throw e;
    }
}
