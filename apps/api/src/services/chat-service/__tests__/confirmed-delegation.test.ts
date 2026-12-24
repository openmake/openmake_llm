import { confirmedDelegationOf, type ConfirmedDelegationInput } from '../confirmed-delegation';

const MAKE = '첨부한 이미지로 발표용 pptx 파일을 만들어줘';
const of = (over: Partial<ConfirmedDelegationInput> = {}) => confirmedDelegationOf({ message: MAKE, userId: 'u1', ...over });
const HISTORY = [{ role: 'user', content: '안녕' }] as ConfirmedDelegationInput['history'];

describe('confirmedDelegationOf', () => {
    it('첫 메시지이거나 이번 턴에 첨부(이미지만이어도)가 있으면 메시지가 곧 목표다', () => {
        expect(of()).toEqual({ goalFrom: 'message' });
        expect(of({ history: HISTORY, images: ['x'] })).toEqual({ goalFrom: 'message' });
        expect(of({ history: HISTORY, attachments: { images: ['x'] } })).toEqual({ goalFrom: 'message' });
        expect(of({ history: HISTORY, attachments: { files: [{ name: 'a.csv' }] as never } })).toEqual({ goalFrom: 'message' });
    });

    it('앞 대화나 고정한 자료를 가리킬 수 있으면 모델이 목표를 쓴다', () => {
        expect(of({ history: HISTORY })).toEqual({ goalFrom: 'model' });
        expect(of({ images: ['x'], contextRefs: { notebook: 'n1' } as never })).toEqual({ goalFrom: 'model' });
    });

    it.each<[string, Partial<ConfirmedDelegationInput>]>([
        ['로그인하지 않은 사용자', { userId: undefined }],
        ['손님', { userId: 'guest' }],
        ['파일을 만들어 달라는 말이 아니다', { message: '이 사진에 뭐가 있어?' }],
        ['위임 도구를 껐다', { enabledTools: { delegate_agent_task: false } }],
        ['이미지 모드', { imageMode: true }],
        ['켜진 채팅 모드', { modes: { any: true } }],
        ['아티팩트 토글', { artifactMode: true }],
        ['스킬 명령이 펼친 글', { originalMessage: `/deck ${MAKE}` }],
    ])('%s — 확정하지 않는다', (_why, over) => {
        expect(of(over)).toBeNull();
    });
});
