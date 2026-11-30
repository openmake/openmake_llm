import { parseGitUrl } from '../git-ingest.schema';

describe('parseGitUrl', () => {
    it.each([
        ['https://github.com/foo/bar', { owner: 'foo', repo: 'bar' }],
        ['https://github.com/foo/bar.git', { owner: 'foo', repo: 'bar' }],
        ['https://github.com/foo/bar/tree/main', { owner: 'foo', repo: 'bar' }],
        ['git@github.com:foo/bar.git', { owner: 'foo', repo: 'bar' }],
        ['foo/bar', { owner: 'foo', repo: 'bar' }],
    ])('parses %s', (url, expected) => {
        expect(parseGitUrl(url)).toEqual(expected);
    });
    it('returns null for invalid URL', () => {
        expect(parseGitUrl('not a url')).toBeNull();
    });
    it.each([
        ['https://github.com/vercel/next.js', { owner: 'vercel', repo: 'next.js' }],
        ['https://github.com/vercel/next.js.git', { owner: 'vercel', repo: 'next.js' }],
        ['https://github.com/a/b?tab=readme', { owner: 'a', repo: 'b' }],
        ['https://github.com/a/b#readme', { owner: 'a', repo: 'b' }],
        ['https://github.com/a/..', null],
    ])('점·질의가 든 주소: %s', (url, expected) => {
        expect(parseGitUrl(url)).toEqual(expected);
    });
});

describe('parseGitUrl — 호스트가 github.com 일 때만', () => {
    it.each([
        ['https://www.github.com/a/b', { owner: 'a', repo: 'b' }], ['http://github.com/a/b.git', { owner: 'a', repo: 'b' }], ['github.com/a/b', { owner: 'a', repo: 'b' }],
        ['git+https://github.com/a/b.git#main', { owner: 'a', repo: 'b' }], ['ssh://git@github.com/a/b', { owner: 'a', repo: 'b' }], ['HTTPS://GitHub.com/a/b?tab=readme', { owner: 'a', repo: 'b' }],
    ])('%s', (url, expected) => {
        expect(parseGitUrl(url)).toMatchObject(expected);
    });
    it.each(['https://evil.example/github.com/a/b', 'https://notgithub.com/a/b', 'https://github.com.evil.example/a/b', 'https://evil.example/?x=github.com/a/b', 'https://github.com@evil.example/a/b'])('%s 는 저장소가 아니다', (url) => {
        expect(parseGitUrl(url)).toBeNull();
    });
});
