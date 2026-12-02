import { BaseRepository } from './base-repository';

export class LlmRequestMetricRepository extends BaseRepository {
    async summarizeByUser(userId: string, from: Date, to: Date): Promise<{ requests: number; errors: number; avgResponseTime: number } | null> {
        const result = await this.query<{ requests: string; errors: string; duration: string | null }>(
            `SELECT COUNT(*)::text AS requests, COUNT(error_code)::text AS errors, AVG(total_ms)::text AS duration
               FROM llm_request_metrics WHERE user_id = $1 AND created_at >= $2 AND created_at < $3`,
            [userId, from.toISOString(), to.toISOString()],
        );
        const metric = result.rows[0];
        const requests = Number(metric?.requests ?? 0);
        return requests > 0 ? { requests, errors: Number(metric.errors), avgResponseTime: Number(metric.duration) } : null;
    }
}
