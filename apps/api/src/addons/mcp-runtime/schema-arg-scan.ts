/**
 * 도구의 입력 스키마에 어떤 이름의 글 인자가 있는지 본다 — 인자 검사(tool-execution-guard 의 detectDangerousArgsDeep)가 보는 자리와 같다:
 * 안쪽 객체까지, 배열 원소는 부모 속성 이름으로. 스키마는 서버가 쓴 글이라 모양을 믿지 않고, 확정할 수 없으면 'maybe' 다.
 *
 * @module addons/mcp-runtime/schema-arg-scan
 */
import { MCP_TOOL_LISTING } from '../../config/mcp-tool-listing';

/** yes 는 그 이름의 글 인자가 있다, maybe 는 스키마만으로는 모른다 */
export type ArgPresence = 'yes' | 'maybe' | 'no';

type Schema = Record<string, unknown>;
/** 볼 자리 하나 — named 는 찾는 이름 아래의 값, part 는 다른 조건과 함께 걸리는 조각(allOf 등)이라 혼자서는 열린 모양으로 보지 않는다 */
type Spot = { schema: unknown; named: boolean; part: boolean };

const isRecord = (v: unknown): v is Schema => !!v && typeof v === 'object' && !Array.isArray(v);
const list = (v: unknown): unknown[] => (v === undefined ? [] : Array.isArray(v) ? v : [v]);
const values = (v: unknown): unknown[] => (isRecord(v) ? Object.values(v) : []);

/** `#/…` 참조가 가리키는 스키마 — 이 스키마 안에 없으면 undefined */
function resolveLocal(root: unknown, ref: unknown): unknown {
    if (ref === '#') return root;
    if (typeof ref !== 'string' || !ref.startsWith('#/')) return undefined;
    let at: unknown = root;
    for (const raw of ref.slice(2).split('/')) {
        let key = raw;
        try { key = decodeURIComponent(raw); } catch { /* 이스케이프가 아니다 — 적힌 대로 찾는다 */ }
        key = key.replace(/~1/g, '/').replace(/~0/g, '~');
        if (at === null || typeof at !== 'object' || !Object.hasOwn(at, key)) return undefined;
        at = (at as Schema)[key];
    }
    return at;
}

/** PURE: 이름이 match 에 맞고 글을 받는 인자가 있는가 */
export function scanForArg(root: unknown, match: RegExp, maxSpots: number = MCP_TOOL_LISTING.SCHEMA_SCAN_MAX_SPOTS): ArgPresence {
    if (!isRecord(root)) return 'no';
    const seen = [0, 1, 2, 3].map(() => new Set<unknown>()); // 같은 자리를 같은 처지로 다시 보지 않는다 — 돌고 도는 참조도 끝난다
    const spots: Spot[] = [{ schema: root, named: false, part: true }];
    let maybe = false;
    for (let n = 0; spots.length > 0; n++) {
        if (n >= maxSpots) return 'maybe';
        const { schema: given, named, part } = spots.pop()!;
        if (given === false) continue;
        const s = given === true ? {} : given;
        if (!isRecord(s)) { maybe = true; continue; }
        const done = seen[(named ? 1 : 0) + (part ? 2 : 0)];
        if (done.has(s)) continue;
        done.add(s);

        const types = list(s.type);
        const fixed = s.enum !== undefined || s.const !== undefined;
        const refs = [s.$ref, s.$dynamicRef, s.$recursiveRef].filter((r) => r !== undefined);
        const shapes = [s.anyOf, s.oneOf].flatMap(list);
        const parts = [s.allOf, s.if, s.then, s.else].flatMap(list).concat(values(s.dependentSchemas));
        const untyped = types.length === 0 && refs.length + shapes.length + parts.length === 0 && s.properties === undefined && s.items === undefined;
        if (named && (types.includes('string') || untyped)) return 'yes';

        // 안을 밝히지 않은 객체·배열·아무 값 — 찾는 이름의 인자가 들어올 수 있다
        const openObject = types.includes('object') && s.properties === undefined && s.additionalProperties !== false;
        const openArray = types.includes('array') && s.items === undefined && s.prefixItems === undefined;
        if (!part && !fixed && refs.length + shapes.length + parts.length === 0 && (openObject || openArray || untyped)) maybe = true;
        // 이름을 정해 두지 않은 속성
        if (isRecord(s.patternProperties) || isRecord(s.additionalProperties) || isRecord(s.unevaluatedProperties)) maybe = true;

        if (isRecord(s.properties)) for (const [k, v] of Object.entries(s.properties)) spots.push({ schema: v, named: match.test(k), part: false });
        for (const v of [...values(s.patternProperties), ...[s.additionalProperties, s.unevaluatedProperties].filter(isRecord)]) spots.push({ schema: v, named: false, part: false });
        for (const v of [s.items, s.prefixItems, s.additionalItems].flatMap(list)) spots.push({ schema: v, named, part: false });
        for (const v of shapes) spots.push({ schema: v, named, part });
        for (const v of parts) spots.push({ schema: v, named, part: true });
        for (const r of refs) {
            const target = resolveLocal(root, r);
            if (target === undefined) maybe = true;
            else spots.push({ schema: target, named, part });
        }
    }
    return maybe ? 'maybe' : 'no';
}
