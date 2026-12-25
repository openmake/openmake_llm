/**
 * 임베딩 배정 시험용 가짜 게이트웨이 — 모델 목록은 레포의 게이트웨이 설정(scripts/vllm/litellm.config.yaml)에서 읽어, 그 파일의 항목이
 * 앱에서 어떻게 보이는지를 함께 본다. 배정과 사용자 키는 메모리에 둔다(DB 없음).
 */
import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import * as yaml from 'js-yaml';

const GATEWAY_CONFIG = path.resolve(__dirname, '../../../../../scripts/vllm/litellm.config.yaml');
interface ConfigEntry { model_name: string; litellm_params: { model: string; api_base?: string }; model_info?: { mode?: string } }

export const MASTER_KEY = 'sk-gateway-master';
export interface GatewayCall { path: string; model: string; auth?: string; userKey?: string; inputs: string[] }
export interface FakeGateway {
    url: string;
    /** 모델을 부른 호출만 — 목록 조회는 넣지 않는다 */
    calls: GatewayCall[];
    /** 임베딩 서버가 꺼져 있다 — LiteLLM 은 닿지 않는 업스트림을 500 으로 답한다 */
    embedDown: boolean;
    close(): Promise<void>;
}

async function bodyOf(req: IncomingMessage): Promise<{ model?: string; input?: string | string[] }> {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
}

/** @param vectorOf 모델과 글로 벡터를 정한다 — 차원도 이것이 정한다 */
export async function startFakeGateway(vectorOf: (model: string, text: string) => number[]): Promise<FakeGateway> {
    const entries = (yaml.load(readFileSync(GATEWAY_CONFIG, 'utf8')) as { model_list: ConfigEntry[] }).model_list;
    const calls: GatewayCall[] = [];
    const server = createServer((req, res) => {
        void (async () => {
            const send = (status: number, body: unknown): void => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
            const url = req.url ?? '';
            const body = await bodyOf(req);
            if (req.headers.authorization !== `Bearer ${MASTER_KEY}`) return send(401, { error: { message: 'bad gateway key' } });
            if (url === '/model/info') return send(200, { data: entries });
            if (url === '/v1/models') return send(200, { data: [...new Set(entries.map((e) => e.model_name))].map((id) => ({ id })) });
            const inputs = [body.input ?? []].flat();
            calls.push({ path: url, model: body.model ?? '', auth: req.headers.authorization, userKey: req.headers['x-api-key'] as string | undefined, inputs });
            if (url === '/v1/embeddings') {
                if (gateway.embedDown) return send(500, { error: { message: 'Connection error.' } });
                return send(200, { data: inputs.map((text, index) => ({ index, embedding: vectorOf(body.model ?? '', text) })) });
            }
            return send(200, { choices: [{ message: { content: 'x' } }] });
        })();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const gateway: FakeGateway = {
        url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, calls, embedDown: false,
        close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
    };
    return gateway;
}

interface Row { scope: string; slot: string; fullId: string; params: Record<string, string>; updatedAt: Date }
/** 저장된 배정 — 시험이 비운다 */
export const assignmentRows = new Map<string, Row>();
/** ModelAssignmentsRepository 대신 */
export class MemoryAssignments {
    async listByScope(scope: string): Promise<Row[]> { return [...assignmentRows.values()].filter((r) => r.scope === scope); }
    async get(scope: string, slot: string): Promise<Row | null> { return assignmentRows.get(`${scope}|${slot}`) ?? null; }
    async upsert(scope: string, slot: string, fullId: string, params: Record<string, string>): Promise<{ row: Row; previous: string | null }> {
        const previous = (await this.get(scope, slot))?.fullId ?? null;
        const row = { scope, slot, fullId, params, updatedAt: new Date() };
        assignmentRows.set(`${scope}|${slot}`, row);
        return { row, previous };
    }
    async delete(scope: string, slot: string): Promise<{ deleted: boolean; previous: string | null }> {
        const previous = (await this.get(scope, slot))?.fullId ?? null;
        return { deleted: assignmentRows.delete(`${scope}|${slot}`), previous };
    }
}

/** 사용자 → 등록한 외부 키(공급자는 하나로 본다) */
export const userKeys = new Map<string, string>();
/** ExternalKeysRepository 대신 */
export class MemoryUserKeys {
    async getByUserAndProvider(userId: string): Promise<object | null> {
        return userKeys.has(userId) ? { isActive: true, enabled: true, authMethod: 'api_key', baseUrl: null } : null;
    }
    async decryptKey(userId: string): Promise<string | null> { return userKeys.get(userId) ?? null; }
}
