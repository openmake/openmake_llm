import assert from 'node:assert/strict';
import test from 'node:test';
import SettingsRoute from '../../apps/web/app/(workspace)/settings/page';

test('이전 확장 설정 링크는 통합 플러그인 목록을 연다', async () => {
  await assert.rejects(
    SettingsRoute({ searchParams: Promise.resolve({ tab: 'extensions' }) }),
    { digest: 'NEXT_REDIRECT;replace;/extensions?type=plugin;307;' },
  );
});

test('이전 커넥터 설정 링크는 OAuth 콜백의 결과를 유지한다', async () => {
  await assert.rejects(
    SettingsRoute({ searchParams: Promise.resolve({ tab: 'connectors', mcpOauth: 'error', server: 'my docs', reason: 'access_denied' }) }),
    { digest: 'NEXT_REDIRECT;replace;/extensions?type=mcp&mcpOauth=error&server=my+docs&reason=access_denied;307;' },
  );
});

test('일반 설정은 설정 화면으로 열린다', async () => {
  const screen = await SettingsRoute({ searchParams: Promise.resolve({ tab: 'general' }) });
  assert.equal(typeof screen.type, 'function');
});
