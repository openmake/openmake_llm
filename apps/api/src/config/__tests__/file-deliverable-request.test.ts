/**
 * 만들 것이 문서 파일(xlsx·csv·pdf·pptx·docx)임이 분명한 요청인가 — 서버의 위임 확정과 웹의 이미지 첨부 자동 위임이 함께 쓴다.
 * 놓치면 종전대로 모델이 고르지만, 잘못 잡으면 평범한 채팅이 답 대신 작업이 된다. 그래서 형식 낱말이 주제·입력·기능 이름·글의 모양인
 * 말을 음성 표본에 둔다(앞 14개는 검토에서 나온 것).
 */
import { TASK_DELEGATE_INTENT_PATTERNS, detectPresentationChatIntent, isFileDeliverableRequest } from '@openmake/config';
import { TASK_DELEGATE_INTENT_PATTERNS as API_PATTERNS } from '../runtime-limits';
import sentences from './fixtures/file-deliverable-sentences.json';

const REQUESTS = [
    '첨부한 악보를 16:9 PowerPoint(.pptx) 파일로 만들어 주세요',
    '첨부한 악보로 PowerPoint 파일을 만들어 줘',
    '이 악보를 .pptx 로 만들어줘',
    '엑셀 파일을 만들어줘',
    '엑셀 파일 만들어',
    '엑셀로 만들어줘',
    '매출 통계 엑셀 파일 생성',
    '결과를 pdf로 저장해줘',
    '결과를 결과.pdf 로 저장해줘',
    '이 표를 엑셀로 변환해줘',
    '위 내용을 docx 로 작성해 주실 수 있나요?',
    '워드 파일로 만들어 주세요',
    '표를 xlsx 파일로 만들어서 보내줘',
    '표를 xlsx 파일로 저장하고 합계도 알려줘',
    '회의록을 정리해서 pdf 파일로 보기 좋게 만들어줘',
    '- 최종 결과: pptx 파일 생성',
    '현재 가사를 유지하고 16:9 pptx 로 만들어줘',
    '악보를 옮겨 줘.\n결과물은 편집 가능한 pptx 파일로 저장한다.',
    '악보를 옮겨 줘.\n최종 산출물은 pptx 파일로 만들어야 합니다.',
    'csv 파일을 읽지 말고 새 csv 로 저장해줘',
    '아래 표를 csv 파일로 만들어줘',
    'PDF 파일 작성 부탁드립니다',
    '회의록을 pdf 파일로 만들어 줄 수 있어?',
    'pptx 슬라이드 10장을 만들어줘',
    '이 글을 번역해서 docx 파일로 만들어줘:\n안녕하세요.',
    'Create a 16:9 PowerPoint (.pptx) from this image',
    'Create a PowerPoint file from this image',
    'Please generate an xlsx file with these numbers',
    'Can you write a pdf file that lists them?',
    'Create a pdf of the minutes.',
    'Convert this table to a .xlsx file',
    'Turn these notes into a Word document',
    'Create a quarterly summary as a PowerPoint deck',
    'Create a summary of this pdf as a docx file',
    'Read the attached image and create a pptx file.',
    'Export the table to Excel.',
    'Write a cover letter and save it as a docx file',
    '표로 정리하고 엑셀 파일로도 만들어줘',
];
const NOT_REQUESTS = [
    // 검토에서 나온 표본 — 형식 낱말이 주제·입력·기능 이름·글의 모양이다
    'Write a summary of the attached pdf.',
    'Create a summary of this pdf',
    'Write an essay about PDF',
    'generate a regex for csv',
    'csv 파서 만들어줘',
    'pdf 뷰어 만들어줘',
    'PDF 업로드 기능 만들어줘',
    'PDF 병합 프로그램 만들어줘',
    '결과를 csv 형식으로 출력해줘',
    '이 데이터를 CSV 텍스트로 변환해줘',
    '엑셀 강의 커리큘럼 작성해줘',
    '이 PDF 요약해줘',
    'pptx 파일 구조가 뭐야?',
    'python-pptx 로 표를 만드는 코드 보여줘',
    // 다른 것이 만들 것이다
    'pdf 파일 요약 만들어줘',
    'csv 파일 파서를 만들어줘',
    'pdf 보안에 대한 글을 작성해줘',
    '엑셀 함수 예제 만들어줘',
    '엑셀 파일로 그래프를 만들어줘',
    'pdf 보고서 양식 추천 목록을 만들어줘',
    '이 엑셀로 그래프를 만들어줘',
    'pdf 를 요약해서 표를 만들어줘',
    'csv 에 있는 값으로 표를 만들어줘',
    '첨부한 csv 파일을 읽고 요약을 만들어줘',
    'python-pptx 로 만들어줘',
    'docker 이미지를 생성해줘',
    '텍스트 파일로 회의록을 생성해줘',
    // 글로도 줄 수 있는 형식·넓은 낱말은 "파일"·"저장" 이 있어야 한다
    '결과를 csv 로 출력해줘',
    'csv 로 만들어줘',
    'csv 파일 출력해줘',
    'ppt 만들어줘',
    '이 문장을 word 로 변환해줘',
    // 프로그램의 요구사항이다
    '파이썬으로 csv 저장하고 그래프 그리는 코드 작성해줘',
    '아래 함수를 완성해줘.\n결과물은 csv 파일로 저장한다.',
    '가계부 앱을 만들어줘.\n- 내역을 엑셀 파일로 저장해줘',
    '버튼을 누르면 pdf 파일로 저장해줘',
    '아래 코드를 검토해줘\n```\n// 결과를 pdf 파일로 저장해줘\nsave();\n```',
    '이 코드가 pdf 를 생성한다',
    'README 를 다듬어 줘.\n- PDF 파일 생성\n- 결과를 pdf 파일로 저장한다',
    // 부탁이 아니라 다룰 글이다
    '이 문장을 번역해줘: 회의록을 pdf 파일로 만들어 주세요',
    '"결과를 pdf 파일로 만들어 주세요" 를 영어로 바꿔줘',
    '다음 메일에 답장을 써 줘\n> 자료를 pdf 파일로 만들어 주세요',
    // 묻거나, 지난 일이거나, 하지 말라는 말이다
    'pptx 파일 만드는 방법 알려줘',
    '엑셀 파일을 만들어서 보내는 방법 알려줘',
    'pdf 로 만들 수 있어?',
    'pdf 파일로 저장해도 돼?',
    'pdf 파일을 만들어 줄 수 있는 앱 있어?',
    '엑셀 파일을 만들어 주는 사이트 추천해줘',
    '엑셀로 저장했는데 깨져',
    '엑셀 파일로 저장해서 보냈는데 요약해줘',
    '보통 엑셀로 저장해. 더 나은 길이 있을까?',
    'csv 파일이 생성되지 않아',
    'pptx 파일은 만들지 말고 요약만 해줘',
    '엑셀로 만들고 싶은데 추천해줘',
    'pdf 파일로 만들어 달라고 했는데 안 돼',
    'pdf 파일 만들어줘서 고마워',
    '네가 만들어 준 pptx 파일 저장이 안 돼',
    '발표자료를 만들어줘',
    '이 사진 분석해줘',
    'How do I create a pdf file?',
    'Write a script that creates a csv',
    'create a csv parser',
    'Build a pdf viewer',
    'Write a guide to PDF files',
    'Write an introduction to Excel.',
    'Write an Excel and Word comparison',
    'Create an Excel formula for this',
    'Write a function to convert csv to a pdf file',
    'Write an email asking them to send the report as a pdf file',
    'Write a reminder to save the draft as a pdf file',
    'Write a comparison of saving as a PDF file and printing',
    '견적서를 pdf 파일로 만들어 달라는 메일을 작성해줘',
    'PDF를 만들어야 하는 이유를 작성해줘',
    'The app reads the data and creates a pdf file.',
    "Don't create a pdf file, just answer here",
    'Translate this: please create a pdf file',
];

it.each(REQUESTS)('파일 제작 요청 — %s', (text) => {
    expect(isFileDeliverableRequest(text)).toBe(true);
});

it.each(NOT_REQUESTS)('파일 제작 요청이 아니다 — %s', (text) => {
    expect(isFileDeliverableRequest(text)).toBe(false);
});

it('확정(2단계)은 도구 노출(1단계)의 부분집합이다 — 확정한 턴에 위임 도구가 빠지지 않는다', () => {
    for (const text of [...REQUESTS, ...NOT_REQUESTS]) {
        if (isFileDeliverableRequest(text)) expect([text, TASK_DELEGATE_INTENT_PATTERNS.some((re) => re.test(text))]).toEqual([text, true]);
    }
    // 1단계에 걸리지 않는 말은 모양이 요청이어도 확정하지 않는다
    expect(TASK_DELEGATE_INTENT_PATTERNS.some((re) => re.test('파워포인트로 저장해줘'))).toBe(false);
    expect(isFileDeliverableRequest('파워포인트로 저장해줘')).toBe(false);
});

it('검토에서 나온 영어 표본은 1단계에도 새로 걸리지 않는다', () => {
    for (const text of ['Write a summary of the attached pdf.', 'Create a summary of this pdf']) {
        expect(TASK_DELEGATE_INTENT_PATTERNS.some((re) => re.test(text))).toBe(false);
    }
});

// 재검토에서 나온 문장(코드 질문·옮긴 글·뒤집는 말)과, 규칙을 모르는 사람이 써서 나눠 붙인 문장. 규칙을 고칠 때 이 표가 함께 움직이지 않게 자료로 둔다
it.each(sentences.requests)('파일 제작 요청(표본) — %j', (text) => {
    expect(isFileDeliverableRequest(text)).toBe(true);
    expect(TASK_DELEGATE_INTENT_PATTERNS.some((re) => re.test(text))).toBe(true);
});
it.each(sentences.notRequests)('파일 제작 요청이 아니다(표본) — %j', (text) => {
    expect(isFileDeliverableRequest(text)).toBe(false);
});

it('부탁 뒤에 조건 목록이 길게 이어져도 알아본다 — 하지 말라는 조건과 점검 물음은 부탁을 거두지 않는다', () => {
    const rules = ['- 한 슬라이드에 두 줄씩 넣는다', '- 설명은 작성하지 마세요', '- 원본에 없는 내용은 만들지 말 것', '', '완성 전 점검:', '1. 빠진 마디가 없는가?', '2. 글자가 잘리지 않았나요?'].join('\n');
    for (const ask of ['첨부한 악보로 16:9 PowerPoint(.pptx)를 만들어 줘.', '파워포인트 파일을 만들어 주세요.']) {
        expect(isFileDeliverableRequest(`${ask}\n\n${rules}`)).toBe(true);
        expect(isFileDeliverableRequest(`${ask}\n\n${rules}\n\n이 문장 자연스러운지 봐줘`)).toBe(false);
    }
});

it('긴 지시문에서도 만들어 달라는 문장 하나로 알아본다', () => {
    const rules = Array.from({ length: 40 }, (_, i) => `${i + 1}. 가사는 원문 그대로 유지하고 줄 간격은 현재 이미지와 같게 한다.`).join('\n');
    expect(isFileDeliverableRequest(`첨부한 악보 이미지를 16:9 PowerPoint(.pptx) 파일로 만들어 주세요.\n${rules}`)).toBe(true);
    expect(isFileDeliverableRequest(rules)).toBe(false);
});

it('붙여 넣은 긴 글에서도 오래 걸리지 않는다', () => {
    const long = [
        'read a, create the pdf report as an excel workbook convert it to a word file and '.repeat(4000),
        '엑셀 파일로 정리해서 보기 좋게 다시 만들 pdf 를 '.repeat(8000),
        '"'.repeat(20_000) + ' ' + '`'.repeat(20_001),
        // 부탁 뒤에 아주 긴 한 줄이 온다 — 뒤따르는 말을 읽는 규칙
        ...['가'.repeat(100_000), 'abc '.repeat(25_000), '1 2 3 '.repeat(16_000)].flatMap((paste) => [`엑셀 파일로 만들어줘\n${paste}`, `Create an Excel file from this.\n${paste}`]),
    ];
    const startedAt = Date.now();
    for (const text of long) isFileDeliverableRequest(text);
    expect(Date.now() - startedAt).toBeLessThan(3000);
});

it('서버의 도구 노출 목록과 공용 목록은 같은 것이다', () => {
    expect(API_PATTERNS).toBe(TASK_DELEGATE_INTENT_PATTERNS);
});

it('파일 형식을 말하지 않은 발표자료 요청은 채팅에서 만든다', () => {
    expect(detectPresentationChatIntent('이 내용으로 발표자료 만들어줘')).toBe(true);
    expect(isFileDeliverableRequest('이 내용으로 발표자료 만들어줘')).toBe(false);
});
