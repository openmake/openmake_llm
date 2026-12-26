/**
 * 만들 것이 문서 파일(xlsx·csv·pdf·pptx·docx)임이 분명한 요청인가 — 서버의 위임 확정이 쓴다.
 * 놓치면 종전대로 모델이 고르지만, 잘못 잡으면 평범한 채팅이 답 대신 작업이 된다. 그래서 형식 낱말이 주제·입력·기능 이름·글의 모양인
 * 말을 음성 표본에 둔다(앞 14개는 검토에서 나온 것).
 */
import { detectPresentationChatIntent, hasTaskDelegateIntent, isFileDeliverableRequest, needsTaskSandbox } from '@openmake/config';
import { detectOrchestrationIntents } from '../../services/chat-service/external-tool-plan';
import sentences from './fixtures/file-deliverable-sentences.json';

const ATTACHED = { hasAttachment: true };
const NOT_ATTACHED = { hasAttachment: false };
/** 첨부가 없을 때와 있을 때의 판정 */
const verdicts = (text: string) => [NOT_ATTACHED, ATTACHED].map((turn) => isFileDeliverableRequest(text, turn));

const REQUESTS = [
    '첨부한 악보를 16:9 PowerPoint(.pptx) 파일로 만들어 주세요',
    '첨부한 악보로 PowerPoint 파일을 만들어 줘',
    '이 악보를 .pptx 로 만들어줘',
    '엑셀 파일을 만들어줘',
    '엑셀 파일 만들어',
    '엑셀로 만들어줘',
    '매출 통계 엑셀 파일 생성',
    '위 내용을 docx 로 작성해 주실 수 있나요?',
    '워드 파일로 만들어 주세요',
    '표를 xlsx 파일로 만들어서 보내줘',
    '회의록을 정리해서 pdf 파일로 보기 좋게 만들어줘',
    '- 최종 결과: pptx 파일 생성',
    '현재 가사를 유지하고 16:9 pptx 로 만들어줘',
    '악보를 옮겨 줘.\n최종 산출물은 pptx 파일로 만들어야 합니다.',
    'PDF 파일 작성 부탁드립니다',
    '회의록을 pdf 파일로 만들어 줄 수 있어?',
    'pptx 슬라이드 10장을 만들어줘',
    '이 글을 번역해서 docx 파일로 만들어줘:\n안녕하세요.',
    'Create a 16:9 PowerPoint (.pptx) from this image',
    'Create a PowerPoint file from this image',
    'Please generate an xlsx file with these numbers',
    'Can you write a pdf file that lists them?',
    'Create a pdf of the minutes.',
    'Turn these notes into a Word document',
    'Create a quarterly summary as a PowerPoint deck',
    'Create a summary of this pdf as a docx file',
    'Read the attached image and create a pptx file.',
    'Write a cover letter and save it as a docx file',
    '표로 정리하고 엑셀 파일로도 만들어줘',
];
/** csv 와 저장·내보내기·변환 — 첨부가 없으면 코딩 이야기나 다른 프로그램의 사용법일 때가 많아 모델에게 맡긴다 */
const REQUESTS_WITH_ATTACHMENT = [
    '결과를 pdf로 저장해줘',
    '결과를 결과.pdf 로 저장해줘',
    '이 표를 엑셀로 변환해줘',
    '표를 xlsx 파일로 저장하고 합계도 알려줘',
    '악보를 옮겨 줘.\n결과물은 편집 가능한 pptx 파일로 저장한다.',
    'csv 파일을 읽지 말고 새 csv 로 저장해줘',
    '아래 표를 csv 파일로 만들어줘',
    'Convert this table to a .xlsx file',
    'Export the table to Excel.',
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

it.each([...REQUESTS, ...sentences.requests])('파일 제작 요청 — %j', (text) => {
    expect(verdicts(text)).toEqual([true, true]);
});
it.each([...REQUESTS_WITH_ATTACHMENT, ...sentences.requestsWithAttachment])('첨부가 있을 때만 파일 제작 요청 — %j', (text) => {
    expect(verdicts(text)).toEqual([false, true]);
});
it.each([...NOT_REQUESTS, ...sentences.notRequests])('파일 제작 요청이 아니다 — %j', (text) => {
    expect(verdicts(text)).toEqual([false, false]);
});

it('확정(2단계)은 도구 노출(1단계)의 부분집합이다 — 확정한 턴에 위임 도구가 빠지지 않는다', () => {
    for (const text of [...REQUESTS, ...REQUESTS_WITH_ATTACHMENT, ...sentences.requests, ...sentences.requestsWithAttachment]) {
        expect([text, hasTaskDelegateIntent(text)]).toEqual([text, true]);
    }
});

it('1단계를 넓히면 확정도 넓어진다 — 확정 모양에 맞는데 노출되지 않아 놓치던 말', () => {
    // 1단계의 목록에 없던 짜임이다. 노출만 넓혔고 확정 규칙은 그대로인데 확정이 함께 바뀐다
    expect(hasTaskDelegateIntent('파워포인트로 저장해줘')).toBe(true);
    expect(verdicts('파워포인트로 저장해줘')).toEqual([false, true]);
});

it('검토에서 나온 영어 표본은 1단계에도 새로 걸리지 않는다', () => {
    for (const text of ['Write a summary of the attached pdf.', 'Create a summary of this pdf']) {
        expect(hasTaskDelegateIntent(text)).toBe(false);
    }
});

it('첨부 여부를 주지 않으면 첨부가 없는 것으로 본다', () => {
    expect(isFileDeliverableRequest('엑셀 파일을 만들어줘')).toBe(true);
    expect(isFileDeliverableRequest('이 표를 엑셀로 변환해줘')).toBe(false);
    expect(isFileDeliverableRequest('이 표를 엑셀로 변환해줘', {})).toBe(false);
});

describe('프로그램의 어디에서 만들라는 말은 확정하지 않는다', () => {
    it.each([
        '핸들러에서 엑셀 파일을 만들어줘', '위 로직에서 조회 결과를 엑셀 파일로 만들어줘', '컨트롤러에서 PDF 파일을 만들어줘', '라우터에서 엑셀 파일을 만들어줘',
        '백엔드에서 엑셀 파일을 만들어줘', '프론트에서 PDF 파일을 만들어줘', '서비스에서 조회한 목록을 엑셀 파일로 만들어줘', '서비스 레이어에 엑셀 파일을 만들어줘',
        '엑셀 파일을 만들어줘. 컨트롤러 이름은 그대로 유지해줘',
        'Generate an xlsx file in the handler and stream it back', 'Create a PDF file in the controller and return it', 'Create an Excel file in the backend',
        'Create a PDF file in the frontend', 'Generate an Excel file from the route', 'Create a Word file inside the service', 'Create an xlsx file of unpaid orders in the worker',
    ])('자리 이름 — %s', (text) => {
        expect(verdicts(text)).toEqual([false, false]);
    });
    it.each(['정산 마감에서 엑셀 파일을 만들어줘', '승인 전이에서 이번 달 내역을 엑셀 파일로 만들어줘', 'Create an Excel file in the settlement closer', 'Create a Word document in our nightly rollup with the totals'])(
        '목록에 없는 자리도 문장 모양으로 안다 — %s', (text) => {
            expect(verdicts(text)).toEqual([false, false]);
        });
    it.each([
        '우리 서비스 소개서를 pdf 파일로 만들어줘', '고객 서비스 만족도 조사지를 워드 파일로 만들어줘', '프론트 데스크 근무표를 엑셀 파일로 만들어줘', '콜백 요청 대장을 엑셀로 만들어줘', '로직 트리를 pptx 파일로 만들어줘',
        '이 사진에서 표만 뽑아 엑셀 파일로 만들어줘', '회의에서 나온 할 일을 엑셀 파일로 만들어줘', '매장에서 쓸 가격표를 pdf 파일로 만들어줘', '서울에서 부산까지 가는 일정을 엑셀 파일로 만들어줘',
        'Create an Excel file for our delivery route', 'Create a PDF file for the Sunday service', 'Create a Word document with a shift schedule for night workers', 'Create an Excel file in a clean layout with the totals',
    ])('일상 뜻이거나 자료·쓸 곳을 말하면 요청이다 — %s', (text) => {
        expect(verdicts(text)).toEqual([true, true]);
    });
});

describe('도구 노출(1단계)은 확정 판정(2단계)과 같은 동사·형식을 본다', () => {
    const exposed = hasTaskDelegateIntent;
    const VERBS = ['Create', 'Generate', 'Build', 'Write', 'Make', 'Prepare', 'Produce', 'Give me'];
    const FORMATS = ['Excel file', 'Word document', 'Word file', 'PDF file', 'PDF', 'PowerPoint deck', 'spreadsheet', 'xlsx', 'docx file', 'csv file'];
    it.each(VERBS)('영어 동사 — %s', (verb) => {
        const missed = FORMATS.flatMap((format) => ['a', 'a one-page landscape', 'a short but complete monthly'].map((lead) => `${verb} ${lead} ${format} with a meeting agenda`)).filter((text) => !exposed(text));
        expect(missed).toEqual([]);
    });
    it('파일 이름으로 말한 산출물과 "워드 파일로 내보내줘·뽑아줘"', () => {
        for (const text of [
            'Create a Word document with a meeting agenda and save it as agenda.docx', 'Write up the meeting agenda and save it as agenda.docx', 'Export the table to sales.xlsx', 'Make an Excel file with a monthly budget',
            '회의록을 워드 파일로 내보내줘', '회의록을 파워포인트 파일로 깔끔하게 정리해서 뽑아줘',
        ]) expect([text, exposed(text)]).toEqual([text, true]);
    });
    it('읽어 달라거나 까닭을 묻는 말에는 노출하지 않는다', () => {
        for (const text of ['Make sense of this pdf for me', 'Give me the main points of the attached pdf', 'Why does Excel make my dates wrong?', 'What is the capital of France?', '이 엑셀 뽑기 결과 어때?']) {
            expect([text, exposed(text)]).toEqual([text, false]);
        }
    });
});

describe('만들 장소는 코드의 자리처럼 생겼을 때만 막는다', () => {
    it.each([
        '유틸 폴더에 엑셀 파일 만들어줘', 'ReportService에 엑셀 파일을 만들어줘', '프로젝트 루트에 엑셀 파일 만들어줘', 'tmp 디렉터리에 pdf 파일 생성해줘', '빌드할 때 pdf 파일을 만들어줘', '배포할 때마다 엑셀 파일을 만들어줘',
        '정산 모듈 안에서 엑셀 파일을 만들어줘', 'utils에 엑셀 파일을 만들어줘', 'src/reports 에 pdf 파일을 만들어줘',
        'Create an excel file in /tmp', 'Create an Excel file in ReportService', 'Create a PDF file under src/reports', 'Create an Excel file into the utils folder', 'Create a PDF file in the project root',
    ])('코드의 자리 — %s', (text) => {
        expect(verdicts(text)).toEqual([false, false]);
    });
    it.each([
        '유치원에서 보낼 가정통신문을 워드 파일로 만들어줘', '헬스장에서 할 운동 루틴표를 엑셀 파일로 만들어줘', '모임에서 걷은 회비 정산표를 엑셀로 만들어줘', '집 안에서 할 수 있는 운동 목록을 엑셀로 만들어줘',
        '안에서 새는 물 점검표를 엑셀로 만들어줘', '텃밭에서 아이들이 키우는 작물 표를 엑셀로 만들어줘', '게시판에 붙일 안내문을 pdf로 만들어줘', '사진 폴더에 넣을 설명서를 pdf로 만들어줘', 'cafe에서 쓸 가격표를 pdf로 만들어줘',
        '회의할 때 쓸 안건표를 엑셀 파일로 만들어줘', '여행 갈 때 준비물 목록을 엑셀로 만들어줘', 'Create an Excel file with a 24/7 staff rota', 'Create an Excel file with columns for name/date/amount', 'Create an income/expense spreadsheet', '가입 시 작성할 신청서를 워드 파일로 만들어줘', 'Create a PowerPoint file about YouTube channels',
    ])('일상의 장소와 때 — %s', (text) => {
        expect(verdicts(text)).toEqual([true, true]);
    });
});

describe('일상 이름처럼 보여도 만들 자리나 프로그램이 도는 때를 말하면 확정하지 않는다', () => {
    it.each([
        // "X에" — 꾸미는 동사가 없으면 만들 자리다
        '유틸 모듈에 엑셀 파일을 만들어줘', '공통 모듈에 pdf 파일 생성해줘', '야간 배치에 엑셀 파일 만들어줘', '리포트 서비스에 pdf 파일 만들어줘',
        // 도구·서버·저장소 이름은 꾸미는 동사가 있어도 프로그램의 자리다
        'S3 버킷에 pdf 파일을 생성해줘', '메인 브랜치에 docx 파일을 만들어줘', '젠킨스에서 돌릴 엑셀 파일을 만들어줘', '개발 서버에 올릴 pdf 파일을 만들어줘', '브랜치마다 pdf 따로 만들어줘',
        'common 폴더에 넣을 엑셀 파일 만들어줘', '업로드 폴더 아래 날짜별로 엑셀 만들어줘',
        'Create a pdf file in Jenkins', 'Create an Excel file on the staging server', 'Create a PDF file for invoices in Rails',
        // 되풀이하는 일마다
        '요청마다 pdf 파일을 만들어줘', '배포 끝난 직후 요약본 pdf 파일 만들어줘', '세션 만료될 때 활동 기록을 엑셀로 만들어줘', '헬스체크 실패 시 진단 내용 pdf로 만들어줘',
        'Generate a pdf file on every request', 'Create an excel file for each login', 'Create a pdf file per request.', 'Create a PDF file on form submit', 'Create an Excel file every hour',
    ])('%s', (text) => {
        expect(isFileDeliverableRequest(text)).toBe(false);
        expect(isFileDeliverableRequest(text, { hasAttachment: true })).toBe(false);
    });

    it.each([
        // 다른 낱말 속에 든 이름(냉장고의 "장고", 일러스트의 "러스트", 바베큐의 "큐에서")
        '우리집 냉장고에 붙일 식단표를 pdf로 만들어줘', '일러스트 과제 설명을 pdf로 만들어줘', '고랭지 배추 가격표를 엑셀로 만들어줘', '라텍스 장갑 재고를 엑셀 파일로 만들어줘', '바베큐에서 먹을 메뉴를 엑셀로 만들어줘',
        // "X에" 가 때·범위이거나 다른 말에 걸린다
        '현관에 붙일 안내문을 워드 파일로 만들어줘', '한 장에 다 들어가게 pdf 파일로 만들어줘', '환경오염에 대해 pdf 파일 만들어줘', '오늘 안에 엑셀 파일 만들어줘', '참가자 명단에 연락처 칸 넣어서 엑셀로 만들어줘',
        '공유 폴더에 넣을 회의록을 워드 파일로 만들어줘', '서버실에 붙일 출입 안내문을 pdf 파일로 만들어줘', '회원 가입 후 보낼 안내문을 pdf 파일로 만들어줘', '하루에 한 번 먹는 약 복용표를 엑셀 파일로 만들어줘',
        // 영어 — 그 파일이 다루는 일의 곳과 때
        'Create a packing list PDF for our camping trip in Yosemite', 'Create a PDF file for our camping trip in yosemite', 'Create a PDF flyer for the book club at the library next week', 'Create a PDF file for our trip to Rome in May',
        'Create a PDF checklist for the runners at the marathon in Boston', 'Create a PDF file with a row for each maintenance request', 'Create an Excel file for the plants on my balcony', 'Create a PDF file of the museums in Lisbon', 'Create a PDF file of the bills we paid in may',
    ])('일상의 곳과 때 — %s', (text) => {
        expect(isFileDeliverableRequest(text)).toBe(true);
    });
});

describe('"~로" 앞의 말은 도구 이름일 때만 거절한다', () => {
    // 처음 신고된 요청과 같은 짜임(대괄호 제목·번호 목록·콜론·점검 물음)으로 새로 지은 글
    const brief = (basis: string) => [
        `첨부한 악보를 ${basis} 16:9 PowerPoint 파일(.pptx)을 만들어 줘.`,
        '', '[목표]', '합창 연습 때 화면에 띄워 놓고 함께 보며 부를 수 있는 악보 슬라이드를 만든다. 원본 악보의 음과 가사를 그대로 옮긴다.',
        '', '[슬라이드 구성]',
        '1. 첫 슬라이드에는 곡 제목과 작곡가만 가운데에 크게 적는다.',
        '2. 두 번째 슬라이드부터 한 장에 악보 두 줄씩 넣는다.',
        '3. 줄이 바뀌는 곳은 원본의 마디 경계를 따른다.',
        '4. 마지막 슬라이드에는 후렴을 한 번 더 넣는다.',
        '', '[악보 표시]',
        ...Array.from({ length: 12 }, (_, i) => `- ${i + 1}번째 단: 음표, 쉼표, 박자표를 빠짐없이 옮기고 가사는 해당 음표 바로 아래에 맞춘다.`),
        '- 원본에 없는 음이나 가사는 새로 만들지 않는다.',
        '', '[디자인]', '- 배경: 흰색', '- 글꼴: 고딕, 가사 28pt 이상', '- 장식 그림과 전환 효과는 넣지 않는다.',
        '', '[완성 전 점검]', '1. 모든 마디가 들어갔는가?', '2. 가사와 음표의 위치가 맞는가?', '3. 화면 비율이 16:9 인가?',
        '', '설명은 쓰지 말고 완성된 파일만 전달해 줘.',
    ].join('\n');

    it.each(['바탕으로', '기반으로', '참고로', '근거로', '중심으로', '토대로'])('재료를 가리키는 말 — %s', (basis) => {
        expect(brief(basis).length).toBeGreaterThan(1000);
        expect(verdicts(brief(basis))).toEqual([true, true]);
        expect(verdicts(brief(basis).split('\n')[0])).toEqual([true, true]);
    });
    it.each(['구글 시트로', '엑셀로', '줄리아로', 'calamine으로', '맥에서', '아파치 포이로', '캔바로'])('도구 이름 — %s', (tool) => {
        expect(verdicts(`${tool} pdf 파일 만들어줘`)).toEqual([false, false]);
    });
});

it('부탁 뒤에 조건 목록이 길게 이어져도 알아본다 — 하지 말라는 조건과 점검 물음은 부탁을 거두지 않는다', () => {
    const rules = ['- 한 슬라이드에 두 줄씩 넣는다', '- 설명은 작성하지 마세요', '- 원본에 없는 내용은 만들지 말 것', '', '완성 전 점검:', '1. 빠진 마디가 없는가?', '2. 글자가 잘리지 않았나요?'].join('\n');
    for (const ask of ['첨부한 악보로 16:9 PowerPoint(.pptx)를 만들어 줘.', '파워포인트 파일을 만들어 주세요.']) {
        expect(verdicts(`${ask}\n\n${rules}`)).toEqual([true, true]);
        expect(verdicts(`${ask}\n\n${rules}\n\n이 문장 자연스러운지 봐줘`)).toEqual([false, false]);
    }
});

it('긴 지시문에서도 만들어 달라는 문장 하나로 알아본다', () => {
    const rules = Array.from({ length: 40 }, (_, i) => `${i + 1}. 가사는 원문 그대로 유지하고 줄 간격은 현재 이미지와 같게 한다.`).join('\n');
    expect(verdicts(`첨부한 악보 이미지를 16:9 PowerPoint(.pptx) 파일로 만들어 주세요.\n${rules}`)).toEqual([true, true]);
    expect(verdicts(rules)).toEqual([false, false]);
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
    for (const text of long) verdicts(text);
    expect(Date.now() - startedAt).toBeLessThan(3000);
});

it('서버의 위임 의도 판정은 공용 판정과 같다', () => {
    for (const text of [...sentences.offered, ...sentences.notOffered]) {
        expect([text, detectOrchestrationIntents(text).taskDelegate]).toEqual([text, hasTaskDelegateIntent(text)]);
    }
});

describe('문서 파일을 달라는 말에는 동사가 없어도 위임 도구를 보인다', () => {
    it.each([
        '엑셀로 정리해서 파일로 줘', '이 표 엑셀로 옮겨줘', '회의 내용을 docx 파일로 묶어줘', '한국사 연표 PDF 파일로 부탁드려요', '엑셀에 넣어서 줘', '워드 문서 하나로 합쳐줘',
        'I need an Excel file of my monthly bills', 'I want a PDF packing list', 'Put together a spreadsheet of my bills', 'Can these numbers go in an Excel file?', 'Could I get that recipe as a pdf?',
        ...sentences.offered,
    ])('보인다 — %j', (text) => {
        expect([hasTaskDelegateIntent(text), needsTaskSandbox(text)]).toEqual([true, true]);
    });
    it.each([
        'Make sure the PDF is readable', 'give me excel tips', 'Create an Excel tips list', 'Build a pdf viewer for me', '엑셀 단축키 정리해줘', '엑셀로 하는 법 정리해줘', '첨부한 엑셀에서 합계만 알려줘',
        ...sentences.notOffered,
    ])('보이지 않는다 — %j', (text) => {
        expect(hasTaskDelegateIntent(text)).toBe(false);
    });
    it('조사처럼 도구만 쓰는 백그라운드 일은 샌드박스가 없어도 된다', () => {
        for (const text of ['백그라운드로 경쟁사 조사해줘', '이건 에이전트 작업으로 조사해줘', 'Research this in the background']) {
            expect([text, hasTaskDelegateIntent(text), needsTaskSandbox(text)]).toEqual([text, true, false]);
        }
        expect(needsTaskSandbox('백그라운드로 매출을 엑셀 파일로 만들어줘')).toBe(true);
        expect(needsTaskSandbox('파이썬 코드를 실행해줘')).toBe(true);
    });
    it('형식 낱말과 달라는 말 사이의 조사·공백이 어떻게 놓여도 같게 판정하고, 공백이 아주 길어도 금방 끝난다', () => {
        for (const between of ['', ' ', '   ', '를', '를 ', ' 를 ', '  를\t', '\u3000를\u3000', ' 좀 ', '를 좀 ', '  를  좀  빨리  ']) {
            expect([between, needsTaskSandbox(`pdf${between}줘`), needsTaskSandbox(`pdf${between}네`)]).toEqual([between, true, false]);
        }
        for (const between of [' ', '   ', '를 ', ' 를 ', '  를\t', '\u3000를\u3000', ' 좀 ', '를 하나 ', '  를  하나  ']) {
            expect([between, needsTaskSandbox(`pdf 가계부${between}짜줘`), needsTaskSandbox(`pdf 가계부${between}봐줘`)]).toEqual([between, true, false]);
        }
        hasTaskDelegateIntent('pdf를 줘'); // 정규식을 처음 쓰는 시간은 재지 않는다
        const leads = ['この資料をpdf', '이 자료를 pdf 파일', '엑셀 파일', 'pdf 좀', 'pdf를', 'pdf를 좀', 'pdf 가계부를', 'pdf 가계부 하나', 'pdf에 표를', 'pdf 파일로'];
        for (const lead of leads) for (const space of [' ', '\t', '\u00a0', '\u3000']) for (const tail of ['', 'x']) {
            const text = lead + space.repeat(100_000) + tail;
            const started = performance.now();
            expect([lead, hasTaskDelegateIntent(text)]).toEqual([lead, false]);
            expect([lead, space, performance.now() - started < 1_000]).toEqual([lead, space, true]);
        }
    });
});

it('따옴표가 많은 긴 글도 금방 판정한다', () => {
    for (const mark of ['“', '‘', '「', '『', '"', "'", '`', '“a ', '‘a ', '「a ', '『a ', '"a ', " 'a ", '`a ']) {
        const text = `엑셀 파일로 만들어줘\n${mark.repeat(Math.ceil(9_000 / mark.length))}`;
        const started = performance.now();
        verdicts(text);
        expect([mark, performance.now() - started < 1_000]).toEqual([mark, true]);
    }
});

it('줄을 바꾸는 글자가 길게 이어진 글도 금방 판정하고, 들여 쓴 인용 줄은 사용자의 부탁이 아니다', () => {
    for (const mark of ['\r', '\u2028', '\u2029', '\n', '\r\n', ' ', '\u3000', '\r ']) {
        const text = `엑셀 파일로 만들어줘\n${mark.repeat(Math.ceil(60_000 / mark.length))}x`;
        const started = performance.now();
        verdicts(text);
        expect([mark, performance.now() - started < 1_000]).toEqual([mark, true]);
    }
    for (const indent of ['', ' ', '\t', '\u00a0', '\u3000']) expect([indent, verdicts(`${indent}> 엑셀 파일로 만들어줘`)]).toEqual([indent, [false, false]]);
});

it('따옴표 안에서 부탁하는 말은 사용자의 부탁이 아니다', () => {
    for (const quoted of ['“엑셀 파일로 만들어줘”', '‘엑셀 파일로 만들어줘’', '「엑셀 파일로 만들어줘」', '『엑셀 파일로 만들어줘』', '"엑셀 파일로 만들어줘"', "'엑셀 파일로 만들어줘'", '`엑셀 파일로 만들어줘`']) {
        expect([quoted, verdicts(quoted)]).toEqual([quoted, [false, false]]);
    }
    for (const text of ['표 제목은 “매출”로 하고 엑셀 파일로 만들어줘', '“분기 매출” 엑셀 파일을 만들어줘', '엑셀 파일로 만들어줘. 제목은 “분기 매출”']) {
        expect([text, verdicts(text)]).toEqual([text, [true, true]]);
    }
});

it('곧은 따옴표는 한 줄 안에서만 짝을 짓는다 — 줄을 넘는 따옴표가 섞인 부탁은 확정하지 않고 모델이 고르게 둔다', () => {
    // 여는 것과 닫는 것이 같은 글자라 줄을 넘겨 짝지으면 `"A"⏎"B"` 의 가운데를 따옴표 속으로 읽는다
    for (const text of ['"분기\n매출" 엑셀 파일로 만들어줘', '제목은 "분기\n매출"로 엑셀 파일을 만들어줘', '"엑셀 파일로\n만들어줘"', '"A"\n"B"\n엑셀 파일로 만들어줘']) {
        expect([text, verdicts(text)]).toEqual([text, [false, false]]);
    }
});

it('파일 형식을 말하지 않은 발표자료 요청은 채팅에서 만든다', () => {
    expect(detectPresentationChatIntent('이 내용으로 발표자료 만들어줘')).toBe(true);
    expect(verdicts('이 내용으로 발표자료 만들어줘')).toEqual([false, false]);
});
