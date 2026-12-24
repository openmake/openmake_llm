/** 정답 판정 — 값의 경계, 여러 답 늘어놓기, 같은 값의 여러 표기. */
import { containsValue, hasExpectedValues, judgeStrictAnswer } from '../strict-answer';

const result = (value: string) => ({ includes: [`RESULT=${value}`] });

describe('정해 준 형식의 답', () => {
    test.each([
        ['9', 'RESULT=9'], ['9', '계산하면\n**RESULT=9**\n입니다.'], ['9', '`RESULT = 9`.'], ['9', 'result=9일'], ['9', 'RESULT=9입니다'],
        ['9', 'RESULT=9\n\n다시 적으면 RESULT=9 입니다'], ['9', '`RESULT=<일수>` 형식으로 답합니다. RESULT=9'],
        ['B-20:7', 'RESULT=B-20:7.'], ['7/3,5,8', 'RESULT=7/3,5,8'], ['물류:4.5', 'RESULT=물류:4.5'], ['/items:610', 'RESULT=/items:610'],
    ])('%s ← %j 는 맞다', (value, answer) => {
        expect(judgeStrictAnswer(result(value), answer)).toBe(true);
    });

    test.each([
        ['뒤에 숫자가 이어짐', '9', 'RESULT=90'], ['소수', '9', 'RESULT=9.5'], ['자릿수 구분', '9', 'RESULT=9,000'], ['다른 글자가 이어짐', 'nut', 'RESULT=nutmeg'],
        ['두 답을 늘어놓음', '9', 'RESULT=9 또는 RESULT=11'], ['답을 바꿈', '9', 'RESULT=11\n다시 보니 RESULT=9'], ['여러 줄로 모두 적음', '9', 'RESULT=8\nRESULT=9\nRESULT=10'],
        ['형식만 옮김', '9', 'RESULT=<일수>'], ['값이 없음', '9', 'RESULT='], ['형식을 지키지 않음', '9', '답은 9'], ['빈 답', '9', ''], ['답 없음', '9', null],
    ])('%s — 틀리다', (_name, value, answer) => {
        expect(judgeStrictAnswer(result(value), answer)).toBe(false);
    });
});

describe('글 속의 값', () => {
    test.each([
        ['3시', '마감은 오후 3시입니다', true], ['3시', '마감은 13시입니다', false], ['4.2', '4.2%', true], ['4.2', '14.2%', false], ['4.2', '4.25%', false],
        ['15', '빈자리는 15석, 모두 40석', true], ['15', '1,150석', false], ['15', '1,15', false], ['Platform', 'the platform team', true], ["can't", 'I can’t', true],
        ['9', '90, 19, 그리고 9', true], ['', '무엇이든', false],
    ])('%j 가 %j 에 있나 — %s', (expected, text, found) => {
        expect(containsValue(text, expected)).toBe(found);
    });

    test('같은 값을 적는 여러 방법 가운데 하나면 된다 — includes 는 모두 있어야 한다', () => {
        const days = { includesAny: ['이틀', '2일'] };
        expect(['이틀 전', '2일 전', '12일 전', '하루 전'].map((a) => judgeStrictAnswer(days, a))).toEqual([true, true, false, false]);
        expect(judgeStrictAnswer({ includes: ['반차'], ...days }, '2일 전')).toBe(false);
        expect(judgeStrictAnswer({}, '정답이 정해지지 않은 케이스')).toBe(false);
    });

    test('응답 케이스 — 정답 문자열이 없으면 이 판정에 걸리지 않는다', () => {
        expect(hasExpectedValues({}, '')).toBe(true);
        expect(hasExpectedValues({ mustContain: ['36'] }, '합은 136')).toBe(false);
        expect(hasExpectedValues({ mustContain: ['36'], mustContainAny: ['합', '총'] }, '합은 36')).toBe(true);
    });
});
