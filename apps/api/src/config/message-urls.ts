/**
 * 사용자 메시지 속 http(s) 주소 판정 — URL 사전 분석(`services/chat-service/attach-context`)과
 * 사전 웹 검색(`tools/web-search/build-search-context`)이 같은 판정을 쓴다(읽는 주소와 검색어에서 빼는 주소가 어긋나지 않게).
 *
 * @module config/message-urls
 */

/**
 * 메시지 본문에서 http(s) URL 을 찾는 패턴.
 * 공백/꺾쇠/따옴표/대괄호 전까지를 URL 로 간주한다.
 * 닫는 괄호 ')' 는 URL 문자로 허용 — 위키피디아류 "..._(city)" 보존,
 * 마크다운 [텍스트](URL) 의 닫는 괄호는 attach-context 의 trimUrlEnd 가 짝 검사로 제거.
 *
 * 되추적 없음: 고정 접두(`http`·`s?`·`://`) 뒤에 한 문자 묶음의 탐욕 반복 하나뿐이고 그 뒤에 이어 맞출 것이 없어,
 * 시작 위치마다 상수 시간에 판정이 끝난다 — 긴 글에서도 선형.
 * g 플래그 — `String.prototype.match`·`replace` 로만 쓴다(`test`·`exec` 는 lastIndex 를 남겨 다음 호출이 어긋난다).
 */
export const MESSAGE_URL_PATTERN = /https?:\/\/[^\s<>"'\]]+/g;

/**
 * 주소를 뺀 사전 검색어가 이보다 짧으면 사전 검색을 하지 않는다 — 주소만 있던 메시지("https://… 과 https://…")에서
 * 남은 조사 한 글자로 검색하지 않게. 값은 `cleanSearchQuery` 의 과잉 제거 판정(2자)과 같다.
 */
export const URL_STRIPPED_QUERY_MIN_CHARS = 2;
