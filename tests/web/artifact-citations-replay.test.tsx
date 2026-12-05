/**
 * 아티팩트 패널 안의 인용 — 2026-12-05 운영 v1.162.9 라이브: 보고서 아티팩트(kind=markdown) 본문에 `[출처 1]`·`[출처 9]` 가
 * 글자 그대로 남았다(채팅 본문은 칩). 서버가 저장 전에 인용을 주소 링크로 풀고(apps/api chat/artifact-citations), 이미 스트리밍한
 * 아티팩트는 같은 id 의 artifact_start·chunk·end 로 저장본을 다시 보낸다(sockets/ws-chat-artifacts replayFallbackArtifacts).
 * 웹은 소켓이 부르는 store 동작(startArtifact·appendArtifactDelta·endArtifact) 그대로 본문이 저장본으로 바뀌고, 패널이 링크로 그리는지 본다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import ko from '../../apps/web/messages/ko.json';
import { ArtifactBody } from '../../apps/web/components/chat/artifact-panel';
import { useAppStore } from '../../apps/web/lib/store';

const META = { id: 'cosmos-report', kind: 'markdown', title: 'Cosmos Hub 커뮤니티 토론 동향 보고', lang: null };
/** 스트리밍된 원문(라이브 대목) */
const STREAMED = [
  '## 4. LT1629 조사 결과',
  '- forum.cosmos.network 대상 검색: 관련 게시물 없음 [출처 1]',
  '- x.com/cosmoshub 대상 검색: 관련 게시물 없음(도움말 페이지 외 무관 결과) [출처 9]',
].join('\n');
/** 서버 저장본 — 같은 원문을 그 턴의 출처(14개)로 푼 결과(apps/api chat/__tests__/artifact-citations 와 같은 꼴) */
const SAVED = [
  '## 4. LT1629 조사 결과',
  '- forum.cosmos.network 대상 검색: 관련 게시물 없음 [\\[1\\]](https://forum.cosmos.network/)',
  '- x.com/cosmoshub 대상 검색: 관련 게시물 없음(도움말 페이지 외 무관 결과) [\\[9\\]](https://help.x.com/ko/using-x/x-issues)',
  '',
  '---',
  '',
  '**출처**',
  '- **1.** [Cosmos Hub Forum](https://forum.cosmos.network/)',
  '- **9.** [x.com 관련 도움말 | X 고객센터](https://help.x.com/ko/using-x/x-issues)',
].join('\n');

/** 소켓 핸들러(use-chat-socket artifact_*)가 부르는 순서 그대로 */
function receive(content: string) {
  const s = useAppStore.getState();
  s.startArtifact(META);
  s.appendArtifactDelta(META.id, content);
  s.endArtifact(META.id);
}

async function renderPanelBody() {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
  Object.assign(globalThis, {
    window: dom.window, self: dom.window, document: dom.window.document,
    getComputedStyle: dom.window.getComputedStyle.bind(dom.window), IS_REACT_ACT_ENVIRONMENT: true,
  });
  const artifact = useAppStore.getState().artifacts.find((a) => a.id === META.id)!;
  const root = createRoot(document.getElementById('root')!);
  await act(async () => {
    root.render(
      <NextIntlClientProvider locale="ko" messages={ko} timeZone="Asia/Seoul">
        <ArtifactBody artifact={artifact} view="preview" />
      </NextIntlClientProvider>,
    );
  });
  const container = document.getElementById('root')!;
  const result = {
    text: container.textContent ?? '',
    links: [...container.querySelectorAll('a')].map((a) => ({ text: a.textContent, href: a.getAttribute('href') })),
  };
  await act(async () => root.unmount());
  return result;
}

test('스트리밍한 `[출처 N]` 본문이 저장본 재전송으로 바뀌고, 패널은 인용을 주소 링크로 그린다', async () => {
  useAppStore.setState({ artifacts: [], activeArtifactId: null, artifactPanelOpen: false });
  receive(STREAMED);
  const before = await renderPanelBody();
  assert.match(before.text, /\[출처 1\]/, '수정 전 모양 — 스트리밍 원문은 글자 그대로');

  receive(SAVED);
  const { artifacts } = useAppStore.getState();
  assert.equal(artifacts.length, 1, '같은 id 재전송은 아티팩트를 늘리지 않는다');
  assert.equal(artifacts[0].content, SAVED);
  assert.equal(artifacts[0].streaming, false);

  const after = await renderPanelBody();
  assert.doesNotMatch(after.text, /\[출처\s*\d+\]/);
  assert.deepEqual(after.links, [
    { text: '[1]', href: 'https://forum.cosmos.network/' },
    { text: '[9]', href: 'https://help.x.com/ko/using-x/x-issues' },
    { text: 'Cosmos Hub Forum', href: 'https://forum.cosmos.network/' },
    { text: 'x.com 관련 도움말 | X 고객센터', href: 'https://help.x.com/ko/using-x/x-issues' },
  ]);
});
