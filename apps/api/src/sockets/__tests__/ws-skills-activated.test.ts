/**
 * "스킬 활성화" 표시 — `/이름`·턴 시작에 실린 스킬·모델이 도중에 불러온 스킬을 합친 전체 목록을, 바뀔 때만 보낸다.
 */
import { createSkillsActivatedEmitter } from '../ws-skills-activated';

const setup = (explicit: string[] = []) => {
    const sent: Array<{ type: string; skillNames: string[]; skillNamesEn: Record<string, string> }> = [];
    const emitter = createSkillsActivatedEmitter((p) => sent.push(p as never), explicit);
    return { sent, emitter, names: () => sent.map((e) => e.skillNames) };
};

describe('createSkillsActivatedEmitter', () => {
    it('모델이 도중에 불러온 스킬을 턴 시작에 실린 스킬 뒤에 더해 전체 목록으로 다시 보낸다', () => {
        const { emitter, names, sent } = setup();
        emitter.injected(['범용 AI 어시스턴트 스킬', 'using-superpowers']);
        emitter.loaded(['a2ui', 'astryx']);
        expect(names()).toEqual([
            ['범용 AI 어시스턴트 스킬', 'using-superpowers'],
            ['범용 AI 어시스턴트 스킬', 'using-superpowers', 'a2ui', 'astryx'],
        ]);
        expect(sent.every((e) => e.type === 'skills_activated')).toBe(true);
    });

    it('`/이름` 으로 부른 스킬이 맨 앞이고, 없으면 처음에 아무것도 보내지 않는다', () => {
        const withSlash = setup(['brainstorming']);
        withSlash.emitter.explicit();
        withSlash.emitter.injected(['범용 AI 어시스턴트 스킬']);
        expect(withSlash.names()).toEqual([['brainstorming'], ['brainstorming', '범용 AI 어시스턴트 스킬']]);

        const none = setup();
        none.emitter.explicit();
        expect(none.sent).toHaveLength(0);
    });

    it('같은 스킬을 다시 불러오거나 목록이 그대로면 다시 보내지 않는다', () => {
        const { emitter, names } = setup(['a2ui']);
        emitter.explicit();
        emitter.injected(['a2ui']);
        emitter.loaded(['a2ui']);
        emitter.loaded([]);
        emitter.loaded([' a2ui ']);
        expect(names()).toEqual([['a2ui']]);
    });

    it('턴 시작 스킬이 다시 오면(모델 폴백) 앞의 것을 바꾸고 불러온 스킬은 남긴다', () => {
        const { emitter, names } = setup();
        emitter.injected(['범용 AI 어시스턴트 스킬']);
        emitter.loaded(['a2ui']);
        emitter.injected(['다른 스킬']);
        expect(names().at(-1)).toEqual(['다른 스킬', 'a2ui']);
    });

    it('시스템 스킬은 영어 표시 이름을 함께 싣는다', () => {
        const { emitter, sent } = setup();
        emitter.injected(['범용 AI 어시스턴트 스킬']);
        expect(Object.keys(sent[0].skillNamesEn)).toContain('범용 AI 어시스턴트 스킬');
    });
});
