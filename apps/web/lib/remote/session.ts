/**
 * 맺은 연결 — 두 방향의 잠그기와 차례(규격 4절).
 */
import { type Bytes, KIND, RemoteError, type Secrets } from './bytes';
import type { Lane } from './keys';
import { plainOf, readToPhone, type ToDesk, type ToPhone, writeToDesk } from './messages';
import { Turn } from './turn';

/**
 * 폰이 쥔, 맺은 연결. **어느 함수든 실패하면 이 연결은 끝이다** — 두 방향의 열쇠를 모두 버리고, 그 뒤로는 언제나 실패한다.
 * 부르는 쪽은 소켓을 닫는다. 지금 오거나 보낼 차례가 아닌 메시지(규격 3.6)도 실패다.
 *
 * 두 방향이 한 줄에 선다. 부른 차례대로 하나씩 하고, 차례(`Turn`)는 앞의 것이 다 끝난 뒤에만 옮긴다 —
 * 먼저 온 묶음을 푸는 동안 부른 `tell` 은 그것을 읽은 뒤의 차례로 본다.
 */
export class PhoneSession {
    private line: Promise<unknown> = Promise.resolve();
    private readonly turn: Turn;

    constructor(
        private lanes: { sends: Lane; opens: Lane } | null,
        /** 두 열쇠까지, 이 연결의 비밀 모두 */
        private readonly secrets: Secrets,
        /** 이 연결의 이름표. 비밀이 아니고, 열쇠로 쓰지 않는다 */
        readonly conn: Bytes,
        /** PC 의 신원 공개 키. 짝짓기가 끝나면 저장한다 */
        readonly desk: Bytes,
        /** 보일 여섯 자리. 다시 이은 연결에는 없다 */
        readonly digits: string | null,
    ) {
        this.turn = new Turn(digits !== null);
    }

    /** PC 에 보낼 묶음. 끝난 차례대로 소켓에 넣는다. 부른 그 자리에서 적은 바이트를 보고, 그것을 잠근다 */
    tell(message: ToDesk): Promise<Bytes> {
        return this.inLine(() => writeToDesk(message), async ({ sends }, said) => {
            this.turn.telling(said);
            return sends.seal(KIND.sealed, await plainOf(said));
        });
    }

    /** PC 의 묶음을 풀어 읽는다. 풀렸어도 읽을 수 없는 글이거나 올 차례가 아니면 끝이다 */
    hear(data: Uint8Array): Promise<ToPhone> {
        return this.inLine(() => data.slice(), async ({ opens }, received) => {
            const message = readToPhone(await opens.open(KIND.sealed, received));
            this.turn.heard(message);
            return message;
        });
    }

    close(): void {
        this.lanes = null;
        this.secrets.close();
    }

    get closed(): boolean {
        return this.lanes === null;
    }

    /**
     * 먼저 줄에 자리를 잡는다. `first` 는 그다음 부른 그 자리에서 값을 적어 두는 것이고, `work` 는 앞의 것이 끝난 뒤에 한다.
     * `first` 가 어긋난 것도 제 차례가 와야 어긋난다 — 앞에 선 것을 끊지 않는다.
     */
    private inLine<A, T>(first: () => A, work: (lanes: { sends: Lane; opens: Lane }, got: A) => Promise<T>): Promise<T> {
        const before = this.line;
        let leave = () => undefined as void;
        this.line = new Promise<void>((done) => { leave = done; });
        const got = (async () => first())();
        got.catch(() => undefined);
        return this.orClose(async () => {
            await before;
            const made = await work(this.needOpen(), await got);
            // 그 사이에 닫았으면 쓰지 않는다
            this.needOpen();
            return made;
        }).finally(leave);
    }

    private needOpen(): { sends: Lane; opens: Lane } {
        if (!this.lanes) throw new RemoteError('spent');
        return this.lanes;
    }

    /** 무엇이 어긋나든 두 방향을 함께 닫는다 */
    private async orClose<T>(work: () => Promise<T>): Promise<T> {
        try {
            return await work();
        } catch (e) {
            this.close();
            throw e instanceof RemoteError ? e : new RemoteError('crypto');
        }
    }
}
