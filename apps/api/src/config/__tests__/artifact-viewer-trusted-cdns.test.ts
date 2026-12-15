/**
 * 공개 뷰어 신뢰 CDN — 웹 미리보기 셸과 같은 단일 출처(@openmake/config ARTIFACT_TRUSTED_CDNS)·같은 env 덮어쓰기를 쓴다(시안 AR11).
 */
import { ARTIFACT_TRUSTED_CDNS } from '@openmake/config';

const ENV = ARTIFACT_TRUSTED_CDNS.ENV;
const ORIG = process.env[ENV];
afterEach(() => {
    if (ORIG === undefined) delete process.env[ENV]; else process.env[ENV] = ORIG;
});

function loadTrustedCdns(value: string | undefined): readonly string[] {
    if (value === undefined) delete process.env[ENV]; else process.env[ENV] = value;
    let cdns: readonly string[] = [];
    jest.isolateModules(() => { cdns = require('../artifact-viewer').ARTIFACT_VIEWER.trustedCdns; });
    return cdns;
}

describe('ARTIFACT_VIEWER.trustedCdns', () => {
    it('env 가 없으면 단일 출처의 기본 목록', () => {
        expect(loadTrustedCdns(undefined)).toEqual([...ARTIFACT_TRUSTED_CDNS.DEFAULTS]);
        expect(loadTrustedCdns('  ')).toEqual([...ARTIFACT_TRUSTED_CDNS.DEFAULTS]);
    });

    it('env(공백 구분)로 덮어쓰고, 정책을 깨는 구분 문자가 든 항목은 버린다', () => {
        expect(loadTrustedCdns('https://a.example  https://b.example;script-src https://c.example')).toEqual(['https://a.example', 'https://c.example']);
    });
});
