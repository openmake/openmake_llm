/**
 * 채팅 한 턴의 "스킬 활성화" 표시 — `skills_activated` 이벤트를 한 곳에서 낸다.
 *
 * 표시할 스킬은 셋이다: 사용자가 `/이름` 으로 부른 스킬, 턴 시작에 시스템 프롬프트로 실린 스킬, 답하는 도중 모델이
 * 도구로 불러온 스킬(도구 결과의 `activatedSkills`). 웹·iOS 는 받은 목록으로 표시를 통째로 바꾸므로 늘 셋을 합친
 * 전체 목록을 보낸다 — 종전엔 앞의 둘만 보내, 모델이 도중에 불러온 스킬은 도구 카드를 펼쳐야만 이름이 보였다.
 * 목록이 바뀌지 않으면 다시 보내지 않는다.
 *
 * @module sockets/ws-skills-activated
 */
import { mergeActivatedSkillNames } from '../chat/slash-command';
import { systemSkillNamesEn } from '../agents/system-skill-names';

interface SkillsActivatedEmitter {
    /** `/이름` 으로 부른 스킬을 알린다 — 없으면 보내지 않는다 */
    explicit(): void;
    /** 턴 시작에 실린 스킬 — 같은 턴에 다시 오면 앞의 것을 바꾼다(모델 폴백으로 프롬프트를 다시 만든 경우) */
    injected(names: readonly string[]): void;
    /** 모델이 도구로 불러온 스킬 — 턴이 끝날 때까지 쌓는다 */
    loaded(names: readonly string[]): void;
}

export function createSkillsActivatedEmitter(
    out: (payload: Record<string, unknown>) => void,
    explicitSkillNames: readonly string[],
): SkillsActivatedEmitter {
    let injected: string[] = [];
    const loaded: string[] = [];
    let lastSent: string | undefined;
    const send = (): void => {
        const names = mergeActivatedSkillNames([...explicitSkillNames], injected, loaded);
        const key = JSON.stringify(names);
        if (key === lastSent) return;
        lastSent = key;
        out({ type: 'skills_activated', skillNames: names, skillNamesEn: systemSkillNamesEn(names) });
    };
    return {
        explicit() {
            if (explicitSkillNames.length > 0) send();
        },
        injected(names) {
            injected = [...names];
            send();
        },
        loaded(names) {
            if (names.length === 0) return;
            loaded.push(...names);
            send();
        },
    };
}
