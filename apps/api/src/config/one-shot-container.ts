/**
 * 일회성 컨테이너(`docker run --rm` 으로 한 번 돌리고 버리는 것)의 이름·라벨·정리 상수.
 *
 * docker CLI 를 죽여도 컨테이너는 남는다 — 시간 초과 때 이름으로 지우고, 서버가 그 전에 죽었으면 라벨로 찾아 지운다.
 * 정리 대상은 라벨로만 고른다. 작업 샌드박스·MCP 서버 컨테이너는 오래 사는 것이 정상이라 이미지로 고르면 안 된다.
 *
 * @module config/one-shot-container
 */
export const ONE_SHOT_CONTAINER = {
    NAME_PREFIX: 'omk-oneshot-',
    /** 정리 대상 표시 라벨(key=value) */
    ROLE_LABEL: 'openmake.role=one-shot',
    /** 이 시각(epoch ms)이 지나면 살아 있을 이유가 없다는 라벨 — 같은 docker 를 쓰는 다른 서버의 실행 중 컨테이너를 지우지 않는 기준 */
    DEADLINE_LABEL_KEY: 'openmake.oneshot.deadline',
    /** 실행 시간 제한 뒤 정리가 끝날 때까지 주는 여유 */
    DEADLINE_GRACE_MS: 60_000,
    /** 제거를 시도하는 횟수·간격 — CLI 를 죽인 순간 생성 요청이 처리되고 있었으면 첫 제거 때는 아직 없다 */
    REMOVE_ATTEMPTS: 2,
    REMOVE_RETRY_MS: 500,
    DOCKER_TIMEOUT_MS: 15_000,
    /** 기한 지난 컨테이너 정리 주기 — 부팅 때 한 번 돌고 이 간격으로 다시 돈다 */
    SWEEP_INTERVAL_MS: 10 * 60_000,
} as const;
