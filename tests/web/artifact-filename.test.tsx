/**
 * 아티팩트 파일 이름 — 제목이 이미 같은 확장자로 끝나면 다시 붙이지 않는다(2026-12-12).
 *
 * 운영 v1.173.9: 모델이 제목을 `numbers-1-400.txt` 로 짓자 패널 상태 줄 · 원본 내려받기가 `numbers-1-400.txt.txt` 였다.
 * 규칙은 @openmake/config `artifactOriginalFileName` · `artifactConvertedFileName` 한 곳이고, 사례 표 전체는
 * apps/api/src/__tests__/artifact-filename.test.ts 에 있다. 여기서는 웹이 붙이는 확장자가 모두 알려진 확장자 표에
 * 있는지(없으면 중복을 못 알아본다)와 패널에 보이는 이름을 본다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import { artifactConvertedFileName, canonicalArtifactExtension } from '@openmake/config';
import ko from '../../apps/web/messages/ko.json';
import { ARTIFACT_KIND_EXT, ARTIFACT_LANG_EXT, artifactFileName } from '../../apps/web/lib/artifact-download';
import { mountChatSocket } from './artifact-socket-harness';

test('웹이 붙이는 확장자(종류 · 언어 표와 기본 txt)는 모두 알려진 확장자 표에 있다', () => {
  for (const ext of [...Object.values(ARTIFACT_KIND_EXT), ...Object.values(ARTIFACT_LANG_EXT), 'txt']) {
    assert.ok(canonicalArtifactExtension(ext), `${ext} 가 @openmake/config ARTIFACT_FILE_EXTENSION_GROUPS 에 없다`);
  }
});

test('원본 이름 — 같은 확장자 · 같은 뜻의 다른 표기는 다시 붙이지 않고, 버전 · 날짜 점과 다른 확장자는 그대로', () => {
  const name = (title: string, kind: string, lang: string | null = null) => artifactFileName({ title, kind, lang });
  assert.equal(name('numbers-1-400.txt', 'text'), 'numbers-1-400.txt');
  assert.equal(name('app.py', 'code', 'python'), 'app.py');
  assert.equal(name('App.PY', 'code', 'py'), 'App.PY');
  assert.equal(name('config.yml', 'code', 'yaml'), 'config.yml');
  assert.equal(name('page.htm', 'html'), 'page.htm');
  assert.equal(name('notes.markdown', 'markdown'), 'notes.markdown');
  assert.equal(name('deploy.bash', 'code', 'shell'), 'deploy.bash');
  assert.equal(name('report.txt', 'markdown'), 'report.txt.md', '다른 확장자면 붙인다 — 본문은 마크다운이다');
  assert.equal(name('v1.2 계획', 'markdown'), 'v1.2_계획.md');
  assert.equal(name('2026.12 보고', 'html'), '2026.12_보고.html');
  assert.equal(name('3분기 보고서', 'html'), '3분기_보고서.html');
  assert.equal(name('', 'csv'), 'artifact.csv');
  assert.equal(name('3f2b1c9e-1d2a-4b3c-8d4e-5f6a7b8c9d0e', 'code', 'python'), 'artifact.py');
  assert.equal(name(`${'a'.repeat(58)}.txt`, 'text'), `${'a'.repeat(58)}.txt`, '60자 자르기가 확장자를 깨지 않는다(종전 `…a.t.txt`)');
});

test('변환 · 게시 번들 폴백 — 서버와 같은 규칙(제목 끝 알려진 확장자를 떼고 형식)', () => {
  assert.equal(artifactConvertedFileName('report.txt', 'pdf'), 'report.pdf');
  assert.equal(artifactConvertedFileName('data.csv', 'xlsx', 'a1'), 'data.xlsx');
  assert.equal(artifactConvertedFileName('v1.2 계획', 'docx'), 'v1.2 계획.docx');
  assert.equal(artifactConvertedFileName('3f2b1c9e-1d2a-4b3c-8d4e-5f6a7b8c9d0e', 'html'), 'artifact.html');
});

test('패널 — 제목이 `numbers-1-400.txt` 인 텍스트 아티팩트의 상태 줄 · 내려받기 메뉴는 `.txt` 한 번', async () => {
  const h = await mountChatSocket({ ui: true, sessionId: 's-filename' });
  try {
    await h.beginTurn();
    await h.send({ type: 'token', token: '1부터 400까지예요.\n\n' });
    await h.send({ type: 'artifact_start', artifact: { id: 'nums', kind: 'text', title: 'numbers-1-400.txt', lang: null } });
    await h.send({ type: 'artifact_chunk', id: 'nums', delta: '1\n2\n3\n' });
    await h.send({ type: 'artifact_end', id: 'nums' });
    await h.send({ type: 'done', messageId: 'm-nums', cleanedContent: '1부터 400까지예요.\n\n[[artifact:nums]]' });

    const doc = h.dom.window.document;
    const status = [...(doc.querySelector('aside')?.querySelectorAll('span.font-mono') ?? [])].map((el) => el.textContent ?? '');
    assert.ok(status.includes('numbers-1-400.txt'), `상태 줄: ${status.join(' / ')}`);
    assert.ok(!status.some((t) => t.includes('.txt.txt')), '확장자가 두 번 붙지 않는다');

    const trigger = doc.querySelector<HTMLButtonElement>('[data-testid="artifact-export-menu"]')!;
    await h.run(() => trigger.click());
    const items = [...doc.querySelectorAll('[role=menu] [role=menuitem]')].map((el) => el.textContent?.trim() ?? '');
    await h.run(() => trigger.click());
    const download = ko.artifacts.panel.downloadFile.replace('{ext}', 'txt');
    assert.ok(items.includes(download), `내려받기 메뉴: ${items.join(' / ')}`);
  } finally {
    await h.done();
  }
});
