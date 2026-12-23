/**
 * W3 secure/stable-by-default — 명시 'true'/'false' 가 우선하고, 미설정이면 development·test 에서만 완화한다.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { boolEnvDefault, isProductionEnv, isRelaxedEnv } from '../secure-defaults';
import { DEFAULT_CONFIG } from '../env-defaults';
import { resolveDevNodeEnv } from '../../scripts/dev-node-env';

/** `undefined` 를 대입하면 문자열 'undefined' 가 되므로 지운다 */
function setNodeEnv(value: string | undefined): void {
    if (value === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = value;
}

describe('boolEnvDefault', () => {
    const originalNodeEnv = process.env.NODE_ENV;
    afterEach(() => { setNodeEnv(originalNodeEnv); });

    it.each([undefined, '', 'staging', 'uat', 'Production', 'prod'])('모르는 환경(NODE_ENV=%s)은 운영으로 본다 — 안전장치 ON', (nodeEnv) => {
        setNodeEnv(nodeEnv);
        expect(isRelaxedEnv()).toBe(false);
        expect(boolEnvDefault(undefined, true)).toBe(true);
        expect(boolEnvDefault('false', true)).toBe(false); // 명시하면 여전히 끌 수 있다
    });

    it('명시 true/false 는 NODE_ENV 와 무관하다(대소문자·공백 무시)', () => {
        for (const nodeEnv of ['production', 'test', 'development']) {
            process.env.NODE_ENV = nodeEnv;
            expect(boolEnvDefault('true', false)).toBe(true);
            expect(boolEnvDefault(' TRUE ', false)).toBe(true);
            expect(boolEnvDefault('false', true)).toBe(false);
            expect(boolEnvDefault('False', true, true)).toBe(false);
        }
    });

    it('미설정·빈 문자열·다른 값 + production → prodDefault', () => {
        process.env.NODE_ENV = 'production';
        expect(isProductionEnv()).toBe(true);
        expect(boolEnvDefault(undefined, true)).toBe(true);
        expect(boolEnvDefault('', true)).toBe(true);
        expect(boolEnvDefault('yes', true)).toBe(true);
        expect(boolEnvDefault(undefined, false, true)).toBe(false);
    });

    it('미설정 + test → devDefault(기본 false)', () => {
        process.env.NODE_ENV = 'test';
        expect(isProductionEnv()).toBe(false);
        expect(boolEnvDefault(undefined, true)).toBe(false);
        expect(boolEnvDefault('', true)).toBe(false);
        expect(boolEnvDefault(undefined, true, true)).toBe(true);
    });

    it('NODE_ENV 는 호출 시점에 읽는다', () => {
        process.env.NODE_ENV = 'test';
        expect(boolEnvDefault(undefined, true)).toBe(false);
        process.env.NODE_ENV = 'production';
        expect(boolEnvDefault(undefined, true)).toBe(true);
    });
});

describe('이 판정을 읽는 설정 — NODE_ENV 별 기본값', () => {
    /** 셸·CI 가 준 값에 흔들리지 않게 비우고 읽는다 */
    const KEYS = ['NODE_ENV', 'CHAT_TOOL_APPROVAL_POLICY', 'CHAT_TOOL_APPROVAL_TAINT', 'AUTH_LOCKOUT_ENABLED', 'TASK_SANDBOX_EGRESS_PROXY_ENABLED',
        'AGENT_TASK_RETENTION_ENABLED', 'AGENT_TASK_CHECKPOINT_COMPACT_ENABLED'] as const;
    const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
    afterEach(() => {
        for (const k of KEYS) {
            if (saved[k] === undefined) delete process.env[k];
            else process.env[k] = saved[k];
        }
    });

    function load(nodeEnv: string | undefined): Record<string, unknown> {
        for (const k of KEYS) delete process.env[k];
        setNodeEnv(nodeEnv);
        let out: Record<string, unknown> = {};
        jest.isolateModules(() => {
            const chat = require('../chat-approval') as typeof import('../chat-approval');
            const rate = require('../rate-limits') as typeof import('../rate-limits');
            const sandbox = require('../task-sandbox') as typeof import('../task-sandbox');
            const services = require('../runtime-limits-services') as typeof import('../runtime-limits-services');
            out = {
                policy: chat.CHAT_TOOL_APPROVAL.POLICY, taint: chat.CHAT_TOOL_APPROVAL.TAINT_ENABLED, lockout: rate.AUTH_LOCKOUT.ENABLED,
                egressProxy: sandbox.getTaskSandboxConfig().egressProxyEnabled,
                retention: services.AGENT_TASK_RETENTION.ENABLED, compact: services.AGENT_TASK_RETENTION.CHECKPOINT_COMPACT_ENABLED,
            };
        });
        return out;
    }

    const SAFEGUARDS_ON = { policy: 'high-risk', taint: true, lockout: true, egressProxy: true };

    it.each([undefined, 'staging'])('NODE_ENV=%s — 안전장치는 켜지고, 되돌릴 수 없는 삭제는 켜지지 않는다', (nodeEnv) => {
        expect(load(nodeEnv)).toEqual({ ...SAFEGUARDS_ON, retention: false, compact: false });
    });

    it('production 은 안전장치와 보존 정리가 모두 켜진다', () => {
        expect(load('production')).toEqual({ ...SAFEGUARDS_ON, retention: true, compact: true });
    });

    it.each(['development', 'test'])('NODE_ENV=%s 는 완화한다', (nodeEnv) => {
        expect(load(nodeEnv)).toEqual({
            policy: 'none', taint: false, lockout: false, egressProxy: false, retention: false, compact: false,
        });
    });
});

describe('scripts/dev-node-env — npm run dev 의 NODE_ENV', () => {
    it('셸 → .env → development 순으로 고른다(적어 둔 staging·production 을 덮지 않는다)', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-node-env-'));
        try {
            const file = path.join(dir, '.env');
            expect(resolveDevNodeEnv(undefined, file)).toBe('development');
            fs.writeFileSync(file, 'PORT=1\n');
            expect(resolveDevNodeEnv('', file)).toBe('development');
            fs.writeFileSync(file, 'NODE_ENV=staging\n');
            expect(resolveDevNodeEnv(undefined, file)).toBe('staging');
            expect(resolveDevNodeEnv('test', file)).toBe('test');
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it('개발 실행 스크립트가 이 파일을 먼저 읽는다', () => {
        const scripts = (JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../package.json'), 'utf8')) as { scripts: Record<string, string> }).scripts;
        for (const name of ['dev', 'dev:worker:knowledge']) expect(scripts[name]).toContain('-r ./src/scripts/dev-node-env.ts');
    });
});

describe('DEFAULT_CONFIG.trustedProxies (W3 S7)', () => {
    it('기본은 loopback 만 — 사설망·링크로컬 주소의 X-Forwarded-For 는 믿지 않는다', () => {
        expect(DEFAULT_CONFIG.trustedProxies).toEqual(['loopback']);
    });
});
