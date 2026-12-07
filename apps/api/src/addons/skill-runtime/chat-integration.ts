/**
 * skill-runtime add-on — 채팅 턴 통합 (2026-11-26).
 *
 * 스킬 작성 의도 턴에만 ① `create_skill` 도구를 강제 포함하고 ② 사용 안내문(`SKILL_AUTHOR_GUIDE_CONTENT`)을
 * 시스템 프롬프트 조각으로 싣는다. 의도가 아닌 턴은 모든 훅이 빈 값을 돌린다(상시 노출 금지).
 *
 * 형식은 Base `ChatTurnIntegration` 이지만 타입을 import 하지 않는다 — add-on → Base 내부 import 래칫
 * (`npm run check:addon-boundary`)에 새 쌍을 더하지 않기 위해서다. 형 일치는 테스트가 컴파일 단계에서 고정한다.
 *
 * @module addons/skill-runtime/chat-integration
 */
import { SKILL_AUTHOR_GUIDE_CONTENT } from './prompts';
import { SKILL_AUTHOR_TOOL_NAME, isSkillAuthorIntent } from './skill-author-intent';

export const skillAuthorChatIntegration = {
    id: 'skill-runtime',

    detectIntent(message: string): boolean {
        return isSkillAuthorIntent(message);
    },

    forceIncludeTools(message: string): Array<{ nameIncludes: string; reason: string }> {
        return isSkillAuthorIntent(message) ? [{ nameIncludes: SKILL_AUTHOR_TOOL_NAME, reason: '스킬 작성 의도' }] : [];
    },

    systemPromptParts(req: { message?: string }): string[] {
        return isSkillAuthorIntent(req.message) ? [SKILL_AUTHOR_GUIDE_CONTENT] : [];
    },
};
