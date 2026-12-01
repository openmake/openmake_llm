/**
 * Skills Routes 보조 — skills.routes.ts 에서 분리한 순수 헬퍼 (max-lines 가드).
 *
 * - skillCreateKeyGen: Skill Creator rate limiter 키 생성기
 *
 * @module addons/skill-runtime/routes/skills-route-helpers
 */

import { Request } from 'express';
import { ipKeyGenerator } from 'express-rate-limit';

export function skillCreateKeyGen(prefix: string) {
    return (req: Request): string => {
        const uid = req.user
            ? ('userId' in req.user ? (req.user as { userId: string }).userId : req.user.id?.toString())
            : undefined;
        return uid ? `${prefix}:user:${uid}` : `${prefix}:ip:${ipKeyGenerator(req.ip || 'unknown')}`;
    };
}
