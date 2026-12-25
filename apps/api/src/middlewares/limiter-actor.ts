/**
 * 레이트 리미터가 한 요청을 누구의 몫으로 셀지 정한다.
 *
 * @module middlewares/limiter-actor
 */
import { createHash } from 'crypto';
import type { Request } from 'express';
import { extractApiKey } from './api-key-auth';
import { isKnownApiKey } from './known-api-key';

/**
 * 액터 키 — "이 요청을 누구 몫으로 셀 것인가". JWT 사용자 > API key(X-API-Key 또는 Bearer omk_live_ — Discord 봇·OpenAI SDK 는 Bearer 가 표준) > IP 순.
 * **API key 를 IP 로 세면 안 된다**: 프록시 뒤에서는 CLI·데스크톱 클라이언트가 사이트 전체 트래픽과 한 버킷을 쓰게 되어, 남의 요청 때문에 429 를 맞는다(실측). 키 원문은 넣지 않고 해시 앞부분만 쓴다.
 * 살아 있는 키만 자기 버킷을 갖는다(known-api-key) — 지어낸 키를 바꿔 가며 버킷을 늘리지 못하게. 모르는 키는 IP 로 센다. API 키와 무관한 리미터는 `apiKeyActor:false` 로 둔다.
 */
export async function resolveActorKey(req: Request, userId: string | null, ip: string, apiKeyActor: boolean): Promise<string> {
    if (userId) return `user:${userId}`;
    if (apiKeyActor) {
        const apiKey = extractApiKey(req);
        // 앞에서 이미 인증한 요청(req.apiKeyRecord)은 다시 찾지 않는다
        if (apiKey && (req.apiKeyRecord || await isKnownApiKey(apiKey, ip))) return `key:${createHash('sha256').update(apiKey).digest('hex').slice(0, 16)}`;
    }
    return `ip:${ip}`;
}
