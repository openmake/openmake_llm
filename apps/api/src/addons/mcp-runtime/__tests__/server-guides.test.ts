/**
 * 서버별 산출물 안내 — 그 서버를 이 턴에 부를 수 있고 산출물 안내가 실린 턴에만 싣는다(2026-12-21).
 *
 * 배경: 종전에는 Base 산출물 안내(정적 블록)에 디자인 서버 문장이 고정으로 실려, 그 서버가 없는 사용자의 산출물 턴에서도
 * 메타 도구가 보이면 로컬 모델이 없는 서버를 `mcp_list_tools` 로 조회했다(서버 목록 없이 3/4, 있으면 4/4).
 */
import { serverGuidesPrompt, setServerGuideSource } from '../server-guides';
import { SERVER_ARTIFACT_GUIDES } from '../server-guides-prompt';
import { MCP_META_TOOL_NAMES } from '../mcp-meta-tools';
import { allowedWhenInternalOnly } from '../../../config/egress-policy';

const META = [...MCP_META_TOOL_NAMES];
const GUIDE = SERVER_ARTIFACT_GUIDES['open-design'];
const sourceOf = (names: string[]) => ({ listConnectedServerNames: jest.fn(async () => names) });
const input = (toolNames: readonly string[], over: Partial<{ language: string; artifactGuide: boolean; userId: string }> = {}) =>
    ({ userId: 'u1', toolNames, language: 'ko', artifactGuide: true, ...over });

describe('serverGuidesPrompt — 부를 수 있을 때만', () => {
    it('연결된 서버에 있고 두 메타 도구가 실린 턴 — 종전 문장 그대로(ko)', async () => {
        const src = sourceOf(['law-mcp', 'open-design']);
        expect(await serverGuidesPrompt(input([...META, 'web_search']), SERVER_ARTIFACT_GUIDES, src)).toBe(GUIDE.ko);
        expect(src.listConnectedServerNames).toHaveBeenCalledWith('u1');
    });

    it('그 서버가 없는 사용자 — 싣지 않는다(다른 서버만 있어도)', async () => {
        expect(await serverGuidesPrompt(input(META), SERVER_ARTIFACT_GUIDES, sourceOf(['law-mcp']))).toBeUndefined();
        expect(await serverGuidesPrompt(input(META), SERVER_ARTIFACT_GUIDES, sourceOf([]))).toBeUndefined();
    });

    it('메타 도구가 빠진 턴(#2134 산출물 턴·도구 없는 모델)에는 서버가 있어도 없다 — 조회하지 않는다', async () => {
        const src = sourceOf(['open-design']);
        expect(await serverGuidesPrompt(input(['web_search']), SERVER_ARTIFACT_GUIDES, src)).toBeUndefined();
        expect(await serverGuidesPrompt(input([]), SERVER_ARTIFACT_GUIDES, src)).toBeUndefined();
        expect(src.listConnectedServerNames).not.toHaveBeenCalled();
    });

    it('내부 전용 턴은 mcp_call 을 빼므로 없다', async () => {
        const internalOnly = [...META, 'web_search'].filter((n) => allowedWhenInternalOnly(n));
        expect(internalOnly).not.toContain('mcp_call');
        expect(await serverGuidesPrompt(input(internalOnly), SERVER_ARTIFACT_GUIDES, sourceOf(['open-design']))).toBeUndefined();
    });

    it('그 서버 도구가 이 턴에 직접 실렸으면 메타 도구 없이도 싣는다 — DB 를 묻지 않는다(전역·공유 서버 포함)', async () => {
        const src = sourceOf([]);
        expect(await serverGuidesPrompt(input(['open-design::list_projects', 'web_search']), SERVER_ARTIFACT_GUIDES, src)).toBe(GUIDE.ko);
        expect(await serverGuidesPrompt(input(['open-design::get_artifact', ...META]), SERVER_ARTIFACT_GUIDES, src)).toBe(GUIDE.ko);
        expect(src.listConnectedServerNames).not.toHaveBeenCalled();
    });

    it('산출물 안내가 실리지 않은 턴(산출물을 끈 사용자·보고서 턴)에는 없다 — 조회하지 않는다', async () => {
        const src = sourceOf(['open-design']);
        expect(await serverGuidesPrompt(input([...META, 'open-design::get_artifact'], { artifactGuide: false }), SERVER_ARTIFACT_GUIDES, src)).toBeUndefined();
        expect(await serverGuidesPrompt({ userId: 'u1', toolNames: META }, SERVER_ARTIFACT_GUIDES, src)).toBeUndefined();
        expect(src.listConnectedServerNames).not.toHaveBeenCalled();
    });

    it('게스트에게는 없다', async () => {
        expect(await serverGuidesPrompt(input(['open-design::get_artifact'], { userId: 'guest' }), SERVER_ARTIFACT_GUIDES, sourceOf(['open-design']))).toBeUndefined();
    });

    it('조회처가 없으면(부팅 전) 직접 실린 도구로만 판정한다', async () => {
        expect(await serverGuidesPrompt(input(META), SERVER_ARTIFACT_GUIDES, null)).toBeUndefined();
        expect(await serverGuidesPrompt(input(['open-design::get_artifact']), SERVER_ARTIFACT_GUIDES, null)).toBe(GUIDE.ko);
    });

    it('기본 조회처는 부팅이 등록한 것을 쓴다', async () => {
        const src = sourceOf(['open-design']);
        setServerGuideSource(src);
        try {
            expect(await serverGuidesPrompt(input(META))).toBe(GUIDE.ko);
        } finally {
            setServerGuideSource(null);
        }
        expect(await serverGuidesPrompt(input(META))).toBeUndefined();
    });
});

describe('serverGuidesPrompt — 서버 이름은 별칭 규칙으로', () => {
    it.each([
        ['open-design'],
        ['Open-Design'],
        ['open_design'],
        ['my-plugin-open-design'], // 확장 번들 `<확장명>-<키>`
        ['open-design-a1b2c3'], // 충돌 접미
    ])('%s — 같은 서버로 본다', async (name) => {
        expect(await serverGuidesPrompt(input(META), SERVER_ARTIFACT_GUIDES, sourceOf([name]))).toBe(GUIDE.ko);
        expect(await serverGuidesPrompt(input([`${name}::get_artifact`]), SERVER_ARTIFACT_GUIDES, null)).toBe(GUIDE.ko);
    });

    it.each([['open-design-helper'], ['opendesign'], ['design']])('%s — 다른 서버다', async (name) => {
        expect(await serverGuidesPrompt(input(META), SERVER_ARTIFACT_GUIDES, sourceOf([name]))).toBeUndefined();
        expect(await serverGuidesPrompt(input([`${name}::get_artifact`]), SERVER_ARTIFACT_GUIDES, null)).toBeUndefined();
    });
});

describe('serverGuidesPrompt — 글', () => {
    it('ko 외 언어·미지정은 영어 글(산출물 안내와 같은 규칙)', async () => {
        for (const language of ['en', 'ja', undefined]) {
            expect(await serverGuidesPrompt({ ...input(META), language }, SERVER_ARTIFACT_GUIDES, sourceOf(['open-design']))).toBe(GUIDE.en);
        }
    });

    it('종전 산출물 안내의 저장 규칙을 함께 옮겼다', () => {
        expect(GUIDE.ko).toContain('`open-design::get_artifact`');
        expect(GUIDE.ko).toContain('사용자가 명시적으로 요청할 때만 하세요.');
        expect(GUIDE.en).toContain('only when the user explicitly asks.');
    });

    it('여러 서버면 안내 표의 순서대로 잇는다', async () => {
        const guides = { alpha: { ko: 'A', en: 'A' }, beta: { ko: 'B', en: 'B' } };
        expect(await serverGuidesPrompt(input(META), guides, sourceOf(['beta', 'alpha']))).toBe('A\n\nB');
        expect(await serverGuidesPrompt(input(['beta::x', ...META]), guides, sourceOf([]))).toBe('B');
    });

    it('같은 사용자·같은 상태면 같은 글이다(prefix cache)', async () => {
        const src = sourceOf(['open-design', 'law-mcp']);
        const a = await serverGuidesPrompt(input([...META, 'web_search']), SERVER_ARTIFACT_GUIDES, src);
        const b = await serverGuidesPrompt(input([...META, 'web_search']), SERVER_ARTIFACT_GUIDES, src);
        expect(a).toBeDefined();
        expect(b).toBe(a);
    });
});
