/**
 * ============================================================
 * 원격 화면 중계의 방 — 누가 어느 자리에 앉았고 무엇을 넘기는가
 * ============================================================
 * 소켓과 HTTP 를 모른다(socket.ts 가 붙인다). 상태는 메모리에만 있고, PC 가 떠나면 방도 없어진다.
 *
 * 묶음의 틀: 판(u8 = 1) ‖ 종류(u8) ‖ 길이(u32 BE) ‖ 몸통. 중계는 이 앞머리와 크기만 읽는다.
 * 모르는 것은 넘기지 않고 끊는다. 닫기로 한 연결은 그 자리에서 방에서 빠지고, 뒤에 온 것은 보지 않는다.
 *
 * @module remote-relay/rooms
 */
import { createHash } from 'crypto';
import { REMOTE_RELAY as LIMITS, RELAY_CLOSE } from '../config/remote-relay';
import { createLogger } from '../utils/logger';

const log = createLogger('RemoteRelay');

const VERSION = 1;
const HEADER_BYTES = 6;
const ROOM_BYTES = 16;
const JOIN = 0x80;
const PEER = 0x81;
const DROP = 0x82;
/** 끝에서 끝으로 가는 종류. 이것만 넘긴다 */
const CARRIED: ReadonlySet<number> = new Set([0x01, 0x02, 0x03, 0x04, 0x10]);

/** 연결 하나의 바깥쪽. 어느 것도 던지지 않고, 부르는 동안 Rooms 를 되부르지 않는다 */
export interface Wire {
    send(frame: Buffer): void;
    /** 번호를 알리고 닫는다 */
    close(code: number): void;
    /** 알리지 않고 바로 끊는다 */
    cut(): void;
    ping(): void;
    /** 보냈지만 아직 나가지 않은 바이트 */
    pending(): number;
}

export interface Desk {
    userId: string;
    apiKeyId: string;
    expiresAtMs: number | null;
}

/** 붙은 연결 하나. desk 가 있으면 PC, 없으면 폰이다. 폰에 대해 아는 것은 소켓뿐이다 */
export interface Link {
    readonly wire: Wire;
    readonly desk: Desk | null;
    room: Room | null;
    gone: boolean;
    alive: boolean;
    deadline: ReturnType<typeof setTimeout> | null;
}

/** 지난 WINDOW_MS 동안 한 방향으로 받은 것 */
interface Flow {
    recent: { at: number; bytes: number }[];
    total: number;
}

interface Room {
    /** 방의 값의 SHA-256. 방의 값 자체는 들고 있지 않는다 */
    readonly key: string;
    readonly desk: Link;
    phone: Link | null;
    readonly openedAt: number;
    readonly fromDesk: Flow;
    /** 폰이 바뀌어도 이어서 센다 */
    readonly fromPhone: Flow;
}

function frame(kind: number, body: readonly number[]): Buffer {
    const head = Buffer.alloc(HEADER_BYTES);
    head[0] = VERSION;
    head[1] = kind;
    head.writeUInt32BE(body.length, 2);
    return Buffer.concat([head, Buffer.from(body)]);
}

const PEER_HERE = frame(PEER, [1]);
const PEER_AWAY = frame(PEER, [0]);

/** 이 묶음을 받아도 되는가. 되면 센다 */
function admit(flow: Flow, bytes: number): boolean {
    const now = Date.now();
    const from = now - LIMITS.WINDOW_MS;
    flow.recent = flow.recent.filter((r) => r.at > from);
    const used = flow.recent.reduce((n, r) => n + r.bytes, 0);
    if (flow.recent.length >= LIMITS.WINDOW_FRAMES || used + bytes > LIMITS.WINDOW_BYTES) return false;
    flow.recent.push({ at: now, bytes });
    flow.total += bytes;
    return true;
}

/** PC 의 키가 만료됐는가 */
const hasExpired = ({ desk }: Link): boolean => desk?.expiresAtMs != null && desk.expiresAtMs <= Date.now();

export class Rooms {
    private readonly links = new Set<Link>();
    private readonly rooms = new Map<string, Room>();
    private readonly byUser = new Map<string, Room>();
    /** 주소마다 폰이 붙은 때. 마지막으로 붙은 지 오래된 주소가 앞에 있다 */
    private readonly phonesFrom = new Map<string, number[]>();
    /** 그 주소들을 더 크게 묶은 것마다 폰이 붙은 때. 차례와 지우는 때가 위와 같아 수도 위를 넘지 않는다 */
    private readonly phonesFromNetwork = new Map<string, number[]>();
    private tick: ReturnType<typeof setInterval> | null = null;

    /** 이 주소와, 그것을 더 크게 묶은 것에서 폰이 더 붙어도 되는가. 되면 센다 */
    admitPhone(address: string, network: string = address): boolean {
        this.forgetAddresses();
        const now = Date.now();
        const recentOf = (times: number[] = []) => times.filter((at) => at > now - LIMITS.ADDRESS_WINDOW_MS);
        const recent = recentOf(this.phonesFrom.get(address));
        const nearby = recentOf(this.phonesFromNetwork.get(network));
        if (recent.length >= LIMITS.ADDRESS_JOINS || nearby.length >= LIMITS.NETWORK_JOINS) return false;
        // 아직 세고 있는 주소를 밀어내지 않는다. 밀려나면 그 주소는 처음부터 다시 센다.
        if (recent.length === 0 && this.phonesFrom.size >= LIMITS.ADDRESSES) return false;
        for (const [map, key, times] of [[this.phonesFrom, address, recent], [this.phonesFromNetwork, network, nearby]] as const) {
            map.delete(key);
            map.set(key, [...times, now]);
        }
        this.keepTicking();
        return true;
    }

    /** 마지막으로 붙은 지 ADDRESS_WINDOW_MS 가 지난 주소를 지운다 */
    private forgetAddresses(): void {
        const from = Date.now() - LIMITS.ADDRESS_WINDOW_MS;
        for (const map of [this.phonesFrom, this.phonesFromNetwork]) {
            for (const [key, times] of map) {
                if (times[times.length - 1] > from) break;
                map.delete(key);
            }
        }
    }

    /** 이 사용자의 PC 가운데 아직 방이 없는 것의 수 */
    unjoined(userId: string): number {
        let n = 0;
        for (const { desk, room } of this.links) if (desk?.userId === userId && !room) n++;
        return n;
    }

    /** 새로 붙은 연결. 첫 묶음으로 JOIN 을 보내야 한다 */
    add(wire: Wire, desk: Desk | null): Link {
        const link: Link = { wire, desk, room: null, gone: false, alive: true, deadline: null };
        this.links.add(link);
        this.expect(link, LIMITS.JOIN_MS);
        this.keepTicking();
        return link;
    }

    receive(link: Link, data: Buffer, isBinary: boolean): void {
        if (link.gone) return;
        // 만료는 sweep 도 보지만 그사이에 온 것은 여기서 막는다. 폰이 보낸 것이면 받을 PC 의 키를 본다
        const desk = link.desk ? link : link.room?.desk;
        if (desk && hasExpired(desk)) return this.end(desk, RELAY_CLOSE.REVOKED);
        if (data.length > LIMITS.MAX_FRAME_BYTES) return this.end(link, RELAY_CLOSE.FRAME_TOO_BIG);
        if (!isBinary || data.length < HEADER_BYTES || data[0] !== VERSION
            || data.readUInt32BE(2) !== data.length - HEADER_BYTES) {
            return this.end(link, RELAY_CLOSE.BAD_FRAME);
        }
        const kind = data[1];
        const room = link.room;
        if (!room) {
            if (kind !== JOIN || data.length !== HEADER_BYTES + ROOM_BYTES) return this.end(link, RELAY_CLOSE.BAD_FRAME);
            return this.join(link, createHash('sha256').update(data.subarray(HEADER_BYTES)).digest('hex'));
        }
        if (!admit(link.desk ? room.fromDesk : room.fromPhone, data.length)) return this.end(link, RELAY_CLOSE.TOO_MANY);
        if (kind === DROP && link.desk && data.length === HEADER_BYTES) {
            if (room.phone) this.end(room.phone, RELAY_CLOSE.SEAT_LOST);
            return;
        }
        if (!CARRIED.has(kind)) return this.end(link, RELAY_CLOSE.BAD_FRAME);
        if (!link.desk) this.clearDeadline(link);
        const to = link.desk ? room.phone : room.desk;
        if (!to) return this.send(link, PEER_AWAY);
        this.send(to, data);
    }

    /** 보내는 길은 이것 하나다. 밀린 것은 쌓아 두지 않는다 — 닫는 글도 밀린 것 뒤에 서므로 바로 끊는다 */
    private send(to: Link, data: Buffer): void {
        if (to.gone) return;
        if (to.wire.pending() + data.length > LIMITS.MAX_PENDING_BYTES) return this.end(to, null);
        to.wire.send(data);
    }

    /** 소켓이 이미 닫는 중이다 */
    closing(link: Link): void {
        if (!link.gone) this.end(link, RELAY_CLOSE.BAD_FRAME);
    }

    /** 소켓이 닫혔다 */
    left(link: Link): void {
        if (!link.gone) this.end(link, null);
    }

    /** 이 키로 붙은 PC 를 닫는다 */
    endKey(apiKeyId: string): void {
        this.endDesks((desk) => desk.apiKeyId === apiKeyId);
    }

    /** 이 사용자의 PC 를 닫는다 */
    endUser(userId: string): void {
        this.endDesks((desk) => desk.userId === userId);
    }

    setKeyExpiry(apiKeyId: string, expiresAtMs: number | null): void {
        for (const { desk } of this.links) if (desk?.apiKeyId === apiKeyId) desk.expiresAtMs = expiresAtMs;
    }

    /** 모두 닫고 아무것도 남기지 않는다 */
    endAll(): void {
        for (const link of [...this.links]) if (!link.gone) this.end(link, RELAY_CLOSE.SHUTDOWN, RELAY_CLOSE.SHUTDOWN);
        this.phonesFrom.clear();
        this.phonesFromNetwork.clear();
        this.stopTickingIfIdle();
    }

    /** 남아 있는 것의 수(시험과 점검용) */
    size(): { links: number; rooms: number; users: number; addresses: number; networks: number; ticking: boolean } {
        return {
            links: this.links.size,
            rooms: this.rooms.size,
            users: this.byUser.size,
            addresses: this.phonesFrom.size,
            networks: this.phonesFromNetwork.size,
            ticking: this.tick !== null,
        };
    }

    private join(link: Link, key: string): void {
        const room = this.rooms.get(key);
        if (!link.desk) {
            if (!room) return this.end(link, RELAY_CLOSE.NO_ROOM);
            if (room.phone) this.end(room.phone, RELAY_CLOSE.SEAT_LOST);
            // 앞 폰이 떠난 것을 알리다 PC 가 끊겼으면 방도 없다
            if (room.desk.gone) return this.end(link, RELAY_CLOSE.NO_ROOM);
            link.room = room;
            room.phone = link;
            this.expect(link, LIMITS.FIRST_FRAME_MS);
            this.send(room.desk, PEER_HERE);
            this.send(link, PEER_HERE);
            return;
        }
        const { userId } = link.desk;
        if (room && room.desk.desk?.userId !== userId) return this.end(link, RELAY_CLOSE.ROOM_TAKEN);
        const before = this.byUser.get(userId);
        if (before) this.end(before.desk, RELAY_CLOSE.SEAT_LOST);
        const opened: Room = {
            key,
            desk: link,
            phone: null,
            openedAt: Date.now(),
            fromDesk: { recent: [], total: 0 },
            fromPhone: { recent: [], total: 0 },
        };
        this.clearDeadline(link);
        link.room = opened;
        this.rooms.set(key, opened);
        this.byUser.set(userId, opened);
        log.info(`방 열림: userId=${userId}, room=${key.slice(0, 8)}`);
    }

    /** 연결을 끝낸다. code 가 null 이면 알리지 않고 끊는다. PC 가 끝나면 방도 끝나고, 앉아 있던 폰은 phoneCode 로 닫는다 */
    private end(link: Link, code: number | null, phoneCode: number = RELAY_CLOSE.NO_ROOM): void {
        link.gone = true;
        this.clearDeadline(link);
        this.links.delete(link);
        const room = link.room;
        link.room = null;
        if (room && link.desk) {
            this.rooms.delete(room.key);
            this.byUser.delete(link.desk.userId);
            log.info(`방 닫힘: userId=${link.desk.userId}, room=${room.key.slice(0, 8)}, `
                + `fromDesk=${room.fromDesk.total}, fromPhone=${room.fromPhone.total}, ms=${Date.now() - room.openedAt}`);
            const phone = room.phone;
            room.phone = null;
            if (phone) {
                phone.room = null;
                this.send(phone, PEER_AWAY);
                if (!phone.gone) this.end(phone, phoneCode);
            }
        } else if (room) {
            room.phone = null;
            this.send(room.desk, PEER_AWAY);
        }
        if (code === null) link.wire.cut();
        else link.wire.close(code);
        this.stopTickingIfIdle();
    }

    private endDesks(match: (desk: Desk) => boolean): void {
        for (const link of [...this.links]) {
            if (!link.gone && link.desk && match(link.desk)) this.end(link, RELAY_CLOSE.REVOKED);
        }
    }

    private expect(link: Link, ms: number): void {
        this.clearDeadline(link);
        link.deadline = setTimeout(() => this.end(link, RELAY_CLOSE.TOO_LATE), ms);
    }

    private clearDeadline(link: Link): void {
        if (link.deadline) clearTimeout(link.deadline);
        link.deadline = null;
    }

    private keepTicking(): void {
        this.tick ??= setInterval(() => this.sweep(), LIMITS.TICK_MS);
    }

    private stopTickingIfIdle(): void {
        if (!this.tick || this.links.size > 0 || this.phonesFrom.size > 0) return;
        clearInterval(this.tick);
        this.tick = null;
    }

    private sweep(): void {
        for (const link of [...this.links]) {
            if (link.gone) continue;
            if (hasExpired(link)) {
                this.end(link, RELAY_CLOSE.REVOKED);
            } else if (!link.alive) {
                this.end(link, null);
            } else {
                link.alive = false;
                link.wire.ping();
            }
        }
        this.forgetAddresses();
        this.stopTickingIfIdle();
    }
}
