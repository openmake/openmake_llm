/**
 * 운영자 알림 메일(SMTP) 채널 — 설정 해석·전송기 생성·메일 조립·발송.
 *
 * AlertSystem(monitoring/alerts)의 쿨다운·기록·채널 목록 상태와 무관한 부분만 모았다.
 * AlertSystem 은 전송기와 설정을 들고 있다가 메일 채널 차례에 `sendAlertEmail` 을 부른다.
 *
 * @module monitoring/alert-email
 */

import nodemailer, { type Transporter } from 'nodemailer';
import { createLogger } from '../utils/logger';
import { getConfig } from '../config/env';
import {
    SMTP_ALERT_SEVERITIES, SMTP_IMPLICIT_TLS_PORT, SMTP_SUBJECT_LINE_BREAK_PATTERN, SMTP_SUBJECT_TITLE_ELLIPSIS,
    SMTP_SUBJECT_TITLE_MAX_CHARS, SMTP_TIMEOUT_MS, smtpAddress, smtpHost, smtpRecipients,
} from '../config/alert-smtp';
import { SLO_IDS } from '../config/slo';
import { redactEmails, redactSecrets } from '../utils/redact';

// 로그 줄이 분리 전과 같도록 AlertSystem 과 같은 이름을 쓴다.
const logger = createLogger('AlertSystem');

/** 이메일 발송 설정 (SMTP) */
export interface AlertEmailConfig {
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
}

/** 메일에 쓰는 알림 필드 — AlertSystem 의 알림 메시지에서 메시지 본문을 뺀 모양 */
export interface AlertEmailInput {
    type: string;
    severity: string;
    title: string;
    data?: Record<string, unknown>;
    timestamp: Date;
}

/** env 와 system_settings 의 유효값이 모두 갖춰졌을 때만 메일 채널을 구성한다. */
export function resolveEmailConfig(): AlertEmailConfig | undefined {
    const cfg = getConfig();
    const host = smtpHost.safeParse(cfg.smtpHost.trim());
    const user = smtpAddress.safeParse(cfg.smtpUser.trim());
    const pass = cfg.smtpPassword;
    const recipients = smtpRecipients.safeParse(cfg.alertEmailTo);
    if (!host.success || !user.success || !pass.trim() || cfg.smtpPort === undefined || !recipients.success) return undefined;
    return { host: host.data, port: cfg.smtpPort, auth: { user: user.data, pass }, recipients: recipients.data };
}

/** 모든 SMTP 인증은 TLS 연결에서 수행한다. */
export function createEmailTransport(email: AlertEmailConfig | undefined): Transporter | null {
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

/**
 * 메일 제목·본문 첫 줄에 싣는 알림 제목.
 * 줄바꿈 등 제어 문자를 공백으로 접어 헤더 주입을 막고, 자격증명과 이메일 주소(감사 알림의 행위자 등)를
 * 가린 뒤 길이를 자른다(자른 뒤에 가리면 경계에 걸린 토큰·주소 앞부분이 패턴에 안 맞아 그대로 나간다).
 * 메일 채널만 가린다 — 콘솔·웹훅·alert_history 의 제목은 원문 그대로다.
 */
function emailAlertTitle(title: string): string {
    const masked = redactEmails(redactSecrets(title.replace(SMTP_SUBJECT_LINE_BREAK_PATTERN, ' '))).trim();
    const chars = Array.from(masked);
    if (chars.length <= SMTP_SUBJECT_TITLE_MAX_CHARS) return masked;
    return `${chars.slice(0, SMTP_SUBJECT_TITLE_MAX_CHARS).join('').trimEnd()}${SMTP_SUBJECT_TITLE_ELLIPSIS}`;
}

/**
 * 메일 제목과 일반 텍스트 본문을 조립한다.
 * 알림 제목·유형·심각도·시각과 등록된 SLO 식별자만 담는다.
 * 제목은 메일만 보고 무슨 알림인지 알 수 있게 싣되 자격증명·이메일 주소를 가리고 한 줄로 접어 길이를 자른다.
 */
export function buildAlertEmail(alert: AlertEmailInput): { subject: string; text: string } {
    // 감사 알림의 메시지·data 에는 사용자 이름, IP, 임의의 변경 상세가 들어올 수 있어 싣지 않는다.
    const evaluations = alert.type === 'slo_burn_rate' && Array.isArray(alert.data?.evaluations) ? alert.data.evaluations : [];
    const sloIds = SLO_IDS.filter((id) => evaluations.some((evaluation: unknown) =>
        typeof evaluation === 'object' && evaluation !== null && 'sloId' in evaluation && evaluation.sloId === id));
    const severity = alert.severity.toUpperCase();
    const title = emailAlertTitle(alert.title) || alert.type;
    const text = [title, `[${severity}] ${alert.type}`, `발생 시각: ${alert.timestamp.toISOString()}`];
    if (sloIds.length) text.push(`대상 SLO: ${sloIds.join(', ')}`);
    return { subject: `[OpenMake LLM] ${severity}: ${title}`, text: text.join('\n') };
}

/**
 * 이메일로 알림을 발송합니다. warning·critical 만 보내고, 전송기나 수신자가 없으면 아무것도 하지 않는다.
 *
 * @param transporter - createEmailTransport 로 만든 전송기
 * @param email - 메일 채널 설정
 * @param alert - 알림 메시지
 */
export async function sendAlertEmail(
    transporter: Transporter | null,
    email: AlertEmailConfig | undefined,
    alert: AlertEmailInput,
): Promise<void> {
    if (!SMTP_ALERT_SEVERITIES.has(alert.severity) || !transporter || !email?.recipients.length) return;

    await transporter.sendMail({ from: email.auth.user, to: email.recipients, ...buildAlertEmail(alert) });

    logger.info('이메일 알림 발송');
}
