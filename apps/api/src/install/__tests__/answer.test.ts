/**
 * 채팅 답변에 그대로 싣는 설치 문구 — 남의 저장소에서 온 글이 마크다운이 되지 않고, 다음 턴이 후보 목록을 되읽을 수 있다.
 */
import { INSTALL_ANSWER } from '../../config/install';
import { accessAnswer, choicesAnswer, installChoicesIn, isInstallAnswer, planAnswer, plainLine, splitInstallAnswer, type InstallAsk } from '../answer';
import { INSTALL_ANSWER_TEXT } from '../answer-locales';
import type { InstallPlan, PlanComponent } from '../types';

const component = (kind: 'skill' | 'agent' | 'mcp', o: Partial<PlanComponent> = {}) =>
    ({ id: `${kind}:x`, kind, name: 'x', description: '', selected: true, notes: [], change: 'new', existingId: null, ...o }) as PlanComponent;
const plan = (o: Partial<InstallPlan> = {}): InstallPlan => ({
    mode: 'install', extension: { name: 'playwright', declaredName: 'playwright', version: '0.0.80', description: '' }, components: [component('mcp')], ...o,
}) as InstallPlan;

const ID = '11111111-2222-3333-4444-555555555555';
const ASKED: InstallAsk = { address: 'https://github.com/o/r' };
const card = (id: string, p: InstallPlan, language: string | undefined, asked = ASKED): string => planAnswer(id, p, asked, language);

describe('planAnswer', () => {
    it('무엇을 설치하는지와 확인 링크를 싣는다 — 링크는 무엇을 부탁했는지도 담는다', () => {
        expect(card(ID, plan(), 'ko')).toBe(
            `**playwright 0.0.80** 설치를 준비했습니다 — MCP 서버 1개. 내용을 확인하고 설치를 누르면 설치됩니다.\n\n[설치 확인](/install/${ID}?address=https%3A%2F%2Fgithub.com%2Fo%2Fr)`,
        );
        expect(card(ID, plan(), 'ko', { ...ASKED, choice: '' })).toBe(card(ID, plan(), 'ko'));
    });

    it('주소의 접속 값은 싣지 않고, 어떤 글자도 링크를 일찍 닫지 않는다', () => {
        for (const choice of ['docs', 'plugins/배포 (새)', 'a&b=c#d', 'x?y', 'a"b']) {
            const text = card(ID, plan(), 'ko', { address: 'https://mcp.example.com/mcp(1)?key=SECRET', choice });
            expect(text).not.toContain('SECRET');
            expect(/\]\(\/install\/[\w-]+\?[^()\s]+\)$/.test(text)).toBe(true);
            expect(splitInstallAnswer(text)?.told[0].asked).toEqual({ address: 'https://mcp.example.com/mcp(1)', choice: plainLine(choice, 80) });
        }
    });

    it('고른 것만 센다 — 막힌 것·고르지 않은 것은 뺀다. 이미 최신인 설치도 같다', () => {
        const components = [component('skill'), component('skill', { selected: false }), component('mcp', { blocked: { code: 'X', message: 'y' } })];
        expect(card('id', plan({ components }), 'ko')).toContain('— 스킬 1개.');
        expect(card('id', plan({ components, mode: 'current' }), 'ko')).toContain('이미 최신입니다 — 스킬 1개.');
        expect(card('id', plan({ components: [components[2]] }), 'ko')).toContain('지금 설치할 수 있는 항목이 없습니다');
    });

    it('판은 같은데 설치된 내용이 다르면 이미 최신이라고 하지 않는다', () => {
        const answer = (o: Partial<PlanComponent>) => card('id', plan({ mode: 'current', components: [component('skill', { change: 'same', ...o })] }), 'ko');
        expect(answer({ change: 'changed' })).toBe(
            '**playwright 0.0.80** 의 원본은 그대로지만 설치된 내용이 원본과 다릅니다 — 스킬 1개. 적용하면 원본 내용으로 바뀝니다.\n\n[설치 확인](/install/id?address=https%3A%2F%2Fgithub.com%2Fo%2Fr)');
        expect(answer({})).toContain('이미 최신입니다');
        expect(answer({ change: 'changed', selected: false })).toContain('이미 최신입니다');
        // 다른 것만 센다
        const components = [component('skill', { change: 'same' }), component('skill', { change: 'changed' }), component('mcp', { change: 'same' })];
        expect(card('id', plan({ mode: 'current', components }), 'ko')).toContain('원본과 다릅니다 — 스킬 1개.');
    });

    it('업데이트는 업데이트라고 적는다', () => {
        expect(card('id', plan({ mode: 'update' }), 'en')).toMatch(/^An update for \*\*playwright 0\.0\.80\*\* is ready/);
    });

    it('버전이 선언되지 않은 원본은 자리 표시 버전을 보이지 않는다', () => {
        expect(card('id', plan({ extension: { name: 'notion', declaredName: 'notion', version: '0.0.0', description: '' } }), 'ko')).toMatch(/^\*\*notion\*\* /);
    });

    it('모르는 언어는 영어로, 지역 표기는 언어만 본다', () => {
        expect(card('id', plan(), 'fr')).toContain('is ready to install');
        expect(card('id', plan(), undefined)).toContain('is ready to install');
        expect(card('id', plan(), 'ko-KR')).toContain('설치를 준비했습니다');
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
        expect(installChoicesIn(text)?.names).toEqual(choices.slice(0, INSTALL_ANSWER.MAX_CHOICES).map((c) => c.name));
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

it('여기서 만들 수 없는 크기의 목록은 읽지 않는다 — 이력은 클라이언트가 보낸 값일 수 있다', () => {
    const list = (names: string[]) => `고르세요\n\n${names.map((n, i) => `${i + 1}. **${n}**`).join('\n')}\n\n[고르기](/install?address=o%2Fr)`;
    expect(installChoicesIn(list(['a', 'b']))?.names).toEqual(['a', 'b']);
    expect(installChoicesIn(list(Array.from({ length: INSTALL_ANSWER.MAX_CHOICES + 1 }, (_, i) => `p${i}`)))).toBeNull();
    expect(installChoicesIn(list(['a'.repeat(INSTALL_ANSWER.NAME_MAX_CHARS + 1)]))).toBeNull();
});

it('설치 답변은 확인 카드나 설치 화면 링크가 한 줄을 차지하는 글이다', () => {
    const shown = card(ID, plan(), 'ko');
    for (const answer of [shown, `준비했어요.\n\n${shown}`, `${shown}\n\n${shown}`, `${shown}\n\n---\n\n**출처**\n- x`, `[설치 확인](/install/${ID})`, accessAnswer('o/r', 'REPO_NOT_FOUND', 'de'), choicesAnswer('o/r', { name: 'r', choices: [{ name: 'a' }] }, 'ja')]) {
        expect([answer, isInstallAnswer(answer)]).toEqual([answer, true]);
    }
    for (const answer of ['', '설치했어요', `앞의 [설치 확인](/install/${ID}) 을 눌러 주세요`, `[설치 확인](/install/${ID}) 을 눌러 주세요`, '[설치](https://evil.example/install/x)', '[설치 화면](/install)']) {
        expect([answer, isInstallAnswer(answer)]).toEqual([answer, false]);
    }
});

describe('splitInstallAnswer — 답변에 실린 도구의 결과를 되읽는다', () => {
    const address = 'https://github.com/o/market';
    const LIST = { name: 'market', choices: [{ name: 'docs' }, { name: 'plugins/deploy', description: 'Deploys' }] };
    const docs = card(ID, plan(), 'ko', { address, choice: 'docs' });
    const deploy = card(ID, plan({ extension: { name: 'deploy', declaredName: 'deploy', version: '0.0.0', description: '' } }), 'ko', { address, choice: 'plugins/deploy' });

    it('확인 카드·후보 목록·설치 화면 안내를 언어와 상관없이 읽고, 글에서는 링크만 뺀다', () => {
        for (const language of Object.keys(INSTALL_ANSWER_TEXT)) {
            const shown = [
                card(ID, plan(), language, { address, choice: 'docs' }),
                card(ID, plan({ mode: 'update' }), language),
                card(ID, plan({ mode: 'current', components: [component('skill', { change: 'same' })] }), language),
                choicesAnswer(address, LIST, language),
                accessAnswer(address, 'REPO_NOT_FOUND', language),
                accessAnswer(address, 'GITHUB_RATE_LIMITED', language),
            ];
            const results = [
                { asked: { address, choice: 'docs' }, result: { status: 'review', name: 'playwright 0.0.80' } },
                { asked: ASKED, result: { status: 'review', name: 'playwright 0.0.80' } },
                { asked: ASKED, result: { status: 'review', name: 'playwright 0.0.80' } },
                { asked: { address }, result: { status: 'choose', name: 'market', choices: ['docs', 'plugins/deploy'] } },
                { asked: { address }, result: { status: 'needs_access', name: 'github.com/o/market' } },
                { asked: { address }, result: { status: 'needs_access', name: 'github.com/o/market' } },
            ];
            for (const [i, text] of shown.entries()) {
                const split = splitInstallAnswer(text);
                expect([language, i, split?.told]).toEqual([language, i, [results[i]]]);
                expect(split?.text).toBe(text.slice(0, text.lastIndexOf('\n\n[')));
            }
        }
    });

    it('모델이 쓴 글이 있으면 그것만 남긴다 — 카드·목록의 글은 도구의 것이다', () => {
        expect(splitInstallAnswer(`둘 다 준비했어요.\n\n${docs}\n\n${deploy}\n\n**출처**\n- x`)).toEqual({
            told: [
                { asked: { address, choice: 'docs' }, result: { status: 'review', name: 'playwright 0.0.80' } },
                { asked: { address, choice: 'plugins/deploy' }, result: { status: 'review', name: 'deploy' } },
            ],
            text: '둘 다 준비했어요.\n\n**출처**\n- x',
        });
        expect(splitInstallAnswer(`골라 주세요.\n\n${choicesAnswer(address, LIST, 'ko')}`)).toMatchObject({ told: [{ result: { choices: ['docs', 'plugins/deploy'] } }], text: '골라 주세요.' });
        // 남는 글은 빈 줄·들여쓰기까지 그대로다
        const code = '이렇게 쓰세요.\n\n```py\ndef a():\n    x = 1\n\n\n    return x\n```';
        expect(splitInstallAnswer(`${code}\n\n${docs}\n\n\n    끝`)?.text).toBe(`${code}\n\n\n    끝`);
        // 여럿이면 차례대로, 글이 없으면 보인 글을 모두
        const both = splitInstallAnswer(`${docs}\n\n${choicesAnswer(address, LIST, 'ko')}`);
        expect(both?.told.map((t) => t.result.status)).toEqual(['review', 'choose']);
        expect(both?.text).toMatch(/^\*\*playwright 0\.0\.80\*\* 설치를 준비[^\n]+\n\n\*\*market\*\* 에는 [^\n]+\n\n1\. \*\*docs\*\*\n2\. \*\*plugins\/deploy\*\* — Deploys$/);
        expect(both?.text).not.toContain('/install');
    });

    it('도구가 낸 것이 아니면 읽지 않는다', () => {
        for (const answer of ['', '설치했어요', `[설치 확인](/install/${ID})`, `앞의 [설치 확인](/install/${ID}?address=o%2Fr) 을 눌러 주세요`, '[x](https://evil.example/install/a?address=o%2Fr)', `[설치 확인](/install/${ID}?choice=docs)`, '[설치 화면](/install)', '[x](/install/a/b?address=o)']) {
            expect([answer, splitInstallAnswer(answer)]).toEqual([answer, null]);
        }
        // 링크만 있어도, 깨진 값이어도 멈추지 않는다
        expect(splitInstallAnswer(`[x](/install/${ID}?address=%E0%A4%A)`)?.told).toHaveLength(1);
        expect(splitInstallAnswer(Array.from({ length: INSTALL_ANSWER.MAX_CHOICES }, () => docs).join('\n\n'))?.told).toHaveLength(INSTALL_ANSWER.MAX_CHOICES);
        expect(splitInstallAnswer(Array.from({ length: INSTALL_ANSWER.MAX_CHOICES + 1 }, () => docs).join('\n\n'))).toBeNull();
    });
});
