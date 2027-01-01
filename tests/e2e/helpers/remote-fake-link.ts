/** 화면의 `./link` 자리에 넣는 것 — 잇지 않고, 정해 준 상태만 준다(remote-screens.ts 가 묶을 때 바꿔 넣는다). */
import { STATES } from './remote-states';

const state = STATES[new URLSearchParams(location.search).get('s') ?? ''];

export class Link {
    subscribe = () => () => undefined;
    get = () => state;
    open() {} wake() {} hide() {} close() {} retry() {} seen() {} stopWork() {}
    async unlock() {} async enroll() {} async approve() {} async deny() {}
    async drawn() { return false; }
}
