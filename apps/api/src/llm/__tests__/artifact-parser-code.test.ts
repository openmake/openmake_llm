/**
 * 코드 안의 아티팩트 태그는 예시 글이다 (2026-12-12).
 *
 * "실제 아티팩트는 만들지 말고 아래 한 줄을 코드 블록 안에 글자 그대로 보여 줘" 에 답이 빈 코드 블록 · "예시" 카드 · 빈 코드 블록으로
 * 나왔다(운영 v1.173.12). 스트리밍 파서가 코드 펜스 안을 가리지 않고 태그를 아티팩트로 뽑았다.
 * 이제 코드 펜스 · 인라인 코드 안의 태그는 받은 글 그대로 두고, 스트리밍 화면 · 저장본 · 끊긴 답 저장이 같은 판정을 쓴다.
 *
 * 사례 표: tests/fixtures/artifact-tag-code-cases.json — 웹 splitRawArtifacts 시험(tests/web/raw-artifacts-parity)도 같은 표를 읽는다.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ArtifactStreamParser, extractAndStripArtifacts, stripArtifactMarkup } from '../artifact-parser';

interface CodeCase {
    name: string;
    text: string;
    /** 태그로 읽는 id(순서대로) */
    tags: string[];
    /** 저장 후처리가 꺼내는 id 가 tags 와 다를 때 */
    savedTags?: string[];
}

const TABLE = JSON.parse(
    readFileSync(join(__dirname, '../../../../../tests/fixtures/artifact-tag-code-cases.json'), 'utf8'),
) as { cases: CodeCase[] };

interface Streamed {
    ids: string[];
    /** 바깥 글(token 으로 나가는 글) */
    outside: string;
    /** 바깥 글 + 아티팩트 자리의 placeholder — 정상 종료 저장본과 비교 */
    withPlaceholders: string;
    bodies: Record<string, string>;
}

/** 조각 크기를 정하는 함수로 나눠 흘린 뒤 flush */
function stream(text: string, size: (at: number) => number, flush = true): Streamed {
    const out: Streamed = { ids: [], outside: '', withPlaceholders: '', bodies: {} };
    const parser = new ArtifactStreamParser({
        onContent: (d) => { out.outside += d; out.withPlaceholders += d; },
        onArtifactStart: (info) => { out.ids.push(info.id); out.bodies[info.id] = ''; out.withPlaceholders += `[[artifact:${info.id}]]`; },
        onArtifactChunk: (id, d) => { out.bodies[id] = (out.bodies[id] ?? '') + d; },
        onArtifactEnd: () => { /* 닫힘 */ },
    });
    for (let at = 0; at < text.length;) {
        const n = Math.max(1, Math.min(size(at), text.length - at));
        parser.feed(text.slice(at, at + n));
        at += n;
    }
    if (flush) parser.flush();
    return out;
}

/** 고정 시드 난수 — 매번 같은 분할 */
function seeded(seed: number): () => number {
    let s = seed >>> 0;
    return () => {
        s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
        return s / 2 ** 32;
    };
}

const whole = () => Number.MAX_SAFE_INTEGER;

describe('사례 표 — 스트리밍 파서', () => {
    it.each(TABLE.cases.map((c) => [c.name, c] as const))('%s', (_name, c) => {
        const r = stream(c.text, whole);
        expect(r.ids).toEqual(c.tags);
        // 코드 안 예시만 있는 답은 받은 글이 한 글자도 빠지지 않고 token 으로 나간다
        if (c.tags.length === 0) expect(r.outside).toBe(c.text);
    });

    it.each(TABLE.cases.map((c) => [c.name, c] as const))('조각 경계에 상관없이 같다 — %s', (_name, c) => {
        const expected = stream(c.text, whole);
        expect(stream(c.text, () => 1)).toEqual(expected);
        expect(stream(c.text, () => 3)).toEqual(expected);
        for (let seed = 1; seed <= 25; seed += 1) {
            const next = seeded(seed);
            expect(stream(c.text, () => 1 + Math.floor(next() * 12))).toEqual(expected);
        }
    });
});

describe('사례 표 — 저장 후처리 · 끊긴 답 저장이 스트리밍과 같다', () => {
    it.each(TABLE.cases.map((c) => [c.name, c] as const))('%s', (_name, c) => {
        const saved = extractAndStripArtifacts(c.text);
        expect(saved.artifacts.map((a) => a.id)).toEqual(c.savedTags ?? c.tags);
        const streamed = stream(c.text, () => 2);
        // 정상 종료 저장본 = 화면 글(코드 안 예시는 글 그대로, 태그 자리는 placeholder) — 닫히지 않은 펜스만 후처리가 더 꺼낸다
        if (!c.savedTags) expect(saved.cleanedContent).toBe(streamed.withPlaceholders);
        // 끊긴 답 저장 = 화면에 나간 바깥 글
        expect(stripArtifactMarkup(c.text).content).toBe(streamed.outside);
    });
});

describe('보고된 사례 — 코드 블록 안에 글자 그대로', () => {
    const EXAMPLE = '<artifact id="ex" kind="text" title="예시">내용</artifact>';
    const ANSWER = `요청하신 줄이에요.\n\n\`\`\`text\n${EXAMPLE}\n\`\`\`\n\n아티팩트는 만들지 않았어요.`;

    it('스트리밍 화면 · 저장본 · 끊긴 답 저장 모두 받은 글 그대로이고 아티팩트가 없다', () => {
        const r = stream(ANSWER, () => 1);
        expect(r.ids).toEqual([]);
        expect(r.outside).toBe(ANSWER);
        expect(extractAndStripArtifacts(ANSWER)).toEqual({ cleanedContent: ANSWER, artifacts: [] });
        expect(stripArtifactMarkup(ANSWER)).toEqual({ content: ANSWER, artifactIds: [] });
    });

    it('인라인 코드로 적어도 같다', () => {
        const inline = `이렇게요: \`${EXAMPLE}\``;
        expect(stream(inline, () => 1)).toMatchObject({ ids: [], outside: inline });
        expect(extractAndStripArtifacts(inline).artifacts).toEqual([]);
    });
});

describe('줄 끝을 봐야 아는 태그는 그 줄이 끝날 때까지 기다린다', () => {
    function collect() {
        const events: string[] = [];
        const parser = new ArtifactStreamParser({
            onContent: (d) => events.push(`C:${d}`),
            onArtifactStart: (info) => events.push(`START:${info.id}`),
            onArtifactChunk: (id, d) => events.push(`CHUNK:${id}|${d}`),
            onArtifactEnd: (id) => events.push(`END:${id}`),
        });
        return { events, parser };
    }

    it('닫히지 않는 백틱 뒤의 진짜 태그 — 줄 끝에서 아티팩트가 되고, 그 전엔 태그 글을 흘리지 않는다', () => {
        const { events, parser } = collect();
        parser.feed('백틱 ` 뒤 <artifact id="r" kind="text">');
        parser.feed('본문</artifact>');
        expect(events.join('')).not.toContain('<artifact');
        expect(events.some((e) => e.startsWith('START:'))).toBe(false);
        parser.feed('\n다음 줄');
        parser.flush();
        expect(events).toEqual(['C:백틱 ` 뒤 ', 'START:r', 'CHUNK:r|본문', 'END:r', 'C:\n다음 줄']);
    });

    it('같은 줄에서 백틱으로 닫히면 인라인 코드 예시 — 글 그대로', () => {
        const { events, parser } = collect();
        parser.feed('예: `<artifact id="x">');
        parser.feed('본문</artifact>` 끝\n');
        parser.flush();
        expect(events.some((e) => e.startsWith('START:'))).toBe(false);
        expect(events.filter((e) => e.startsWith('C:')).map((e) => e.slice(2)).join('')).toBe('예: `<artifact id="x">본문</artifact>` 끝\n');
    });

    it('답 끝(flush)은 줄 끝이다 — 기다리던 태그를 마저 정한다', () => {
        const { events, parser } = collect();
        parser.feed('` <artifact id="r" kind="text">본문</artifact>');
        expect(events.some((e) => e.startsWith('START:'))).toBe(false);
        parser.flush();
        expect(events).toEqual(['C:` ', 'START:r', 'CHUNK:r|본문', 'END:r']);
    });

    it('줄 머리 ``` 뒤 태그 — 그 줄에 백틱이 더 없으면 펜스 여는 줄(정보 문자열)이라 글', () => {
        const { events, parser } = collect();
        parser.feed('```html <artifact id="x">');
        expect(events.some((e) => e.startsWith('START:'))).toBe(false);
        parser.feed('\n본문\n```\n');
        parser.flush();
        expect(events.some((e) => e.startsWith('START:'))).toBe(false);
    });

    it('앞의 백틱이 모두 닫힌 줄은 기다리지 않는다', () => {
        const { events, parser } = collect();
        parser.feed('`a.html` 을 만들게요 <artifact id="r" kind="html">');
        expect(events).toEqual(['C:`a.html` 을 만들게요 ', 'START:r']);
    });
});

describe('진짜 아티팩트를 잃지 않는 쪽 — 저장 후처리만의 규칙', () => {
    const lines = (n: number, prefix: string) => Array.from({ length: n }, (_, i) => `${prefix}${i + 1}`).join('\n');

    it('닫히지 않은 펜스 뒤에 붙은 아티팩트(펜스를 닫지 않고 끝낸 답 + 서버가 붙인 보고서)는 종전대로 꺼낸다', () => {
        const raw = '코드:\n```python\nprint(1)\n\n\n<artifact id="report-1" kind="html" title="보고서">\n<html></html>\n</artifact>';
        // 생성 중엔 펜스 안이라 글로 흐른다 — done 의 cleanedContent · 재전송으로 카드가 된다
        expect(stream(raw, () => 4).ids).toEqual([]);
        const saved = extractAndStripArtifacts(raw);
        expect(saved.artifacts.map((a) => [a.id, a.kind, a.title, a.content])).toEqual([['report-1', 'html', '보고서', '<html></html>']]);
        expect(saved.cleanedContent).toBe('코드:\n```python\nprint(1)\n\n\n[[artifact:report-1]]');
    });

    it('15줄 이상 펜스가 아티팩트 블록 하나만 감쌌으면 그 아티팩트로 꺼낸다 — id · 종류 · 제목을 지키고 펜스째 자리표시로', () => {
        const body = lines(20, '<p>줄 ');
        const raw = `여기요.\n\`\`\`html\n<artifact id="page" kind="html" title="페이지">\n${body}\n</artifact>\n\`\`\`\n끝.`;
        expect(stream(raw, () => 5).ids).toEqual([]);
        const saved = extractAndStripArtifacts(raw);
        expect(saved.artifacts.map((a) => [a.id, a.kind, a.title, a.content])).toEqual([['page', 'html', '페이지', body]]);
        expect(saved.cleanedContent).toBe('여기요.\n[[artifact:page]]\n끝.');
    });

    it('15줄 미만 펜스는 아티팩트 블록 하나만 감쌌어도 글 그대로(코드 블록에 적어 달라는 예시)', () => {
        const raw = '```html\n<artifact id="page" kind="html" title="페이지">\n<p>a</p>\n<p>b</p>\n</artifact>\n```';
        expect(extractAndStripArtifacts(raw)).toEqual({ cleanedContent: raw, artifacts: [] });
    });

    it('15줄 이상 펜스에 설명과 태그 예시가 섞였으면 종전 긴 펜스 fallback — 예시 글이 코드 아티팩트에 그대로 담긴다', () => {
        const raw = `\`\`\`xml\n<!-- 태그 쓰는 법 -->\n<artifact id="ex" kind="html" title="예">\n${lines(16, '<p>')}\n</artifact>\n\`\`\``;
        const saved = extractAndStripArtifacts(raw);
        expect(saved.artifacts).toHaveLength(1);
        expect(saved.artifacts[0].id).toMatch(/^auto-xml-/);
        expect(saved.artifacts[0].content).toContain('<artifact id="ex" kind="html" title="예">');
    });

    it('15줄 이상 펜스에 아티팩트 블록이 둘이면 감싼 꼴이 아니다 — 종전 fallback', () => {
        const raw = `\`\`\`\n<artifact id="a">\n${lines(8, 'a')}\n</artifact>\n<artifact id="b">\n${lines(8, 'b')}\n</artifact>\n\`\`\``;
        const saved = extractAndStripArtifacts(raw);
        expect(saved.artifacts.map((a) => a.id)).toEqual([expect.stringMatching(/^auto-code-/)]);
    });
});

describe('끊긴 답 저장 — 끝의 잘린 여는 태그', () => {
    it('코드 안이면 예시 글이라 남긴다', () => {
        const raw = '예시:\n```\n<artifact id="x" ki';
        expect(stripArtifactMarkup(raw).content).toBe(raw);
    });

    it('코드 밖이면 종전대로 뺀다', () => {
        expect(stripArtifactMarkup('```\n예\n```\n만들게요. <artifact id="q3" ki').content).toBe('```\n예\n```\n만들게요. ');
    });
});

it('코드의 제목은 첫 정의의 이름이고, 빈 줄이 아주 많아도 금방 찾는다', () => {
    const titleOf = (body: string): string | undefined => extractAndStripArtifacts(`\`\`\`python\n${body}\n\`\`\``).artifacts[0]?.title;
    const body = 'x = 1\n'.repeat(60);
    expect(titleOf(`${body}\n\n    def first(a):\n        pass\ndef second():\n    pass`)).toBe('first');
    const started = performance.now();
    expect(titleOf(`${body}${'\n'.repeat(100_000)}y = 2`)).toBe('python snippet');
    expect(performance.now() - started).toBeLessThan(1_000);
});
