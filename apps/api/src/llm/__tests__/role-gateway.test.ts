import { createServer, type IncomingHttpHeaders } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { LLMClient } from '../client';

it('역할 클라이언트가 전송 시에만 모델 접두어를 붙이고, 게이트웨이 실패를 직결로 재전송하지 않는다', async () => {
    const calls: { url?: string; headers: IncomingHttpHeaders; model: string }[] = [];
    const server = createServer(async (req, res) => {
        let body = '';
        for await (const chunk of req) body += chunk;
        const { model, stream } = JSON.parse(body);
        calls.push({ url: req.url, headers: req.headers, model });
        const msg = { role: 'assistant', content: 'ok' };
        const data = { choices: [{ index: 0, finish_reason: 'stop', ...(stream ? { delta: msg } : { message: msg }) }],
            usage: { prompt_tokens: 3, completion_tokens: 1 } };
        if (calls.length >= 3) {
            res.writeHead(500, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ error: { message: 'fixture' } }));
        } else if (stream) {
            res.writeHead(200, { 'content-type': 'text/event-stream' });
            res.end('data: ' + JSON.stringify(data) + '\n\ndata: [DONE]\n\n');
        } else {
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify(data));
        }
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
        const url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
        const onUsage = jest.fn();
        const client = new LLMClient({
            baseUrl: url + '/direct', model: 'vendor/model', apiKey: 'fixture-user', providerId: 'openrouter',
            quotaExempt: true, onUsage, gateway: { url: url + '/', modelPrefix: 'openrouter', masterKey: 'fixture-master' },
        });
        const messages = [{ role: 'user' as const, content: 'ping' }];
        await client.chat(messages);
        await client.derive({ timeout: 5000 }).chat(messages, undefined, () => {});
        await expect(client.chat(messages)).rejects.toMatchObject({ status: 500 });
        expect(calls).toHaveLength(3);
        for (const call of calls) {
            expect(call.url).toBe('/v1/chat/completions');
            expect(call.model).toBe('openrouter/vendor/model');
            expect(call.headers).toMatchObject({ authorization: 'Bearer fixture-master', 'x-api-key': 'fixture-user', 'x-litellm-num-retries': '0' });
        }
        expect(onUsage).toHaveBeenCalledTimes(2);
        expect(onUsage).toHaveBeenCalledWith(expect.objectContaining({ model: 'vendor/model' }));
    } finally {
        server.closeAllConnections();
        server.close();
    }
}, 15000);
