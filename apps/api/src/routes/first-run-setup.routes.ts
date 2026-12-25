/**
 * @module routes/first-run-setup
 * @description 첫 실행 셋업 마법사 API — admin 0명일 때만 동작하는 일회성 공개 엔드포인트.
 *
 *   GET  /api/setup/status — { setupNeeded } (+needed 일 때만 defaults.llmBaseUrl)
 *   POST /api/setup        — 관리자 생성 + LLM 게이트웨이 설정(선택) 저장
 *
 * admin 역할 사용자가 1명이라도 있으면 POST 는 403 — 기존 배포에는 영구 무영향.
 * 관리자 생성은 audit `setup.completed`(warning) 로 기록된다.
 *
 */
import { Router, type Request, type Response } from 'express';
import * as path from 'path';
import { z } from 'zod';
import type { PasswordRule } from '@openmake/shared-types';
import { invalidFields, validate } from '../middlewares/validation';
import { asyncHandler } from '../utils/error-handler';
import { because, success, badRequest, forbidden } from '../utils/api-response';
import { getUserManager } from '../data/user-manager';
import { withAdvisoryLock } from '../data/advisory-lock';
import { FIRST_RUN_SETUP_ADVISORY_LOCK_KEY } from '../config/constants';
import { PASSWORD_POLICY } from '../config/runtime-limits';
import { getSystemSettingsService } from '../services/system-settings-service';
import { SETTING_DEFS_BY_KEY } from '../config/system-settings-registry';
import { getAuditService } from '../services/AuditService';
import { runFirstRunHooks } from '../addon-host/contributions';
import { getConfig } from '../config/env';
import { createLogger } from '../utils/logger';

const logger = createLogger('FirstRunSetupRoutes');

// ADMIN_PASSWORD 정책과 동일 (8자+, 대문자/숫자/특수문자) — 규칙마다 화면이 읽을 이름과 글
const PASSWORD_RULE_TEXT = {
    length: '비밀번호는 8자 이상이어야 합니다',
    uppercase: '대문자를 1자 이상 포함해야 합니다',
    digit: '숫자를 1자 이상 포함해야 합니다',
    special: '특수문자를 1자 이상 포함해야 합니다',
} satisfies Partial<Record<PasswordRule, string>>;

/** 비밀번호 규칙을 어겼으면 가입과 같은 까닭을 준다 — 다른 값도 틀렸으면 가입처럼 비밀번호를 먼저 말한다 */
function passwordPolicyReason(issues: z.core.$ZodIssue[]) {
    const broken = new Set(issues.filter((i) => i.path[0] === 'adminPassword').map((i) => i.message));
    const rules = (Object.keys(PASSWORD_RULE_TEXT) as Array<keyof typeof PASSWORD_RULE_TEXT>).filter((rule) => broken.has(PASSWORD_RULE_TEXT[rule]));
    return rules.length > 0 ? because('PASSWORD_POLICY', { rules, minLength: PASSWORD_POLICY.MIN_LENGTH }) : undefined;
}

const setupSchema = z.object({
    adminEmail: z.string().trim().email('올바른 이메일 형식이 아닙니다').max(200),
    adminPassword: z
        .string()
        .min(PASSWORD_POLICY.MIN_LENGTH, PASSWORD_RULE_TEXT.length)
        .max(200)
        .regex(/[A-Z]/, PASSWORD_RULE_TEXT.uppercase)
        .regex(/[0-9]/, PASSWORD_RULE_TEXT.digit)
        .regex(/[^A-Za-z0-9]/, PASSWORD_RULE_TEXT.special),
    llmBaseUrl: z.string().trim().max(2000).optional(),
    llmApiKey: z.string().trim().max(2000).optional(),
});

function adminExists(): Promise<boolean> {
    return getUserManager().hasAdminUser();
}

export const firstRunSetupRouter = Router();

firstRunSetupRouter.get('/status', asyncHandler(async (_req: Request, res: Response) => {
    const setupNeeded = !(await adminExists());
    // defaults 는 setupNeeded 일 때만 노출 (공개 endpoint 정보 최소화)
    res.json(success(setupNeeded
        ? { setupNeeded, defaults: { llmBaseUrl: getConfig().llmBaseUrl } }
        : { setupNeeded }));
}));

firstRunSetupRouter.post('/', validate(setupSchema, passwordPolicyReason), asyncHandler(async (req: Request, res: Response) => {
    // admin 존재 확인 → 생성 사이를 advisory lock 으로 직렬화 — 동시 요청이 각각 "admin 없음"을 보고
    // 복수 관리자를 만드는 경합 차단 (2026-09-02 보안 리뷰 L5). 세션 락이라 전용 client 로 잡는다.
    await withAdvisoryLock(FIRST_RUN_SETUP_ADVISORY_LOCK_KEY, () => runSetup(req, res));
}));

async function runSetup(req: Request, res: Response): Promise<void> {
    if (await adminExists()) {
        res.status(403).json(forbidden('셋업이 이미 완료되었습니다 (관리자 계정 존재)'));
        return;
    }
    const body = req.body as z.infer<typeof setupSchema>;

    // LLM 설정은 관리자 생성 전에 registry 검증만 미리 수행 (생성 후 실패 시 반쪽 상태 방지)
    const llmEntries: Record<string, string> = {};
    if (body.llmBaseUrl) llmEntries.LLM_BASE_URL = body.llmBaseUrl;
    if (body.llmApiKey) llmEntries.LLM_API_KEY = body.llmApiKey;
    for (const [key, raw] of Object.entries(llmEntries)) {
        const parsed = SETTING_DEFS_BY_KEY.get(key)!.validate.safeParse(raw);
        if (!parsed.success) {
            res.status(400).json(badRequest(`'${key}': ${parsed.error.issues[0]?.message ?? '형식 오류'}`, invalidFields(parsed.error.issues, key === 'LLM_BASE_URL' ? 'llmBaseUrl' : 'llmApiKey')));
            return;
        }
        llmEntries[key] = parsed.data;
    }

    const admin = await getUserManager().createUser({
        email: body.adminEmail,
        password: body.adminPassword,
        role: 'admin',
        emailVerified: true,
    });
    if (!admin) {
        res.status(400).json(badRequest('해당 이메일의 사용자가 이미 존재합니다', because('EMAIL_ALREADY_REGISTERED')));
        return;
    }

    if (Object.keys(llmEntries).length > 0) {
        await getSystemSettingsService().update(llmEntries, String(admin.id));
    }

    // 켜진 add-on 의 첫 실행 훅 — 어떤 add-on 이 무엇을 하는지 Base 는 모르고 결과만 남긴다(전 경로 fail-open).
    for (const hook of runFirstRunHooks(path.resolve(__dirname, '../../../../.env'))) {
        if (hook.applied) logger.info(`첫 실행 훅 적용: ${hook.label}`);
        else if (hook.reason !== 'explicit') logger.info(`첫 실행 훅 건너뜀: ${hook.label} (${hook.reason})`);
    }

    try {
        await getAuditService().logAudit({
            action: 'setup.completed',
            userId: String(admin.id),
            resourceType: 'setup',
            details: { adminEmail: body.adminEmail, llmConfigured: Object.keys(llmEntries) },
        });
    } catch (err) {
        logger.error('셋업 완료 감사 기록 실패 (셋업은 완료됨):', err);
    }

    logger.info(`첫 실행 셋업 완료 — 관리자 ${body.adminEmail} 생성`);
    res.json(success({ completed: true }));
}
