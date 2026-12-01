/**
 * 남에게 공개할 수 있는 확장인가 — 공개하면 설치 기록에 남은 요청 주소도 남에게 간다.
 */
jest.mock('../../data/models/unified-database', () => ({ getPool: () => ({}) }));

import { isShareableExtension } from '../extension-sharing';

const URL_ = 'https://github.com/o/r';
const request = (url: string) => ({ url, ref: null, path: null, choice: null, catalogSubpath: null, pinEntrySha: false });
const shareable = (source_url: string, manifest: Record<string, unknown> = {}) => isShareableExtension({ source_url, manifest } as never);

it('주소 어디에도 비밀일 수 있는 값이 없으면 공개할 수 있다', () => {
    expect(shareable(URL_)).toBe(true);
    expect(shareable(URL_, { request: request(URL_), address: 'o/r' })).toBe(true);
});

it('저장된 주소가 깨끗해도 요청한 주소에 값이 있으면 공개하지 않는다', () => {
    expect(shareable(`${URL_}/a.zip?token=s`)).toBe(false);
    expect(shareable(URL_, { request: request('https://files.example.com/market.zip?sig=s') })).toBe(false);
    expect(shareable(URL_, { address: 'https://files.example.com/market.zip?sig=s' })).toBe(false);
    expect(shareable('config:x')).toBe(false);
});
