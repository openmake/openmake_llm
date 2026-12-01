/**
 * 슬래시 스킬 호출 시 **답변 언어 판정 입력**이 확장문이 아니라 사용자 원문이어야 한다.
 *
 * 실측 (2026-08-25): 영어 본문 스킬을 한국어로 호출하면 확장문 기준 감지가 en(0.80) 으로
 * 떨어져 minConfidence 0.7 을 넘고, 답변이 영어로 나갔다. 반대로 원문을 그대로 쓰면
 * `/slug` 만 친 경우 ASCII 슬러그를 보고 영어로 판정한다 — 둘 다 막아야 한다.
 */
import { buildAugmentedMessage, languageDetectionInput } from '../chat/slash-command';
import { detectLanguage, determineLanguagePolicy } from '../chat/language-policy';
import { LANGUAGE_THRESHOLDS } from '../config/runtime-limits';

const EN_SKILL = {
    name: 'Code Review',
    content: 'You are a senior reviewer. Examine the diff for correctness, security and performance issues. '
        + 'Report findings ranked by severity with file and line references.',
};
const KO_SKILL = {
    name: '엔진엑스 로그 분석',
    content: '당신은 Nginx 로그를 분석하는 DevOps 전문가입니다. 오류를 집계하고 보고서를 만듭니다.',
};
const CFG = {
    defaultLanguage: 'ko' as const, enableDynamicResponse: true, minConfidenceThreshold: 0.7,
    shortTextThreshold: 20, fallbackLanguage: 'en' as const,
    supportedLanguages: ['ko', 'en', 'ja', 'zh'] as const as never,
};
const resolved = (text: string) => determineLanguagePolicy(text, CFG).resolvedLanguage;

describe('languageDetectionInput', () => {
    it('슬래시가 아니면 원문 그대로', () => {
        expect(languageDetectionInput('nginx 로그 분석해줘', 'nginx 로그 분석해줘')).toBe('nginx 로그 분석해줘');
    });

    it('슬러그 뒤 인자가 있으면 인자만 (스킬 본문 언어에 덮이지 않는다)', () => {
        const raw = '/code-review 이 코드 리뷰해줘';
        const expanded = buildAugmentedMessage(EN_SKILL, '이 코드 리뷰해줘');
        expect(languageDetectionInput(raw, expanded)).toBe('이 코드 리뷰해줘');
    });

    it('슬러그만 치면 확장문 (ASCII 슬러그로 영어 판정하지 않는다)', () => {
        const raw = '/엔진엑스-로그-분석';
        const expanded = buildAugmentedMessage(KO_SKILL, '');
        expect(languageDetectionInput(raw, expanded)).toBe(expanded);
    });
});

describe('답변 언어 — 실측 결함 재현과 해소', () => {
    it('영어 스킬 + 한국어 질문: 확장문 기준이면 en 으로 뒤집힌다 (결함)', () => {
        expect(resolved(buildAugmentedMessage(EN_SKILL, '이 코드 리뷰해줘'))).toBe('en');
    });

    it('영어 스킬 + 한국어 질문: 원문 기준이면 ko (해소)', () => {
        const input = languageDetectionInput('/code-review 이 코드 리뷰해줘', buildAugmentedMessage(EN_SKILL, '이 코드 리뷰해줘'));
        expect(resolved(input)).toBe('ko');
    });

    it('한국어 스킬 슬러그만: 원문(슬러그)이면 en 오판, 헬퍼는 ko 유지', () => {
        const raw = '/엔진엑스-로그-분석';
        const expanded = buildAugmentedMessage(KO_SKILL, '');
        // 슬러그는 한글이라도 짧아 폴백 → 오판 위험을 헬퍼가 확장문 폴백으로 막는다
        expect(resolved(languageDetectionInput(raw, expanded))).toBe('ko');
    });

    it('영어 스킬 + 영어 질문: 그대로 en', () => {
        const input = languageDetectionInput('/code-review review this diff please', buildAugmentedMessage(EN_SKILL, 'review this diff please'));
        expect(resolved(input)).toBe('en');
    });
});

describe('말이 드러나지 않는 메시지 — 대화의 말을 따른다', () => {
    const turn = (role: string, content: unknown) => ({ role, content });
    const KO = [turn('user', 'https://github.com/cloudflare/mcp-server-cloudflare 설치해줘'), turn('assistant', 'cloudflare 에서 설치할 것을 고르세요.\n1. docs\n2. blog')];
    const EN = [turn('user', 'Please install the Cloudflare server'), turn('assistant', 'Pick one')];

    it.each([
        '2', '1, 3', '👍', '  3  ', 'https://example.com/a', 'mcp-server-cloudflare-docs',
        // 짧은 라틴 글자 — 기능어와 글자가 같아도(보기 a · no) 어느 말인지 알 수 없다
        'ok', 'a', 'no', 'why?',
        // 이름·용어 — 하나든 여럿이든 어느 말로 이야기하면서도 쓴다
        'blog', 'sequentialthinking', 'docs, blog', 'cloudflare docs', 'code review toolkit', 'React Native', 'docs 하고 blog', '먼저 docs 그다음 blog',
    ])('한국어 대화에서 %j', (said) => {
        // 이 메시지만 보면 영어로 떨어진다
        expect(resolved(languageDetectionInput(said, said))).toBe('en');
        expect(resolved(languageDetectionInput(said, said, KO))).toBe('ko');
        expect(resolved(languageDetectionInput(said, said, EN))).toBe('en');
    });

    it.each(['Mönchengladbach', 'Curaçaoenaar'])('발음 기호가 있어도 낱말 하나는 이름이다: %s', (said) => {
        expect(['en', 'ko']).not.toContain(detectLanguage(said).language);
        expect(resolved(languageDetectionInput(said, said, KO))).toBe('ko');
    });

    it.each([
        ['What does this server do?', 'en'], ['all of them', 'en'], ['yes please', 'en'], ['the second one', 'en'], ['Explain quantum computing', 'en'], ['Show weather 서울', 'en'],
        ['2번', 'ko'], ['docs 로 해줘', 'ko'], ['これは何ですか', 'ja'], ['请安装 docs', 'zh'], ['Bitte installiere die zweite Auswahl', 'de'], ['¿Cuál es la diferencia?', 'es'],
    ])('말이 드러난 메시지는 그 말을 따른다: %s', (said, language) => {
        expect(detectLanguage(said).language).toBe(language);
        expect(languageDetectionInput(said, said, KO)).toBe(said);
        expect(languageDetectionInput(said, said, EN)).toBe(said);
    });

    it('사용자가 쓴 것만, 가장 가까운 것부터 본다', () => {
        const mixed = [...EN, ...KO, turn('user', 'ok'), turn('assistant', 'Sure, here is the English answer you asked for.')];
        expect(resolved(languageDetectionInput('2', '2', mixed))).toBe('ko');
        expect(resolved(languageDetectionInput('2', '2', [...KO, ...EN]))).toBe('en');
        expect(languageDetectionInput('2', '2', [turn('assistant', '한국어 답변입니다')])).toBe('2');
    });

    it('슬러그만 친 스킬도 대화의 말을 따른다 — 이력이 없을 때만 스킬 본문', () => {
        const expanded = buildAugmentedMessage(EN_SKILL, '');
        expect(resolved(languageDetectionInput('/code-review', expanded, KO))).toBe('ko');
        expect(languageDetectionInput('/code-review', expanded, [])).toBe(expanded);
    });

    it('요약으로 접힌 앞부분도 대화의 말이다', () => {
        const summary = turn('user', '[Previous conversation summary]\n사용자는 MCP 서버를 설치하려고 후보를 물었고, 도우미는 목록을 보여 주었다.');
        expect(resolved(languageDetectionInput('2', '2', [summary, turn('user', '1'), turn('assistant', 'docs 를 골랐습니다.'), turn('user', '3')]))).toBe('ko');
    });

    it('거슬러 보는 이력에는 끝이 있다', () => {
        const silent = (n: number) => Array.from({ length: n }, () => turn('user', 'ok'));
        expect(resolved(languageDetectionInput('2', '2', [...KO, ...silent(LANGUAGE_THRESHOLDS.HISTORY_LOOKBACK - 2)]))).toBe('ko');
        expect(languageDetectionInput('2', '2', [...KO, ...silent(LANGUAGE_THRESHOLDS.HISTORY_LOOKBACK)])).toBe('2');
    });

    it('이력의 모양을 믿지 않는다 (WS 는 클라이언트가 보낸 값이다)', () => {
        for (const history of [null, 'abc', { length: 1e9 }, [null, 1, {}, { role: 'user', content: 7 }]]) {
            expect(languageDetectionInput('2', '2', history as never)).toBe('2');
        }
    });
});
