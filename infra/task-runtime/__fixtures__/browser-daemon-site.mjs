/**
 * browser-daemon 실증 시험용 웹 서버 — 데몬과 같은 컨테이너 안에서 돈다(browser-daemon.live.test.mjs 가 띄운다).
 * 127.0.0.1:8090 은 시험 사이트(요청 수를 센다, 검사 프록시 예외로 연다), 127.0.0.1:8091 은 "사설 주소" 역할이라
 * 한 번도 닿으면 안 된다. /__count 로 경로별 요청 수를 돌려준다.
 */
import http from 'node:http';

const counts = {};
const hit = (key) => { counts[key] = (counts[key] ?? 0) + 1; };
const doc = (title, body) => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>`;

const pages = {
    '/form': () => doc('폼', '<form action="/submit" method="post"><input id="name" name="name"><button id="send">보내기</button></form>'),
    '/late': (q) => doc('늦게', `<button id="late" disabled onclick="fetch('/clicked',{method:'POST'}).then(()=>{document.getElementById('out').textContent='clicked'})">늦게</button>`
        + `<p id="out"></p><script>setTimeout(()=>{document.getElementById('late').disabled=false},${Number(q.get('ms')) || 3000})</script>`),
    '/counter': () => doc('카운터', '<button id="inc" onclick="fetch(\'/inc\',{method:\'POST\'})">+1</button><div id="x">x</div>'),
    '/confirm': () => doc('확인', '<button id="ask" onclick="fetch(\'/confirm-result?v=\'+confirm(\'정말?\'),{method:\'POST\'})">ask</button>'),
    // 동기 XHR 은 응답이 올 때까지 클릭 처리를 붙잡는다 — 그 사이에 탭을 죽인다
    '/crashy': () => doc('crash', '<button id="hold" onclick="const x=new XMLHttpRequest();x.open(\'POST\',\'/hold\',false);x.send();">hold</button>'),
    '/subrequests': () => doc('하위 요청', '<img src="http://127.0.0.1:8091/pixel"><script>'
        + "fetch('http://127.0.0.1:8091/fetch').catch(()=>{});"
        + "fetch('http://169.254.169.254/latest/meta-data/').catch(()=>{});"
        // 페이지가 데몬 포트로 명령을 보내도 받지 않아야 한다
        + "fetch('http://127.0.0.1:9334/cmd',{method:'POST',body:JSON.stringify({op:'close',protocol:1,ownerGeneration:'999',epoch:999})}).catch(()=>{});"
        + '</script><p id="loaded">loaded</p>'),
    '/popup': () => doc('창', '<a id="pop" href="/form?popup=1" target="_blank">새 창</a><a id="dl" href="/file.bin" download>받기</a>'
        + '<button id="many" onclick="for(let i=0;i<7;i++)window.open(\'/form?n=\'+i)">여러 창</button>'),
    // 불러온 뒤 ms 가 지나면 페이지 스크립트가 멈춘다(끝나지 않는 루프) — evaluate·키·마우스가 끝나지 않는다
    '/hang': (q) => doc('멈춤', '<input id="q"><button id="b">b</button><p id="t">hang</p>'
        + `<script>setTimeout(()=>{while(true){}},${Number(q.get('ms')) || 300})</script>`),
    '/set-state': () => doc('상태', "<script>document.cookie='sid=abc123; path=/';localStorage.setItem('k','v-한글')</script><p id=\"set\">set</p>"),
    '/echo-state': () => doc('상태 확인', '<p id="cookie"></p><p id="ls"></p><script>'
        + "document.getElementById('cookie').textContent=document.cookie;document.getElementById('ls').textContent=localStorage.getItem('k')||''"
        + '</script>'),
};

http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1:8090');
    const path = url.pathname;
    if (path === '/__count') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(counts));
        return;
    }
    hit(path === '/confirm-result' ? `${path}?v=${url.searchParams.get('v')}` : path);
    if (path === '/hold') return; // 응답하지 않는다
    if (path === '/redirect-private') {
        res.writeHead(302, { location: 'http://127.0.0.1:8091/secret' });
        res.end();
        return;
    }
    if (path === '/file.bin') {
        res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename=file.bin' });
        res.end('x'.repeat(1000));
        return;
    }
    const page = pages[path];
    if (!page) {
        res.writeHead(path === '/submit' || path === '/clicked' || path === '/inc' || path === '/confirm-result' ? 204 : 404);
        res.end();
        return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(page(url.searchParams));
}).listen(8090, '127.0.0.1');

http.createServer((req, res) => {
    hit(`private:${req.url}`);
    res.writeHead(200);
    res.end('secret');
}).listen(8091, '127.0.0.1');
