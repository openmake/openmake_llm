/**
 * 라틴 글자가 더 많은 한·일·중 문장을 알아보는 단서 (L2 config). 판정은 chat/language-policy.
 *
 * "context7 mcp 설치해줘" 는 글자 수로는 영어지만 한국어 부탁이다. 거꾸로 "What is the meaning of 사랑" 은 한글로
 * 끝나도 영어 문장이라, 영어 기능어가 하나라도 있으면 판정을 바꾸지 않는다.
 *
 * @module config/language-cues
 */

/** 영어 문장을 엮는 기능어 — 전부 대문자인 약어(IT · US)와 대문자 A(Vitamin A)는 세지 않는다 */
export const ENGLISH_FUNCTION_WORDS: ReadonlySet<string> = new Set([
    'a', 'an', 'the', 'this', 'that', 'these', 'those', 'there', 'here',
    'i', 'me', 'my', 'we', 'us', 'our', 'you', 'your', 'he', 'him', 'his', 'she', 'her', 'it', 'its', 'they', 'them', 'their',
    'am', 'is', 'are', 'was', 'were', 'be', 'been', 'do', 'does', 'did', 'have', 'has', 'had',
    'can', 'could', 'will', 'would', 'shall', 'should', 'may', 'might', 'must',
    'what', 'which', 'who', 'whom', 'whose', 'when', 'where', 'why', 'how',
    'of', 'to', 'in', 'on', 'at', 'for', 'from', 'with', 'by', 'about', 'into', 'near', 'between', 'than', 'as',
    'and', 'or', 'but', 'if', 'because', 'not', 'no', 'please',
]);

/** 영어 명령문을 여는 말 — 첫 낱말일 때만 본다(용어 속의 list · search 와 겹친다) */
export const ENGLISH_OPENERS: ReadonlySet<string> = new Set([
    'translate', 'define', 'pronounce', 'meaning', 'explain', 'describe', 'summarize', 'summarise', 'compare',
    'find', 'show', 'tell', 'give', 'write', 'list', 'search', 'look', 'play', 'book', 'recommend', 'suggest',
]);

/** 문장이 그 글자로 끝나지 않아도, 영어 명령문을 여는 말이 앞에 있어도 그 말로 보는 부탁 */
export const REQUEST_PHRASES = {
    ko: /(?:줘요?|주세요|주십시오|줄래요?|부탁(?:해요?|드려요|드립니다)?)(?![가-힣])/,
    // 중국어는 동사가 앞에 온다 — 일본어와 같이 쓰는 낱말(更新 · 比較 · 請求)은 뺐다
    zh: /^(?:请|帮我?|幫我|安装|安裝|添加|连接|删除|解释|说明|介绍|翻译|总结|比较|什么是|怎么|怎样|如何|为什么)/,
} as const;
