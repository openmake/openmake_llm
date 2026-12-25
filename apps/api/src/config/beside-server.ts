/**
 * 돌고 있는 서버 옆에서 따로 뜬 프로세스인가 — 서버와 같은 DB·docker 를 쓰는 RSI 평가 명령이 자신을 이렇게 표시한다.
 *
 * 이 프로세스는 서버의 것을 정리하지 않고, 서버도 이 프로세스의 것을 정리하지 못한다.
 * - DB 에 붙기만 한다(data/models/schema-initializer). 스키마를 다시 적용하면 서버가 쓰는 중인 테이블을 잠근다. 끊긴 작업의 정리는 표시와 관계없이 서버만 한다(data/models/interrupted-work).
 * - 작업 컨테이너의 이름이 다르다(services/task-sandbox/sandbox). 서버는 부팅할 때 제 이름의 컨테이너를 모두 지운다 — 재는 사이에 서버가
 *   다시 뜨면 도는 케이스의 컨테이너가 사라져 모델의 실패로 적힌다. 서버의 동시 실행 자리도 차지하지 않는다.
 *
 * 환경 변수로 두지 않는다 — 서버의 .env 에 잘못 적히면 서버가 제 정리를 하지 않는다.
 *
 * @module config/beside-server
 */
let beside = false;

/** 서버의 모듈을 부르기 전에 부른다. 되돌리지 않는다 */
export function runBesideServer(): void {
    beside = true;
}

export const isBesideServer = (): boolean => beside;
