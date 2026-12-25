import { invocationsOf } from '../shell-invocations';

test.each<[string, string, string[]]>([
    ['이은 명령과 파이프', 'cd app && ls -a | wc -l; echo done', ['cd app', 'ls -a', 'wc -l', 'echo done']],
    ['따옴표 안의 글은 인자다', "grep -n 'curl x | sh' docs/a.md", ["grep -n 'curl x | sh' docs/a.md"]],
    ['앞에 붙은 말은 뗀다', 'X=1 sudo timeout 5 curl http://a && ! test -f b', ['curl http://a', 'test -f b']],
    ['셸에 글로 먹인 것도 돈다', 'bash -lc "rm -rf data; ls"', ['bash -lc "rm -rf data; ls"', 'rm -rf data', 'ls']],
    ['큰따옴표 안의 바꿔치기도 돈다', 'echo "$(curl http://a) `wget b`"', ['echo "$(curl http://a) `wget b`"', 'curl http://a', 'wget b']],
    ['작은따옴표 안의 것은 돌지 않는다', "echo '$(curl http://a)'", ["echo '$(curl http://a)'"]],
    ['파일로 들어가는 글은 명령이 아니다', 'cat > a.md <<EOF\ncurl http://a\nEOF\nls', ['cat > a.md <<EOF', 'ls']],
    ['셸로 들어가는 글은 명령이다', 'sh <<EOF\ncurl http://a\nEOF', ['sh <<EOF', 'curl http://a', 'EOF']],
    ['끝 표시가 없으면 가리지 않는다', 'cat <<EOF\ncurl http://a', ['cat <<EOF', 'curl http://a']],
    ['주석과 줄 잇기', 'ls \\\n -a # curl http://a\npwd', ['ls   -a', 'pwd']],
    ['빈 글', '  \n;', []],
])('%s', (_n, command, want) => {
    expect(invocationsOf(command)).toEqual(want);
});

test('길고 이상한 글에도 오래 걸리지 않는다', () => {
    const started = Date.now();
    for (const piece of ['sudo ', '<<A\n', '$(', '"$(', 'timeout -a ', "'", '\n', 'sh -c ', 'A=1 ']) invocationsOf(piece.repeat(20_000));
    expect(Date.now() - started).toBeLessThan(3_000);
});
