/**
 * 게시 문서에서 인라인 핸들러를 뽑는 규칙 — 태그에 적힌 것만 뽑는다. 스크립트 안 문자열·주석·다른 속성의 값에서 뽑으면
 * 아티팩트가 담은 데이터 속 핸들러까지 실행이 허용된다.
 */
import { inlineHandlers, inlineHandlerSources } from '../artifact-inline-csp';

it.each<[string, string, string[]]>([
    ['큰따옴표', '<button onclick="a()">', ['a()']],
    ['작은따옴표', "<button onclick='a(\"x\")'>", ['a("x")']],
    ['따옴표 없음', '<button onclick=a()>', ['a()']],
    ['대문자·등호 둘레 공백', '<BUTTON type="button" ONCLICK = "a()">', ['a()']],
    ['여러 줄 태그', '<button\n  class="x"\n  onclick="a()"\n>', ['a()']],
    ['스스로 닫는 태그', '<img src="x"onerror="a()"/>', ['a()']],
    ['값 속의 >', '<button onclick="if (1 > 0) a()">', ['if (1 > 0) a()']],
    ['앞뒤 공백을 그대로', '<button onclick=" a() ">', [' a() ']],
    ['문자 참조', '<button onclick="a(&quot;x&quot;, &#39;y&#x27;, 1 &lt; 2 &amp;&amp; 3)">', ['a("x", \'y\', 1 < 2 && 3)']],
    ['모르는 문자 참조는 그대로', '<button onclick="a(\'&constructor;\')">', ["a('&constructor;')"]],
    ['같은 핸들러는 한 번', '<a onclick="a()"></a><b onclick="a()"></b><i onclick="b()"></i>', ['a()', 'b()']],
    ['template 안', '<template><button onclick="a()"></button></template>', ['a()']],
    ['스크립트 뒤', '<script>if (a < b) c()</script><button onclick="a()">', ['a()']],
    ['닫힌 주석 뒤', '<!--><button onclick="a()">', ['a()']],
])('뽑는다 — %s', (_label, html, expected) => {
    expect(inlineHandlers(html)).toEqual(expected);
});

it.each([
    ['스크립트 안 문자열', '<script>el.innerHTML = \'<img src=x onerror="steal()">\'</script>'],
    ['닫히지 않은 스크립트', '<script>x = \'<img onerror="steal()">\''],
    ['주석', '<!-- <button onclick="steal()"> -->'],
    ['닫히지 않은 주석', '<!-- <button onclick="steal()">'],
    ['다른 속성의 값', '<div data-row=\'<img onerror="steal()">\'></div>'],
    ['글상자 안', '<textarea><img onerror="steal()"></textarea>'],
    ['본문 글자', '<p>onclick="steal()" 을 쓰세요. 1 < 2</p>'],
    ['on 으로 시작하지 않는 속성', '<div data-onclick="steal()" button="x()"></div>'],
    ['빈 값', '<button onclick="" onfocus>'],
])('뽑지 않는다 — %s', (_label, html) => {
    expect(inlineHandlers(html)).toEqual([]);
    expect(inlineHandlerSources(html)).toEqual([]);
});

it('깊게 겹치거나 따옴표가 닫히지 않은 큰 문서도 앞에서부터 한 번만 훑는다', () => {
    const started = performance.now();
    expect(inlineHandlers('<div onclick="a()">'.repeat(50_000))).toEqual(['a()']);
    inlineHandlers(`<a ${'b=" '.repeat(100_001)}`);
    inlineHandlers('<a '.repeat(200_000));
    inlineHandlers(`<a${' '.repeat(500_000)}`);
    inlineHandlers('<script'.repeat(100_000));
    expect(performance.now() - started).toBeLessThan(2_000);
});
