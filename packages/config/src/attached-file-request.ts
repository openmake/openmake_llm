/**
 * 첨부가 있는 문서 파일 제작 요청 — file-deliverable-request 의 규칙 4(뒤따르는 말이 모두 그 파일의 조건이나 자료로 읽힌다)를 느슨하게 본다.
 *
 * 그 규칙은 긴 지시문에 약하다: "읽지 못한 마디는 알려 줘" 같은 평범한 한 줄이나 첫머리의 배경 한 줄로도 떨어지고, 떨어진 요청은
 * 파일을 만들 수 없는 채팅이 맡는다. 첨부가 있고 부탁이 그 첨부를 가리키면 무엇으로 무엇을 만들지가 정해진 것이라, 뒤따르는 말은
 * **부탁을 거두는 말**만 본다 — 취소·보류, 앞의 문장을 글로 다루는 말, 남의 말을 옮겼다는 말, 직접 하는 법·코드·다른 일을 달라는 말, 물음.
 * 첨부를 가리키지 않으면 조건이 여섯 줄 이상 이어지는 지시문만 받는다.
 *
 * 부탁이 **맨 뒤**에 오는 지시문(배경·조건·목록을 먼저 적고 끝에 "…파일로 만들어 줘")도 받는다. 붙여 넣은 메일의 끝 문장도 같은 모양이라,
 * 앞의 줄이 모두 그 파일의 배경이나 조건으로 읽히고 편지·전한 말의 흔적이 없어야 한다(endsWithOrder).
 *
 * 부탁 문장 자체의 잣대는 그대로다(부르는 쪽이 ordersFile 로 넘긴다).
 *
 * @module attached-file-request
 */

/** 문장 하나 — listed: 목록의 한 항목인가 */
export interface RequestSentence {
  text: string;
  listed: boolean;
}

const MATERIAL = "악보|사진|이미지|그림|표|차트|자료|내용|본문|목록|리스트|기록|회의록|메모|노트|파일|문서|스캔본?|명단|일정표?|견적서?|영수증|계획서?|보고서|초안|원고|대본|스크린샷|캡처|가사|이력서|계약서|설문지?|내역|명함|엑셀|워드|pdf|csv|pptx?|docx?|xlsx";
/** 부탁 문장이 이번에 붙인 것을 가리키는가("첨부한 악보로", "이 포스터 내용으로", "from these minutes") */
const ORDER_POINTS_RE = /(?:^|\s)(?:이|위)\s+[가-힣A-Za-z]|(?:^|\s)(?:이거|이걸|이것)|\b(?:this|these)\s+(?!(?:week|month|year|time|morning|afternoon|evening|is|was)\b)[a-z]/i;
/** 붙인 것이 무엇인지 말하거나 그것을 재료로 쓰는 말 — 부탁 문장과 그 앞에서 본다 */
const POINTS_AT_ATTACHMENT_RE = new RegExp(
  `첨부|업로드|(?:^|\\s)(?:올린|올려\\s*(?:준|드린)|붙인|보낸|찍은)\\s|(?:^|\\s)(?:이|위|아래)\\s*(?:[가-힣]{1,6}\\s+)?(?:${MATERIAL})|(?:^|\\s)(?:이거|이걸|이것)(?=[\\s을를로])`
  + `|(?:사진|이미지|스캔본?|캡처|스크린샷|악보|손글씨)(?:들|본)?(?:\\s*(?:을|를|으로|로|보고|속|이야|입니다|이에요|예요|인데|한|된|여러|보냅|보내)|\\s+[두세네\\d]+\\s*(?:장|곡|개))|(?:찍|스캔|캡처)(?:은|었|어|한|했|해)|(?:올렸|올립|올려\\s*[드둡]|보냅|보내\\s*드|붙였)`
  + `|\\b(?:attached|uploaded|attachment|enclosed)\\b|\\b(?:this|these)\\s+(?:[\\w-]+\\s+){0,2}?(?:images?|photos?|pictures?|files?|documents?|sheets?|scans?|screenshots?|receipts?|pdfs?|notes?|scores?|tables?|lists?|pages?|spreadsheets?|forms?)\\b`, "i",
);

/** 앞의 문장을 부탁이 아니라 글로 다루거나, 남의 말을 옮겼다는 말 */
const TREATS_AS_TEXT_RES: readonly RegExp[] = [
  /(?:위|이|앞|방금|저)\s*(?:의\s*)?(?:문장|문구|발화|프롬프트|부탁|지시|멘트|대사|말)(?=[\s을를이은는의]|에서|이랑|처럼)/,
  /(?:문장|문구|멘트|제목|발화|대사|라벨|프롬프트|지시|요구\s*사항|유저\s*스토리|숙제|과제|문제)(?:인데|이야|야|이에요|예요|입니다|이고|임)/,
  /(?:이렇게|이런\s*식으로|저렇게|요렇게)(?:만|도)?\s*(?:(?:부탁|요청)(?:했|하면|하는데|하셨|하네|받)|말|시키|시켰|요구|지시|입력|써|쓰|적(?!어\s*(?:줘|주))|물|보냈|왔|이야기|얘기)/,
  /←|⬅|<-|<<|(?:캡션|슬로건)(?:(?:으)?로\s*(?:쓰|쓸|어때|괜찮|좋)|(?:인데|이야|이에요|예요|입니다|이고|임)(?=[\s.,!?]|$)|\s*(?:후보|문구|어때)|(?:을|를)?\s*(?:좀\s*|하나\s*)?(?:추천|골라|지어|다듬|고쳐|써\s*(?:줘|주)))|명령조|어감|뉘앙스|챗봇|발화|인수\s*조건/,
  /\b(?:that['’]?s|that\s+(?:is|was)|this\s+(?:is|was))\s+(?:what|the\s+(?:label|text|sentence|prompt|message|task|question|instruction)|a\s+(?:question|quote|line|prompt)|my\s+(?:homework|assignment))\b/i,
  /\b(?:texted|e-?mailed|messaged|sent|wrote|told|asked)\s+(?:me|us)\b|\b(?:user\s+stor(?:y|ies)|acceptance\s+criteria|chatbot)\b/i,
];

/** 지금 만들지 말라거나 파일이 필요 없다는 말 */
const PUTS_OFF_RES: readonly RegExp[] = [
  /(?:지금|아직|당장|오늘)(?:\s?(?:은|는|당장))?\s{0,3}(?:말고|필요|시작|만들지|하지|안\s*(?:해도|만들))|시작하지(?:는)?\s*(?:마|말)|보류|(?:그때|나중에|이따가?|다음에)\s*(?:다시|가서|말(?!이\s)|할|하는|하자|하죠|부탁|만들|진행|시작|해\s*줘)|(?:다시|따로)\s*(?:말|얘기|이야기|부탁|요청|연락)\S{0,12}\s*(?:할게|드릴게|하겠|드리겠)|말(?:할게|씀드릴게)/,
  /파일(?:까진|까지는|까지|은|는|로는?|로)?\s*(?:안\s*(?:만들|줘|주셔)|필요\s*(?:없|는\s*없)|말고|대신)|(?:만들|저장하|변환하)(?:지|진|지는)\s*(?:마|말|않아도|않으셔도)|(?:만들|변환할|저장할)\s*필요\s*(?:는|가|도)?\s*없/,
  /\bnot\s+(?:the\s+(?:document|file)|yet|now|right\s+now)\b|\b(?:don['’]?t|do\s+not|no\s+need\s+to)\s+(?:actually\s+)?(?:create|make|start|build|generate|convert)\b|\b(?:hold\s+off|later\s+on|no\s+file|instead\s+of\s+a\s+file)\b/i,
];

/** 이미 끝났거나 안 해도 된다는 말, 정해지면 하겠다는 말 */
const NO_LONGER_NEEDED_RE = /(?:벌써|이미)\s*(?:했|하셨|끝|만드셨|만들었|정리했|정리하셨)|안\s*(?:하셔도|해도|만드셔도|만들어도|해\s*주셔도)\s*(?:돼|되|됩|괜찮)|보고\s*(?:나서\s*)?(?:결정|정할|정하)|(?<!화|장|도|측|표|전|후|정|양|단|평|대|반|곡|앞|뒷|옆|윗|첫|한|두|[\s\d]|(?:^|\s)[서지수라이])면(?:요)?[\s.!~]*$/;
/** 조건을 단 부탁("unless the handwriting is too messy") */
const CONDITIONAL_RE = /\b(?:unless|only\s+if|as\s+long\s+as)\b/i;

/** 파일 대신 다른 것을 달라는 말 — 직접 하는 법, 코드, 앞서 할 다른 일, 다른 글 */
const ASKS_OTHER_THING_RES: readonly RegExp[] = [
  /(?:내가|제가|직접|혼자|스스로)\s{0,3}(?:\S{1,20}\s{0,3})?(?:하려면|하려고|해\s*보려|만들려|만들어\s*보)|(?:하는|만드는|바꾸는|저장하는|변환하는)\s*(?:법|방법)|어떻게\s*(?:하|만드|바꾸|저장|변환)\S*(?:는지|면|나|냐|야)/,
  /(?:코드|함수|스크립트|매크로|쿼리|프로그램)(?:로|를|을|도|만)?\s*(?:좀\s*|하나\s*|직접\s*)?(?:짜|작성|만들|구현|알려|보여|줘|주세요|필요해|부탁)/,
  /(?:(?:그|(?<![가-힣])하기|만들기|바꾸기|옮기기|(?:변환|정리|작업|시작)하기)\s*전에|그보다)[\s,].*(?:줘|주세요|봐|주실|줄래)|(?:^(?:우선|일단)|(?:^|\s)먼저)\s.*(?:알려|봐|말해|얘기|설명|확인|검토)\S*\s*(?:줘|주세요|주실|줄래)/,
  /(?:메일|이메일|답장|문자|메시지|댓글|문구|답변|회신문?)\S{0,12}\s{0,3}(?:좀\s*|하나\s*)?(?:써|작성|만들|골라|추천)/,
  /\b(?:write|give|show|share|need|want|send)\b[^.?!]{0,40}\b(?:code|scripts?|macros?|functions?|snippets?|quer(?:y|ies))\b|\b(?:before\s+(?:that|you\s+(?:do|start|make))|but\s+first|first\s+tell|by\s+myself|on\s+my\s+own|step\s+by\s+step)\b|\b(?:how\s+(?:to|do\s+i|can\s+i|would\s+i)|any\s+idea)\b/i,
];

/** 물음 — "모든 마디가 들어갔는가?" 처럼 점검할 조건은 아니다 */
const ASKS_RE = /[?？]\s*$|(?:할까|을까|일까|인가요|나요|뭐야|뭐지|어때요?|맞(?:아요?|지요?|죠))[\s.~ㅋㅎㅠㅜ]*$/;
const CHECK_ITEM_RE = /(?:[는은인한된]가|는지|었는지)\s*[?？]?\s*$/;

/** 앞의 부탁을 거두거나 다른 것을 달라는 말인가 */
export const withdrawsOrder = (text: string): boolean =>
  (ASKS_RE.test(text) && !CHECK_ITEM_RE.test(text)) || [...TREATS_AS_TEXT_RES, ...PUTS_OFF_RES, NO_LONGER_NEEDED_RE, CONDITIONAL_RE, ...ASKS_OTHER_THING_RES].some((re) => re.test(text));

/** 부탁 앞에 올 수 있는 제목 줄("[요청]", "# 악보 PPTX 제작") */
const HEADING_RE = /^(?:#{1,6}\s|[[【<■●◆▶].{1,40}$|(?!.*(?:줘|주세요|줄래))[가-힣A-Za-z0-9 /·]{1,16}[:：]?$)/;
/** 부탁 앞의 배경 한 줄 — 사실을 적은 말이고, 남의 말이나 다른 부탁이 아니다 */
const KO_STATEMENT_RE = /(?:다|요|음|함|임|야|어|네|거든|(?:야|려고)\s*(?:해|돼))[.!~]*$/;
const EN_STATEMENT_RE = /^(?:i|we|you\s+are|my|our|this|these|the|it|it['’]s|here|there|today|tomorrow|next|attached)\b.*[a-z0-9)][.!]*$/i;
const NOT_BACKGROUND_RE = /[?？]|줘|주세요|주십시오|주실|달라|달래|하래|부탁|요청|문의|시켰|시키|지시|라고|유저|버튼|\b(?:please|said|asked|told|wrote|says|replied)\b/i;
/** 부탁 앞의 배경은 이만큼까지 — 더 길면 붙여 넣은 글의 한 문장일 수 있다 */
const MAX_BACKGROUND_LINES = 6;
/** 첨부를 가리키지 않는 부탁은 조건이 이만큼 이어져야 지시문으로 본다 */
const BRIEF_MIN_LINES = 6;
/** 부탁은 글의 이만큼 안에 있어야 한다 — 더 뒤면 붙여 넣은 글이다(긴 글에서 오래 걸리지 않게 하는 상한이기도 하다) */
const MAX_SENTENCES_TO_ORDER = 80;
/** 맨 뒤의 부탁 다음에 올 수 있는 말의 수 — 인사나 당부 */
const MAX_AFTER_LATE_ORDER = 3;
/** 남에게서 온 글이거나 남의 말을 전하는 줄 — 편지의 머리와 끝, 과제·문의·대화 */
const OTHERS_LETTER_RE = /메일|이메일|프롬프트|답장|회신|댓글|티켓|(?:카톡|단톡)(?:으로|에서|방에서)?\s*(?:온|왔|받|보냈|보낸|내용)|숙제|과제|문의\s*(?:내용|드|사항|글)|공지|(?:고객|손님|거래처|팀장|부장|과장|대리|사장|상사|선생|교수|담당자|원장|대표)\S{0,3}(?:이|가|께서|한테|에게)\s.{0,80}(?:요청|부탁|말씀|말했|달라|하래|보냈|보내\s*(?:셨|주셨|왔)|시켰|시키|물어|(?:라|다)고\s*(?:했|하셨|하시|합니다|해요|하는데)|왔(?:어|습|는))|^.{0,20}님(?:께|[,.!]|\s*(?:안녕|귀하))|(?:드림|올림|배상)[\s.]*$|(?:보낸|받는)\s*사람|^(?:(?:from|to|cc|subject|sent)\s*:|(?:dear|hi|hello)\s.{0,60},)|\b(?:regards|sincerely|cheers|e-?mail|ticket|assignment|homework|client|customer|boss|manager|professor|teacher)\b/i;
/** 채팅에서 답할 것을 시키는 줄 — "읽지 못한 마디가 있으면 알려 줘" 는 파일을 만들며 지킬 조건이다 */
const ANSWERS_HERE_RE = /(?:알려|설명해|요약해|번역해|검토해|확인해|찾아|봐|말해|추천해|골라|비교해|분석해|다듬어|고쳐|교정해|평가해|손봐|써|지어)\s*(?:줘|주세요|주십시오|주실|줄래)|\b(?:tell|explain|summari[sz]e|translate|review|check|compare|recommend|suggest)\s+(?:me|us|this|the|which|what|whether)\b/i;
/** 그 파일을 어떻게 만들지 시키는 줄 — "그대로 둬 줘", "따로 모아서 적을 것" */
const INSTRUCTION_RE = /(?:줘요?|주세요|주십시오|하세요|할\s*것|말\s*것|을\s*것|는\s*것)[\s.!~]*$/;
const WHEN_RE = /(?:면|경우(?:에는)?|때는)\s/;
const tellsWhenNoted = (text: string): boolean => {
  const when = WHEN_RE.exec(text);
  return (when !== null && /알려|말해|확인해/.test(text.slice(when.index + when[0].length))) || /\bif\b/i.test(text);
};

export interface AttachedOrderRules {
  /** 이 문장이 문서 파일을 만들라는 명령인가 — alone: 메시지에 이 문장뿐인가 */
  ordersFile: (text: string, alone: boolean) => boolean;
  /** 인사나 첨부했다는 말인가 */
  isNeutralLead: (text: string) => boolean;
  /** 부탁을 거두거나 코딩 이야기로 바꾸는 말인가(첨부와 상관없이 보는 것) */
  undoes: (text: string) => boolean;
  /** 파일의 조건이나 자료로 읽히는 줄인가 */
  readsAsTerm: (sentence: RequestSentence) => boolean;
}

/** 배경과 조건을 먼저 적고 부탁으로 끝나는 지시문인가 — 앞의 줄이 거의 다 배경이나 그 파일의 조건으로 읽히고, 편지·전한 말·다른 부탁이 없다 */
function endsWithOrder(lead: readonly RequestSentence[], following: readonly RequestSentence[], before: readonly RequestSentence[], rules: AttachedOrderRules): boolean {
  if (following.length > MAX_AFTER_LATE_ORDER || [...before, ...following].some(({ text }) => OTHERS_LETTER_RE.test(text))) return false;
  const own = lead.filter((s) => !s.listed);
  if (own.some(({ text }) => withdrawsOrder(text) || rules.undoes(text) || (ANSWERS_HERE_RE.test(text) && !tellsWhenNoted(text)))) return false;
  const unclear = own.filter((s) => ![KO_STATEMENT_RE, EN_STATEMENT_RE, INSTRUCTION_RE].some((re) => re.test(s.text)) && !rules.readsAsTerm(s));
  return unclear.length * 3 <= lead.length;
}

/** 첨부가 있는 턴의 글이 문서 파일 제작 요청인가 */
export function isAttachedFileOrder(sentences: readonly RequestSentence[], rules: AttachedOrderRules): boolean {
  const isOrder = ({ text, listed }: RequestSentence): boolean => !listed && !TREATS_AS_TEXT_RES.some((re) => re.test(text)) && rules.ordersFile(text, sentences.length === 1);
  const isBackground = ({ text, listed }: RequestSentence): boolean => !listed && (KO_STATEMENT_RE.test(text) || EN_STATEMENT_RE.test(text))
    && !NOT_BACKGROUND_RE.test(text) && !withdrawsOrder(text) && !rules.undoes(text);
  const at = sentences.slice(0, MAX_SENTENCES_TO_ORDER).findIndex(isOrder);
  if (at < 0) return false;
  const lead = sentences.slice(0, at).filter(({ text }) => !HEADING_RE.test(text) && !rules.isNeutralLead(text));
  const following = sentences.slice(at + 1);
  if ((lead.length > MAX_BACKGROUND_LINES || !lead.every(isBackground)) && !endsWithOrder(lead, following, sentences.slice(0, at), rules)) return false;
  if (following.some((s) => !s.listed && (withdrawsOrder(s.text) || rules.undoes(s.text)))) return false;
  if (ORDER_POINTS_RE.test(sentences[at].text) || sentences.slice(0, at + 1).some((s) => POINTS_AT_ATTACHMENT_RE.test(s.text))) return true;
  const terms = lead.length > following.length ? lead : following;
  return terms.length >= BRIEF_MIN_LINES && terms.filter(rules.readsAsTerm).length * 2 >= terms.length;
}
