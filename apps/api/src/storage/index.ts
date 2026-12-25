/**
 * Key-Value Store 팩토리 (Stage 2-H3 Phase 1.2).
 *
 * STORAGE_BACKEND 환경변수 기반 디스패치.
 * - memory (기본): MemoryStore — 단일 인스턴스 in-memory
 * - redis: RedisStore — Phase 4에서 추가 예정
 *
 * 싱글톤으로 관리하여 동일 프로세스 내 모든 호출자가 같은 인스턴스 공유.
 * 테스트에서는 resetKeyValueStoreForTests()로 리셋 가능.
 *
 * @module storage
 */

import { KeyValueStore } from './types';
import { MemoryStore } from './memory-store';
import { RedisStore } from './redis-store';
import { getConfig } from '../config';
import { isBesideServer } from '../config/beside-server';

let cachedInstance: KeyValueStore | null = null;

/**
 * STORAGE_BACKEND 설정에 따라 KeyValueStore 싱글톤 인스턴스 반환.
 * Rate limiter / OAuth state 등 공용 저장이 필요한 서브시스템이 호출.
 * 서버 옆에서 도는 평가(config/beside-server)는 설정과 관계없이 메모리를 쓴다 — 서버와 나눠 쓰면 평가의 요청이 사용자의 한도 계산에 섞인다.
 */
export function getKeyValueStore(): KeyValueStore {
    if (cachedInstance) return cachedInstance;

    const cfg = getConfig();
    switch (isBesideServer() ? 'memory' : cfg.storageBackend) {
        case 'memory':
            cachedInstance = new MemoryStore();
            return cachedInstance;
        case 'redis':
            if (!cfg.redisUrl) {
                throw new Error('REDIS_URL is required when STORAGE_BACKEND=redis');
            }
            cachedInstance = new RedisStore(cfg.redisUrl);
            return cachedInstance;
        default:
            throw new Error(`Unknown STORAGE_BACKEND: ${cfg.storageBackend}`);
    }
}

/**
 * 서버 종료 때 공용 저장소의 연결을 닫는다(boot/graceful-shutdown 의 한 단계).
 * Redis 백엔드만 연결을 갖는다 — 메모리 백엔드이거나 저장소가 만들어진 적이 없으면 아무 일도 하지 않는다
 * (닫으려고 새로 연결하지 않는다). 닫은 인스턴스는 그대로 둔다: 비우면 종료 중 늦게 온 호출이 연결을 새로 연다.
 */
export async function closeKeyValueStore(): Promise<void> {
    if (cachedInstance instanceof RedisStore) await cachedInstance.close();
}

/**
 * 테스트 전용: 싱글톤 리셋. Production 코드에서 호출 금지.
 * mock된 getConfig가 다른 값을 반환하도록 바꾼 직후 사용.
 */
export function resetKeyValueStoreForTests(): void {
    cachedInstance = null;
}
