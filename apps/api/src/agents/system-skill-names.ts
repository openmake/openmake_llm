/**
 * @module agents/system-skill-names
 * @description 시스템 시드 스킬의 영어 표시 이름.
 *
 * 시드 스킬 이름(agent_skills.name)이 한국어라 영문 UI 의 스킬 칩에 한국어가 나왔다(2026-09-14).
 * DB 이름은 그대로 두고 WS skills_activated 에 영어 표시 이름을 함께 실어 UI 가 로케일로 고른다.
 */
import { AGENTS } from './agent-data';

/** general 에이전트 시스템 스킬 이름 */
export const GENERAL_SYSTEM_SKILL_NAME = '범용 AI 어시스턴트 스킬';

/** 스킬 이름 중 시스템 스킬의 영어 표시 이름 맵 — 해당이 없으면 undefined(이벤트에서 필드 생략) */
export function systemSkillNamesEn(names: readonly string[]): Record<string, string> | undefined {
    const generalNameEn = AGENTS.general?.nameEn;
    if (generalNameEn && names.includes(GENERAL_SYSTEM_SKILL_NAME)) {
        return { [GENERAL_SYSTEM_SKILL_NAME]: `${generalNameEn} Skill` };
    }
    return undefined;
}
