import { z } from 'zod';

export const SMTP_IMPLICIT_TLS_PORT = 465;
export const SMTP_TIMEOUT_MS = 15_000;
export const SMTP_ALERT_SEVERITIES: ReadonlySet<string> = new Set(['warning', 'critical']);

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
