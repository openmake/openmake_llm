/**
 * RSI 관리자 화면의 견본(`tests/web/rsi-admin-api-examples.json`)과 서버 계약(openapi.v1.json)의 대조.
 * 화면 타입은 웹 시험(`rsi-api-contract`)이 견본과 맞춰 보므로, 견본이 계약과 맞으면 화면도 계약과 맞는다 — 서버가 필드를 더하거나 빼면 여기서 드러난다.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { validateContract } from '../contracts/contract-validator';

interface Schema { $ref?: string; properties?: Record<string, Schema>; items?: Schema }
// api 의 rootDir(src) 밖이라 import 하지 않고 읽는다
const readJson = (file: string) => JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../../..', file), 'utf8'));
const contract = readJson('packages/api-contracts/openapi.v1.json');
const examples = readJson('tests/web/rsi-admin-api-examples.json');

const ADMIN = '/api/admin/rsi';
const { detail, pilotEvaluation, observed } = examples;
/** [견본 이름, 메서드, 경로, 응답의 data] — 관측과 끝낸 탐색은 상세 안에 온다 */
const RESPONSES: Array<[string, string, string, unknown]> = [
    ['config', 'get', `${ADMIN}/config`, examples.config],
    ['queue', 'get', `${ADMIN}/candidates`, examples.queue],
    ['detail', 'get', `${ADMIN}/candidates/{id}`, detail],
    ['pilotEvaluation·observed', 'get', `${ADMIN}/candidates/{id}`, { ...detail, evaluations: [pilotEvaluation], promotion: { ...detail.promotion, observed } }],
    ['decided', 'post', `${ADMIN}/candidates/{id}/approve`, examples.decided],
    ['judged', 'post', `${ADMIN}/candidates/{id}/judge`, examples.judged],
    ['metrics', 'get', `${ADMIN}/metrics`, examples.metrics],
    ['events', 'get', `${ADMIN}/events`, examples.events],
    ['participants', 'get', `${ADMIN}/canary/participants`, examples.participants],
    ['suggestions', 'get', `${ADMIN}/suggestions`, examples.suggestions],
    ['issues', 'get', `${ADMIN}/suggestions`, examples.issues],
    ['decidedSuggestion', 'post', `${ADMIN}/suggestions/{id}/accept`, examples.decidedSuggestion],
    ['canary', 'get', '/api/rsi/canary', examples.canary],
    ['collection', 'get', '/api/rsi/collection', examples.collection],
    ['collectionOff', 'put', '/api/rsi/collection', examples.collectionOff],
];

const resolved = (schema: Schema): Schema =>
    schema.$ref ? resolved(schema.$ref.slice(2).split('/').reduce((at, key) => at[key.replace(/~1/g, '/').replace(/~0/g, '~')], contract)) : schema;

/** 계약에 이름이 없는 필드 — 계약은 모르는 필드를 막지 않아 검증만으로는 드러나지 않는다 */
function unknownFields(schema: Schema, value: unknown, at = ''): string[] {
    const { properties, items } = resolved(schema);
    if (Array.isArray(value)) return items ? value.flatMap((v, i) => unknownFields(items, v, `${at}[${i}]`)) : [];
    if (!value || typeof value !== 'object' || !properties) return [];
    return Object.entries(value).flatMap(([key, v]) => (properties[key] ? unknownFields(properties[key], v, `${at}.${key}`) : [`${at}.${key}`]));
}

const envelope = (data: unknown) => ({ success: true, data, meta: { timestamp: '2026-12-25T00:00:00.000Z' } });
const schemaOf = (method: string, url: string): Schema => contract.paths[url][method].responses['200'].content['application/json'].schema;

test.each(RESPONSES)('견본이 서버 계약과 맞는다: %s', (_name, method, url, data) => {
    expect(validateContract(url, method, '200', envelope(data)).errors).toBe('');
    expect(unknownFields(schemaOf(method, url), envelope(data))).toEqual([]);
});

test('빠진 견본이 없고, 대조가 헛돌지 않는다', () => {
    const { version: _, ...bodies } = examples;
    expect(RESPONSES.flatMap(([name]) => name.split('·')).sort()).toEqual(Object.keys(bodies).sort());
    const [first] = examples.queue.candidates;
    const { paused_at: __, ...lost } = first;
    expect(validateContract(`${ADMIN}/candidates`, 'get', '200', envelope({ ...examples.queue, candidates: [lost] })).errors).toContain('paused_at');
    expect(unknownFields(schemaOf('get', `${ADMIN}/candidates`), envelope({ ...examples.queue, candidates: [{ ...first, brand_new: 1 }] }))).toEqual(['.data.candidates[0].brand_new']);
});
