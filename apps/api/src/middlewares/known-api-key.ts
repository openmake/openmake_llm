/**
 * 살아 있는 API 키인지 — 레이트 리미터가 그 키의 몫을 따로 줄지 정하는 데만 쓴다. **인증이 아니다**(인증은 api-key-auth 가 요청마다 한다).
 *
 * 리미터는 인증보다 앞에서 돈다. 형식만 보고 키마다 몫을 주면, 로그인하지 않은 쪽이 요청마다 지어낸 키를 실어 한도를 끝없이 늘린다.
 * 그래서 처음 보는 키는 해시로 한 번 찾아보고 결과를 잠깐 기억한다. 지어낸 키를 계속 바꾸면 그때마다 DB 를 읽게 되므로,
 * 한 IP 가 모르는 키를 많이 보내면 남은 창 동안은 그 IP 의 모르는 키를 찾아보지 않는다.
 *
 * 정상 키는 그 몫을 지어낸 키와 다투지 않는다 — 다투면 같은 IP(회사 망·프록시)의 한 사람이 지어낸 키 몇 개로 그 IP 의 모든 키 사용자를
 * IP 의 몫으로 떨어뜨린다. 찾아보기 전에는 둘을 가릴 수 없으므로, 처음 보는 키가 오면 살아 있는 키의 목록을 통째로 읽어 둔다(TTL_MS 에 한 번 —
 * 지어낸 키가 아무리 많아도 그 한 번이고, 읽지 못하면 LIST_RETRY_MS 뒤에 다시 읽는다). 그래서 재시작한 직후나 다른 워커가 받은 키도 목록에 있으면 몫과 상관없이 확인한다.
 * 목록을 읽은 뒤 만든 키는 다음 목록까지, 살아 있는 키가 목록의 크기(MAX_ENTRIES)를 넘어 거기 들지 못한 키는 한 번 확인될 때까지 이 몫을 쓴다.
 *
 * @module middlewares/known-api-key
 */
import { hashApiKey, isValidApiKeyFormat } from '../auth/api-key-utils';
import { API_KEY_LOOKUP } from '../config/rate-limits';
import { getUnifiedDatabase } from '../data/models/unified-database';
import { createLogger } from '../utils/logger';

const logger = createLogger('KnownApiKey');

type Outcome = 'live' | 'unknown' | 'error';
/** 해시 → 결과. 같은 키를 한꺼번에 보내도 한 번만 찾게 약속을 그대로 둔다 */
const found = new Map<string, { outcome: Promise<Outcome>; until: number }>();
/** 하나씩 찾아 살아 있던 키의 해시 — DB 가 확인한 것만 들어가므로 밖에서 채울 수 없다. 다시 확인해 죽었으면 뺀다 */
const confirmed = new Map<string, true>();
/** 살아 있는 키의 목록(해시) — confirmed 와 따로 둔다. 한데 넣으면 키가 많은 설치에서 목록을 읽을 때마다 목록에 들지 못한 키의 확인이 밀려난다 */
let listed: ReadonlySet<string> = new Set();
/** 그 목록을 읽는 일 — 한꺼번에 와도 한 번만 */
let listing: { done: Promise<void>; until: number } | undefined;
/** IP → 이번 창에 모르는 것으로 나온 키의 수와, 지금 찾는 중인 것 */
interface IpLookups { unknown: number; looking: Set<Promise<Outcome>>; until: number }
const lookups = new Map<string, IpLookups>();

/** 가장 오래된 것부터 비워 크기를 묶는다 */
function put<T>(map: Map<string, T>, key: string, value: T): void {
    map.delete(key);
    map.set(key, value);
    if (map.size > API_KEY_LOOKUP.MAX_ENTRIES) map.delete(map.keys().next().value as string);
}

/** 아직 쓸 수 있는 앞선 결과 */
function remembered(keyHash: string): Promise<Outcome> | undefined {
    const seen = found.get(keyHash);
    return seen && seen.until > Date.now() ? seen.outcome : undefined;
}

async function askDatabase(keyHash: string): Promise<Outcome> {
    try {
        const key = await getUnifiedDatabase().getApiKeyByHash(keyHash); // 꺼진 키는 나오지 않는다
        const live = !!key && !(key.expires_at && new Date(key.expires_at) < new Date());
        if (live) put(confirmed, keyHash, true); else confirmed.delete(keyHash); // 목록(listed)에서는 다음에 읽을 때 빠진다
        return live ? 'live' : 'unknown';
    } catch (e) {
        found.delete(keyHash); // 장애를 "모르는 키" 로 기억하지 않는다
        logger.warn(`API 키를 찾아보지 못해 IP 로 센다: ${e instanceof Error ? e.message : String(e)}`);
        return 'error';
    }
}

/** 해시로 찾고 결과를 잠깐 기억한다. */
function lookUp(keyHash: string): Promise<Outcome> {
    const outcome = Promise.resolve().then(() => askDatabase(keyHash)); // 기억에 넣은 뒤에 시작한다 — 바로 실패해도 지워지게
    put(found, keyHash, { outcome, until: Date.now() + API_KEY_LOOKUP.TTL_MS });
    return outcome;
}

/** 살아 있는 키의 목록을 읽어 둔다. 넘치면 최근에 쓴 것부터 든다. */
async function readLiveKeys(): Promise<void> {
    listed = new Set(await getUnifiedDatabase().listLiveApiKeyHashes(API_KEY_LOOKUP.MAX_ENTRIES));
}

/** 살아 있다고 DB 가 알려 준 적이 있는 키 — 조회 몫과 상관없이 다시 확인한다 */
const seenLive = (keyHash: string): boolean => confirmed.has(keyHash) || listed.has(keyHash);

function liveKeysRead(): Promise<void> {
    if (listing && listing.until > Date.now()) return listing.done;
    const mine = { done: Promise.resolve(), until: Date.now() + API_KEY_LOOKUP.TTL_MS };
    mine.done = mine.done.then(readLiveKeys).catch((e) => {
        // 실패해도 바로 다시 읽지 않는다 — 조회가 계속 실패하는 동안 처음 보는 키마다 목록을 읽게 된다
        mine.until = Date.now() + API_KEY_LOOKUP.LIST_RETRY_MS;
        logger.warn(`살아 있는 API 키 목록을 읽지 못했다: ${e instanceof Error ? e.message : String(e)}`);
    });
    listing = mine;
    return mine.done;
}

/** 이 IP 의 이번 창 */
function lookupsOf(ip: string): IpLookups {
    const last = lookups.get(ip);
    if (last && last.until > Date.now()) return last;
    const fresh: IpLookups = { unknown: 0, looking: new Set(), until: Date.now() + API_KEY_LOOKUP.TTL_MS };
    put(lookups, ip, fresh);
    return fresh;
}

/** 목록에도 없는 키 — 모르는 것으로 나온 키가 IP 의 몫을 채웠으면 찾지 않는다. 살아 있는 키와 장애는 몫을 쓰지 않는다. */
async function lookUpWithin(keyHash: string, ip: string): Promise<Outcome> {
    const mine = lookupsOf(ip);
    // 찾는 중인 것까지 더하면 몫을 넘길 수 있으면 하나가 끝나기를 기다린다 — 정상 키가 한꺼번에 처음 와도 IP 로 떨어지지 않는다
    while (mine.unknown < API_KEY_LOOKUP.UNKNOWN_PER_IP && mine.unknown + mine.looking.size >= API_KEY_LOOKUP.UNKNOWN_PER_IP) {
        if (await Promise.race(mine.looking) === 'error') return 'error'; // 장애면 줄을 세우지 않는다
    }
    if (mine.unknown >= API_KEY_LOOKUP.UNKNOWN_PER_IP) return 'unknown';
    const already = remembered(keyHash); // 기다리는 동안 같은 키를 다른 요청이 찾았다
    if (already) return already;
    const looking = lookUp(keyHash).then((outcome) => {
        if (outcome === 'unknown') mine.unknown++;
        mine.looking.delete(looking);
        return outcome;
    });
    mine.looking.add(looking);
    return looking;
}

/** 살아 있는 키면 true. 모르는 키·찾아볼 수 없을 때는 false — 부르는 쪽은 IP 로 센다. */
export async function isKnownApiKey(plainKey: string, ip: string): Promise<boolean> {
    if (!isValidApiKeyFormat(plainKey)) return false;
    let keyHash: string;
    try { keyHash = hashApiKey(plainKey); } catch { return false; } // 운영에 pepper 가 없다 — 인증도 같은 까닭으로 실패한다
    const already = remembered(keyHash);
    if (already) return await already === 'live';
    if (!seenLive(keyHash)) await liveKeysRead();
    // 목록을 기다리는 동안 다른 요청이 찾았을 수 있다
    return await (remembered(keyHash) ?? (seenLive(keyHash) ? lookUp(keyHash) : lookUpWithin(keyHash, ip))) === 'live';
}

/** 시험 전용 */
export function resetKnownApiKeysForTests(): void {
    found.clear();
    confirmed.clear();
    listed = new Set();
    listing = undefined;
    lookups.clear();
}
