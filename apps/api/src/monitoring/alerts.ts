/**
 * ============================================================
 * Alert System - 시스템 알림 및 경고 관리
 * ============================================================
 *
 * API 할당량 경고, 시스템 이상 감지, 에러율 급증 등의 이벤트를
 * 콘솔, 이메일, Webhook 채널로 발송하는 알림 시스템입니다.
 *
 * @module monitoring/alerts
 * @description
 * - 다중 채널 알림 발송 (console, email, webhook)
 * - 심각도 기반 분류 (info, warning, critical)
 * - 7가지 알림 타입 (할당량, API 에러, 시스템 과부하, 키 소진, 응답 시간, 에러율)
 * - 쿨다운 메커니즘으로 중복 알림 방지 (기본 15분)
 * - 알림 히스토리 보관 (최대 100건)
 * - Nodemailer 기반 이메일 발송
 * - 싱글톤 패턴으로 전역 인스턴스 관리
 */

import nodemailer, { type Transporter } from 'nodemailer';
import type { Pool } from 'pg';
import { createLogger } from '../utils/logger';
import { ALERT_THRESHOLDS } from '../config/timeouts';
import { ALERT_DEFAULTS } from '../config/core-runtime-limits';
import { getConfig } from '../config/env';
import {
    SMTP_ALERT_SEVERITIES, SMTP_IMPLICIT_TLS_PORT, SMTP_SUBJECT_LINE_BREAK_PATTERN, SMTP_SUBJECT_TITLE_ELLIPSIS,
    SMTP_SUBJECT_TITLE_MAX_CHARS, SMTP_TIMEOUT_MS, smtpAddress, smtpHost, smtpRecipients,
} from '../config/alert-smtp';
import { SLO_IDS } from '../config/slo';
import { redactSecrets } from '../utils/redact';
import type { AgentTaskAlertType } from './agent-task-alerts';

const logger = createLogger('AlertSystem');

/**
 * config(env + system settings overlay)에서 운영자 webhook URL 을 해석합니다.
 * getConfig 는 미설정을 '' 로 반환하므로 undefined 로 정규화한다
 * (webhookUrlBySeverity 는 `?? fallback` 체인이라 '' 가 남으면 fallback 이 죽는다).
 */
function resolveOperatorWebhooks(): {
    url?: string;
    bySeverity: { info?: string; warning?: string; critical?: string };
} {
    const cfg = getConfig();
    const norm = (s: string): string | undefined => s.trim() || undefined;
    const url = norm(cfg.operatorWebhookUrl);
    return {
        url,
        bySeverity: {
            // info 는 명시 시만 발송 (default 미설정 — Slack noise 차단)
            info: norm(cfg.operatorWebhookUrlInfo),
            // warning/critical 은 specific 우선, legacy fallback
            warning: norm(cfg.operatorWebhookUrlWarning) ?? url,
            critical: norm(cfg.operatorWebhookUrlCritical) ?? url,
        },
    };
}

/** env 와 system_settings 의 유효값이 모두 갖춰졌을 때만 메일 채널을 구성한다. */
function resolveEmailConfig(): AlertConfig['emailConfig'] {
    const cfg = getConfig();
    const host = smtpHost.safeParse(cfg.smtpHost.trim());
    const user = smtpAddress.safeParse(cfg.smtpUser.trim());
    const pass = cfg.smtpPassword;
    const recipients = smtpRecipients.safeParse(cfg.alertEmailTo);
    if (!host.success || !user.success || !pass.trim() || cfg.smtpPort === undefined || !recipients.success) return undefined;
    return { host: host.data, port: cfg.smtpPort, auth: { user: user.data, pass }, recipients: recipients.data };
}

/**
 * 메일 제목·본문 첫 줄에 싣는 알림 제목.
 * 줄바꿈 등 제어 문자를 공백으로 접어 헤더 주입을 막고, 자격증명을 가린 뒤 길이를 자른다
 * (자른 뒤에 가리면 경계에 걸린 토큰 앞부분이 패턴에 안 맞아 그대로 나간다).
 */
function emailAlertTitle(title: string): string {
    const masked = redactSecrets(title.replace(SMTP_SUBJECT_LINE_BREAK_PATTERN, ' ')).trim();
    const chars = Array.from(masked);
    if (chars.length <= SMTP_SUBJECT_TITLE_MAX_CHARS) return masked;
    return `${chars.slice(0, SMTP_SUBJECT_TITLE_MAX_CHARS).join('').trimEnd()}${SMTP_SUBJECT_TITLE_ELLIPSIS}`;
}

/** 알림 발송 채널 타입 */
type AlertChannel = 'console' | 'email' | 'webhook';

/** 알림 심각도 레벨 */
type AlertSeverity = 'info' | 'warning' | 'critical';

/** 알림 이벤트 타입 */
type AlertType =
    | 'quota_warning'
    | 'quota_critical'
    | 'api_error'
    | 'system_overload'
    | 'key_exhausted'
    | 'response_time_spike'
    | 'error_rate_spike'
    | 'minor_pending_registered'  // GDPR Phase D — 14세 미만 가입 대기
    | 'slo_burn_rate'  // F24.8 — SLO 에러 버짓 burn-rate(monitoring/slo-runner)
    | AgentTaskAlertType;  // R8·R9 — 에이전트 작업 알림 5종 + 해소 3종(#1478, monitoring/agent-task-alerts)

/**
 * 알림 메시지 인터페이스
 *
 * @interface AlertMessage
 */
interface AlertMessage {
    /** 알림 이벤트 타입 */
    type: AlertType;
    /** 심각도 레벨 */
    severity: AlertSeverity;
    /** 알림 제목 */
    title: string;
    /** 알림 상세 메시지 */
    message: string;
    /** 추가 데이터 (키ID, 사용률 등) */
    data?: Record<string, unknown>;
    /** 알림 발생 시점 */
    timestamp: Date;
}

/**
 * 알림 시스템 설정 인터페이스
 *
 * @interface AlertConfig
 */
interface AlertConfig {
    /** 알림 시스템 활성화 여부 */
    enabled: boolean;
    /** 사용할 알림 채널 목록 */
    channels: AlertChannel[];
    /** 이메일 발송 설정 (SMTP) */
    emailConfig?: {
        /** SMTP 서버 호스트 */
        host: string;
        /** SMTP 서버 포트 */
        port: number;
        /** SMTP 인증 정보 */
        auth: {
            /** SMTP 사용자명 */
            user: string;
            /** SMTP 비밀번호 */
            pass: string;
        };
        /** 알림 수신자 이메일 목록 */
        recipients: string[];
    };
    /** Webhook 발송 URL (단일, 전체 severity 공통) */
    webhookUrl?: string;
    /**
     * Severity 별 webhook URL — channel 분리 시 사용. env 자동 활성:
     *   - OPERATOR_WEBHOOK_URL_CRITICAL  (없으면 OPERATOR_WEBHOOK_URL fallback)
     *   - OPERATOR_WEBHOOK_URL_WARNING   (없으면 OPERATOR_WEBHOOK_URL fallback)
     *   - OPERATOR_WEBHOOK_URL_INFO      (없으면 미발송 — info 는 console 만 default)
     * resolve 우선순위: severity-specific > legacy webhookUrl.
     */
    webhookUrlBySeverity?: { info?: string; warning?: string; critical?: string };
    /** 알림 발동 임계값 설정 */
    thresholds: {
        /** 할당량 경고 임계값 (%, 기본 70%) */
        quotaWarningPercent: number;
        /** 할당량 위험 임계값 (%, 기본 90%) */
        quotaCriticalPercent: number;
        /** 응답 시간 임계값 (ms, 기본 5000ms) */
        responseTimeMs: number;
        /** 에러율 임계값 (%, 기본 10%) */
        errorRatePercent: number;
    };
    /** 중복 알림 방지 쿨다운 시간 (분, 기본 15분). severity 별 차등 사용 시 무시. */
    cooldownMinutes: number;
    /**
     * Severity 별 차등 쿨다운 (분). env 자동 활성:
     *   - ALERT_COOLDOWN_INFO_MIN (default 60) — 빈도 높은 register/login_failed 등
     *   - ALERT_COOLDOWN_WARNING_MIN (default 15) — 기본
     *   - ALERT_COOLDOWN_CRITICAL_MIN (default 1) — user_deleted 등 즉시 알림
     */
    cooldownBySeverity?: { info: number; warning: number; critical: number };
}

/**
 * 알림 시스템 클래스
 *
 * 다중 채널(콘솔, 이메일, Webhook)로 알림을 발송하며,
 * 쿨다운 메커니즘으로 동일 타입/심각도의 중복 알림을 방지합니다.
 * 알림 히스토리는 최대 100건까지 보관합니다.
 *
 * @class AlertSystem
 */
export class AlertSystem {
    /** 알림 시스템 설정 */
    private config: AlertConfig;
    /** Nodemailer 이메일 전송기 */
    private transporter: Transporter | null = null;
    /** 알림 타입별 마지막 발송 시간 (쿨다운 체크용) */
    private lastAlerts: Map<string, Date> = new Map();
    /** 알림 히스토리 (최대 100건) */
    private alertHistory: AlertMessage[] = [];
    /** PostgreSQL Pool (alert_history DB 영속화용) */
    private pool: Pool | null = null;

    /**
     * AlertSystem 인스턴스를 생성합니다.
     *
     * 기본값: enabled=true, channels=['console'], cooldown=15분
     * emailConfig가 제공되면 Nodemailer 전송기를 자동 초기화합니다.
     *
     * @param config - 알림 설정 (부분 지정 가능, 미지정 항목은 기본값 사용)
     */
    constructor(config?: Partial<AlertConfig>) {
        // env-driven defaults — config 미지정 시 환경변수(getConfig, system settings overlay 포함)로 자동 활성.
        // OPERATOR_WEBHOOK_URL (Slack/Discord incoming webhook) 가 있으면 webhook 채널 자동 추가.
        // severity 별 URL (CRITICAL/WARNING/INFO) 우선, 없으면 legacy 단일 URL fallback.
        const hooks = resolveOperatorWebhooks();
        const anyWebhook = hooks.url || hooks.bySeverity.info || hooks.bySeverity.warning || hooks.bySeverity.critical;
        const defaultChannels: AlertChannel[] = ['console'];
        if (anyWebhook) defaultChannels.push('webhook');
        const managedEmailConfig = config?.emailConfig === undefined ? resolveEmailConfig() : undefined;
        const emailConfig = config?.emailConfig ?? managedEmailConfig;
        this.transporter = this.createEmailTransport(emailConfig);
        if (managedEmailConfig && this.transporter) defaultChannels.push('email');

        this.config = {
            enabled: config?.enabled ?? true,
            channels: config?.channels ?? defaultChannels,
            thresholds: {
                quotaWarningPercent: config?.thresholds?.quotaWarningPercent ?? ALERT_DEFAULTS.QUOTA_WARNING_PERCENT,
                quotaCriticalPercent: config?.thresholds?.quotaCriticalPercent ?? ALERT_DEFAULTS.QUOTA_CRITICAL_PERCENT,
                responseTimeMs: config?.thresholds?.responseTimeMs ?? ALERT_THRESHOLDS.RESPONSE_TIME_MS,
                errorRatePercent: config?.thresholds?.errorRatePercent ?? ALERT_DEFAULTS.ERROR_RATE_PERCENT
            },
            cooldownMinutes: config?.cooldownMinutes ?? ALERT_DEFAULTS.COOLDOWN_MINUTES,
            emailConfig,
            webhookUrl: config?.webhookUrl ?? hooks.url,
            webhookUrlBySeverity: config?.webhookUrlBySeverity ?? hooks.bySeverity,
            cooldownBySeverity: config?.cooldownBySeverity ?? {
                info: parseInt(process.env.ALERT_COOLDOWN_INFO_MIN ?? '60', 10),
                warning: parseInt(process.env.ALERT_COOLDOWN_WARNING_MIN ?? '15', 10),
                critical: parseInt(process.env.ALERT_COOLDOWN_CRITICAL_MIN ?? '1', 10),
            }
        };

        logger.info('알림 시스템 초기화됨', { channels: this.config.channels });
    }

    /** 모든 SMTP 인증은 TLS 연결에서 수행한다. */
    private createEmailTransport(email: AlertConfig['emailConfig']): Transporter | null {
        if (!email) return null;

        const secure = email.port === SMTP_IMPLICIT_TLS_PORT;
        try {
            return nodemailer.createTransport({
                host: email.host,
                port: email.port,
                secure,
                requireTLS: !secure,
                auth: email.auth,
                dnsTimeout: SMTP_TIMEOUT_MS,
                connectionTimeout: SMTP_TIMEOUT_MS,
                greetingTimeout: SMTP_TIMEOUT_MS,
                socketTimeout: SMTP_TIMEOUT_MS,
            });
        } catch {
            logger.error('알림 메일 전송기 초기화 실패');
            return null;
        }
    }

    /** 메일 채널 구성을 config 에서 다시 해석합니다 — 관리자 시스템 설정 변경을 재시작 없이 반영. */
    reloadEmailChannel(): void {
        this.config.emailConfig = resolveEmailConfig();
        this.transporter = this.createEmailTransport(this.config.emailConfig);
        const idx = this.config.channels.indexOf('email');
        if (this.transporter && idx < 0) this.config.channels.push('email');
        if (!this.transporter && idx >= 0) this.config.channels.splice(idx, 1);
    }

    /**
     * webhook 채널 구성을 config(env + system settings overlay)에서 다시 해석합니다.
     *
     * admin 시스템 설정에서 OPERATOR_WEBHOOK_URL* 변경 시 호출 — 싱글톤이 생성자에서
     * 1회 읽은 URL 을 재시작 없이 갱신한다. 생성자에 명시 전달된 webhookUrl 설정도
     * 덮어쓰므로, 런타임 설정 변경 경로에서만 호출할 것.
     */
    reloadWebhookChannels(): void {
        const hooks = resolveOperatorWebhooks();
        this.config.webhookUrl = hooks.url;
        this.config.webhookUrlBySeverity = hooks.bySeverity;

        const anyWebhook = !!(hooks.url || hooks.bySeverity.info || hooks.bySeverity.warning || hooks.bySeverity.critical);
        const idx = this.config.channels.indexOf('webhook');
        if (anyWebhook && idx < 0) this.config.channels.push('webhook');
        if (!anyWebhook && idx >= 0) this.config.channels.splice(idx, 1);
        logger.info('AlertSystem: webhook 채널 재구성됨', { channels: this.config.channels });
    }

    /**
     * PostgreSQL Pool을 주입하여 alert_history 테이블에 영속화를 활성화합니다.
     *
     * @param pool - pg Pool 인스턴스
     */
    setPool(pool: Pool): void {
        this.pool = pool;
        logger.info('AlertSystem: DB 영속화 활성화됨');
    }

    /**
     * 특정 alert key 의 cooldown 을 제거합니다.
     *
     * 운영자가 ack 처리한 경우 호출 — 동일 type+severity 의 다음 발생을 즉시 통보.
     * 일반 cooldown 정책 (severity 별 60/15/1분) 우회. ack 후 incident 재발생 시
     * 운영자가 바로 인지해야 하는 시나리오 (예: critical 가 1분 cooldown 이라도
     * ack 한 직후 같은 critical 다시 발생하면 즉시 통보).
     *
     * @param type - 알림 이벤트 타입
     * @param severity - 심각도 레벨 (key 형식: `${type}:${severity}`)
     * @returns 제거된 cooldown 이 있었으면 true, 없었으면 false (이미 만료/미발동)
     */
    clearCooldown(type: AlertType | string, severity: AlertSeverity): boolean {
        const alertKey = `${type}:${severity}`;
        const had = this.lastAlerts.delete(alertKey);
        if (had) {
            logger.info(`[AlertSystem] cooldown cleared: ${alertKey}`);
        }
        return had;
    }

    /**
     * 알림을 발송합니다.
     *
     * 쿨다운 기간 내 동일 타입/심각도의 알림은 무시됩니다.
     * 설정된 모든 채널로 순차 발송합니다.
     *
     * @param type - 알림 이벤트 타입
     * @param severity - 심각도 레벨
     * @param title - 알림 제목
     * @param message - 알림 상세 메시지
     * @param data - 추가 데이터 (선택)
     */
    async sendAlert(
        type: AlertType,
        severity: AlertSeverity,
        title: string,
        message: string,
        data?: Record<string, unknown>
    ): Promise<void> {
        if (!this.config.enabled) return;

        // 쿨다운 체크 — severity 별 차등 cooldown (cooldownBySeverity 우선, fallback cooldownMinutes)
        const cooldownMin = this.config.cooldownBySeverity?.[severity] ?? this.config.cooldownMinutes;
        const alertKey = `${type}:${severity}`;
        const lastAlert = this.lastAlerts.get(alertKey);
        if (lastAlert) {
            const elapsed = (Date.now() - lastAlert.getTime()) / 1000 / 60;
            if (elapsed < cooldownMin) {
                logger.debug(`알림 쿨다운 중: ${alertKey} severity=${severity} (${(cooldownMin - elapsed).toFixed(1)}분 남음, cooldown=${cooldownMin}분)`);
                return;
            }
        }

        const alert: AlertMessage = {
            type,
            severity,
            title,
            message,
            data,
            timestamp: new Date()
        };

        // 히스토리 저장
        this.alertHistory.push(alert);
        if (this.alertHistory.length > ALERT_DEFAULTS.HISTORY_MAX_ENTRIES) {
            this.alertHistory.shift();
        }

        // DB 영속화 (pool이 주입된 경우)
        if (this.pool) {
            this.pool.query(
                'INSERT INTO alert_history (type, severity, title, message, data) VALUES ($1, $2, $3, $4, $5)',
                [alert.type, alert.severity, alert.title, alert.message,
                 alert.data !== undefined ? JSON.stringify(alert.data) : null]
            ).catch((err: Error) => logger.error('[AlertSystem] alert_history DB 저장 실패:', err));
        }

        // 마지막 알림 시간 기록
        this.lastAlerts.set(alertKey, new Date());

        // 각 채널로 발송
        for (const channel of this.config.channels) {
            await this.sendToChannel(channel, alert);
        }
    }

    /**
     * 지정된 채널로 알림을 발송합니다.
     *
     * @param channel - 발송 채널 (console/email/webhook)
     * @param alert - 알림 메시지 객체
     * @throws 채널 발송 실패 시 에러를 로깅하고 계속 진행
     */
    private async sendToChannel(channel: AlertChannel, alert: AlertMessage): Promise<void> {
        try {
            switch (channel) {
                case 'console':
                    this.sendConsoleAlert(alert);
                    break;
                case 'email':
                    // 감사 기록 등 호출자가 sendAlert 를 기다린다 — 느린 메일 서버가 요청을 붙잡지 않게 기다리지 않는다
                    // SMTP 오류 응답에는 계정 주소 또는 자격증명이 포함될 수 있다.
                    void this.sendEmailAlert(alert).catch(() => logger.error('알림 발송 실패 (email)'));
                    break;
                case 'webhook':
                    await this.sendWebhookAlert(alert);
                    break;
            }
        } catch (error) {
            logger.error(`알림 발송 실패 (${channel}):`, error);
        }
    }

    /**
     * 콘솔에 알림을 출력합니다.
     *
     * 심각도에 따라 이모지를 다르게 표시합니다.
     *
     * @param alert - 알림 메시지 객체
     */
    private sendConsoleAlert(alert: AlertMessage): void {
        const emoji = alert.severity === 'critical' ? '🚨' :
            alert.severity === 'warning' ? '⚠️' : 'ℹ️';

        logger.info(`\n${emoji} [${alert.severity.toUpperCase()}] ${alert.title}`);
        logger.info(`   ${alert.message}`);
        if (alert.data) {
            logger.info(`   데이터: ${JSON.stringify(alert.data, null, 2)}`);
        }
    }

    /**
     * 이메일로 알림을 발송합니다.
     *
     * 알림 제목·유형·심각도·시각과 등록된 SLO 식별자만 일반 텍스트 메일에 담는다.
     * 제목은 메일만 보고 무슨 알림인지 알 수 있게 싣되 자격증명을 가리고 한 줄로 접어 길이를 자른다.
     *
     * @param alert - 알림 메시지 객체
     */
    private async sendEmailAlert(alert: AlertMessage): Promise<void> {
        const email = this.config.emailConfig;
        if (!SMTP_ALERT_SEVERITIES.has(alert.severity) || !this.transporter || !email?.recipients.length) return;

        // 감사 알림의 메시지·data 에는 사용자 이름, IP, 임의의 변경 상세가 들어올 수 있어 싣지 않는다.
        const evaluations = alert.type === 'slo_burn_rate' && Array.isArray(alert.data?.evaluations) ? alert.data.evaluations : [];
        const sloIds = SLO_IDS.filter((id) => evaluations.some((evaluation: unknown) =>
            typeof evaluation === 'object' && evaluation !== null && 'sloId' in evaluation && evaluation.sloId === id));
        const severity = alert.severity.toUpperCase();
        const title = emailAlertTitle(alert.title) || alert.type;
        const text = [title, `[${severity}] ${alert.type}`, `발생 시각: ${alert.timestamp.toISOString()}`];
        if (sloIds.length) text.push(`대상 SLO: ${sloIds.join(', ')}`);

        await this.transporter.sendMail({
            from: email.auth.user,
            to: email.recipients,
            subject: `[OpenMake LLM] ${severity}: ${title}`,
            text: text.join('\n'),
        });

        logger.info('이메일 알림 발송');
    }

    /**
     * Webhook으로 알림을 발송합니다.
     *
     * JSON 페이로드를 POST 요청으로 전송합니다.
     * severity-specific URL 우선 (webhookUrlBySeverity), 없으면 legacy webhookUrl fallback.
     * 둘 다 미설정이면 무시 (info severity 의 일반적 패턴).
     *
     * @param alert - 알림 메시지 객체
     * @throws Webhook 응답이 2xx가 아닌 경우 에러
     */
    private async sendWebhookAlert(alert: AlertMessage): Promise<void> {
        const targetUrl = this.resolveWebhookUrl(alert.severity);
        if (!targetUrl) return;

        const payload = {
            type: alert.type,
            severity: alert.severity,
            title: alert.title,
            message: alert.message,
            data: alert.data,
            timestamp: alert.timestamp.toISOString()
        };

        const response = await fetch(targetUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });

        if (!response.ok) {
            throw new Error(`Webhook 응답 오류: ${response.status}`);
        }

        logger.info(`Webhook 알림 발송 (severity=${alert.severity}): ${alert.title}`);
    }

    /**
     * severity 에 맞는 webhook URL 을 해석합니다.
     * severity-specific URL 우선, fallback 으로 legacy webhookUrl.
     *
     * @param severity - 알림 심각도
     * @returns 해당 severity 의 webhook URL (또는 undefined — 미발송)
     */
    private resolveWebhookUrl(severity: AlertSeverity): string | undefined {
        const bySeverity = this.config.webhookUrlBySeverity?.[severity];
        if (bySeverity) return bySeverity;
        return this.config.webhookUrl;
    }

    // ================================================
    // 편의 메서드 - 특정 알림 타입
    // ================================================

    /**
     * API 할당량 경고 알림을 발송합니다.
     *
     * @param keyId - API 키 식별자
     * @param usagePercent - 현재 사용률 (%)
     * @param remaining - 남은 할당량
     */
    async alertQuotaWarning(keyId: string, usagePercent: number, remaining: number): Promise<void> {
        await this.sendAlert(
            'quota_warning',
            'warning',
            'API 할당량 경고',
            `API 키 ${keyId}의 사용량이 ${usagePercent}%에 도달했습니다.`,
            { keyId, usagePercent, remaining }
        );
    }

    /**
     * API 할당량 위험 알림을 발송합니다 (즉시 조치 필요).
     *
     * @param keyId - API 키 식별자
     * @param usagePercent - 현재 사용률 (%)
     * @param remaining - 남은 할당량
     */
    async alertQuotaCritical(keyId: string, usagePercent: number, remaining: number): Promise<void> {
        await this.sendAlert(
            'quota_critical',
            'critical',
            'API 할당량 위험',
            `API 키 ${keyId}의 사용량이 ${usagePercent}%에 도달했습니다! 즉시 조치 필요!`,
            { keyId, usagePercent, remaining }
        );
    }

    /**
     * API 키 할당량 소진 알림을 발송합니다.
     *
     * @param keyId - 소진된 API 키 식별자
     */
    async alertKeyExhausted(keyId: string): Promise<void> {
        await this.sendAlert(
            'key_exhausted',
            'critical',
            'API 키 소진',
            `API 키 ${keyId}의 할당량이 모두 소진되었습니다. 다른 키로 전환합니다.`,
            { keyId }
        );
    }

    /**
     * 응답 시간 급증 알림을 발송합니다.
     *
     * @param avgResponseTime - 현재 평균 응답 시간 (ms)
     * @param threshold - 임계값 (ms)
     */
    async alertResponseTimeSpike(avgResponseTime: number, threshold: number): Promise<void> {
        await this.sendAlert(
            'response_time_spike',
            'warning',
            '응답 시간 급증',
            `평균 응답 시간이 ${avgResponseTime}ms로 임계값(${threshold}ms)을 초과했습니다.`,
            { avgResponseTime, threshold }
        );
    }

    /**
     * 에러율 급증 알림을 발송합니다.
     *
     * @param errorRate - 현재 에러율 (%)
     * @param threshold - 임계값 (%)
     */
    async alertErrorRateSpike(errorRate: number, threshold: number): Promise<void> {
        await this.sendAlert(
            'error_rate_spike',
            'critical',
            '에러율 급증',
            `에러율이 ${errorRate}%로 임계값(${threshold}%)을 초과했습니다.`,
            { errorRate, threshold }
        );
    }

    /**
     * 알림 히스토리를 조회합니다.
     *
     * @param limit - 반환할 최대 알림 수 (기본값: 50)
     * @returns 최근 알림 메시지 배열
     */
    getAlertHistory(limit: number = 50): AlertMessage[] {
        return this.alertHistory.slice(-limit);
    }

    /**
     * 알림 시스템 상태를 조회합니다.
     *
     * @returns 활성화 여부, 채널 목록, 히스토리 건수
     */
    getStatus(): { enabled: boolean; channels: AlertChannel[]; historyCount: number } {
        return {
            enabled: this.config.enabled,
            channels: this.config.channels,
            historyCount: this.alertHistory.length
        };
    }
}

/** 싱글톤 인스턴스 */
let alertSystemInstance: AlertSystem | null = null;

/**
 * AlertSystem 싱글톤 인스턴스를 반환합니다.
 *
 * 최초 호출 시 기본 설정으로 인스턴스를 생성하고, 이후 동일 인스턴스를 재사용합니다.
 *
 * @returns AlertSystem 싱글톤 인스턴스
 */
export function getAlertSystem(): AlertSystem {
    if (!alertSystemInstance) {
        alertSystemInstance = new AlertSystem();
    }
    return alertSystemInstance;
}

/**
 * 커스텀 설정으로 새로운 AlertSystem 인스턴스를 생성합니다.
 *
 * 싱글톤과 별개로 독립적인 인스턴스가 필요할 때 사용합니다.
 *
 * @param config - 알림 설정 (부분 지정 가능)
 * @returns 새로운 AlertSystem 인스턴스
 */
export function createAlertSystem(config?: Partial<AlertConfig>): AlertSystem {
    return new AlertSystem(config);
}
