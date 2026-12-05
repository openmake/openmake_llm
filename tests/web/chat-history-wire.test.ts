/**
 * 멀티턴 vision — 웹이 history 에 이전 턴 이미지를 실어 보낸다(2026-11-08). 요청 전체(현재 턴 + history)
 * 이미지 수는 CHAT_MAX_IMAGES 이하로, 최신 메시지부터 채우고 한 메시지의 이미지는 쪼개지 않는다.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { CHAT_MAX_IMAGES, historyImages, inlineImages, toWireHistory } from '../../apps/web/lib/chat-history-wire';

const imgs = (n: number, tag: string) => Array.from({ length: n }, (_, i) => `data:image/png;base64,${tag}${i}`);

test('표시 전용 안내(notice)는 history 에서 빠진다', () => {
  const out = toWireHistory([
    { role: 'user', content: 'a' },
    { role: 'system', content: '끊김', notice: true },
    { role: 'assistant', content: 'b' },
  ], 0);
  assert.deepEqual(out, [{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }]);
});

test('이미지가 없는 메시지는 images 키가 없다', () => {
  const out = toWireHistory([{ role: 'user', content: 'a', images: [] }, { role: 'assistant', content: 'b' }], 0);
  for (const m of out) assert.ok(!('images' in m));
});

test('예산 안이면 history 이미지와 현재 턴 이미지가 함께 실린다', () => {
  const prev = imgs(3, 'p');
  const out = toWireHistory([{ role: 'user', content: 'q1', images: prev }, { role: 'assistant', content: 'a1' }], 2, 20);
  assert.deepEqual(out[0], { role: 'user', content: 'q1', images: prev });
});

test('예산을 넘는 오래된 메시지는 이미지를 통째로 뺀다(쪼개지 않음)', () => {
  const older = imgs(3, 'o');
  const newer = imgs(2, 'n');
  const out = toWireHistory([
    { role: 'user', content: 'q1', images: older },
    { role: 'assistant', content: 'a1' },
    { role: 'user', content: 'q2', images: newer },
    { role: 'assistant', content: 'a2' },
  ], 2, 5);
  assert.ok(!('images' in out[0]), '남은 예산 1 < 3 — 이전 메시지는 이미지 없이');
  assert.deepEqual(out[2].images, newer);
});

test('남은 예산과 정확히 같은 장수는 싣고, 한 장 넘으면 뺀다', () => {
  const fit = toWireHistory([{ role: 'user', content: 'q1', images: imgs(18, 'f') }], 2, 20);
  assert.equal(fit[0].images?.length, 18, '현재 2 + history 18 = 20 — 포함');
  const over = toWireHistory([{ role: 'user', content: 'q1', images: imgs(19, 'o') }], 2, 20);
  assert.ok(!('images' in over[0]), '현재 2 + history 19 = 21 — 제외');
});

test('현재 턴이 상한만큼이면 history 이미지는 모두 빠진다', () => {
  const out = toWireHistory([{ role: 'user', content: 'q1', images: imgs(1, 'p') }], CHAT_MAX_IMAGES);
  assert.ok(!('images' in out[0]));
});

test('원래 순서를 지킨다', () => {
  const out = toWireHistory([
    { role: 'user', content: '1', images: imgs(1, 'a') },
    { role: 'assistant', content: '2' },
    { role: 'user', content: '3', images: imgs(1, 'b') },
    { role: 'assistant', content: '4' },
  ], 0);
  assert.deepEqual(out.map((m) => m.content), ['1', '2', '3', '4']);
});

test('컴포저 첨부 상한은 CHAT_MAX_IMAGES(서버 MAX_IMAGES 와 같은 20) 한 곳을 쓴다', () => {
  assert.equal(CHAT_MAX_IMAGES, 20);
  const src = readFileSync(join(process.cwd(), 'apps/web/components/chat/composer.tsx'), 'utf8');
  assert.ok(src.includes('CHAT_MAX_IMAGES'), 'composer 가 CHAT_MAX_IMAGES 를 import 해 쓴다');
  assert.ok(!/const MAX_IMAGES\s*=/.test(src), 'composer 에 별도 MAX_IMAGES 상수가 없다');
});

// 225 — 다시 연 대화의 이미지는 서버가 돌려준 같은 출처 경로다. history 로는 싣고(서버가 요청 세션의 것만 저장 파일에서 읽어 모델에 싣는다),
// 다시 생성의 현재 턴으로는 싣지 않는다.
const stored = (n: number) => Array.from({ length: n }, (_, i) => `/api/chat/sessions/s-1/messages/7/images/${i}`);

test('inlineImages 는 data URL 만 남기고, 남는 게 없으면 undefined', () => {
  assert.deepEqual(inlineImages(['data:image/png;base64,a', ...stored(2)]), ['data:image/png;base64,a']);
  assert.equal(inlineImages(stored(2)), undefined);
  assert.equal(inlineImages([]), undefined);
  assert.equal(inlineImages(undefined), undefined);
});

test('historyImages 는 data URL 과 저장 이미지 경로만 남기고(외부 주소·다른 경로 제외), 남는 게 없으면 undefined', () => {
  assert.deepEqual(historyImages(['data:image/png;base64,a', ...stored(2), 'https://x.example/a.png', '/api/chat/sessions/s-1/messages/7']), ['data:image/png;base64,a', ...stored(2)]);
  assert.equal(historyImages(['https://x.example/a.png']), undefined);
  assert.equal(historyImages([]), undefined);
  assert.equal(historyImages(undefined), undefined);
});

test('다시 연 대화의 이미지(같은 출처 경로)도 history 에 싣고 예산을 쓴다 — 최신 메시지부터, 메시지 단위로', () => {
  const fresh = imgs(17, 'f');
  const out = toWireHistory([
    { role: 'user', content: 'q1', images: fresh },
    { role: 'assistant', content: 'a1' },
    { role: 'user', content: 'q2', images: stored(3) },
    { role: 'user', content: 'q3', images: [...stored(1), 'data:image/png;base64,z'] },
  ], 0, 20);
  assert.deepEqual(out[3].images, [...stored(1), 'data:image/png;base64,z']);
  assert.deepEqual(out[2].images, stored(3));
  assert.ok(!('images' in out[0]), '남은 예산 16 < 17 — 가장 오래된 메시지는 이미지 없이');
});

test('다시 생성(regenerate)도 data URL 만 다시 보낸다', () => {
  const src = readFileSync(join(process.cwd(), 'apps/web/components/chat/message-list.tsx'), 'utf8');
  assert.match(src, /requestResend\(\{[^}]*images: inlineImages\(um\.images\)/);
});
