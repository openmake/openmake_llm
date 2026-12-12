/**
 * artifact-parser unit tests — Phase 3 보완 G.1 (2026-05-26).
 *
 * 검증 영역:
 *   1. ArtifactStreamParser (incremental): 청크 잘림, 한국어 attribute, partial 태그
 *   2. extractAndStripArtifacts (post-hoc): 명시 태그 + fence fallback + placeholder
 *   3. stripArtifactMarkup (끊긴 답 저장): 닫힘 여부와 무관하게 마크업을 빼고 바깥 글만
 */
import {
    ArtifactStreamParser,
    extractAndStripArtifacts,
    findArtifactPlaceholderIds,
    stripArtifactMarkup,
    stripArtifactPlaceholders,
    type ArtifactInfo,
    type ArtifactStreamCallbacks,
} from '../artifact-parser';

function makeCollector(): { callbacks: ArtifactStreamCallbacks; events: string[] } {
    const events: string[] = [];
    const callbacks: ArtifactStreamCallbacks = {
        onContent: (d) => events.push(`C:${d}`),
        onArtifactStart: (info: ArtifactInfo) =>
            events.push(`START:${info.id}|${info.kind}|${info.title}|${info.lang ?? ''}`),
        onArtifactChunk: (id, d) => events.push(`CHUNK:${id}|${d}`),
        onArtifactEnd: (id) => events.push(`END:${id}`),
    };
    return { callbacks, events };
}

describe('ArtifactStreamParser (incremental)', () => {
    it('일반 텍스트는 onContent 로만 흘러간다', () => {
        const { callbacks, events } = makeCollector();
        const parser = new ArtifactStreamParser(callbacks);
        parser.feed('안녕하세요 ');
        parser.feed('반갑습니다');
        parser.flush();
        expect(events).toEqual(['C:안녕하세요 ', 'C:반갑습니다']);
    });

    it('단일 청크로 완전한 artifact 분리', () => {
        const { callbacks, events } = makeCollector();
        const parser = new ArtifactStreamParser(callbacks);
        parser.feed('prefix <artifact id="x" kind="code" title="T" lang="py">body</artifact> suffix');
        parser.flush();
        expect(events).toEqual([
            'C:prefix ',
            'START:x|code|T|py',
            'CHUNK:x|body',
            'END:x',
            'C: suffix',
        ]);
    });

    it('시작 태그가 청크 경계에서 잘려도 처리', () => {
        const { callbacks, events } = makeCollector();
        const parser = new ArtifactStreamParser(callbacks);
        parser.feed('foo <art');
        parser.feed('ifact id="a" kind="code" title="A">in');
        parser.feed('side</artifact> bar');
        parser.flush();
        expect(events).toContain('START:a|code|A|');
        expect(events).toContain('END:a');
        // 본문 'inside' 는 1개 또는 2개의 CHUNK 로 도착 가능 — 합쳐서 'inside' 면 OK
        const chunks = events.filter(e => e.startsWith('CHUNK:a|')).map(e => e.slice('CHUNK:a|'.length));
        expect(chunks.join('')).toBe('inside');
        // outside content 도 합쳐서 'foo  bar' 형태
        const content = events.filter(e => e.startsWith('C:')).map(e => e.slice('C:'.length));
        expect(content.join('')).toContain('foo ');
        expect(content.join('')).toContain(' bar');
    });

    it('닫는 태그가 청크 경계에서 잘려도 처리', () => {
        const { callbacks, events } = makeCollector();
        const parser = new ArtifactStreamParser(callbacks);
        parser.feed('<artifact id="b" kind="code" title="B">aaa</art');
        parser.feed('ifact>tail');
        parser.flush();
        const chunks = events.filter(e => e.startsWith('CHUNK:b|')).map(e => e.slice('CHUNK:b|'.length));
        expect(chunks.join('')).toBe('aaa');
        expect(events).toContain('END:b');
        expect(events).toContain('C:tail');
    });

    it('닫는 태그가 `<` 바로 뒤에서 잘려도 닫힌다(2026-12-12 — 전엔 `<` 를 본문으로 내보내 닫는 태그를 놓쳤다)', () => {
        const { callbacks, events } = makeCollector();
        const parser = new ArtifactStreamParser(callbacks);
        parser.feed('<artifact id="b" kind="code" title="B">aaa<');
        parser.feed('/artifact>tail');
        parser.flush();
        expect(events).toEqual(['START:b|code|B|', 'CHUNK:b|aaa', 'END:b', 'C:tail']);
    });

    it('한국어 title attribute 정상 파싱', () => {
        const { callbacks, events } = makeCollector();
        const parser = new ArtifactStreamParser(callbacks);
        parser.feed('<artifact id="ko" kind="code" title="큐 구현" lang="python">code</artifact>');
        parser.flush();
        expect(events).toContain('START:ko|code|큐 구현|python');
    });

    it('id/kind 없는 lazy attribute (싱글 quote, unquoted)', () => {
        const { callbacks, events } = makeCollector();
        const parser = new ArtifactStreamParser(callbacks);
        parser.feed(`<artifact id='lazy' kind=code title="L">x</artifact>`);
        parser.flush();
        expect(events).toContain('START:lazy|code|L|');
    });

    it('flush 시 닫는 태그 없이 끝난 partial artifact 도 emit', () => {
        const { callbacks, events } = makeCollector();
        const parser = new ArtifactStreamParser(callbacks);
        parser.feed('<artifact id="p" kind="code" title="P">incomplete...');
        parser.flush();
        expect(events).toContain('START:p|code|P|');
        expect(events.find(e => e.startsWith('CHUNK:p|'))).toBeDefined();
        expect(events).toContain('END:p');
    });

    it('outside 의 partial 시작 태그 prefix 가 안전하게 buffer 됨', () => {
        const { callbacks, events } = makeCollector();
        const parser = new ArtifactStreamParser(callbacks);
        parser.feed('hello <a');
        // 이 시점에 outside content 는 'hello ' 만 emit, '<a' 는 buffer
        expect(events).toEqual(['C:hello ']);
        parser.feed('rtifact id="q" kind="code" title="Q">body</artifact>');
        parser.flush();
        expect(events).toContain('START:q|code|Q|');
    });
});

describe('extractAndStripArtifacts (post-hoc)', () => {
    it('명시적 <artifact> 블록을 placeholder 로 치환 + content 추출', () => {
        const raw = 'before\n<artifact id="md1" kind="markdown" title="문서">## 제목\nbody</artifact>\nafter';
        const { cleanedContent, artifacts } = extractAndStripArtifacts(raw);
        expect(cleanedContent).toBe('before\n[[artifact:md1]]\nafter');
        expect(artifacts).toHaveLength(1);
        expect(artifacts[0].id).toBe('md1');
        expect(artifacts[0].kind).toBe('markdown');
        expect(artifacts[0].title).toBe('문서');
        expect(artifacts[0].content).toBe('## 제목\nbody');
    });

    it('Fallback: ≥15줄 code fence 도 자동 artifact 변환', () => {
        const longBody = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join('\n');
        const raw = '응답:\n```python\n' + longBody + '\n```\n끝';
        const { cleanedContent, artifacts } = extractAndStripArtifacts(raw);
        expect(artifacts).toHaveLength(1);
        expect(artifacts[0].id).toMatch(/^auto-python-/);
        expect(artifacts[0].kind).toBe('code');
        expect(artifacts[0].lang).toBe('python');
        expect(artifacts[0].content).toContain('line 1');
        expect(artifacts[0].content).toContain('line 20');
        // cleanedContent 에는 placeholder 만 남음
        expect(cleanedContent).toContain('[[artifact:auto-python-');
        expect(cleanedContent).not.toContain('```python');
    });

    it('Fallback: 짧은 (≤14줄) fence 는 inline 유지', () => {
        const shortBody = Array.from({ length: 10 }, (_, i) => `l${i}`).join('\n');
        const raw = '```js\n' + shortBody + '\n```';
        const { cleanedContent, artifacts } = extractAndStripArtifacts(raw);
        expect(artifacts).toHaveLength(0);
        expect(cleanedContent).toBe(raw);
    });

    it('명시 태그 + fence fallback 혼합', () => {
        const longBody = Array.from({ length: 16 }, (_, i) => `c${i}`).join('\n');
        const raw =
            '<artifact id="a1" kind="markdown" title="첫">A</artifact>\n' +
            '중간 텍스트\n' +
            '```python\n' + longBody + '\n```\n';
        const { cleanedContent, artifacts } = extractAndStripArtifacts(raw);
        expect(artifacts).toHaveLength(2);
        expect(artifacts[0].id).toBe('a1');
        expect(artifacts[1].id).toMatch(/^auto-python-/);
        expect(cleanedContent).toContain('[[artifact:a1]]');
        expect(cleanedContent).toContain('[[artifact:auto-python-');
    });

    it('title 자동 추출: code body 의 첫 def/class 이름', () => {
        const body = 'def my_function(x):\n' + Array.from({ length: 15 }, () => '    pass').join('\n');
        const raw = '```python\n' + body + '\n```';
        const { artifacts } = extractAndStripArtifacts(raw);
        expect(artifacts).toHaveLength(1);
        expect(artifacts[0].title).toBe('my_function');
    });

    it('빈 input 처리', () => {
        const { cleanedContent, artifacts } = extractAndStripArtifacts('');
        expect(cleanedContent).toBe('');
        expect(artifacts).toEqual([]);
    });

    it('artifact 태그가 없으면 변경 없음', () => {
        const raw = '일반 응답 텍스트만 있음';
        const { cleanedContent, artifacts } = extractAndStripArtifacts(raw);
        expect(cleanedContent).toBe(raw);
        expect(artifacts).toEqual([]);
    });
});

describe('placeholder 헬퍼 (유령 placeholder 가드)', () => {
    it('findArtifactPlaceholderIds: 본문의 placeholder id 를 순서대로 수집 (중복 제거, :vN 지원)', () => {
        const content =
            '앞 [[artifact:report-a]] 중간 [[artifact:chart-b:v3]] 반복 [[artifact:report-a]] 끝';
        expect(findArtifactPlaceholderIds(content)).toEqual(['report-a', 'chart-b']);
    });

    it('findArtifactPlaceholderIds: placeholder 없으면 빈 배열', () => {
        expect(findArtifactPlaceholderIds('일반 텍스트 [[not-artifact]] 포함')).toEqual([]);
    });

    it('stripArtifactPlaceholders: 지정 id 만 제거하고 다른 placeholder 는 유지', () => {
        const content = '유효 [[artifact:real-one]] / 유령 [[artifact:ghost-x]] [[artifact:ghost-x:v2]]';
        const out = stripArtifactPlaceholders(content, ['ghost-x']);
        expect(out).toContain('[[artifact:real-one]]');
        expect(out).not.toContain('ghost-x');
    });

    it('stripArtifactPlaceholders: 응답 전체가 유령 placeholder 인 경우 빈 문자열로', () => {
        const out = stripArtifactPlaceholders('[[artifact:kosu_prediction_report]]', ['kosu_prediction_report']);
        expect(out.trim()).toBe('');
    });

    it('stripArtifactPlaceholders: 정규식 특수문자가 든 id 도 안전하게 제거', () => {
        const id = 'weird.id+name';
        const out = stripArtifactPlaceholders(`x [[artifact:${id}]] y`, [id]);
        expect(out).toBe('x  y');
    });
});

describe('stripArtifactMarkup (끊긴 답 저장 — 2026-12-12)', () => {
    const OPEN = '<artifact id="q3-report" kind="html" title="3분기 보고서" lang="html">';

    it('닫히지 않은 블록은 끊긴 데까지의 본문째 빠지고 바깥 글만 남는다', () => {
        const r = stripArtifactMarkup(`보고서를 만들게요.\n\n${OPEN}\n<!doctype html><h1>3분기</h1><table><tr>`);
        expect(r.content).toBe('보고서를 만들게요.\n\n');
        expect(r.artifactIds).toEqual(['q3-report']);
    });

    it('닫힌 블록도 빠진다 — 저장하지 않으므로 placeholder 를 남기지 않는다', () => {
        const r = stripArtifactMarkup(`앞 글 ${OPEN}<p>본문</p></artifact> 뒤 글`);
        expect(r.content).toBe('앞 글  뒤 글');
        expect(r.content).not.toContain('[[artifact:');
        expect(r.artifactIds).toEqual(['q3-report']);
    });

    it('닫힌 블록 뒤 닫히지 않은 블록 — 둘 다 빠지고 사이 글은 남는다', () => {
        const r = stripArtifactMarkup('하나 <artifact id="a" kind="code">x</artifact> 사이 <artifact id="b" kind="code">y 끊김');
        expect(r.content).toBe('하나  사이 ');
        expect(r.artifactIds).toEqual(['a', 'b']);
    });

    it('끝에 잘린 여는 태그 조각도 남지 않는다(태그가 다 오기 전에 끊겼다)', () => {
        expect(stripArtifactMarkup('만들게요. <artifact id="q3" ki').content).toBe('만들게요. ');
        expect(stripArtifactMarkup('만들게요. <ARTIFACT kind=html').content).toBe('만들게요. ');
        expect(stripArtifactMarkup('만들게요. <arti').content).toBe('만들게요. ');
    });

    it('아티팩트가 없는 글은 그대로다 — 파서가 붙들던 끝 글(`a < b`, `<`)도 남는다', () => {
        const text = '그냥 답이에요.\n\n- 항목 하나\n- a < b 인 경우\n\n```ts\nconst x = 1;\n```';
        expect(stripArtifactMarkup(text)).toEqual({ content: text, artifactIds: [] });
        expect(stripArtifactMarkup('끝이 a < b').content).toBe('끝이 a < b');
        expect(stripArtifactMarkup('x <').content).toBe('x <');
        expect(stripArtifactMarkup('<b>굵게</b> 그리고 <artifactual 이란 낱말').content).toBe('<b>굵게</b> 그리고 <artifactual 이란 낱말');
        expect(stripArtifactMarkup('')).toEqual({ content: '', artifactIds: [] });
    });

    it('닫힌 아티팩트 뒤 끝 글이 붙들려 있어도 남는다', () => {
        expect(stripArtifactMarkup(`앞 ${OPEN}x</artifact> 그리고 a < b`).content).toBe('앞  그리고 a < b');
    });

    it('닫힌 블록은 정상 종료(extractAndStripArtifacts)의 placeholder 자리를 비운 것과 같다 — 같은 문법', () => {
        const raw = `소개 ${OPEN}<p>본문</p></artifact> 끝`;
        expect(stripArtifactMarkup(raw).content).toBe(extractAndStripArtifacts(raw).cleanedContent.replace('[[artifact:q3-report]]', ''));
    });

    it('코드 펜스 안 태그 예시는 스트리밍 파서 · 정상 종료와 같이 글로 남는다 — 저장 글은 화면에 나간 글(token)과 같다', () => {
        // 스트리밍 파서도 코드 안의 태그는 예시 글로 흘린다(2026-12-12 — 그 전엔 펜스를 보지 않아 카드로 나눴다).
        // 오류 저장 · 정상 종료 · 화면이 같은 판정이라 셋이 같은 글이다.
        const raw = '태그는 이렇게 써요.\n```xml\n<artifact id="demo" kind="html">\n<p>예</p>\n</artifact>\n```\n끝.';
        let streamed = '';
        const parser = new ArtifactStreamParser({
            onContent: (d) => { streamed += d; },
            onArtifactStart: () => {},
            onArtifactChunk: () => {},
            onArtifactEnd: () => {},
        });
        for (let i = 0; i < raw.length; i += 3) parser.feed(raw.slice(i, i + 3)); // 오류로 끝나 flush 는 없다
        expect(stripArtifactMarkup(raw).content).toBe(streamed);
        expect(streamed).toBe(raw);
        expect(extractAndStripArtifacts(raw)).toEqual({ cleanedContent: raw, artifacts: [] });
    });
});
