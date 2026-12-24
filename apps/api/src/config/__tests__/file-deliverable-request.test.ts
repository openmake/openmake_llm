/**
 * 문서 파일(xlsx·csv·pdf·pptx·docx)을 만들어 달라는 말인가 — 서버의 위임 확정과 웹의 이미지 첨부 자동 위임이 함께 쓴다.
 * 놓치면 종전대로 모델이 고르고, 잘못 잡으면 질문이 작업이 되므로 애매한 말은 잡지 않는다.
 */
import { TASK_DELEGATE_INTENT_PATTERNS, detectPresentationChatIntent, isFileDeliverableRequest } from '@openmake/config';
import { TASK_DELEGATE_INTENT_PATTERNS as API_PATTERNS } from '../runtime-limits';

const REQUESTS = [
    '첨부한 악보를 16:9 PowerPoint(.pptx) 파일로 만들어 주세요',
    '엑셀 파일을 만들어줘',
    '결과를 pdf로 저장해줘',
    '위 내용을 docx 로 작성해 주실 수 있나요?',
    '표를 xlsx 파일로 만들어서 보내줘',
    '- 최종 결과: pptx 파일 생성',
    '현재 가사를 유지하고 16:9 pptx 로 만들어줘',
    '결과물은 편집 가능한 pptx 파일로 저장한다.',
    '최종 산출물은 pptx 파일로 만들어야 합니다.',
    'csv 파일을 읽지 말고 새 csv 로 저장해줘',
    'PDF 파일 작성 부탁드립니다',
    'Create a 16:9 PowerPoint (.pptx) from this image',
    'Please generate an xlsx file with these numbers',
    'can you write a pdf report?',
    '회의록을 pdf 파일로 만들어 줄 수 있어?',
    '엑셀 파일 만들어',
    'pptx 슬라이드 10장을 만들어줘',
];
const NOT_REQUESTS = [
    'pptx 파일 만드는 방법 알려줘',
    '엑셀 파일을 만들어서 보내는 방법 알려줘',
    'pdf 로 만들 수 있어?',
    '엑셀로 저장했는데 깨져',
    'csv 파일이 생성되지 않아',
    '첨부한 csv 파일을 읽고 요약을 만들어줘',
    '이 엑셀로 그래프를 만들어줘',
    'pdf 를 요약해서 표를 만들어줘',
    'docker 이미지를 생성해줘',
    '파이썬으로 csv 저장하고 그래프 그리는 코드 작성해줘',
    '엑셀 파일을 만들어 주는 사이트 추천해줘',
    'pptx 파일은 만들지 말고 요약만 해줘',
    '이 코드가 pdf 를 생성한다',
    '발표자료를 만들어줘',
    'pdf 파일로 저장해도 돼?',
    '엑셀로 만들고 싶은데 추천해줘',
    'How do I create a pdf file?',
    'Write a script that creates a csv',
    'create a csv parser',
    '이 사진 분석해줘',
    '텍스트 파일로 회의록을 생성해줘',
    'csv 에 있는 값으로 표를 만들어줘',
    'pdf 파일로 만들어 달라고 했는데 안 돼',
    '네가 만들어 준 pptx 파일 저장이 안 돼',
];

it.each(REQUESTS)('파일 제작 요청 — %s', (text) => {
    expect(isFileDeliverableRequest(text)).toBe(true);
    // 기존 위임 의도(도구 노출)의 부분집합이다 — 확정 규칙이 따로 놀지 않는다
    expect(TASK_DELEGATE_INTENT_PATTERNS.some((re) => re.test(text))).toBe(true);
});

it.each(NOT_REQUESTS)('파일 제작 요청이 아니다 — %s', (text) => {
    expect(isFileDeliverableRequest(text)).toBe(false);
});

it('긴 지시문에서도 만들어 달라는 문장 하나로 알아본다', () => {
    const rules = Array.from({ length: 40 }, (_, i) => `${i + 1}. 가사는 원문 그대로 유지하고 줄 간격은 현재 이미지와 같게 한다.`).join('\n');
    expect(isFileDeliverableRequest(`첨부한 악보 이미지를 16:9 PowerPoint(.pptx) 파일로 만들어 주세요.\n${rules}`)).toBe(true);
    expect(isFileDeliverableRequest(rules)).toBe(false);
});

it('서버의 도구 노출 목록과 공용 목록은 같은 것이다', () => {
    expect(API_PATTERNS).toBe(TASK_DELEGATE_INTENT_PATTERNS);
});

it('파일 형식을 말하지 않은 발표자료 요청은 채팅에서 만든다', () => {
    expect(detectPresentationChatIntent('이 내용으로 발표자료 만들어줘')).toBe(true);
    expect(isFileDeliverableRequest('이 내용으로 발표자료 만들어줘')).toBe(false);
});
