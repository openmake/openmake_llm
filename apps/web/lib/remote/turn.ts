/**
 * 맺은 뒤의 차례 — 지금 올 수 있는 것과 보낼 수 있는 것(규격 3.6). 표에 없는 것은 거절한다.
 */
import { need, same } from './bytes';
import { SAYS, type ToPhone } from './messages';

type State =
    /** 짝짓기: 숫자를 보이고 있다 → 등록하라고 했다 → 등록한 것을 보냈다 → 새 방을 받았다 → 저장했다고 했다 */
    | { at: 'digits' | 'made' | 'paired' | 'over' }
    | { at: 'enroll'; n: Uint8Array }
    /** 다시 잇기: 첫 말을 기다린다 → 열렸거나 잠겼다 */
    | { at: 'first' | 'open' }
    /** `n` 은 아직 답하지 않은 것. 답했으면 null 이고, 그때만 열릴 수 있다 */
    | { at: 'locked'; n: Uint8Array | null };

const WHEN_OPEN: readonly number[] = [SAYS.json, SAYS.drawn, SAYS.approve, SAYS.deny];

export class Turn {
    private now: State;

    constructor(isPairing: boolean) {
        this.now = { at: isPairing ? 'digits' : 'first' };
    }

    /** PC 에게서 온 것이 지금 올 차례인가. 그러면 다음으로 간다 */
    heard(m: ToPhone): void {
        const next = this.after(m);
        need(next !== null, 'turn');
        this.now = next;
    }

    /** 적은 것(`writeToDesk`)이 지금 보낼 차례인가. 그러면 다음으로 간다 */
    telling(said: Uint8Array): void {
        const { now } = this;
        const kind = said[0];
        /** ENROLLED 와 UNLOCK 의 `n` */
        const n = said.subarray(1, 33);
        switch (now.at) {
            case 'enroll':
                need(kind === SAYS.enrolled && same(n, now.n), 'turn');
                this.now = { at: 'made' };
                return;
            case 'paired':
                need(kind === SAYS.paired_ok, 'turn');
                this.now = { at: 'over' };
                return;
            case 'locked':
                need(kind === SAYS.unlock && now.n !== null && same(n, now.n), 'turn');
                this.now = { at: 'locked', n: null };
                return;
            default:
                need(now.at === 'open' && WHEN_OPEN.includes(kind), 'turn');
        }
    }

    private after(m: ToPhone): State | null {
        const { now } = this;
        switch (m.kind) {
            case 'enroll': return now.at === 'digits' ? { at: 'enroll', n: m.n.slice() } : null;
            case 'paired': return now.at === 'made' ? { at: 'paired' } : null;
            case 'ready': return now.at === 'first' || (now.at === 'locked' && now.n === null) ? { at: 'open' } : null;
            case 'locked': {
                const locks = now.at === 'first' || now.at === 'open' || (now.at === 'locked' && now.n === null);
                return locks ? { at: 'locked', n: m.n.slice() } : null;
            }
            default: return now.at === 'open' ? now : null;
        }
    }
}
