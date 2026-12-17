/** 브라우저 넘겨받기 입력 변환(apps/web/lib/browser-takeover.ts) — 순수 함수라 api Jest 에서 검증한다. */
// apps/api tsconfig rootDir 밖 파일이라 require 로 런타임만 불러온다(ts-jest 가 변환)
export {}; // 모듈로 만들어 다른 테스트 파일의 전역 타입 이름과 겹치지 않게 한다
type Input = { op: 'type'; text: string } | { op: 'key'; key: string } | null;
interface KeyLike { key: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; isComposing?: boolean }
type InputErrorKind = 'blocked' | 'unresolved' | 'timeout' | 'unknown';
type Control = 'none' | 'agent' | 'handing_over' | 'user';
type ReleaseResult = { released: boolean; answer: 'none' | 'answered' | 'already_answered' | 'expired' | 'failed'; resumed: boolean };
type Origin = { approvalId: string; epoch: number; question?: string };
type SessionInput =
    | { op: 'click'; x: number; y: number } | { op: 'type'; text: string } | { op: 'key'; key: string }
    | { op: 'scroll'; dy: number } | { op: 'goto'; url: string } | { op: 'back' };
const {
    toViewportPoint, keyToInput, classifyInputError, browserSessionPath, sessionControl, isTakeoverOpenControl, releaseOutcome,
    handoffAnswerText, rememberHandoffOrigin, handoffOriginFor, forgetHandoffOrigin, mergeTakeoverInputs,
} = require('../../../../web/lib/browser-takeover') as {
    mergeTakeoverInputs: (last: SessionInput, next: SessionInput, limits: { typeMaxChars: number; scrollMaxPx: number }) => SessionInput | null;
    toViewportPoint: (cx: number, cy: number, rect: { left: number; top: number; width: number; height: number },
        natural: { width: number; height: number }) => { x: number; y: number } | null;
    keyToInput: (e: KeyLike) => Input;
    classifyInputError: (raw: string) => InputErrorKind;
    browserSessionPath: (taskId: string) => string;
    sessionControl: (data: { control?: unknown; active?: boolean } | null | undefined) => Control;
    isTakeoverOpenControl: (control: Control) => boolean;
    releaseOutcome: (r: ReleaseResult, ctx: { cancelling: boolean; answering: boolean }) => { kind: 'closed'; notice: string } | { kind: 'answerFailed' };
    handoffAnswerText: (input: string, fallback: string) => string;
    rememberHandoffOrigin: (taskId: string, origin: Origin) => void;
    handoffOriginFor: (taskId: string, epoch: number) => Origin | undefined;
    forgetHandoffOrigin: (taskId: string) => void;
};

describe('공유 브라우저 제어 상태(control)', () => {
    it('세션 경로는 작업 id 를 이스케이프한다', () => {
        expect(browserSessionPath('task-1')).toBe('/api/agent-tasks/task-1/browser-session');
        expect(browserSessionPath('a/b')).toBe('/api/agent-tasks/a%2Fb/browser-session');
    });
    it('control 로 분기한다 — 202 뒤의 active:false 는 끝난 것이 아니다', () => {
        expect(sessionControl({ control: 'handing_over', active: false })).toBe('handing_over');
        expect(sessionControl({ control: 'user', active: true })).toBe('user');
        expect(sessionControl({ control: 'agent', active: false })).toBe('agent');
    });
    it('active 만 있고 control 이 없거나 모르는 값이면 세션 없음(none) — active 로 추측하지 않는다', () => {
        expect(sessionControl({ active: true })).toBe('none');
        expect(sessionControl({ control: 'paused' })).toBe('none');
        expect(sessionControl(null)).toBe('none');
        expect(sessionControl(undefined)).toBe('none');
    });
    it('창을 열어 둘 제어는 인계 대기와 사용자 조작뿐', () => {
        expect(isTakeoverOpenControl('handing_over')).toBe(true);
        expect(isTakeoverOpenControl('user')).toBe(true);
        expect(isTakeoverOpenControl('agent')).toBe(false);
        expect(isTakeoverOpenControl('none')).toBe(false);
    });
});

describe('releaseOutcome — 돌려주기 응답을 화면이 할 일로', () => {
    const r = (answer: ReleaseResult['answer'], released = true): ReleaseResult => ({ released, answer, resumed: false });
    const plain = { cancelling: false, answering: false };
    const answering = { cancelling: false, answering: true };
    it('답 저장만 실패하면 창에 남아 다시 보내기를 보인다(반환은 끝났다)', () => {
        expect(releaseOutcome(r('failed'), answering)).toEqual({ kind: 'answerFailed' });
    });
    it('답했음·이미 답함·만료는 서로 다른 안내로 닫는다', () => {
        expect(releaseOutcome(r('answered'), answering)).toEqual({ kind: 'closed', notice: 'answered' });
        expect(releaseOutcome(r('already_answered'), answering)).toEqual({ kind: 'closed', notice: 'alreadyAnswered' });
        expect(releaseOutcome(r('expired'), answering)).toEqual({ kind: 'closed', notice: 'expired' });
    });
    it('답을 실어 보냈는데 none 이면(인계 대기 중이었다) 답하지 못했다고 알린다', () => {
        expect(releaseOutcome(r('none'), answering)).toEqual({ kind: 'closed', notice: 'notAnswered' });
    });
    it('답 없는 돌려주기·인계 취소·이미 끝난 세션', () => {
        expect(releaseOutcome(r('none'), plain)).toEqual({ kind: 'closed', notice: 'released' });
        expect(releaseOutcome(r('none'), { cancelling: true, answering: false })).toEqual({ kind: 'closed', notice: 'cancelled' });
        expect(releaseOutcome(r('none', false), plain)).toEqual({ kind: 'closed', notice: 'ended' });
    });
    it('답한 재시도는 released 가 false 여도 답 결과를 따른다', () => {
        expect(releaseOutcome(r('answered', false), answering)).toEqual({ kind: 'closed', notice: 'answered' });
    });
});

describe('"완료하고 돌려주기" 답과 연 질문 기억', () => {
    it('답 칸을 비우면 로케일 기본 문장, 쓰면 다듬어서 그대로', () => {
        expect(handoffAnswerText('', '기본 문장')).toBe('기본 문장');
        expect(handoffAnswerText('   ', '기본 문장')).toBe('기본 문장');
        expect(handoffAnswerText('  로그인했어요 ', '기본 문장')).toBe('로그인했어요');
    });
    it('질문 카드에서 연 세대에서만 그 질문을 돌려준다 — 다시 넘겨받으면(세대가 오르면) 쓰지 않는다', () => {
        rememberHandoffOrigin('t1', { approvalId: 'ap-1', epoch: 3, question: '로그인해 주세요' });
        expect(handoffOriginFor('t1', 3)).toEqual({ approvalId: 'ap-1', epoch: 3, question: '로그인해 주세요' });
        expect(handoffOriginFor('t1', 4)).toBeUndefined();
        expect(handoffOriginFor('t2', 3)).toBeUndefined();
        forgetHandoffOrigin('t1');
        expect(handoffOriginFor('t1', 3)).toBeUndefined();
    });
});

describe('toViewportPoint', () => {
    const natural = { width: 1280, height: 800 };
    it('줄여서 보여 준 화면의 클릭을 원래 화면 좌표로 바꾼다', () => {
        expect(toViewportPoint(100 + 320, 50 + 200, { left: 100, top: 50, width: 640, height: 400 }, natural)).toEqual({ x: 640, y: 400 });
    });
    it('가장자리는 화면 안으로 맞춘다', () => {
        expect(toViewportPoint(100 + 640, 50 + 400, { left: 100, top: 50, width: 640, height: 400 }, natural)).toEqual({ x: 1280, y: 800 });
        expect(toViewportPoint(99, 49, { left: 100, top: 50, width: 640, height: 400 }, natural)).toEqual({ x: 0, y: 0 });
    });
    it('화면이 아직 없으면 null', () => {
        expect(toViewportPoint(1, 1, { left: 0, top: 0, width: 0, height: 0 }, natural)).toBeNull();
        expect(toViewportPoint(1, 1, { left: 0, top: 0, width: 10, height: 10 }, { width: 0, height: 0 })).toBeNull();
    });
});

describe('keyToInput', () => {
    it('글자는 입력으로', () => {
        expect(keyToInput({ key: 'a' })).toEqual({ op: 'type', text: 'a' });
        expect(keyToInput({ key: ' ' })).toEqual({ op: 'type', text: ' ' });
        expect(keyToInput({ key: '@' })).toEqual({ op: 'type', text: '@' });
    });
    it('특수 키는 키 누름으로', () => {
        expect(keyToInput({ key: 'Enter' })).toEqual({ op: 'key', key: 'Enter' });
        expect(keyToInput({ key: 'Backspace' })).toEqual({ op: 'key', key: 'Backspace' });
        expect(keyToInput({ key: 'ArrowDown' })).toEqual({ op: 'key', key: 'ArrowDown' });
    });
    it('Ctrl/Cmd 조합은 Control 조합으로(세션은 리눅스 브라우저)', () => {
        expect(keyToInput({ key: 'a', ctrlKey: true })).toEqual({ op: 'key', key: 'Control+a' });
        expect(keyToInput({ key: 'v', metaKey: true })).toEqual({ op: 'key', key: 'Control+v' });
    });
    it('한글 조합 중·수식 키 단독·모르는 키는 보내지 않는다', () => {
        expect(keyToInput({ key: 'ㅎ', isComposing: true })).toBeNull();
        expect(keyToInput({ key: 'Process' })).toBeNull();
        expect(keyToInput({ key: 'Shift' })).toBeNull();
        expect(keyToInput({ key: 'F5' })).toBeNull();
        expect(keyToInput({ key: '+', ctrlKey: true })).toBeNull();
    });
});

describe('classifyInputError', () => {
    it('프록시가 연결을 거절하면 blocked(허용 목록 밖 도메인)', () => {
        expect(classifyInputError('page.goto: net::ERR_TUNNEL_CONNECTION_FAILED at https://example.net/\nCall log:\n  - navigating to "https://example.net/", waiting until "domcontentloaded"')).toBe('blocked');
        expect(classifyInputError('page.goto: net::ERR_PROXY_CONNECTION_FAILED at https://example.net/')).toBe('blocked');
    });
    it('이름 풀이 실패는 unresolved', () => {
        expect(classifyInputError('page.goto: net::ERR_NAME_NOT_RESOLVED at https://exmaple.com/')).toBe('unresolved');
    });
    it('시간 초과는 timeout', () => {
        expect(classifyInputError('Timeout 20000ms exceeded')).toBe('timeout');
        expect(classifyInputError('page.goto: net::ERR_TIMED_OUT at https://example.com/')).toBe('timeout');
        expect(classifyInputError('page.goto: net::ERR_CONNECTION_TIMED_OUT at https://example.com/')).toBe('timeout');
    });
    it('대소문자를 가리지 않는다', () => {
        expect(classifyInputError('net::err_tunnel_connection_failed')).toBe('blocked');
        expect(classifyInputError('NET::ERR_NAME_NOT_RESOLVED')).toBe('unresolved');
        expect(classifyInputError('timeout 5000ms exceeded')).toBe('timeout');
    });
    it('그 외는 unknown', () => {
        expect(classifyInputError('Element is not attached to the DOM')).toBe('unknown');
        expect(classifyInputError('')).toBe('unknown');
    });
});

describe('입력 줄에서 기다리는 입력 합치기(mergeTakeoverInputs)', () => {
    const limits = { typeMaxChars: 5, scrollMaxPx: 100 };
    it('이어 친 글자는 하나로', () => {
        expect(mergeTakeoverInputs({ op: 'type', text: 'ab' }, { op: 'type', text: 'c' }, limits)).toEqual({ op: 'type', text: 'abc' });
    });
    it('한 번에 보내는 글자 상한을 넘으면 합치지 않는다', () => {
        expect(mergeTakeoverInputs({ op: 'type', text: 'abc' }, { op: 'type', text: 'def' }, limits)).toBeNull();
        expect(mergeTakeoverInputs({ op: 'type', text: 'abc' }, { op: 'type', text: 'de' }, limits)).toEqual({ op: 'type', text: 'abcde' });
    });
    it('이어 굴린 스크롤은 더하고, 상한을 넘으면 합치지 않는다', () => {
        expect(mergeTakeoverInputs({ op: 'scroll', dy: 40 }, { op: 'scroll', dy: -10 }, limits)).toEqual({ op: 'scroll', dy: 30 });
        expect(mergeTakeoverInputs({ op: 'scroll', dy: -60 }, { op: 'scroll', dy: -60 }, limits)).toBeNull();
    });
    it('키·클릭·이동은 합치지 않는다 — 순서 그대로 따로 보낸다', () => {
        expect(mergeTakeoverInputs({ op: 'type', text: 'a' }, { op: 'key', key: 'Enter' }, limits)).toBeNull();
        expect(mergeTakeoverInputs({ op: 'key', key: 'Enter' }, { op: 'type', text: 'a' }, limits)).toBeNull();
        expect(mergeTakeoverInputs({ op: 'key', key: 'Tab' }, { op: 'key', key: 'Tab' }, limits)).toBeNull();
        expect(mergeTakeoverInputs({ op: 'click', x: 1, y: 1 }, { op: 'click', x: 1, y: 1 }, limits)).toBeNull();
        expect(mergeTakeoverInputs({ op: 'back' }, { op: 'back' }, limits)).toBeNull();
    });
});
