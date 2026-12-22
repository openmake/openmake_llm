/**
 * 터미널 질문 — 한 번에 대화 하나, 한 줄은 한 질문의 답만 된다.
 *
 * 셸 실행 확인(브리지가 부른다)과 서버 승인 대기(폴링이 부른다)는 따로 돈다. 저마다 readline 을 열면 둘이 함께 떠 `y` 한 줄이
 * 두 질문의 답이 된다. 그래서 앞 대화가 끝난 뒤에 다음을 보이고, 질문이 뜨기 전에 친 글은 버린다 — 보지 못한 것을 허용하지 않게.
 */
import * as readline from 'readline';

/** 질문을 띄우기 직전에, 그때까지 친 글을 읽어 버리는 시간(ms). 터미널에 쌓인 글은 읽기를 시작하면 바로 온다. */
const TYPED_AHEAD_DROP_MS = 50;
/** 줄 단위 처리를 끈 동안의 Ctrl+C — 신호가 아니라 글자로 온다. */
const CTRL_C = '\x03';

export interface Terminal {
    /** 대화형(TTY)인가 — 아니면 답할 사람이 없다. */
    interactive: boolean;
    /** 한 줄을 받는다(앞뒤 공백 제거). 입력이 끝났으면(Ctrl+D·끊긴 터미널) null. */
    ask(question: string): Promise<string | null>;
    say(line: string): void;
}

/** 대화 하나를 연다 — `talk` 이 끝날 때까지 다른 대화는 기다린다. */
export type OpenDialog = <T>(talk: (term: Terminal) => Promise<T>) => Promise<T>;

export class Tty {
    /** 마지막으로 연 대화 — 끝나면(성공·실패 모두) 풀린다. */
    private last: Promise<unknown> = Promise.resolve();
    /** 지금 열려 있는 대화가 있는가. */
    private talking = false;
    /** 대화가 열려 있는 동안 온 알림 — 그 대화가 끝나면 찍는다. */
    private readonly held: string[] = [];

    constructor(
        private readonly input: NodeJS.ReadStream,
        private readonly output: NodeJS.WritableStream,
        private readonly interrupt: () => void = () => { process.kill(process.pid, 'SIGINT'); },
    ) {}

    readonly dialog: OpenDialog = (talk) => {
        const term: Terminal = {
            interactive: this.input.isTTY === true,
            ask: (question) => this.ask(question),
            say: (line) => { this.say(line); },
        };
        const turn = this.last.then(async () => {
            this.talking = true;
            try {
                return await talk(term);
            } finally {
                this.talking = false;
                for (const line of this.held.splice(0)) this.say(line);
            }
        });
        // 다음 대화는 이벤트 루프 한 바퀴 뒤에 연다 — 방금 받은 답에 대한 알림(note)이 다음 질문보다 먼저 찍히게.
        const breath = (): Promise<void> => new Promise((r) => { setImmediate(r); });
        this.last = turn.then(breath, breath);
        return turn;
    };

    /**
     * 묻지 않고 한 줄 알린다. 열려 있는 대화에는 끼어들지 않고(끝나면 찍는다), 기다리는 대화보다는 먼저 찍는다 — 차례를 맨 뒤에
     * 서면 다음 질문에 답한 뒤에 나와 그 답에 대한 말로 읽힌다.
     */
    readonly note = (line: string): void => {
        if (this.talking) this.held.push(line); else this.say(line);
    };

    private say(line: string): void { this.output.write(`${line}\n`); }

    private async ask(question: string): Promise<string | null> {
        const { input, output } = this;
        const ended = (): boolean => input.readableEnded || input.destroyed;
        if (input.isTTY && !ended() && await this.dropTypedAhead()) {
            this.interrupt();
            return new Promise(() => { /* 아래 SIGINT 와 같다 — 답으로 치지 않는다 */ });
        }
        if (ended()) return null;
        return new Promise((resolve) => {
            const rl = readline.createInterface({ input, output });
            let interrupted = false;
            // 답 없이 닫혔으면 입력이 끝난 것이다. 답한 뒤의 닫힘은 이미 풀린 약속이라 효과가 없다.
            rl.once('close', () => { if (!interrupted) resolve(null); });
            // readline 은 Ctrl+C 를 삼키고 닫기만 한다 — 답으로 치지 않고, 묻지 않을 때처럼 프로세스에 보낸다.
            rl.once('SIGINT', () => { interrupted = true; rl.close(); this.interrupt(); });
            rl.question(question, (answer) => { resolve(answer.trim()); rl.close(); });
        });
    }

    /**
     * 이미 친 글을 버린다. 아직 Enter 를 치지 않은 글자도 다음 질문의 답 앞에 붙으므로, 줄 단위 처리를 끄고 함께 읽어 버린다.
     * 그 사이에 Ctrl+C 를 쳤으면 true — 도중에 무엇이 던져도 터미널을 되돌리고 나서 부른 쪽이 처리한다.
     */
    private async dropTypedAhead(): Promise<boolean> {
        const { input } = this;
        let interrupted = false;
        const drop = (chunk: Buffer | string): void => { interrupted ||= chunk.toString().includes(CTRL_C); };
        input.setRawMode(true);
        try {
            input.on('data', drop);
            input.resume();
            await new Promise((r) => { setTimeout(r, TYPED_AHEAD_DROP_MS); });
            // 이벤트 루프가 막혀 있었으면 타이머가 읽기보다 먼저 온다 — 읽을 차례를 한 번 준다.
            await new Promise((r) => { setImmediate(r); });
        } finally {
            input.off('data', drop);
            input.pause();
            input.setRawMode(false);
        }
        return interrupted;
    }
}

let shared: Tty | undefined;

/** 이 프로세스의 터미널 — 모든 질문이 이것 하나를 거친다. 묻지 않는 명령이 stdin 을 열지 않게 처음 쓸 때 만든다. */
export function tty(): Tty {
    shared ??= new Tty(process.stdin, process.stdout);
    return shared;
}
