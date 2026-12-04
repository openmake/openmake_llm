/**
 * ============================================================
 * Custom Agent Builder - 커스텀 에이전트 조회
 * ============================================================
 *
 * 부팅 시 `custom_agents` 테이블을 메모리로 읽어 두고 `GET /api/agents/:id` 가 시스템 에이전트에 없는 id 를
 * 여기서 찾는다.
 *
 * 생성·수정·삭제·복제와 프롬프트 파일 저장은 호출처가 없어, A/B 테스트는 결과를 기록하는 곳이 없어 지웠다 —
 * 사용자 정의 에이전트는 `user_agents`(Custom Agent, `chat/execution-plan-builder.ts`)가 맡는다.
 *
 * @module agents/custom-builder
 */

import { createLogger } from '../utils/logger';

const logger = createLogger('CustomAgentBuilder');

/**
 * 커스텀 에이전트 설정 인터페이스
 * DB의 custom_agents 테이블 스키마와 매핑됩니다.
 */
interface CustomAgentConfig {
    id: string;
    name: string;
    description: string;
    systemPrompt: string;
    keywords: string[];
    category: string;
    emoji?: string;
    temperature?: number;
    maxTokens?: number;
    createdBy?: string;
    createdAt: Date;
    updatedAt: Date;
    enabled: boolean;
}

/**
 * 커스텀 에이전트 빌더 클래스
 *
 * 싱글톤 패턴으로 getCustomAgentBuilder()를 통해 인스턴스에 접근합니다.
 *
 * @class CustomAgentBuilder
 */
class CustomAgentBuilder {
    private customAgents: Map<string, CustomAgentConfig> = new Map();

    constructor() {
        this.loadFromDB().catch((err: unknown) => logger.error('Failed to load custom agents from DB:', err));
        logger.info('커스텀 에이전트 빌더 초기화됨');
    }

    /**
     * DB 풀 가져오기 (require로 순환 참조 방지)
     */
    private getPool() {
        const { getUnifiedDatabase } = require('../data/models/unified-database');
        return getUnifiedDatabase().getPool();
    }

    /**
     * DB에서 커스텀 에이전트 로드
     */
    private async loadFromDB(): Promise<void> {
        try {
            const pool = this.getPool();
            const result = await pool.query(
                'SELECT id, name, description, system_prompt, keywords, category, emoji, temperature, max_tokens, created_by, enabled, created_at, updated_at FROM custom_agents'
            );
            for (const row of result.rows) {
                const agent: CustomAgentConfig = {
                    id: row.id as string,
                    name: row.name as string,
                    description: (row.description as string) || '',
                    systemPrompt: row.system_prompt as string,
                    keywords: (row.keywords as string[]) || [],
                    category: (row.category as string) || 'custom',
                    emoji: (row.emoji as string) || '🤖',
                    temperature: row.temperature as number | undefined,
                    maxTokens: row.max_tokens as number | undefined,
                    createdBy: row.created_by as string | undefined,
                    createdAt: new Date(row.created_at as string),
                    updatedAt: new Date(row.updated_at as string),
                    enabled: row.enabled as boolean
                };
                this.customAgents.set(agent.id, agent);
            }
            logger.info(`커스텀 에이전트 ${this.customAgents.size}개 DB에서 로드됨`);
        } catch (error) {
            logger.warn('커스텀 에이전트 DB 로드 실패:', error);
        }
    }

    /**
     * 단일 커스텀 에이전트 조회
     */
    getCustomAgent(agentId: string): CustomAgentConfig | undefined {
        return this.customAgents.get(agentId);
    }
}

// 싱글톤 인스턴스
let builderInstance: CustomAgentBuilder | null = null;

/**
 * CustomAgentBuilder 싱글톤 인스턴스를 반환합니다.
 * 최초 호출 시 인스턴스를 생성하고 DB에서 커스텀 에이전트를 로드합니다.
 *
 * @returns CustomAgentBuilder 싱글톤 인스턴스
 */
export function getCustomAgentBuilder(): CustomAgentBuilder {
    if (!builderInstance) {
        builderInstance = new CustomAgentBuilder();
    }
    return builderInstance;
}
