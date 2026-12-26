import assert from 'node:assert/strict';
import test from 'node:test';
import { gaPagePath, gaReferrer } from '../../apps/web/components/google-analytics';

test('화면을 가르는 값과 캠페인 표시만 싣는다', () => {
  assert.equal(gaPagePath('/settings', 'tab=general&view=list&utm_source=blog&x=1'), '/settings?tab=general&view=list&utm_source=blog');
  assert.equal(gaPagePath('/chat', ''), '/chat');
});

test('공유 링크의 token, 설치 화면의 서버 주소, 로그인 뒤 돌아갈 주소는 싣지 않는다', () => {
  assert.equal(gaPagePath('/shared/conversation/abc', 'token=secret'), '/shared/conversation/abc');
  assert.equal(gaPagePath('/install', 'address=http%3A%2F%2F10.0.0.5'), '/install');
  assert.equal(gaPagePath('/login', 'next=%2Finstall%3Faddress%3Dhttp%3A%2F%2F10.0.0.5'), '/login');
});

test('앞 화면이 이 앱이면 같은 기준으로 추리고, 다른 사이트면 도메인만 남긴다', () => {
  const origin = 'https://chat.example.com';
  assert.equal(gaReferrer(`${origin}/shared/task/a?token=secret`, origin), `${origin}/shared/task/a`);
  assert.equal(gaReferrer('https://partner.example/a?email=x@example.com', origin), 'https://partner.example/');
  assert.equal(gaReferrer('', origin), '');
});
