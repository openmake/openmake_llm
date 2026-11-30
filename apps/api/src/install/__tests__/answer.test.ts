/**
 * 채팅 답변에 그대로 싣는 설치 문구 — 남의 저장소에서 온 글이 마크다운이 되지 않고, 다음 턴이 후보 목록을 되읽을 수 있다.
 */
import { INSTALL_ANSWER } from '../../config/install';
import { accessAnswer, choicesAnswer, installChoicesIn, planAnswer, plainLine } from '../answer';
import { INSTALL_ANSWER_TEXT } from '../answer-locales';
import type { InstallPlan, PlanComponent } from '../types';

const component = (kind: 'skill' | 'agent' | 'mcp', o: Partial<PlanComponent> = {}) =>
    ({ id: `${kind}:x`, kind, name: 'x', description: '', selected: true, notes: [], change: 'new', existingId: null, ...o }) as PlanComponent;
const plan = (o: Partial<InstallPlan> = {}): InstallPlan => ({
    mode: 'install', extension: { name: 'playwright', declaredName: 'playwright', version: '0.0.80', description: '' }, components: [component('mcp')], ...o,
}) as InstallPlan;

describe('planAnswer', () => {
    it('무엇을 설치하는지와 확인 링크를 싣는다', () => {
        expect(planAnswer('11111111-2222-3333-4444-555555555555', plan(), 'ko')).toBe(
            '**playwright 0.0.80** 설치를 준비했습니다 — MCP 서버 1개. 내용을 확인하고 설치를 누르면 설치됩니다.\n\n[설치 확인](/install/11111111-2222-3333-4444-555555555555)',
        );
    });

    it('고른 것만 센다 — 막힌 것·고르지 않은 것은 뺀다. 이미 최신인 설치도 같다', () => {
        const components = [component('skill'), component('skill', { selected: false }), component('mcp', { blocked: { code: 'X', message: 'y' } })];
        expect(planAnswer('id', plan({ components }), 'ko')).toContain('— 스킬 1개.');
        expect(planAnswer('id', plan({ components, mode: 'current' }), 'ko')).toContain('이미 최신입니다 — 스킬 1개.');
        expect(planAnswer('id', plan({ components: [components[2]] }), 'ko')).toContain('지금 설치할 수 있는 항목이 없습니다');
    });

    it('판은 같은데 설치된 내용이 다르면 이미 최신이라고 하지 않는다', () => {
        const answer = (o: Partial<PlanComponent>) => planAnswer('id', plan({ mode: 'current', components: [component('skill', { change: 'same', ...o })] }), 'ko');
        expect(answer({ change: 'changed' })).toBe(
            '**playwright 0.0.80** 의 원본은 그대로지만 설치된 내용이 원본과 다릅니다 — 스킬 1개. 적용하면 원본 내용으로 바뀝니다.\n\n[설치 확인](/install/id)');
        expect(answer({})).toContain('이미 최신입니다');
        expect(answer({ change: 'changed', selected: false })).toContain('이미 최신입니다');
        // 다른 것만 센다
        const components = [component('skill', { change: 'same' }), component('skill', { change: 'changed' }), component('mcp', { change: 'same' })];
        expect(planAnswer('id', plan({ mode: 'current', components }), 'ko')).toContain('원본과 다릅니다 — 스킬 1개.');
    });

    it('업데이트는 업데이트라고 적는다', () => {
        expect(planAnswer('id', plan({ mode: 'update' }), 'en')).toMatch(/^An update for \*\*playwright 0\.0\.80\*\* is ready/);
    });

    it('버전이 선언되지 않은 원본은 자리 표시 버전을 보이지 않는다', () => {
        expect(planAnswer('id', plan({ extension: { name: 'notion', declaredName: 'notion', version: '0.0.0', description: '' } }), 'ko')).toMatch(/^\*\*notion\*\* /);
    });

    it('모르는 언어는 영어로, 지역 표기는 언어만 본다', () => {
        expect(planAnswer('id', plan(), 'fr')).toContain('is ready to install');
        expect(planAnswer('id', plan(), undefined)).toContain('is ready to install');
        expect(planAnswer('id', plan(), 'ko-KR')).toContain('설치를 준비했습니다');
    });

    it('모든 언어가 같은 자리를 채운다', () => {
        const holes = (t: string): string[] => (t.match(/\{\w+\}/g) ?? []).sort();
        for (const t of Object.values(INSTALL_ANSWER_TEXT)) {
            for (const key of Object.keys(INSTALL_ANSWER_TEXT.en) as Array<keyof typeof t>) expect(holes(t[key])).toEqual(holes(INSTALL_ANSWER_TEXT.en[key]));
        }
    });
});

describe('plainLine — 남의 글은 글자로만 싣는다', () => {
    it.each([
        ['![x](https://evil.example/a.png) hi', 'x hi'],
        ['[click](javascript:alert(1))', 'click javascript:alert 1'],
        ['<img src=x onerror=1> **bold** `code`', 'img src=x onerror=1 bold code'],
        ['줄\n바꿈\r\n# 제목', '줄 바꿈 # 제목'],
        ['see https://evil.example/path and www.evil.example', 'see and'],
        ['‮abc​', 'abc'],
    ])('%j', (input, expected) => {
        expect(plainLine(input, 200)).toBe(expected);
    });

    it('길면 자른다', () => {
        expect(plainLine('a'.repeat(300), 10)).toBe(`${'a'.repeat(9)}…`);
    });
});

describe('accessAnswer — 읽지 못한 원본', () => {
    const address = 'https://github.com/o/r/tree/main/a(1)';

    it('무엇을 확인하고 어디서 토큰을 넣는지 알린다', () => {
        expect(accessAnswer('https://github.com/o/r', 'REPO_NOT_FOUND', 'ko')).toBe(
            '**github.com/o/r** 을(를) 찾지 못했거나 볼 권한이 없습니다. 주소를 확인해 주세요 — 비공개라면 설치 화면에서 접근 토큰을 넣으면 이어서 할 수 있습니다.\n\n[설치 화면 열기](/install?address=https%3A%2F%2Fgithub.com%2Fo%2Fr)');
        expect(accessAnswer(address, 'GITHUB_RATE_LIMITED', 'ko')).toContain('조회 한도를 넘어 **github.com/o/r/tree/main/a 1** 을(를)');
        expect(accessAnswer('oci://ghcr.io/o/p:1', 'OCI_AUTH_FAILED', 'en')).toContain('**ghcr.io/o/p:1** was not found, or you do not have access');
    });

    it('링크는 같은 주소로 설치 화면을 연다', () => {
        for (const language of Object.keys(INSTALL_ANSWER_TEXT)) {
            const link = /\]\(\/install\?address=([^()\s]+)\)$/.exec(accessAnswer(address, 'REPO_NOT_FOUND', language));
            expect(decodeURIComponent(link?.[1] ?? '')).toBe(address);
        }
    });
});

describe('choicesAnswer', () => {
    const address = 'https://github.com/o/market/tree/main/플러그인';

    it('고를 목록과 설치 화면 링크를 싣고, 다음 턴이 되읽는다', () => {
        const text = choicesAnswer(address, { name: 'market', choices: [{ name: 'code-review', description: 'Reviews [code](https://x.example)' }, { name: 'plugins/deploy' }] }, 'ko');
        expect(text).toContain('1. **code-review** — Reviews code\n2. **plugins/deploy**');
        expect(text).toContain(`(/install?address=${encodeURIComponent(address)})`);
        expect(installChoicesIn(text)).toEqual({ address, names: ['code-review', 'plugins/deploy'] });
    });

    it('주소의 괄호가 링크를 일찍 닫지 않는다', () => {
        const odd = 'https://github.com/o/r/tree/main/a(1)';
        const text = choicesAnswer(odd, { name: 'r', choices: [{ name: 'x' }, { name: 'y' }] }, 'ko');
        expect(/\]\(\/install\?address=[^()\s]+\)/.test(text)).toBe(true);
        expect(installChoicesIn(text)?.address).toBe(odd);
    });

    it('많으면 앞의 것만 보이고 나머지 수를 알린다', () => {
        const choices = Array.from({ length: INSTALL_ANSWER.MAX_CHOICES + 3 }, (_, i) => ({ name: `p${i}` }));
        const text = choicesAnswer('o/r', { name: 'r', choices }, 'en');
        expect(installChoicesIn(text)?.names).toHaveLength(INSTALL_ANSWER.MAX_CHOICES);
        expect(text).toContain('3 more');
    });

    it('앞에 모델이 쓴 번호 목록이 있어도 링크 앞의 목록만 읽는다 — 더 있다는 줄이 붙어도', () => {
        const own = '먼저 확인할 것:\n\n1. **주소**\n2. **브랜치**';
        const many = Array.from({ length: INSTALL_ANSWER.MAX_CHOICES + 1 }, (_, i) => ({ name: `p${i}` }));
        expect(installChoicesIn(`${own}\n\n${choicesAnswer('o/r', { name: 'r', choices: many }, 'ko')}`)?.names).toEqual(many.slice(0, -1).map((c) => c.name));
        const access = accessAnswer('https://github.com/o/none', 'REPO_NOT_FOUND', 'ko');
        expect(installChoicesIn(`${own}\n\n${access}`)).toBeNull();
        expect(installChoicesIn(`${access}\n\n${choicesAnswer('o/r', { name: 'r', choices: [{ name: 'a' }, { name: 'b' }] }, 'ko')}`)).toEqual({ address: 'o/r', names: ['a', 'b'] });
    });

    it('후보 목록이 아닌 글은 읽지 않는다', () => {
        expect(installChoicesIn(undefined)).toBeNull();
        expect(installChoicesIn('1. **a**\n2. **b**')).toBeNull();
        expect(installChoicesIn('[x](/install?address=%E0%A4%A) 1. **a**')).toBeNull();
        expect(installChoicesIn('[x](https://evil.example/install?address=o%2Fr)\n1. **a**')).toBeNull();
    });
});
