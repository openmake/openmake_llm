/**
 * 살아 있는 API 키인지 — 레이트 리미터가 그 키의 몫을 따로 줄지 정하는 데만 쓴다. **인증이 아니다**(인증은 api-key-auth 가 요청마다 한다).
 *
 * 리미터는 인증보다 앞에서 돈다. 형식만 보고 키마다 몫을 주면, 로그인하지 않은 쪽이 요청마다 지어낸 키를 실어 한도를 끝없이 늘린다.
 * 그래서 처음 보는 키는 해시로 한 번 찾아보고 결과를 잠깐 기억한다. 지어낸 키를 계속 바꾸면 그때마다 DB 를 읽게 되므로,
 * 한 IP 가 모르는 키를 많이 보내면 남은 창 동안은 찾아보지 않는다.
 *
 * @module middlewares/known-api-key
 */
import { hashApiKey, isValidApiKeyFormat } from '../auth/api-key-utils';
import { API_KEY_LOOKUP } from '../config/rate-limits';
import { getUnifiedDatabase } from '../data/models/unified-database';
import { createLogger } from '../utils/logger';

const logger = createLogger('KnownApiKey');

/** 해시 → 결과. 같은 키를 한꺼번에 보내도 한 번만 찾게 약속을 그대로 둔다 */
const found = new Map<string, { known: Promise<boolean>; until: number }>();
/** IP → 이번 창에 모르는 것으로 나온(또는 찾는 중인) 키의 수 */
const misses = new Map<string, { count: number; until: number }>();

/** 가장 오래된 것부터 비워 크기를 묶는다 */
function put<T>(map: Map<string, T>, key: string, value: T): void {
    map.delete(key);
    map.set(key, value);
    if (map.size > API_KEY_LOOKUP.MAX_ENTRIES) map.delete(map.keys().next().value as string);
}

async function lookUp(keyHash: string): Promise<boolean> {
    const key = await getUnifiedDatabase().getApiKeyByHash(keyHash); // 꺼진 키는 나오지 않는다
    return !!key && !(key.expires_at && new Date(key.expires_at) < new Date());
}

/** 살아 있는 키면 true. 모르는 키·찾아볼 수 없을 때는 false — 부르는 쪽은 IP 로 센다. */
export async function isKnownApiKey(plainKey: string, ip: string): Promise<boolean> {
    if (!isValidApiKeyFormat(plainKey)) return false;
    const now = Date.now();
    let keyHash: string;
    try { keyHash = hashApiKey(plainKey); } catch { return false; } // 운영에 pepper 가 없다 — 인증도 같은 까닭으로 실패한다
    const seen = found.get(keyHash);
    if (seen && seen.until > now) return seen.known;

    const last = misses.get(ip);
    const miss = last && last.until > now ? last : { count: 0, until: now + API_KEY_LOOKUP.TTL_MS };
    if (miss.count >= API_KEY_LOOKUP.UNKNOWN_PER_IP) return false;
    miss.count++;
    put(misses, ip, miss);

    const known = lookUp(keyHash).catch((e: unknown) => {
        found.delete(keyHash); // 장애를 "모르는 키" 로 기억하지 않는다
        logger.warn(`API 키를 찾아보지 못해 IP 로 센다: ${e instanceof Error ? e.message : String(e)}`);
        return false;
    });
    put(found, keyHash, { known, until: now + API_KEY_LOOKUP.TTL_MS });
    if (await known) miss.count--;
    return known;
}

/** 시험 전용 */
export function resetKnownApiKeysForTests(): void {
    found.clear();
    misses.clear();
}
