/** 운영자 웹훅 — 주소가 내부망·메타데이터를 가리키면 서버가 요청을 보내지 않는다(실제 SSRF 가드, 로컬 서버로 확인). */
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import { createAlertSystem } from '../alerts';

let server: Server;
let hits: string[];

beforeEach(async () => {
    hits = [];
    server = createServer((req, res) => { hits.push(`${req.method} ${req.url}`); res.end('ok'); });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
});
afterEach(() => new Promise<void>((r) => { server.close(() => r()); }));

it.each(['127.0.0.1', 'localhost'])('내부 주소(%s)로는 보내지 않고, 알림 기록은 남긴다', async (host) => {
    const { port } = server.address() as AddressInfo;
    const alerts = createAlertSystem({ channels: ['webhook'], webhookUrl: `http://${host}:${port}/hook` });
    await alerts.sendAlert('error_rate_spike', 'critical', 'title', 'message');
    expect(hits).toEqual([]);
    expect(alerts.getAlertHistory()).toHaveLength(1);
});
