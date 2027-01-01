/**
 * 원격 화면 중계(remote-relay)의 설정과 상한.
 *
 * 중계는 PC 와 폰 사이의 잠긴 묶음을 읽지 않고 나르기만 한다. 기본은 꺼짐이다.
 *
 * @module config/remote-relay
 */
export const REMOTE_RELAY = {
    /** 켜져 있을 때만 이 경로에 붙을 수 있다 */
    ENABLED: process.env.REMOTE_RELAY_ENABLED === 'true',
    /** 중계만 쓰는 웹소켓 경로. 글자 그대로 견준다 */
    PATH: '/api/remote/ws',
    /** 묶음 하나의 크기(앞머리 6바이트까지) */
    MAX_FRAME_BYTES: 262_144,
    /** 방향마다 WINDOW_MS 동안 받는 묶음의 수와 바이트 */
    WINDOW_MS: 10_000,
    WINDOW_FRAMES: 100,
    WINDOW_BYTES: 8 * 1024 * 1024,
    /** 받는 쪽에 밀려 있어도 되는 바이트 */
    MAX_PENDING_BYTES: 4 * 1024 * 1024,
    /** 붙은 뒤 JOIN 까지, 폰의 JOIN 뒤 첫 묶음까지 */
    JOIN_MS: 5_000,
    FIRST_FRAME_MS: 10_000,
    /** PC 가 키의 확인을 기다리는 때 */
    CHECK_MS: 5_000,
    /** 함께 도는 키 확인의 수(모두, 한 주소). 기다리던 연결이 떠나도 DB 조회와 그 확인이 남긴 기록의 저장이 끝날 때까지 센다 */
    CHECKS: 16,
    CHECKS_PER_ADDRESS: 4,
    /** 확인 하나가 도는 동안 적어 두는, 그사이 바뀐 키와 계정의 수. 넘으면 그 확인을 그만두고 다시 오게 한다 */
    CHANGED_IDS: 1_000,
    /** 한 사용자의 PC 가 JOIN 없이 붙어 있을 수 있는 수 */
    UNJOINED_PER_USER: 4,
    /** 한 사용자의 PC 가운데 소켓이 닫히는 중인 것. 넘으면 기다리지 않고 끊는다 */
    CLOSING_PER_USER: 4,
    /** 한 주소에서 폰이 붙는 수 */
    ADDRESS_WINDOW_MS: 60_000,
    ADDRESS_JOINS: 30,
    /** 같은 때 동안 IPv6 의 `/48` 하나에서 폰이 붙는 수. PHONES_UNSEATED 보다 작아 한 곳이 자리를 다 채우지 못한다 */
    NETWORK_JOINS: 120,
    /** 붙는 수를 세어 두는 주소의 수. 지난 기록을 지우고도 가득 차 있으면 새 주소를 받지 않는다 */
    ADDRESSES: 10_000,
    /** 방에 앉지 않은 폰의 소켓(JOIN 전이거나 닫히는 중)의 수. 닫히는 중인 것을 끊고도 가득 차 있으면 새 폰을 받지 않는다 */
    PHONES_UNSEATED: 128,
    /** 그 가운데 한 주소에서 JOIN 을 기다리는 것의 수 */
    PHONES_UNSEATED_PER_ADDRESS: 4,
    /** 살아 있는지 묻고, 만료된 키와 지난 기록을 치우는 주기 */
    TICK_MS: 30_000,
    /** 닫자고 한 뒤 상대가 답하지 않으면 소켓을 끊기까지 */
    CLOSE_GRACE_MS: 5_000,
} as const;

/** 닫는 번호 */
export const RELAY_CLOSE = {
    /** 서버가 내려간다 */
    SHUTDOWN: 1001,
    /** 키나 계정이 더는 유효하지 않다 */
    REVOKED: 1008,
    /** 틀에 맞지 않거나 차례가 어긋난 묶음 */
    BAD_FRAME: 4400,
    /** 다른 계정이 쓰는 방 */
    ROOM_TAKEN: 4403,
    /** 그런 방이 없다. 방이 끝난 때도 같다 */
    NO_ROOM: 4404,
    /** 정한 때 안에 묶음이 오지 않았다 */
    TOO_LATE: 4408,
    /** 다른 소켓이 자리에 앉았거나 PC 가 자리를 비웠다 */
    SEAT_LOST: 4409,
    FRAME_TOO_BIG: 4413,
    TOO_MANY: 4429,
} as const;
