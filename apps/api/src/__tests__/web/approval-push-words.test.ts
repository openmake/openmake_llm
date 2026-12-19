/**
 * 승인 대기 푸시(prompts/agent-task-approval-push) ↔ 웹 카드 글자(apps/web/messages/ko.json).
 * 역할 모델 전환 질문의 푸시는 도구 이름 대신 웹 카드 제목(`modelSwitch.title`)과 같은 뜻을 싣는다 — 카드 글자를 바꾸면
 * 알림의 말이 카드와 달라지므로 여기서 깨진다(iOS `AgentTaskModelSwitchText.title` 은 Kit 시험이 같은 원본으로 고정한다).
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { MODEL_SWITCH_PUSH_SUBJECT } from '../../prompts/agent-task-approval-push';

describe('승인 대기 푸시 글자 ↔ 웹 카드', () => {
    it('역할 모델 전환 질문의 뜻은 웹 카드 제목과 같은 말', () => {
        const ko = JSON.parse(readFileSync(join(__dirname, '../../../../web/messages/ko.json'), 'utf8')) as { modelSwitch: { title: string } };
        expect(MODEL_SWITCH_PUSH_SUBJECT).toBe(ko.modelSwitch.title);
    });
});
