/** 운영자 알림 SMTP 채널 — 외부 메일 서버 및 DB 접근 없이 검증한다. */
import { applySettingsOverlay } from '../../config/env';
import { SMTP_SUBJECT_TITLE_ELLIPSIS, SMTP_SUBJECT_TITLE_MAX_CHARS, SMTP_TIMEOUT_MS } from '../../config/alert-smtp';
import { createAlertSystem } from '../alerts';

const sendMail = jest.fn();
const createTransport = jest.fn<{ sendMail: typeof sendMail }, [unknown]>().mockReturnValue({ sendMail });
const logError = jest.fn();

jest.mock('nodemailer', () => ({
    __esModule: true,
    default: { createTransport: (options: unknown) => createTransport(options) },
}));
const safeFetch = jest.fn();
jest.mock('../../security/ssrf-guard', () => ({ safeFetch: (...args: unknown[]) => safeFetch(...args) }));
jest.mock('../../utils/logger', () => ({
    createLogger: () => ({ debug: jest.fn(), info: jest.fn(), error: (...args: unknown[]) => logError(...args) }),
}));

const SMTP = {
    SMTP_HOST: 'mail.example.com',
    SMTP_PORT: '465',
    SMTP_USER: 'alerts@example.com',
    SMTP_PASSWORD: 'test-credential',
    ALERT_EMAIL_TO: 'ops@example.com, admin@example.com, ops@example.com',
};
const SMTP_DISABLED = { SMTP_HOST: '', SMTP_PORT: '', SMTP_USER: '', SMTP_PASSWORD: '', ALERT_EMAIL_TO: '' };
const SUBJECT_PREFIX = '[OpenMake LLM] CRITICAL: ';

/** 제목 하나로 critical 알림 메일을 보내고 그 메일을 돌려준다 */
async function mailFor(title: string): Promise<{ subject: string; text: string }> {
    applySettingsOverlay(SMTP);
    await createAlertSystem().sendAlert('error_rate_spike', 'critical', title, 'message');
    expect(sendMail).toHaveBeenCalledTimes(1);
    return sendMail.mock.calls[0][0];
}

beforeEach(() => {
    jest.clearAllMocks();
    sendMail.mockReset().mockResolvedValue({});
    applySettingsOverlay(SMTP_DISABLED);
});
afterEach(() => {
    jest.restoreAllMocks();
    applySettingsOverlay({});
});

describe('알림 메일 채널', () => {
    it('SMTP 미설정 시 콘솔·기록은 종전대로 동작한다', async () => {
        const alerts = createAlertSystem();
        await alerts.sendAlert('error_rate_spike', 'critical', '기존 제목', '기존 내용');
        expect(alerts.getStatus().channels).toEqual(['console']);
        expect(alerts.getAlertHistory()).toEqual([expect.objectContaining({ title: '기존 제목', message: '기존 내용' })]);
        expect(createTransport).not.toHaveBeenCalled();
        expect(sendMail).not.toHaveBeenCalled();
    });

    it.each(Object.keys(SMTP))('%s 미설정 시 전송기를 만들지 않고 메일도 보내지 않는다', async (missing) => {
        applySettingsOverlay({ ...SMTP, [missing]: '' });
        const alerts = createAlertSystem();
        await alerts.sendAlert('error_rate_spike', 'critical', 'title', 'message');
        expect(alerts.getStatus().channels).not.toContain('email');
        expect(createTransport).not.toHaveBeenCalled();
        expect(sendMail).not.toHaveBeenCalled();
    });

    it.each([
        { SMTP_HOST: 'smtp://mail.example.com' },
        { SMTP_PORT: '65536' },
        { SMTP_PORT: '0x1d1' },
        { SMTP_PASSWORD: '   ' },
        { SMTP_USER: 'invalid' },
        { ALERT_EMAIL_TO: 'ops@example.com, invalid' },
        { ALERT_EMAIL_TO: 'ops@example.com,' },
        { ALERT_EMAIL_TO: 'ops@example.com\r\nBcc: hidden@example.com' },
    ])('잘못 설정된 값이 있으면 전체 메일 채널을 끈다 (%j)', async (invalid) => {
        applySettingsOverlay({ ...SMTP, ...invalid });
        const alerts = createAlertSystem();
        await alerts.sendAlert('error_rate_spike', 'critical', 'title', 'message');
        expect(createTransport).not.toHaveBeenCalled();
        expect(sendMail).not.toHaveBeenCalled();
    });

    it.each([['465', true], ['587', false], ['25', false]])('포트 %s 에 맞는 TLS 모드와 타임아웃을 사용한다', (port, secure) => {
        applySettingsOverlay({ ...SMTP, SMTP_PORT: port });
        expect(createAlertSystem().getStatus().channels).toContain('email');
        const options = createTransport.mock.calls[0][0] as Record<string, unknown>;
        expect(options.requireTLS).toBe(!secure);
        expect(options).toMatchObject({
            port: Number(port),
            secure,
            dnsTimeout: SMTP_TIMEOUT_MS,
            connectionTimeout: SMTP_TIMEOUT_MS,
            greetingTimeout: SMTP_TIMEOUT_MS,
            socketTimeout: SMTP_TIMEOUT_MS,
        });
    });

    it('info 는 기록만 하고, 감사 메일은 제목·종류·시각만 담고 메시지·data 는 싣지 않는다', async () => {
        applySettingsOverlay(SMTP);
        const alerts = createAlertSystem();
        await alerts.sendAlert('user_registered' as never, 'info', 'title', 'message');
        expect(alerts.getAlertHistory()).toHaveLength(1);
        expect(sendMail).not.toHaveBeenCalled();

        await alerts.sendAlert('user_deleted' as never, 'critical', '[audit] user.deleted by actor@example.com (admin)',
            'Resource: user/demo-user-id | IP: 192.0.2.1', { password: SMTP.SMTP_PASSWORD, username: 'demo-user' });

        expect(sendMail).toHaveBeenCalledTimes(1);
        expect(sendMail.mock.calls[0][0]).toEqual({
            from: SMTP.SMTP_USER,
            to: ['ops@example.com', 'admin@example.com'],
            subject: '[OpenMake LLM] CRITICAL: [audit] user.deleted by <email> (admin)',
            text: `[audit] user.deleted by <email> (admin)\n[CRITICAL] user_deleted\n발생 시각: ${alerts.getAlertHistory()[1].timestamp.toISOString()}`,
        });
        const { subject, text } = sendMail.mock.calls[0][0];
        for (const hidden of ['actor@example.com', 'Resource:', 'demo-user', '192.0.2.1', SMTP.SMTP_PASSWORD]) {
            expect(`${subject}\n${text}`).not.toContain(hidden);
        }
        // 메일 채널만 가린다 — 기록(콘솔·웹훅·alert_history 가 쓰는 원문)은 그대로다.
        expect(alerts.getAlertHistory()[1].title).toBe('[audit] user.deleted by actor@example.com (admin)');
    });

    it('SLO 메일 한 건에 제목과 등록된 SLO 식별자만 담는다', async () => {
        applySettingsOverlay(SMTP);
        const alerts = createAlertSystem();
        await alerts.sendAlert('slo_burn_rate', 'warning', 'SLO warning: chat_availability, chat_ttft_p95', 'private-message', { evaluations: [
            { sloId: 'chat_availability', detail: { password: SMTP.SMTP_PASSWORD } },
            { sloId: 'chat_ttft_p95' },
            { sloId: 'unexpected@example.com' },
        ] });

        expect(sendMail).toHaveBeenCalledTimes(1);
        expect(sendMail.mock.calls[0][0]).toMatchObject({
            subject: '[OpenMake LLM] WARNING: SLO warning: chat_availability, chat_ttft_p95',
            text: [
                'SLO warning: chat_availability, chat_ttft_p95',
                '[WARNING] slo_burn_rate',
                `발생 시각: ${alerts.getAlertHistory()[0].timestamp.toISOString()}`,
                '대상 SLO: chat_availability, chat_ttft_p95',
            ].join('\n'),
        });
        const sent = JSON.stringify(sendMail.mock.calls[0][0]);
        for (const hidden of ['private-message', 'unexpected@example.com', SMTP.SMTP_PASSWORD]) expect(sent).not.toContain(hidden);
    });

    it('제목 속 자격증명 모양 문자열을 가린다', async () => {
        const apiKey = `sk-${'A'.repeat(24)}`;
        const bearer = `Bearer ${'b'.repeat(20)}`;
        const { subject, text } = await mailFor(`외부 키 오류 ${apiKey} ${bearer}`);
        expect(subject).toBe(`${SUBJECT_PREFIX}외부 키 오류 <redacted:api-key> Bearer <redacted>`);
        expect(text.split('\n')[0]).toBe('외부 키 오류 <redacted:api-key> Bearer <redacted>');
        for (const secret of [apiKey, bearer]) expect(`${subject}\n${text}`).not.toContain(secret);
    });

    it('제목의 줄바꿈·제어 문자를 공백으로 접어 헤더 주입을 막는다', async () => {
        const { subject, text } = await mailFor('디스크 경고\r\nBcc: hidden@example.com\n \t끝');
        expect(subject).toBe(`${SUBJECT_PREFIX}디스크 경고 Bcc: <email> 끝`);
        expect(subject).not.toMatch(/[\r\n]/);
        expect(text.split('\n')).toEqual([
            '디스크 경고 Bcc: <email> 끝',
            '[CRITICAL] error_rate_spike',
            expect.stringMatching(/^발생 시각: /),
        ]);
    });

    it('접고 나니 빈 제목이면 알림 유형으로 대신한다', async () => {
        const { subject, text } = await mailFor('\r\n\t');
        expect(subject).toBe(`${SUBJECT_PREFIX}error_rate_spike`);
        expect(text.split('\n')[0]).toBe('error_rate_spike');
    });

    it('긴 제목은 글자 수 상한에서 잘라 생략 표시를 붙인다', async () => {
        const { subject, text } = await mailFor(`${'가'.repeat(SMTP_SUBJECT_TITLE_MAX_CHARS)}넘치는 부분`);
        const cut = `${'가'.repeat(SMTP_SUBJECT_TITLE_MAX_CHARS)}${SMTP_SUBJECT_TITLE_ELLIPSIS}`;
        expect(subject).toBe(`${SUBJECT_PREFIX}${cut}`);
        expect(text.split('\n')[0]).toBe(cut);
    });

    it('상한 경계에 걸린 자격증명도 자르기 전에 가린다', async () => {
        const { subject } = await mailFor(`${'a'.repeat(SMTP_SUBJECT_TITLE_MAX_CHARS - 8)} sk-${'A'.repeat(30)}`);
        expect(subject.endsWith(SMTP_SUBJECT_TITLE_ELLIPSIS)).toBe(true);
        expect(subject).not.toContain('sk-');
        expect(subject).not.toContain('AAAA');
    });

    it('상한 경계에 걸린 이메일 주소도 자르기 전에 가린다', async () => {
        const { subject, text } = await mailFor(`${'a'.repeat(SMTP_SUBJECT_TITLE_MAX_CHARS - 10)} admin@example.com (admin)`);
        expect(subject.endsWith(SMTP_SUBJECT_TITLE_ELLIPSIS)).toBe(true);
        expect(`${subject}\n${text}`).not.toContain('@');
    });

    it('메일도 type:severity 쿨다운을 공유하고 설정 갱신이 쿨다운을 리셋하지 않는다', async () => {
        applySettingsOverlay(SMTP);
        const alerts = createAlertSystem({ cooldownBySeverity: { info: 60, warning: 15, critical: 1 } });
        await Promise.all([
            alerts.sendAlert('slo_burn_rate', 'warning', '첫 알림', 'message'),
            alerts.sendAlert('slo_burn_rate', 'warning', '중복 알림', 'message'),
        ]);
        alerts.reloadEmailChannel();
        await alerts.sendAlert('slo_burn_rate', 'warning', '갱신 후 중복 알림', 'message');
        await alerts.sendAlert('slo_burn_rate', 'critical', '별도 심각도', 'message');
        await alerts.sendAlert('error_rate_spike', 'warning', '별도 이벤트', 'message');

        expect(sendMail.mock.calls.map(([mail]) => mail.subject)).toEqual([
            '[OpenMake LLM] WARNING: 첫 알림',
            '[OpenMake LLM] CRITICAL: 별도 심각도',
            '[OpenMake LLM] WARNING: 별도 이벤트',
        ]);
        expect(alerts.getAlertHistory()).toHaveLength(3);
    });

    it('메일이 응답을 기다리거나 거절되어도 알림 기록과 웹훅을 마친다', async () => {
        applySettingsOverlay(SMTP);
        safeFetch.mockResolvedValue(new Response(null, { status: 204 }));
        const alerts = createAlertSystem({ channels: ['console', 'email', 'webhook'], webhookUrl: 'https://example.com/hook' });
        sendMail.mockReturnValueOnce(new Promise(() => undefined));
        sendMail.mockRejectedValueOnce(new Error(`SMTP error for ${SMTP.SMTP_USER}: ${SMTP.SMTP_PASSWORD}`));

        await alerts.sendAlert('error_rate_spike', 'critical', 'title', 'message');
        await alerts.sendAlert('slo_burn_rate', 'critical', 'title', 'message');
        expect(sendMail).toHaveBeenCalledTimes(2);
        expect(safeFetch).toHaveBeenCalledTimes(2);
        expect(alerts.getAlertHistory()).toHaveLength(2);
        expect(logError.mock.calls).toEqual([['알림 발송 실패 (email)']]);
    });

    it('전송기 초기화 실패 시에도 기존 채널과 기록을 유지한다', async () => {
        applySettingsOverlay(SMTP);
        createTransport.mockImplementationOnce(() => { throw new Error(SMTP.SMTP_PASSWORD); });
        const alerts = createAlertSystem();
        await alerts.sendAlert('error_rate_spike', 'critical', 'title', 'message');
        expect(alerts.getStatus().channels).not.toContain('email');
        expect(alerts.getAlertHistory()).toHaveLength(1);
        expect(sendMail).not.toHaveBeenCalled();
        expect(logError.mock.calls).toEqual([['알림 메일 전송기 초기화 실패']]);
    });

    it('설정 변경을 재시작 없이 반영한다', async () => {
        const alerts = createAlertSystem();
        applySettingsOverlay(SMTP);
        alerts.reloadEmailChannel();
        await alerts.sendAlert('error_rate_spike', 'critical', 'title', 'message');
        expect(alerts.getStatus().channels).toContain('email');
        expect(sendMail).toHaveBeenCalledTimes(1);

        applySettingsOverlay(SMTP_DISABLED);
        alerts.reloadEmailChannel();
        await alerts.sendAlert('slo_burn_rate', 'critical', 'title', 'message');
        expect(alerts.getStatus().channels).not.toContain('email');
        expect(sendMail).toHaveBeenCalledTimes(1);
    });
});
