import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AUTH_CLOSE_REASONS, DEVICE_CONFLICT_REASON } from '@openmake/local-bridge-core';
import { AUTH_STATUS_KEYS, DEVICE_CONFLICT_STATUS_KEY, MESSAGES, approvalNoticeText, isAuthClosed, translate } from '../src/i18n.mjs';

test('인증 사유 상태만 "인증으로 닫힘" 으로 본다 — 설정 저장 때 같은 key 라도 다시 연결하는 근거', () => {
  for (const r of AUTH_CLOSE_REASONS) assert.equal(isAuthClosed(r), true, r);
  for (const c of ['connected', 'connecting', 'reconnecting', 'server_error', 'closed', 'idle', undefined, 'toString']) assert.equal(isAuthClosed(c), false, String(c));
});

test('서버가 인증 사유로 닫은 연결은 사유별 문구로 보인다 — 코어의 사유 목록과 1:1', () => {
  assert.deepEqual(Object.keys(AUTH_STATUS_KEYS).sort(), [...AUTH_CLOSE_REASONS].sort());
  for (const locale of Object.keys(MESSAGES)) {
    for (const key of Object.values(AUTH_STATUS_KEYS)) assert.ok(MESSAGES[locale][key], `${locale} ${key}`);
  }
  assert.match(translate('ko', AUTH_STATUS_KEYS.api_key_revoked), /폐기/);
  assert.match(translate('en', AUTH_STATUS_KEYS.api_key_expired), /expired/);
});

test('같은 기기 id 충돌(device_conflict)은 모든 언어에 문구가 있고 인증 닫힘이 아니다 — 코어 사유 값과 같다', () => {
  assert.equal(DEVICE_CONFLICT_REASON, 'device_conflict');
  assert.equal(isAuthClosed(DEVICE_CONFLICT_REASON), false);
  for (const locale of Object.keys(MESSAGES)) assert.ok(MESSAGES[locale][DEVICE_CONFLICT_STATUS_KEY], `${locale} ${DEVICE_CONFLICT_STATUS_KEY}`);
  assert.match(translate('ko', DEVICE_CONFLICT_STATUS_KEY), /다른 앱이 이미 연결돼/);
});

test('승인 대기 알림 — 질문형(서버 question)은 "답을 기다린다"는 글, 도구 실행 승인은 종전 글 그대로', () => {
  const n = { notice: 'approval_pending', taskId: 'task-aaaaaaaa-0001' };
  assert.deepEqual(approvalNoticeText('ko', { ...n, toolName: 'bash' }), { title: '승인 대기', body: '작업이 승인을 기다립니다: bash' });
  assert.deepEqual(approvalNoticeText('ko', { ...n, toolName: 'model_switch', question: 'model_switch' }),
    { title: '답 대기', body: '작업이 답을 기다립니다: 배정한 모델을 지금 쓸 수 없어요' });
  assert.deepEqual(approvalNoticeText('ko', { ...n, toolName: 'ask_human', question: 'ask', questionExcerpt: '배포할까요?' }),
    { title: '답 대기', body: '작업이 답을 기다립니다: 배포할까요?' });
  assert.deepEqual(approvalNoticeText('ko', { ...n, toolName: 'mcp_elicit', question: 'ask' }), { title: '답 대기', body: '작업이 답을 기다립니다' });
  assert.equal(approvalNoticeText('en', { ...n, toolName: 'model_switch', question: 'model_switch' }).body,
    "A task is waiting for your answer: The assigned model can't be used right now");
  // 질문 앞부분의 {0} 같은 글자는 다시 채우지 않는다
  assert.equal(approvalNoticeText('ko', { ...n, toolName: 'ask_human', question: 'ask', questionExcerpt: '{0} 맞나요?' }).body, '작업이 답을 기다립니다: {0} 맞나요?');
});

test('승인 대기 알림 — 질문 정보를 싣지 않는 구 서버: ask_human 은 질문, 나머지는 도구 이름', () => {
  const n = { notice: 'approval_pending', taskId: 'task-aaaaaaaa-0001' };
  assert.deepEqual(approvalNoticeText('ko', { ...n, toolName: 'ask_human' }), { title: '답 대기', body: '작업이 답을 기다립니다' });
  assert.deepEqual(approvalNoticeText('ko', { ...n, toolName: 'model_switch' }), { title: '승인 대기', body: '작업이 승인을 기다립니다: model_switch' });
  for (const locale of Object.keys(MESSAGES)) {
    for (const key of ['notice.question.title', 'notice.question.body', 'notice.question.bodyAbout', 'notice.question.modelSwitch']) assert.ok(MESSAGES[locale][key], `${locale} ${key}`);
    assert.match(MESSAGES[locale]['notice.question.bodyAbout'], /\{0\}/, `${locale} bodyAbout 자리`);
  }
});
