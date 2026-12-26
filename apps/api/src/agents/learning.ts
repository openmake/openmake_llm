/**
 * ============================================================
 * Agent Learning - RLHF 기반 에이전트 학습 및 피드백 시스템
 * ============================================================
 *
 * 사용자 피드백(1-5점 평점)을 수집하고, 에이전트별 품질 점수를 계산하며,
 * 실패 패턴 분석과 프롬프트 자동 최적화 제안 기능을 제공합니다.
 * 피드백은 인메모리 배열에 저장하며, DB에도 비동기로 영속화합니다.
 *
 * @module agents/learning
 * @description
 * - 피드백 수집: collectFeedback() - 1-5점 평점 + 코멘트 + 태그 (async, DB 저장 포함)
 * - 품질 점수: calculateQualityScore() - 평균 평점, 트렌드 분석, 강점/약점 파악
 * - 실패 패턴: analyzeFailurePatterns() - 저평가 피드백에서 공통 실패 유형 추출
 * - 프롬프트 최적화: suggestPromptImprovements() - 실패 패턴 기반 프롬프트 개선 제안
 * - 전체 통계: getOverallStats() - 에이전트 순위, 평균 평점 등
 *
 * @see routes/agents.routes.ts - 피드백 API 엔드포인트
 */

import crypto from 'node:crypto';
import { createLogger } from '../utils/logger';
import { getConfig } from '../config/env';
import { AGENT_SELF_IMPROVE } from '../config/runtime-limits';
import { NOT_TURNED_OFF } from '../data/repositories/rsi-collection-repository';
import {
    type PromptSuggestionRow,
    persistSuggestions as storePersistSuggestions,
    getApprovedPromptAdditions as storeGetApprovedPromptAdditions,
    listSuggestions as storeListSuggestions,
    setSuggestionStatus as storeSetSuggestionStatus,
} from './learning-suggestions-store';

const logger = createLogger('AgentLearning');

/**
 * 에이전트 피드백 인터페이스
 */
interface AgentFeedback {
    feedbackId: string;
    agentId: string;
    userId?: string;
    rating: 1 | 2 | 3 | 4 | 5;
    comment?: string;
    query: string;
    response: string;
    timestamp: Date;
    tags?: string[];
}

/**
 * 실패 패턴 인터페이스
 */
interface FailurePattern {
    pattern: string;
    count: number;
    examples: string[];
    suggestedFix?: string;
}

/**
 * 에이전트 품질 점수 인터페이스
 */
interface AgentQualityScore {
    agentId: string;
    overallScore: number;
    avgRating: number;
    totalFeedbacks: number;
    recentTrend: 'improving' | 'stable' | 'declining';
    strengths: string[];
    weaknesses: string[];
}

/**
 * 프롬프트 개선 제안 인터페이스
 */
interface PromptImprovement {
    agentId: string;
    currentPrompt: string;
    suggestedAdditions: string[];
    suggestedRemovals: string[];
    reasoning: string;
}

/**
 * 에이전트 학습 시스템 클래스
 *
 * 싱글톤 패턴으로 getAgentLearningSystem()을 통해 접근합니다.
 * 피드백은 인메모리 배열에 저장하고 DB에도 비동기로 영속화합니다.
 *
 * @class AgentLearningSystem
 */
export class AgentLearningSystem {
    private feedbacks: AgentFeedback[] = [];
    /** DB 를 기다리는 저장과 복원마다 하나 — 그동안 잊은 사용자를 forgetUser 가 적어, 늦게 온 답이 그 사용자를 되살리지 않게 한다 */
    private readonly waiting = new Set<Set<string>>();

    constructor() {
        logger.info('에이전트 학습 시스템 초기화됨');
    }

     
    private getPool(): import('pg').Pool {
        const { getPool } = require('../data/models/unified-database') as { getPool: () => import('pg').Pool };
        return getPool();
    }

    /**
     * 부팅 때와 자가개선 회차마다 DB(agent_feedback)에서 최근 피드백을 인메모리 배열로 복원한다.
     *
     * 이게 없어서 재시작마다 피드백이 전부 사라졌고, 자가개선 사이클이 훑을 대상이
     * "이번 프로세스에서 들어온 피드백"뿐이었다 — 재시작이 잦은 환경에선 사실상 빈 배열.
     * 멱등(중복 호출 시 재로드), DB 오류는 graceful(빈 배열 유지).
     * 개선용 신호 수집을 끈 사용자의 것은 아직 지우지 못했어도 읽지 않는다.
     *
     * @returns 복원한 피드백 수
     */
    async hydrateFromDb(limit: number = AGENT_SELF_IMPROVE.HYDRATE_LIMIT): Promise<number> {
        const forgotten = new Set<string>();
        this.waiting.add(forgotten);
        try {
            const pool = this.getPool();
            const result = await pool.query(
                `SELECT id, agent_id, user_id, rating, comment, query, response, tags, created_at
                   FROM agent_feedback
                  WHERE ${NOT_TURNED_OFF('agent_feedback.user_id')}
                  ORDER BY created_at DESC
                  LIMIT $1`,
                [limit],
            );
            // 배열은 시간 오름차순 유지 (calculateQualityScore 가 정렬을 다시 하지만
            // analyzeFailurePatterns 등 순서 의존 로직과의 정합을 위해 뒤집어 담는다)
            this.feedbacks = result.rows.filter((r: Record<string, unknown>) => !forgotten.has(String(r.user_id))).reverse().map((r: Record<string, unknown>) => ({
                feedbackId: String(r.id),
                agentId: String(r.agent_id),
                userId: r.user_id != null ? String(r.user_id) : undefined,
                rating: Number(r.rating) as 1 | 2 | 3 | 4 | 5,
                comment: r.comment != null ? String(r.comment) : undefined,
                query: r.query != null ? String(r.query) : '',
                response: r.response != null ? String(r.response) : '',
                timestamp: r.created_at instanceof Date ? r.created_at : new Date(String(r.created_at)),
                tags: Array.isArray(r.tags) ? (r.tags as string[]) : undefined,
            }));
            logger.info(`피드백 복원: ${this.feedbacks.length}건 (agent_feedback)`);
            return this.feedbacks.length;
        } catch (error) {
            logger.warn('피드백 복원 실패 (graceful — 빈 배열로 계속):', error);
            return 0;
        } finally {
            this.waiting.delete(forgotten);
        }
    }

    /**
     * 피드백 수집 (async — DB 영속화 포함)
     * DB 에 넣은 뒤 로컬 배열에 담는다. 개선용 신호 수집을 끈 사용자의 것은 어디에도 남기지 않고 null 을 돌려준다.
     * DB 오류로 껐는지 확인하지 못하면 사용자를 아는 것은 남기지 않는다 — 질문과 답의 사본이라서다. 사용자를 모르는 것은 로컬에만 둔다.
     */
    async collectFeedback(params: {
        agentId: string;
        userId?: string;
        rating: 1 | 2 | 3 | 4 | 5;
        comment?: string;
        query: string;
        response: string;
        tags?: string[];
    }): Promise<AgentFeedback | null> {
        const feedbackId = `fb_${crypto.randomBytes(8).toString('hex')}`;
        const feedback: AgentFeedback = {
            feedbackId,
            ...params,
            timestamp: new Date()
        };

        const forgotten = new Set<string>();
        this.waiting.add(forgotten);
        try {
            const pool = this.getPool();
            const result = await pool.query(
                `INSERT INTO agent_feedback (id, agent_id, user_id, rating, comment, query, response, tags)
                 SELECT $1::text, $2::text, $3::text, $4::int, $5::text, $6::text, $7::text, $8::jsonb WHERE ${NOT_TURNED_OFF('$3::text')}`,
                [
                    feedback.feedbackId,
                    feedback.agentId,
                    feedback.userId ?? null,
                    feedback.rating,
                    feedback.comment ?? null,
                    feedback.query,
                    feedback.response,
                    feedback.tags ? JSON.stringify(feedback.tags) : null,
                ]
            );
            if (result.rowCount === 0) return null;
            if (feedback.userId && forgotten.has(feedback.userId)) {
                // 끄기 전에 시작해 끈 뒤에 끝났다 — 끄는 문장은 이 행을 보지 못했다
                await pool.query('DELETE FROM agent_feedback WHERE id = $1', [feedbackId]);
                return null;
            }
        } catch (error) {
            logger.error('피드백 DB 저장 실패:', error);
            if (feedback.userId) return null;
        } finally {
            this.waiting.delete(forgotten);
        }

        // 상한 초과분은 오래된 것부터 버린다 — 무한 증가 방지
        this.feedbacks.push(feedback);
        if (this.feedbacks.length > AGENT_SELF_IMPROVE.HYDRATE_LIMIT) {
            this.feedbacks.splice(0, this.feedbacks.length - AGENT_SELF_IMPROVE.HYDRATE_LIMIT);
        }

        logger.info(`피드백 수집: ${params.agentId} (${params.rating}/5)`);
        return feedback;
    }

    /**
     * 에이전트 품질 점수 계산 (동기 — 인메모리 배열 기반)
     */
    calculateQualityScore(agentId: string): AgentQualityScore {
        const agentFeedbacks = this.feedbacks
            .filter(f => f.agentId === agentId)
            .sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime());

        if (agentFeedbacks.length === 0) {
            return {
                agentId,
                overallScore: 50,
                avgRating: 0,
                totalFeedbacks: 0,
                recentTrend: 'stable',
                strengths: [],
                weaknesses: []
            };
        }

        const avgRating = agentFeedbacks.reduce((sum, feedback) => sum + feedback.rating, 0) / agentFeedbacks.length;
        const overallScore = Math.round(avgRating * 20);

        let recentTrend: 'improving' | 'stable' | 'declining' = 'stable';
        if (agentFeedbacks.length >= 10) {
            const recent = agentFeedbacks.slice(0, 5).reduce((sum, f) => sum + f.rating, 0) / 5;
            const previous = agentFeedbacks.slice(5, 10).reduce((sum, f) => sum + f.rating, 0) / 5;

            if (recent > previous + 0.3) {
                recentTrend = 'improving';
            } else if (recent < previous - 0.3) {
                recentTrend = 'declining';
            }
        }

        const strengths: string[] = [];
        const weaknesses: string[] = [];
        const tagCounts: Map<string, { good: number; bad: number }> = new Map();

        for (const feedback of agentFeedbacks) {
            if (!feedback.tags) {
                continue;
            }

            for (const tag of feedback.tags) {
                const current = tagCounts.get(tag) || { good: 0, bad: 0 };
                if (feedback.rating >= 4) {
                    current.good++;
                } else if (feedback.rating <= 2) {
                    current.bad++;
                }
                tagCounts.set(tag, current);
            }
        }

        for (const [tag, counts] of tagCounts.entries()) {
            if (counts.good > counts.bad * 2) {
                strengths.push(tag);
            } else if (counts.bad > counts.good * 2) {
                weaknesses.push(tag);
            }
        }

        return {
            agentId,
            overallScore,
            avgRating: Math.round(avgRating * 10) / 10,
            totalFeedbacks: agentFeedbacks.length,
            recentTrend,
            strengths,
            weaknesses
        };
    }

    /**
     * 실패 패턴 분석 (동기 — 인메모리 배열 기반)
     */
    analyzeFailurePatterns(agentId: string): FailurePattern[] {
        const lowRatedFeedbacks = this.feedbacks.filter(
            f => f.agentId === agentId && f.rating <= 2
        );

        if (lowRatedFeedbacks.length === 0) {
            return [];
        }

        const patterns: Map<string, { count: number; examples: string[] }> = new Map();
        const patternTypes = [
            { pattern: '정보 부족', keywords: ['모르', '없', '정보', '부족'] },
            { pattern: '잘못된 응답', keywords: ['틀리', '오류', '잘못', '아님'] },
            { pattern: '느린 응답', keywords: ['늦', '오래', '시간', '느림'] },
            { pattern: '불명확한 답변', keywords: ['명확', '이해', '모호', '불분명'] },
            { pattern: '관련성 부족', keywords: ['관련', '질문', '엉뚱', '다른'] }
        ];

        for (const feedback of lowRatedFeedbacks) {
            const combined = `${feedback.query} ${feedback.response} ${feedback.comment || ''}`.toLowerCase();

            for (const type of patternTypes) {
                if (!type.keywords.some(keyword => combined.includes(keyword))) {
                    continue;
                }

                const existing = patterns.get(type.pattern) || { count: 0, examples: [] };
                existing.count++;
                if (existing.examples.length < 3) {
                    existing.examples.push(feedback.query.substring(0, 100));
                }
                patterns.set(type.pattern, existing);
            }
        }

        return Array.from(patterns.entries())
            .map(([pattern, data]) => ({
                pattern,
                count: data.count,
                examples: data.examples
            }))
            .sort((a, b) => b.count - a.count);
    }

    /**
     * 프롬프트 자동 최적화 제안 (async — 내부에서 동기 메서드 호출)
     */
    suggestPromptImprovements(agentId: string, currentPrompt: string): PromptImprovement {
        const failurePatterns = this.analyzeFailurePatterns(agentId);
        const qualityScore = this.calculateQualityScore(agentId);

        const suggestedAdditions: string[] = [];
        const suggestedRemovals: string[] = [];
        let reasoning = '';

        for (const pattern of failurePatterns.slice(0, 3)) {
            switch (pattern.pattern) {
                case '정보 부족':
                    suggestedAdditions.push('사용자에게 추가 정보를 요청하거나 불확실한 경우 명시');
                    break;
                case '잘못된 응답':
                    suggestedAdditions.push('확실하지 않은 정보는 "추정" 또는 "확인 필요"로 표시');
                    break;
                case '느린 응답':
                    suggestedAdditions.push('복잡한 질문은 단계별로 나누어 응답');
                    break;
                case '불명확한 답변':
                    suggestedAdditions.push('구체적인 예시와 함께 설명');
                    break;
                case '관련성 부족':
                    suggestedAdditions.push('질문의 핵심을 먼저 파악하고 직접적으로 답변');
                    break;
                default:
                    break;
            }
        }

        for (const weakness of qualityScore.weaknesses) {
            if (!suggestedAdditions.some(suggestion => suggestion.includes(weakness))) {
                suggestedAdditions.push(`${weakness} 관련 지침 강화 필요`);
            }
        }

        if (failurePatterns.length > 0) {
            reasoning = `주요 실패 패턴: ${failurePatterns.map(p => p.pattern).join(', ')}. `;
        }
        if (qualityScore.recentTrend === 'declining') {
            reasoning += '최근 품질 하락 추세. ';
        }
        reasoning += `현재 품질 점수: ${qualityScore.overallScore}/100`;

        return {
            agentId,
            currentPrompt,
            suggestedAdditions,
            suggestedRemovals,
            reasoning
        };
    }

    /**
     * 에이전트별 피드백 조회 (동기 — 인메모리 배열 기반)
     */
    getFeedbacks(agentId?: string, limit: number = 50): AgentFeedback[] {
        const filtered = agentId
            ? this.feedbacks.filter(f => f.agentId === agentId)
            : [...this.feedbacks];

        return filtered
            .sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime())
            .slice(0, limit);
    }

    /**
     * 계정 삭제·수집 끄기 — 그 사용자의 피드백(질문·답변·코멘트)을 메모리 사본에서 뺀다. DB 행 정리는 deleteUser 와 turnOff 가 하지만
     * 메모리는 부팅과 자가개선 회차 때만 DB 에서 다시 채워지므로(hydrateFromDb), 빼지 않으면 그때까지 실패 패턴 예시(관리자 화면)와
     * 집계에 남는다. DB 를 기다리는 저장과 복원에도 알린다(waiting). ⚠️ 이 프로세스의 메모리만 비운다 — 여러 프로세스가 각자 사본을 들면(cluster) 다른 프로세스는 다음 회차에 정리된다.
     *
     * @returns 뺀 피드백 수
     */
    forgetUser(userId: string): number {
        for (const forgotten of this.waiting) forgotten.add(userId);
        const before = this.feedbacks.length;
        this.feedbacks = this.feedbacks.filter(f => f.userId !== userId);
        return before - this.feedbacks.length;
    }

    /**
     * 자기개선 루프: 저품질 에이전트의 실패 패턴을 분석하고
     * 개선 제안을 장기 메모리에 저장하여 향후 라우팅/프롬프트에 반영합니다.
     * 주기적 호출 권장 (예: 일 1회).
     */
    async runSelfImprovementCycle(): Promise<{ improvedAgents: string[]; suggestions: number }> {
        // RSI 제안기가 이 루프를 대신하도록 정했으면 새 제안을 만들지 않는다. 이미 승인된 제안은 그대로 쓰인다.
        if (getConfig().rsi.replacesF2) return { improvedAgents: [], suggestions: 0 };
        const agentIds = [...new Set(this.feedbacks.map(f => f.agentId))];
        const improvedAgents: string[] = [];
        let totalSuggestions = 0;

        for (const agentId of agentIds) {
            const quality = this.calculateQualityScore(agentId);

            // 품질 점수 60 미만 또는 하락 추세인 에이전트만 분석
            if (quality.overallScore >= 60 && quality.recentTrend !== 'declining') {
                continue;
            }

            const failurePatterns = this.analyzeFailurePatterns(agentId);
            if (failurePatterns.length === 0) continue;

            const patternsStr = failurePatterns
                .slice(0, 3)
                .map(p => `${p.pattern}(${p.count}건)`)
                .join(', ');
            logger.warn(
                `[자기개선] agent=${agentId} 품질=${quality.overallScore}/100 ` +
                `추세=${quality.recentTrend} 실패패턴: ${patternsStr}`,
            );

            // Harness 자가개선 루프: 분석 결과를 프롬프트 개선 제안으로 변환해 DB 에 영속화.
            // status='pending' 으로 저장 → 관리자 승인 후에만 프롬프트에 주입(승인 게이트).
            const improvement = this.suggestPromptImprovements(agentId, '');
            const persisted = await this.persistSuggestions(agentId, improvement.suggestedAdditions, quality.overallScore, patternsStr);

            improvedAgents.push(agentId);
            totalSuggestions += persisted || failurePatterns.length;
        }

        if (improvedAgents.length > 0) {
            logger.info(`자기개선 사이클 완료: ${improvedAgents.length}개 에이전트, ${totalSuggestions}개 제안`);
        }

        return { improvedAgents, suggestions: totalSuggestions };
    }

    /**
     * 프롬프트 개선 제안을 DB 에 영속화 (status='pending').
     * id = sha1(agentId + suggestion) 로 멱등 — 같은 제안 반복 저장 방지(ON CONFLICT DO NOTHING).
     * 테이블 부재 등 DB 오류는 graceful — 0 반환하고 사이클은 계속.
     *
     * @returns 영속화 시도한 제안 수 (실패 시 0)
     */
    private async persistSuggestions(
        agentId: string,
        suggestions: string[],
        qualityScore: number,
        sourcePatterns: string,
    ): Promise<number> {
        return storePersistSuggestions(agentId, suggestions, qualityScore, sourcePatterns);
    }

    /**
     * 관리자가 승인(status='approved')한 프롬프트 추가 지침을 조회 (시스템 프롬프트 주입용).
     */
    async getApprovedPromptAdditions(agentId: string, limit: number = 5): Promise<string[]> {
        return storeGetApprovedPromptAdditions(agentId, limit);
    }

    /**
     * 프롬프트 제안 목록 조회 (관리자 검토용).
     */
    async listSuggestions(opts: {
        status?: 'pending' | 'approved' | 'rejected' | 'all';
        agentId?: string;
        limit?: number;
    } = {}): Promise<PromptSuggestionRow[]> {
        return storeListSuggestions(opts);
    }

    /**
     * 프롬프트 제안의 상태를 변경합니다 (관리자 승인/거부). 미존재 시 false, DB 오류는 throw.
     */
    async setSuggestionStatus(id: string, status: 'approved' | 'rejected'): Promise<boolean> {
        return storeSetSuggestionStatus(id, status);
    }

    /**
     * 전체 통계 조회 (동기 — 인메모리 배열 기반)
     */
    getOverallStats(): {
        totalFeedbacks: number;
        avgRating: number;
        topAgents: { agentId: string; score: number }[];
        worstAgents: { agentId: string; score: number }[];
    } {
        const totalFeedbacks = this.feedbacks.length;

        if (totalFeedbacks === 0) {
            return {
                totalFeedbacks: 0,
                avgRating: 0,
                topAgents: [],
                worstAgents: []
            };
        }

        const avgRating = this.feedbacks.reduce((sum, f) => sum + f.rating, 0) / totalFeedbacks;

        // 에이전트별 평균 점수 계산
        const agentMap: Map<string, number[]> = new Map();
        for (const f of this.feedbacks) {
            const ratings = agentMap.get(f.agentId) || [];
            ratings.push(f.rating);
            agentMap.set(f.agentId, ratings);
        }

        const agentScores = Array.from(agentMap.entries())
            .map(([agentId, ratings]) => ({
                agentId,
                score: Math.round((ratings.reduce((sum, r) => sum + r, 0) / ratings.length) * 20)
            }))
            .sort((a, b) => b.score - a.score);

        return {
            totalFeedbacks,
            avgRating: Math.round(avgRating * 10) / 10,
            topAgents: agentScores.slice(0, 5),
            worstAgents: [...agentScores].reverse().slice(0, 5)
        };
    }
}

// 싱글톤 인스턴스
let learningSystemInstance: AgentLearningSystem | null = null;

/**
 * AgentLearningSystem 싱글톤 인스턴스를 반환합니다.
 *
 * @returns AgentLearningSystem 싱글톤 인스턴스
 */
export function getAgentLearningSystem(): AgentLearningSystem {
    if (!learningSystemInstance) {
        learningSystemInstance = new AgentLearningSystem();
    }
    return learningSystemInstance;
}
