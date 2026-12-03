/**
 * 시스템 시드 스킬·에이전트 영어 표시 이름 (2026-09-15).
 *
 * 배경: 에이전트·시드 스킬 이름이 한국어뿐이라 영문 UI 칩에 "범용 AI 어시스턴트" 등이 그대로 나왔다.
 */
import { AGENTS } from '../agent-data';
import { GENERAL_SYSTEM_SKILL_NAME, systemSkillNamesEn } from '../system-skill-names';

const HANGUL = /\p{Script=Hangul}/u;

describe('시스템 스킬·에이전트 영어 표시 이름', () => {
    it('모든 에이전트에 한글 없는 영어 이름이 있다', () => {
        const missing = Object.values(AGENTS).filter((a) => !a.nameEn || HANGUL.test(a.nameEn)).map((a) => a.id);
        expect(missing).toEqual([]);
    });

    it('범용 시스템 스킬의 영어 이름을 반환한다', () => {
        const names = [GENERAL_SYSTEM_SKILL_NAME, 'systematic-debugging', '내가 만든 스킬'];

        expect(systemSkillNamesEn(names)).toEqual({
            '범용 AI 어시스턴트 스킬': 'General AI Assistant Skill',
        });
    });

    it('시스템 스킬이 하나도 없으면 undefined (이벤트 필드 생략)', () => {
        expect(systemSkillNamesEn(['karpathy-guidelines'])).toBeUndefined();
        expect(systemSkillNamesEn([])).toBeUndefined();
    });
});
