/**
 * 맺은 연결 — 두 방향의 잠그기와 차례(규격 4절).
 */
import { type Bytes, KIND, RemoteError } from './bytes';
import type { Lane } from './keys';
import { readToPhone, type ToDesk, type ToPhone, writeToDesk } from './messages';

/**
 * 폰이 쥔, 맺은 연결. **어느 함수든 실패하면 이 연결은 끝이다** — 두 방향의 열쇠를 모두 버리고, 그 뒤로는 언제나 실패한다.
 * 부르는 쪽은 소켓을 닫는다. 지금 올 차례의 메시지인지(규격 3.6)는 부르는 쪽이 본다.
 *
 * 방향마다 한 번에 하나씩 한다. 여러 곳에서 불러도 부른 차례대로 번호를 잡고, 그 차례대로 끝난다.
 */
export class PhoneSession {
    private line: Record<'sends' | 'opens', Promise<unknown>> = { sends: Promise.resolve(), opens: Promise.resolve() };

    constructor(
        private lanes: { sends: Lane; opens: Lane } | null,
        /** 이 연결의 이름표. 비밀이 아니고, 열쇠로 쓰지 않는다 */
        readonly conn: Bytes,
        /** PC 의 신원 공개 키. 짝짓기가 끝나면 저장한다 */
        readonly desk: Bytes,
        /** 보일 여섯 자리. 다시 이은 연결에는 없다 */
        readonly digits: string | null,
    ) {}

    /** PC 에 보낼 묶음. 끝난 차례대로 소켓에 넣는다 */
    tell(message: ToDesk): Promise<Bytes> {
        return this.inLine('sends', async (lane) => lane.seal(KIND.sealed, await writeToDesk(message)));
    }

    /** PC 의 묶음을 풀어 읽는다. 풀렸어도 읽을 수 없는 글이면 끝이다 */
    hear(data: Uint8Array): Promise<ToPhone> {
        const received = data.slice();
        return this.inLine('opens', async (lane) => readToPhone(await lane.open(KIND.sealed, received)));
    }

    close(): void {
        this.lanes = null;
    }

    get closed(): boolean {
        return this.lanes === null;
    }

    private inLine<T>(way: 'sends' | 'opens', work: (lane: Lane) => Promise<T>): Promise<T> {
        const turn = this.line[way].then(async () => {
            try {
                if (!this.lanes) throw new RemoteError('spent');
                const got = await work(this.lanes[way]);
                // 그 사이에 다른 방향이 어긋났으면 이것도 쓰지 않는다
                if (this.closed) throw new RemoteError('spent');
                return got;
            } catch (e) {
                this.close();
                throw e instanceof RemoteError ? e : new RemoteError('crypto');
            }
        });
        this.line[way] = turn.catch(() => undefined);
        return turn;
    }
}
