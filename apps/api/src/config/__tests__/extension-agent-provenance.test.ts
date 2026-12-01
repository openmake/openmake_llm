/**
 * EXTENSION_AGENT_BUNDLE_PROVENANCE(P8, opt-in) — 기본 OFF, env·system_settings 로 켠다.
 */
import { resetConfig } from '../env';
import { extensionAgentBundleProvenanceEnabled, EXTENSION_AGENT_PROVENANCE_FLAG } from '../extension-agent-provenance';
import { SETTING_DEFS_BY_KEY } from '../system-settings-registry';

const KEYS = [EXTENSION_AGENT_PROVENANCE_FLAG] as const;
const saved: Record<string, string | undefined> = Object.fromEntries(KEYS.map(k => [k, process.env[k]]));
afterEach(() => {
    for (const k of KEYS) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
    }
    resetConfig();
});

describe('EXTENSION_AGENT_BUNDLE_PROVENANCE', () => {
    it('기본 OFF', () => {
        delete process.env[EXTENSION_AGENT_PROVENANCE_FLAG];
        resetConfig();
        expect(extensionAgentBundleProvenanceEnabled()).toBe(false);
    });

    it("'true' 면 켜진다", () => {
        process.env[EXTENSION_AGENT_PROVENANCE_FLAG] = 'true';
        resetConfig();
        expect(extensionAgentBundleProvenanceEnabled()).toBe(true);
    });

    it('system_settings 레지스트리에 실시간 불리언으로 등록돼 있다', () => {
        const def = SETTING_DEFS_BY_KEY.get(EXTENSION_AGENT_PROVENANCE_FLAG);
        expect(def).toBeDefined();
        expect(def?.requiresRestart).toBe(false);
        expect(def?.validate.safeParse('true').success).toBe(true);
        expect(def?.validate.safeParse('yes').success).toBe(false);
    });
});
