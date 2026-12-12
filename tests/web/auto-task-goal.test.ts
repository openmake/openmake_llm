import test from 'node:test';
import assert from 'node:assert/strict';
import { autoTaskGoal } from '../../apps/web/lib/auto-task-goal';

const command = '반드시 delegate_agent_task 도구로 백그라운드 에이전트 작업을 생성하세요.';
test('분리된 위임만 제외하고 목표 안의 인용·제약은 보존한다', () => {
  for (const task of [command, '에이전트 작업을 생성해 줘.', '백그라운드 에이전트 작업으로 한 번만 위임해 줘.']) {
    const work = '목표는 "CSV 읽기"입니다. 추가 위임은 금지합니다.';
    assert.equal(autoTaskGoal(task + ' ' + work), work);
    assert.equal(autoTaskGoal(work + '\n' + task), work);
  }
});

test('부정·예시·작업 자체·모호한 요청은 바꾸지 않는다', () => {
  for (const text of [command, command + ' max_turns=4.', '에이전트 작업을 생성하지 마세요.',
    '다른 에이전트 작업을 생성하세요. 목표를 둘로 나누세요.', '도구 delegate_agent_task를 설명해 주세요.',
    '예시를 번역하세요.\n```\n' + command + '\n```', '인용문 “예시. ' + command + ' 끝.” 분석']) {
    assert.equal(autoTaskGoal(text), text);
  }
});
