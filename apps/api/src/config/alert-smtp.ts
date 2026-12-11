import { z } from 'zod';

export const SMTP_IMPLICIT_TLS_PORT = 465;
export const SMTP_TIMEOUT_MS = 15_000;
export const SMTP_ALERT_SEVERITIES: ReadonlySet<string> = new Set(['warning', 'critical']);

/** 메일 제목·본문 첫 줄에 싣는 알림 제목의 최대 글자 수(코드 포인트) — 넘으면 잘라 생략 표시를 붙인다. */
export const SMTP_SUBJECT_TITLE_MAX_CHARS = 120;
/** 잘린 알림 제목 끝에 붙이는 생략 표시 */
export const SMTP_SUBJECT_TITLE_ELLIPSIS = '…';
/** 메일 헤더 주입을 막으려 공백 하나로 접는 문자 — 제어 문자(CR·LF·탭·NEL 등)와 줄·문단 구분자 */
export const SMTP_SUBJECT_LINE_BREAK_PATTERN = /[\p{Cc}\p{Zl}\p{Zp}]+/gu;

const SMTP_PORT_MIN = 1;
const SMTP_PORT_MAX = 65_535;
const SMTP_PORT_PATTERN = /^[0-9]+$/;

export const smtpHost = z.hostname({ error: '호스트 이름만 입력하세요 (예: mail.example.com)' });
export const smtpAddress = z.email({ error: '메일 주소여야 합니다' });
export const smtpPort = z.string().trim().refine((value) => {
    const port = Number(value);
    return SMTP_PORT_PATTERN.test(value) && port >= SMTP_PORT_MIN && port <= SMTP_PORT_MAX;
}, `${SMTP_PORT_MIN}~${SMTP_PORT_MAX} 포트여야 합니다`);

export const smtpRecipients = z.string()
    .transform((value) => value.split(',').map((address) => address.trim()))
    .pipe(z.array(smtpAddress))
    .transform((addresses) => [...new Set(addresses)]);
