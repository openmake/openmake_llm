/**
 * 첨부가 있는 문서 파일 제작 요청 — 부탁이 첨부를 가리키면 뒤따르는 줄은 "부탁을 거두는 말"만 본다(attached-file-request).
 * 운영 2026-12-26: 이미지 한 장과 긴 지시문의 pptx 요청이 평범한 한 줄 때문에 확정에서 떨어져, 파일을 만들 수 없는 채팅이 맡았다.
 *
 * 표본(fixtures/attached-file-sentences.json)은 규칙을 모르는 쪽이 따로 쓴 글이다. handedOver 는 넘겨야 하고, staysInChat 은 넘기면 안 된다.
 * 만들어 달라는 글이라도 알아보지 못하면 종전처럼 모델이 고른다(표본의 절반쯤) — 놓치는 것보다 잘못 넘기는 것을 더 막는다.
 */
import { hasTaskDelegateIntent, isFileDeliverableRequest } from '@openmake/config';
import samples from './fixtures/attached-file-sentences.json';

const attached = (text: string): boolean => isFileDeliverableRequest(text, { hasAttachment: true });
const alone = (text: string): boolean => isFileDeliverableRequest(text, { hasAttachment: false });

/** 긴 지시문 — 목록과 평범한 문장이 섞여 있다 */
const BRIEF = [
    '[구성]', '- 원본의 음표와 쉼표를 빠짐없이 옮긴다.', '- 가사는 해당 음표 바로 아래에 맞춘다.', '- 한 화면에 두 단씩 넣는다.', '',
    '[디자인]', '- 배경: 흰색', '- 글꼴: 고딕', '- 제목은 첫 장에만 크게 넣는다.',
].join('\n');
const ORDER = '첨부한 악보로 16:9 PowerPoint(.pptx)를 만들어 줘.';

describe('따로 쓴 표본', () => {
    it.each(samples.handedOver)('넘긴다 — %j', (text) => {
        expect(attached(text)).toBe(true);
        expect(hasTaskDelegateIntent(text)).toBe(true); // 확정한 턴에 위임 도구가 빠지면 맡기지 못한다
    });
    it.each(samples.staysInChat)('넘기지 않는다 — %j', (text) => {
        expect(attached(text)).toBe(false);
    });
    it('첨부가 없으면 어느 것도 새로 넘기지 않는다', () => {
        for (const text of samples.staysInChat) expect([text, alone(text)]).toEqual([text, false]);
    });
});

describe('뒤따르는 평범한 줄은 부탁을 떨어뜨리지 않는다', () => {
    it.each([
        '읽지 못한 마디가 있으면 알려 줘.', '완성되면 미리보기를 보여 줘.', '작업이 끝나면 만든 방법을 짧게 설명해 줘.', '조성은 D 장조로 바꿔 줘.',
        '사용자가 바로 편집할 수 있어야 한다.', '화면에 버튼은 넣지 않는다.', '아직 확정되지 않은 음은 물음표로 표시한다.', '원본의 손글씨 메모는 무시한다.',
        '모든 마디가 들어갔는가?', '줄 나눔 로직은 원본을 따른다.', '파일 이름은 choir_score_final 로 한다.', '필요하면 Python 으로 만들어도 된다.',
        '악보를 그림으로 넣지 말고 python-pptx 도형으로 그린다.', '구성은 이렇게 부탁드려요.',
    ])('%s', (line) => {
        expect(attached(`${ORDER}\n${line}`)).toBe(true);
        expect(attached(`${ORDER}\n\n${BRIEF}\n\n${line}`)).toBe(true);
    });

    it.each(['너는 악보 편집 전문가다.', '이번 주일 예배에서 쓸 자료입니다.', '[요청]', '# 악보 PPTX 제작', '다음 주까지 새로 만들어야 해.'])('부탁 앞의 배경 한 줄 — %s', (line) => {
        expect(attached(`${line}\n${ORDER}\n\n${BRIEF}`)).toBe(true);
    });

    it.each(['Hi there!', '안녕하세요', '악보 사진 올렸어요.'])('인사와 첨부했다는 말 — %s', (line) => {
        expect(attached(`${line}\nTurn the attached score into a PowerPoint file.\nTell me if you cannot read a note.`)).toBe(true);
    });

    it('첨부를 옮기는 말도 부탁이다', () => {
        for (const text of ['이 영수증들 엑셀로 정리해 줘.', '회의록 스캔한 거 워드로 옮겨 주세요.', '위 명단 csv로 뽑아줘.', '사진 속 급식표를 엑셀로 만들어 주고 알레르기 번호도 넣어 줘.', 'Turn this photo of our rota into an Excel sheet.']) {
            expect([text, attached(text), alone(text)]).toEqual([text, true, false]);
        }
    });
});

/** 운영에서 놓친 요청의 꼴 — 첫 문단에 부탁, 이어서 조건 문단들, 대괄호 머리말, 번호 목록(내용은 지어냈다) */
const CONDITIONS = [
    '원본의 음표와 가사는 빠짐없이 옮겨야 한다. 흐려서 확실하지 않은 음은 추측하지 말고 따로 표시한다.', '',
    '[화면 구성]', '1. 첫 화면에는 제목과 조성을 크게 적는다.', '2. 한 화면에 두 단씩 넣고, 절이 바뀌면 새 화면에서 시작한다.', '3. 후렴은 되풀이할 때마다 다시 보여 준다.', '',
    '[글꼴과 색]', '1. 가사는 고딕 32pt 이상.', '2. 배경은 흰색, 글자는 검은색.', '',
    '예배실 화면이 멀어서 작은 글자는 보이지 않는다. 가사와 음표가 겹치지 않게 간격을 넉넉히 둔다.', '빠진 마디가 있으면 알려 줘.',
].join('\n');

describe('긴 지시문', () => {
    it('첫 문단에 부탁이 있고 조건 문단·대괄호 머리말·번호 목록이 이어진다', () => {
        expect(attached(`첨부한 악보 사진으로 예배 때 띄울 PPTX 파일을 만들어 줘. 화면 비율은 16:9 이다.\n\n${CONDITIONS}`)).toBe(true);
        expect(attached(`다음 주 예배에서 쓸 자료다. 첨부한 악보 사진으로 PPTX 파일을 만들어 줘. 화면 비율은 16:9 이다.\n\n${CONDITIONS}`)).toBe(true);
    });

    it('부탁이 맨 뒤에 온다 — 앞에 목록이 있어도, 배경과 조건이 여섯 줄을 넘어도', () => {
        for (const end of ['첨부한 악보 사진으로 PPTX 파일을 만들어 줘.', '위 조건대로 첨부한 악보를 PPTX 파일로 만들어 주세요. 감사합니다.', 'Turn the attached score into a PowerPoint file.']) {
            expect([end, attached(`${CONDITIONS}\n\n${end}`), alone(`${CONDITIONS}\n\n${end}`)]).toEqual([end, true, false]);
        }
    });

    it.each([
        ['받은 메일을 붙였다', '안녕하세요, 지난주에 말씀드린 자료입니다.', '감사합니다. 총무팀 드림'],
        ['앞에서 다른 것을 시킨다', '아래 글을 자연스럽게 다듬어 줘.', ''],
        ['앞에서 묻는다', '이 악보는 무슨 조야?', ''],
        ['남의 말을 옮겼다', '거래처에서 온 메일이다.', ''],
        ['끝에서 거둔다', '예배 자료다.', '아니다, 지금 말고 내일 다시 말할게.'],
    ])('부탁이 맨 뒤에 있어도 넘기지 않는다 — %s', (_why, first, last) => {
        expect(attached(`${first}\n\n${CONDITIONS}\n\n첨부한 악보 사진으로 PPTX 파일을 만들어 주세요.\n${last}`)).toBe(false);
    });
});

describe('조건을 "거두는 말"로 읽지 않는다', () => {
    it.each(['첫 장은 제목만 있는 화면.', '글자는 표의 왼쪽 측면.', '배경은 악보의 앞면', '사진마다 캡션을 넣는다.', '슬로건은 표지 아래에 작게 적는다.', '캡션 글꼴은 고딕.'])('%s', (line) => {
        expect(attached(`${ORDER}\n${line}`)).toBe(true);
        expect(attached(`${ORDER}\n${BRIEF}\n${line}`)).toBe(true);
    });
    it.each(['사장님이 괜찮다고 하시면요.', '재고가 다 맞으면.', '캡션으로 쓸 만해?', '이걸 슬로건으로 쓰면 어때', '캡션 추천해 줘.'])('거두는 말은 그대로 걸린다 — %s', (line) => {
        expect(attached(`${ORDER}\n${line}`)).toBe(false);
    });
});

describe('넘기지 않아야 할 것', () => {
    it('코드가 잘못됐다는 말이 부탁 문장 밖에 있어도 코딩 이야기다', () => {
        for (const line of ['openpyxl 오류가 나.', '파이썬으로 돌리면 왜 안 돼?', 'pandas raises a ValueError here.']) {
            expect([line, attached(`첨부한 표를 엑셀 파일로 만들어 줘. ${line}`), attached(`${line} 첨부한 표를 엑셀 파일로 만들어 줘.`)]).toEqual([line, false, false]);
        }
        expect(attached('첨부한 표를 엑셀 파일로 만들어 줘. 수식 오류가 없는지 확인한다.')).toBe(true);
    });

    it.each([
        // 짧은 질문에 첨부만 있는 것
        '이 사진 뭐야?', '이 엑셀 파일에서 합계가 왜 안 맞아?', '이 pptx 파일 디자인 어때?', '첨부한 악보의 조표를 알려 줘', '이거 pdf 로 바꿀 수 있어?', 'What is in this PDF?',
        // 파일을 설명·요약·번역해 달라는 것
        '이 파일 설명해 줘', '첨부한 pdf 요약해 줘', '첨부한 엑셀 파일을 설명해 줘. pdf 파일로 만들 필요는 없어.', '이 워드 문서 영어로 번역해 줘', 'Explain the attached Excel file.', 'Summarize this PDF for me',
    ])('질문이나 설명 요청 — %s', (text) => {
        expect(attached(text)).toBe(false);
        expect(attached(`안녕하세요.\n${text}`)).toBe(false);
    });

    it.each([
        '아니다, 됐어. 그냥 내용만 설명해 줘.', '파일은 필요 없고 채팅에 표로 보여 줘.', '지금 말고 자료 다 모이면 다시 말할게.', '아직 만들지는 마.', '파일 대신 여기에 표로 적어 줘.',
        '라고 팀장님이 보냈는데 뭐라고 답할까?', '이 문장 자연스러워?', '이 문장을 영어로 바꿔 줘.', '이렇게 말하면 무례해 보일까?', '← 이 문구 너무 명령조 같아', '고객이 보낸 요구사항인데 일정을 잡아 줘.',
        '직접 하려면 어느 메뉴로 들어가야 돼?', '엑셀에서 직접 하는 방법을 알려 줘.', '파이썬 코드로 짜 줘.', '이 기능을 추가하는 매크로를 만들어 줘.', '이미 하셨대요. 안 하셔도 돼요.', '단, 내일 사장님이 괜찮다고 하시면요.', '다만 수량이 정해지면 그때 진행할게요.', '어떤 열로 나눌지 먼저 말해 줘. 보고 결정하게.', '근데 그 전에 틀린 음이 있는지 봐 줘.', '거래처에 보낼 메일도 써 줘.',
        '어제 이렇게 시켰더니 글꼴이 다 깨졌어.', "That's the label on our export button.", 'Not yet though, I still have one page to scan.', 'Actually, just tell me the total.', 'Can you write the Python script for it?', 'How would I do that in Excel?',
    ])('부탁을 거두거나 다른 것을 달라는 말이 뒤따른다 — %s', (line) => {
        expect(attached(`첨부한 표를 엑셀 파일로 만들어 줘. ${line}`)).toBe(false);
        expect(attached(`첨부한 표를 엑셀 파일로 만들어 줘.\n- 제목은 굵게\n- 합계 행 추가\n${line}`)).toBe(false);
        expect(attached(`Turn the attached table into an Excel file. ${line}`)).toBe(false);
    });

    it.each(['고객이 이렇게 요청했어요.', '팀장님이 아래처럼 하라고 하셨어요.', '아래 메일에 답장을 써 줘.', '먼저 이 표의 합계를 알려 줘.', '이 화면에서 뭐가 문제야?', '사용자가 이렇게 말하면 어떻게 답해야 해?'])(
        '부탁 앞의 말이 남의 말이거나 다른 부탁이다 — %s', (line) => {
            expect(attached(`${line}\n첨부한 표를 엑셀 파일로 만들어 줘.`)).toBe(false);
        });

    it('조건을 단 부탁은 넘기지 않는다', () => {
        expect(attached('Put this roster into an Excel sheet.')).toBe(true);
        expect(attached('Put this roster into an Excel sheet unless the handwriting is too messy.')).toBe(false);
    });

    it('첨부를 가리키지 않는 짧은 글은 종전 규칙 그대로다 — 조건이 길게 이어지는 지시문만 받는다', () => {
        const order = '16:9 PowerPoint(.pptx) 파일을 만들어 줘.';
        const line = '읽지 못한 마디가 있으면 알려 줘.';
        expect(attached(`${order}\n${line}`)).toBe(false);
        expect(attached(`${order}\n\n${BRIEF}\n\n${line}`)).toBe(true);
    });

    it('코드 블록이 있거나, 부탁이 긴 글의 가운데 묻혀 있거나, 같은 부탁이 되풀이되면 넘기지 않는다', () => {
        expect(attached(`${ORDER}\n\`\`\`\nprint(1)\n\`\`\``)).toBe(false);
        const background = (lines: number): string => Array.from({ length: lines }, (_, i) => `회의에서 ${i + 1}번째 안건을 정했다.`).join('\n');
        expect(attached(`${background(6)}\n${ORDER}\n${background(8)}`)).toBe(true);
        expect(attached(`${background(7)}\n${ORDER}\n${background(8)}`)).toBe(false);
        expect(attached(`${background(90)}\n${ORDER}`)).toBe(false);
        expect(attached('첨부한 표를 엑셀 파일로 만들어 줘.\n첨부한 표를 엑셀 파일로 만들어 주세요.\n둘 다 써 봤다.')).toBe(false);
    });
});

it('첨부가 없으면 새 규칙을 쓰지 않는다', () => {
    expect(alone(`${ORDER}\n읽지 못한 마디가 있으면 알려 줘.`)).toBe(false);
    expect(alone(`이번 주일 예배에서 쓸 자료입니다.\n${ORDER}`)).toBe(false);
});

it('붙여 넣은 긴 글에서도 오래 걸리지 않는다', () => {
    const pastes = ['“'.repeat(50_000), `“${'a '.repeat(50_000)}`, `"${'a '.repeat(50_000)}`, '“a '.repeat(30_000), '「あ '.repeat(30_000), 'エクセルに'.repeat(20_000), '请把附件做成'.repeat(16_000), 'bitte erstelle eine '.repeat(5_000), '가'.repeat(100_000), 'abc '.repeat(25_000), '이 사진 '.repeat(20_000), '첨부한 표를 '.repeat(15_000), '그 전에 '.repeat(20_000), 'write the '.repeat(10_000), Array.from({ length: 5_000 }, () => '이번 주에 쓸 자료입니다.').join('\n')];
    const startedAt = Date.now();
    for (const paste of pastes) for (const text of [`${ORDER}\n${paste}`, `${paste}\n${ORDER}`]) attached(text);
    expect(Date.now() - startedAt).toBeLessThan(3000);
});

it('재료를 가리키며 할 수 있느냐고 묻거나, 먼저 정리하고 파일로 달라는 말도 넘긴다', () => {
    for (const text of ['이 이미지로 CSV 파일 만들어 줄 수 있어?', '첨부한 표로 엑셀 파일 만들어 줄 수 있나요?', 'Make a PDF out of this, please.', 'Tidy up this table and export it as an Excel file.']) expect([text, attached(text)]).toEqual([text, true]);
    for (const text of ['엑셀로 CSV 파일 만들어 줄 수 있어?', '이 프로그램으로 CSV 파일 만들어 줄 수 있어?', '이 이미지로 표 만들어 줄 수 있어?', 'Tidy up this table and explain the Excel file.']) expect([text, attached(text)]).toEqual([text, false]);
    expect(alone('이 이미지로 CSV 파일 만들어 줄 수 있어?')).toBe(false);
});

it('앞의 말이 아주 길어도 "…면 알려 줘" 를 찾는 규칙은 한 번만 훑는다', () => {
    // 채팅에서는 긴 문장을 줄여 넘기므로 판정 함수를 바로 부른다
    const { isAttachedFileOrder } = jest.requireActual<{ isAttachedFileOrder(sentences: object[], rules: object): boolean }>('../../../../../packages/config/src/attached-file-request');
    const rules = { ordersFile: (s: string) => s === ORDER, isNeutralLead: () => false, undoes: () => false, readsAsTerm: () => true };
    const judge = (lead: string): boolean => isAttachedFileOrder([{ text: lead, listed: false }, { text: ORDER, listed: false }], rules);
    expect([judge('읽지 못한 마디가 있으면 검토해 줘. 끝에 알려 줘'), judge('이 글을 검토해 줘')]).toEqual([true, false]);
    const startedAt = performance.now();
    judge(`${'하면 '.repeat(40_000)}검토해 줘`);
    expect(performance.now() - startedAt).toBeLessThan(1000);
});
