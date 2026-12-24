/**
 * Base 스킬 시더 — general 에이전트 스킬, skill-author-guide, 함께 싣는 스킬(bundled-skills)을 멱등 등록한다.
 *
 * @module agents/skill-seeder
 */

import { createLogger } from '../../utils/logger';
import type { SkillRepository } from './data/skill-repository';
import { GENERAL_SYSTEM_SKILL_NAME } from '../../agents/system-skill-names';
import { seedBundledSkills } from './bundled-skills';
import { GENERAL_AGENT_SKILL_CONTENT, SKILL_AUTHOR_GUIDE_CONTENT } from './prompts';

const logger = createLogger('SkillSeeder');

/**
 * general 에이전트 스킬(general 에 배정)·skill-author-guide·함께 싣는 스킬을 DB 에 upsert 한다.
 * `signal`(add-on 호스트의 host.signal)이 끊기면 다음 단계로 가지 않는다 — 시작 시간 초과·프로세스 종료 뒤 DB 를 쓰지 않게.
 */
export async function seedBaseSkills(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) {
        logger.info('Base 스킬 시딩 건너뜀 — add-on 정지 신호');
        return;
    }
    logger.info('Base 스킬 시딩 시작...');

    try {
        // 지연 로딩: 순환 참조 및 초기화 순서 문제 방지
        const { getUnifiedDatabase } = await import('../../data/models/unified-database');
        const { SkillRepository } = await import('./data/skill-repository');
        const { SkillAssetRepository } = await import('./data/skill-asset-repository');
        const pool = getUnifiedDatabase().getPool();
        const repo = new SkillRepository(pool);

        let seededCount = 0;
        let errorCount = 0;

        // general 에이전트 스킬 등록
        try {
            const generalSkillId = 'system-skill-general';

            await repo.upsertSystemSkill(generalSkillId, {
                name: GENERAL_SYSTEM_SKILL_NAME,
                description: '다양한 분야 질문에 대응하는 범용 AI 어시스턴트',
                content: GENERAL_AGENT_SKILL_CONTENT,
                category: 'general',
                isPublic: true,
                // 옛 파일 위치를 적은 저장값(agent_skills.source_path) — 그 파일은 지워졌고 본문은 GENERAL_AGENT_SKILL_CONTENT 다.
                sourcePath: 'agents/prompts/general-agent.md',
            });

            await repo.assignSkillToAgent('general', generalSkillId, 0);
            seededCount++;
        } catch (err) {
            logger.error('general 에이전트 스킬 시딩 실패', err);
            errorCount++;
        }

        if (signal?.aborted) {
            logger.info(`Base 스킬 시딩 중단 — add-on 정지 신호(${seededCount}개까지 완료)`);
            return;
        }
        // system-skill-author-guide 시드 (LLM 에게 create_skill 도구 사용 안내)
        try {
            await seedSystemSkillAuthorGuide(repo);
        } catch (err) {
            logger.error('skill-author-guide 시딩 실패', err);
            errorCount++;
        }

        const bundled = await seedBundledSkills(repo, new SkillAssetRepository(pool), signal);
        seededCount += bundled.seeded;
        errorCount += bundled.failed;

        logger.info(`Base 스킬 시딩 완료: ${seededCount}개 성공, ${errorCount}개 실패`);
    } catch (err) {
        logger.error('Base 스킬 시딩 초기화 실패:', err);
        // 시딩 실패는 서버 시작을 막지 않음
    }
}

/**
 * Skill Author Guide system-skill 시드 (멱등 upsert).
 * LLM 에게 create_skill 도구 사용을 안내 (isPublic=true, createdBy=null).
 * 어느 에이전트에도 배정하지 않아 매니페스트 주입 경로로는 실리지 않는다 — 채팅에서는 스킬 작성 의도 턴에만
 * `chat-integration.ts` 가 같은 본문을 싣는다.
 *
 * 부팅 시 seedBaseSkills() 의 끝부분에서 호출.
 *
 * @param repo - SkillRepository 인스턴스 (호출자가 이미 생성한 것 재사용)
 */
async function seedSystemSkillAuthorGuide(repo: SkillRepository): Promise<void> {
    await repo.upsertSystemSkill('system-skill-author-guide', {
        name: 'Skill Author Guide',
        description: 'LLM 에게 자동 스킬 생성 도구 사용을 안내',
        content: SKILL_AUTHOR_GUIDE_CONTENT,
        category: 'system',
        isPublic: true,
        sourcePath: 'agents/prompts/skill-author-system-prompt.ts',
    });
    logger.info('[SkillSeeder] system-skill-author-guide upserted');
}
