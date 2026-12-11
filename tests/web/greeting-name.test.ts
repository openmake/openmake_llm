/**
 * 인사말 이름(lib/greeting-name) — 소셜 로그인 계정은 username 이 이메일 주소라 인사에 이메일 전체가 나왔다(v1.169.0 라이브).
 * 표시 이름 → 이메일 꼴이면 `@` 앞부분 → 없으면 이름 없이.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { greetingNameOf } from '../../apps/web/lib/greeting-name';

test('사람이 읽는 이름이 있으면 그대로(앞뒤 공백만 정리)', () => {
  assert.equal(greetingNameOf({ name: '민지', email: 'minji@example.com' }), '민지');
  assert.equal(greetingNameOf({ name: '  Kim Minji ', email: 'minji@example.com' }), 'Kim Minji');
});

test('이름이 이메일 꼴이면 @ 앞부분만 — 도메인을 드러내지 않는다', () => {
  assert.equal(greetingNameOf({ name: 'jihoon@example.com', email: 'jihoon@example.com' }), 'jihoon');
  assert.equal(greetingNameOf({ name: ' first.last+tag@corp.example ', email: 'other@corp.example' }), 'first.last+tag');
  // 앞부분이 빈 이메일 꼴 이름은 이메일로 넘어간다
  assert.equal(greetingNameOf({ name: '@example.com', email: 'jihoon@example.com' }), 'jihoon');
});

test('이름이 없으면 이메일의 @ 앞부분', () => {
  assert.equal(greetingNameOf({ email: 'jihoon@example.com' }), 'jihoon');
  assert.equal(greetingNameOf({ name: '   ', email: 'jihoon@example.com' }), 'jihoon');
  assert.equal(greetingNameOf({ name: null, email: 'jihoon@example.com' }), 'jihoon');
});

test('둘 다 없거나(게스트) 부를 수 있는 이름이 없으면 null — 인사만', () => {
  assert.equal(greetingNameOf(null), null);
  assert.equal(greetingNameOf(undefined), null);
  assert.equal(greetingNameOf({}), null);
  assert.equal(greetingNameOf({ name: '', email: '' }), null);
  assert.equal(greetingNameOf({ name: '@', email: '@example.com' }), null);
  // 이메일 꼴이 아닌 이메일 값은 쓰지 않는다
  assert.equal(greetingNameOf({ email: 'not-an-email' }), null);
});
