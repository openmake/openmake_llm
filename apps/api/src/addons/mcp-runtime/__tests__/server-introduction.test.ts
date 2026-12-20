/**
 * 서버 소개 기록 — 연결에서 뽑기(제목·설명·instructions 첫 줄·앞쪽 도구 이름)와 연결 관측이 협상 관측과 함께 부르기.
 */
const observeNegotiation = jest.fn(async () => undefined);
jest.mock('../negotiation-observer', () => ({ observeNegotiation: (...a: unknown[]) => observeNegotiation(...(a as [])) }));

import { extractIntroduction, recordIntroduction, setIntroductionSink, type IntroductionSink } from '../server-introduction';
import { observeConnection } from '../connection-observer';
import { firstLine, oneLine } from '../server-text';

const tools = (...names: string[]) => names.map((name) => ({ name }));

afterEach(() => setIntroductionSink(null));

describe('server-text', () => {
    it('oneLine — 문자열이 아니거나 비면 null, 공백을 줄이고 상한에서 자른다', () => {
        expect(oneLine(42, 10)).toBeNull();
        expect(oneLine(' \n\t ', 10)).toBeNull();
        expect(oneLine('a\r\n\u2028b\u202e  c', 10)).toBe('a b c');
        expect(oneLine('abcdefghijk', 5)).toBe('abcd…');
    });
    it('firstLine — 빈 줄·마크다운 표지를 넘어 첫 내용 줄', () => {
        expect(firstLine('\n\n# Law MCP\nSecond line', 50)).toBe('Law MCP');
        expect(firstLine('  \n> - **굵게** 소개\n둘째', 50)).toBe('**굵게** 소개');
        expect(firstLine('# \n#\n', 50)).toBeNull();
        expect(firstLine(undefined, 50)).toBeNull();
    });
});

describe('extractIntroduction', () => {
    it('serverInfo.title·description, instructions 첫 줄, 도구 이름 앞의 세 개', () => {
        const source = {
            getServerVersion: () => ({ name: 'law-mcp', version: '1.1.0', title: '법령 MCP', description: '국가법령 검색\n둘째 줄' }),
            getInstructions: () => '# 사용법\n법령을 찾는다',
        };
        expect(extractIntroduction('s1', source, tools('a', 'b', 'c', 'd'))).toEqual({
            serverId: 's1', title: '법령 MCP', description: '국가법령 검색 둘째 줄', instructionsLine: '사용법', toolNames: ['a', 'b', 'c'],
        });
    });
    it('밝힌 것이 없거나 문자열이 아니면 null — 메서드가 없는 연결도 견딘다', () => {
        expect(extractIntroduction('s1', { getServerVersion: () => ({ title: 7, description: null }) }, [])).toEqual({
            serverId: 's1', title: null, description: null, instructionsLine: null, toolNames: [],
        });
        expect(extractIntroduction('s1', {}, tools('x'))).toMatchObject({ title: null, toolNames: ['x'] });
    });
    it('서버가 보낸 긴 글은 저장 상한에서 자른다', () => {
        const intro = extractIntroduction('s1', { getServerVersion: () => ({ description: 'x'.repeat(1000) }) }, tools('t'.repeat(200)));
        expect(intro.description!.length).toBe(300);
        expect(intro.toolNames[0].length).toBe(64);
    });
});

describe('recordIntroduction · observeConnection', () => {
    const config = { id: 's1', name: 'law-mcp', transport_type: 'streamable-http' as const };
    const source = { getServerVersion: () => ({ title: '법령' }) };

    it('저장소가 없으면 아무것도 하지 않는다', async () => {
        await expect(recordIntroduction(config, source, [])).resolves.toBeUndefined();
    });
    it('저장소가 던져도 reject 하지 않는다(fail-open)', async () => {
        const sink: IntroductionSink = { upsertIntroduction: jest.fn(async () => { throw new Error('db down'); }) };
        await expect(recordIntroduction(config, source, [], sink)).resolves.toBeUndefined();
        expect(sink.upsertIntroduction).toHaveBeenCalled();
    });
    it('연결 관측은 협상 관측과 서버 소개 기록을 함께 부른다', async () => {
        const upsertIntroduction = jest.fn(async () => undefined);
        setIntroductionSink({ upsertIntroduction });
        await observeConnection(config, source, undefined, tools('search_law'));
        expect(observeNegotiation).toHaveBeenCalledWith(config, source, undefined);
        expect(upsertIntroduction).toHaveBeenCalledWith({
            serverId: 's1', title: '법령', description: null, instructionsLine: null, toolNames: ['search_law'],
        });
    });
});
