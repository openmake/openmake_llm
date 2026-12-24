/**
 * WebSocket 채팅 다국어 리소스
 * ws-chat-handler.ts 에서 사용하는 시사 키워드, 웹 검색 컨텍스트 템플릿,
 * 에러 메시지 템플릿을 언어 코드별로 정의합니다.
 * @module sockets/ws-chat-locales
 */
import type { ProviderErrorCode } from '../providers/provider-errors';
import { QUOTA_TYPE_UNIT, type QuotaType } from '../errors/quota-exceeded.error';
import { QUOTA_UNAVAILABLE_PUBLIC_MESSAGES } from '../errors/quota-unavailable.error';

// 다국어 시사 키워드 맵
export const CURRENT_EVENTS_KEYWORDS: Record<string, string[]> = {
    ko: ['대통령', '총리', '장관', '현재', '지금', '오늘', '최근', '뉴스', '선거', '정치', '국회', '정부', '탄핵', '취임'],
    en: ['president', 'prime minister', 'minister', 'current', 'today', 'recent', 'news', 'election', 'politics', 'parliament', 'government', 'impeach', 'inaugur'],
    ja: ['大統領', '首相', '大臣', '現在', '今日', '最近', 'ニュース', '選挙', '政治', '国会', '政府'],
    zh: ['总统', '总理', '部长', '现在', '今天', '最近', '新闻', '选举', '政治', '国会', '政府'],
    es: ['presidente', 'primer ministro', 'ministro', 'actual', 'hoy', 'reciente', 'noticias', 'elecciones', 'política', 'parlamento', 'gobierno', 'destitución', 'investidura'],
    de: ['Präsident', 'Premierminister', 'Minister', 'aktuell', 'heute', 'neulich', 'Nachrichten', 'Wahl', 'Politik', 'Parlament', 'Regierung', 'Amtsenthebung', 'Amtseinführung'],
    fr: ['président', 'premier ministre', 'ministre', 'actuel', 'aujourd\'hui', 'récent', 'actualités', 'élections', 'politique', 'parlement', 'gouvernement', 'destitution', 'investiture'],
};

/**
 * 위 목록 가운데 때만 가리키는 말 — "현재 화면 비율을 유지해서", "지금 올린 파일로" 처럼 시사와 무관하게 쓰인다.
 * 첨부를 주고 결과물을 만들어 달라는 메시지에서는 이 말만으로 시사 질의로 보지 않는다(build-search-context).
 */
export const CURRENT_EVENTS_TIME_WORDS: ReadonlySet<string> = new Set([
    '현재', '지금', '오늘', '최근',
    'current', 'today', 'recent',
    '現在', '今日', '最近',
    '现在', '今天',
    'actual', 'hoy', 'reciente',
    'aktuell', 'heute', 'neulich',
    'actuel', 'aujourd\'hui', 'récent',
]);

// 다국어 웹 검색 컨텍스트 템플릿
export const WEB_SEARCH_TEMPLATES: Record<string, { header: string; instruction: string; sourceLabel: string; contentLabel: string; locale: string }> = {
    ko: { header: '웹 검색 결과', instruction: '다음은 최신 웹 검색 결과입니다. 현직 인물·직책·날짜·수치처럼 검증 가능한 1차 사실은, 당신의 학습 지식과 다르더라도 반드시 검색 결과를 따르세요 — 학습 데이터가 오래됐을 뿐이며, 검색 결과를 "오타"나 "착오"로 단정해 무시해서는 안 됩니다. 반면 해석·평가·전망이거나, 개인 블로그·포럼·출처 불명 등 단일 저품질 출처에만 근거한 미확인·자극적 주장은 사실로 단정하지 말고 "미확인"으로 표시하세요. 즉 검증 가능한 사실은 검색 결과를 우선하고, 주장·해석에만 비판적 판단을 적용합니다. 검색 결과에 없는 내용은 지어내지 마세요. 그리고 답변에서 근거로 삼은 사실 뒤에는 [출처 1], [출처 2] 처럼 해당 출처 번호를 표기해 인용하세요. 인용 번호는 아래에 실제로 제공된 출처 번호만 사용해야 하며, 아래 목록에 없는 번호를 지어내서는 절대 안 됩니다. 출처 목록이나 "출처" 섹션은 직접 작성하지 마세요 — 시스템이 인용된 번호를 바탕으로 정확한 목록을 자동으로 첨부합니다:', sourceLabel: '출처', contentLabel: '내용', locale: 'ko-KR' },
    en: { header: 'Web Search Results', instruction: 'Below are the latest web search results. For verifiable primary facts (current people, roles, dates, figures), you MUST follow the search results even if they contradict your training knowledge — your training data is simply outdated, and you must not dismiss the results as a "typo" or "mistake." By contrast, for interpretations, evaluations, forecasts, or unverified/sensational claims resting on a single low-quality source (personal blog, forum, unknown site), do not present them as established fact; mark them as unverified. In short: prioritize search results for verifiable facts, and apply critical judgment only to claims and interpretations. Do not fabricate anything absent from the results. Also, cite the sources you rely on inline using their number as [Source 1], [Source 2]. Cite ONLY numbers that actually appear in the results below — never invent a source number that is not in the list. Do NOT write a source list or "Sources" section yourself — the system automatically appends an accurate list based on the numbers you cite:', sourceLabel: 'Source', contentLabel: 'Content', locale: 'en-US' },
    ja: { header: 'ウェブ検索結果', instruction: '以下は最新のウェブ検索結果です。現職の人物・役職・日付・数値など検証可能な一次的事実は、あなたの学習知識と異なっていても必ず検索結果に従ってください — 学習データが古いだけであり、検索結果を「誤字」や「間違い」と決めつけて無視してはいけません。一方、解釈・評価・見通しや、個人ブログ・フォーラム・出典不明など単一の低品質出典のみに基づく未確認・扇情的な主張は事実と断定せず「未確認」と明示してください。つまり検証可能な事実は検索結果を優先し、主張・解釈にのみ批判的判断を適用します。検索結果にない内容を作り出さないでください。また、回答の根拠とした事実の後に[出典 1]、[出典 2]のように出典番号を付けて引用してください。引用には下に実際に提示された出典番号のみを使用し、リストにない番号を作り出してはいけません。出典リストや「出典」セクションは自分で作成しないでください — 引用された番号に基づいてシステムが正確な一覧を自動で付加します:', sourceLabel: '出典', contentLabel: '内容', locale: 'ja-JP' },
    zh: { header: '网络搜索结果', instruction: '以下是最新的网络搜索结果。对于现任人物、职务、日期、数字等可核实的一手事实,即使与您的训练知识不同,也必须以搜索结果为准——训练数据只是过时了,不得将搜索结果断定为"错别字"或"错误"而忽略。相反,对于解读、评价、预测,或仅依据单一低质量来源(个人博客、论坛、来源不明)的未经证实、耸动的说法,不要断定为事实,应标注为"未经证实"。即:可核实的事实以搜索结果为准,只对主张和解读运用批判性判断。不要编造搜索结果中不存在的内容。同时,请在回答所依据的事实后以[来源 1]、[来源 2]的形式标注来源编号进行引用。引用时只能使用下方实际提供的来源编号——不得编造列表中不存在的编号。请勿自行编写来源列表或"来源"部分——系统会根据您引用的编号自动附加准确的列表:', sourceLabel: '来源', contentLabel: '内容', locale: 'zh-CN' },
    es: { header: 'Resultados de búsqueda web', instruction: 'A continuación se muestran los resultados más recientes de búsqueda web. Para hechos primarios verificables (personas, cargos, fechas y cifras actuales), DEBE seguir los resultados de búsqueda aunque contradigan su conocimiento de entrenamiento: sus datos de entrenamiento simplemente están desactualizados y no debe descartar los resultados como un "error tipográfico" o una "equivocación". En cambio, para interpretaciones, evaluaciones, previsiones o afirmaciones no verificadas/sensacionalistas basadas en una única fuente de baja calidad (blog personal, foro, sitio desconocido), no las presente como hechos establecidos; márquelas como no verificadas. En resumen: priorice los resultados de búsqueda para los hechos verificables y aplique el juicio crítico solo a afirmaciones e interpretaciones. No invente nada que no esté en los resultados. Además, cite las fuentes en las que se basa indicando su número como [Fuente 1], [Fuente 2]. Cite SOLO números que aparezcan realmente en los resultados siguientes; nunca invente un número de fuente que no esté en la lista. NO escriba usted mismo una lista ni una sección de "Fuentes": el sistema añade automáticamente una lista precisa basada en los números citados:', sourceLabel: 'Fuente', contentLabel: 'Contenido', locale: 'es-ES' },
    de: { header: 'Websuchergebnisse', instruction: 'Nachfolgend finden Sie die neuesten Websuchergebnisse. Bei überprüfbaren Primärfakten (aktuelle Personen, Ämter, Daten, Zahlen) MÜSSEN Sie den Suchergebnissen folgen, auch wenn sie Ihrem Trainingswissen widersprechen — Ihre Trainingsdaten sind lediglich veraltet, und Sie dürfen die Ergebnisse nicht als "Tippfehler" oder "Irrtum" abtun. Bei Interpretationen, Bewertungen, Prognosen oder unbestätigten/reißerischen Behauptungen, die nur auf einer einzigen minderwertigen Quelle beruhen (persönlicher Blog, Forum, unbekannte Seite), stellen Sie diese hingegen nicht als gesicherte Tatsache dar; kennzeichnen Sie sie als unbestätigt. Kurz gesagt: Priorisieren Sie bei überprüfbaren Fakten die Suchergebnisse und wenden Sie kritisches Urteilsvermögen nur auf Behauptungen und Interpretationen an. Erfinden Sie nichts, was nicht in den Ergebnissen steht. Zitieren Sie zudem die verwendeten Quellen inline mit ihrer Nummer als [Quelle 1], [Quelle 2]. Zitieren Sie NUR Nummern, die in den folgenden Ergebnissen tatsächlich vorkommen — erfinden Sie niemals eine Quellennummer, die nicht in der Liste steht. Erstellen Sie KEINE eigene Quellenliste und keinen Abschnitt "Quellen" — das System fügt automatisch eine korrekte Liste anhand der zitierten Nummern an:', sourceLabel: 'Quelle', contentLabel: 'Inhalt', locale: 'de-DE' },
    fr: { header: 'Résultats de recherche web', instruction: 'Voici les résultats les plus récents de la recherche web. Pour les faits primaires vérifiables (personnes, fonctions, dates, chiffres actuels), vous DEVEZ suivre les résultats de recherche même s\'ils contredisent vos connaissances d\'entraînement — vos données d\'entraînement sont simplement obsolètes, et vous ne devez pas écarter les résultats comme une « faute de frappe » ou une « erreur ». En revanche, pour les interprétations, évaluations, prévisions ou affirmations non vérifiées/sensationnelles reposant sur une seule source de faible qualité (blog personnel, forum, site inconnu), ne les présentez pas comme des faits établis ; signalez-les comme non vérifiées. En bref : privilégiez les résultats de recherche pour les faits vérifiables et n\'appliquez le jugement critique qu\'aux affirmations et interprétations. N\'inventez rien qui ne figure pas dans les résultats. Citez en outre les sources utilisées à l\'aide de leur numéro sous la forme [Source 1], [Source 2]. Ne citez QUE des numéros figurant réellement dans les résultats ci-dessous — n\'inventez jamais un numéro de source absent de la liste. N\'écrivez PAS vous-même de liste ou de section « Sources » — le système ajoute automatiquement une liste exacte à partir des numéros cités :', sourceLabel: 'Source', contentLabel: 'Contenu', locale: 'fr-FR' },
};

/**
 * 답변 끝 출처 목록(머리줄은 위 `sourceLabel`)의 항목 꼴 — 언어와 무관하다. services/chat-service/external-deterministic-append 가 쓴다.
 * - `numbered`: 본문 인용이 하나라도 실린 목록. 번호는 원래 출처 번호다 — 본문 `[출처 N]`·웹 칩 `sources[n - 1]`·iOS 출처 목록과 같다.
 *   글머리 목록 + 굵은 번호인 까닭: `N. ` 순서 목록이면 마크다운이 첫 번호만 따라 1,2,3 으로 다시 매기고(인용 [출처 8] ↔ 목록 "3."),
 *   1 로 시작하지 않으면 목록이 안 되어 한 문단으로 뭉친다(2026-10-12 라이브).
 * - `plain`: 인용된 항목이 하나도 없는 목록 — 가리킬 본문 마커가 없으니 번호를 쓰지 않는다. 원래 번호를 쓰면 `27.` 부터 시작해
 *   앞 26개가 빠진 목록처럼 보였다(2026-12-05 사용자 결정).
 */
export const SOURCE_LIST_ITEM_TEMPLATES = {
    numbered: '- **{n}.** [{title}]({url})',
    plain: '- [{title}]({url})',
} as const;

/** 출처 목록 항목 한 줄 — 자리 채우기는 한 번에 한다(제목에 `{url}` 같은 글자가 있어도 다시 바뀌지 않게). */
export function sourceListItem(kind: keyof typeof SOURCE_LIST_ITEM_TEMPLATES, vars: { n: string; title: string; url: string }): string {
    return SOURCE_LIST_ITEM_TEMPLATES[kind].replace(/\{(n|title|url)\}/g, (_, key: 'n' | 'title' | 'url') => vars[key]);
}

// 다국어 에러 메시지 템플릿
// quotaUnavailable: 쿼터 저장소 장애(errorType `quota_unavailable`) 공개 문구 — 설정 이름(QUOTA_FAIL_MODE) 없음.
// ko·en 은 QuotaUnavailableError 의 공개 문구(REST·SSE 의 message, OpenAI 호환 503 본문)를 그대로 쓴다.
// ko 안내는 해요체다(시안 v2 오류 안내와 같은 말투, 2026-12-13). partialInterrupted 만 예외 — 답 본문에 붙어 저장되고
// 다음 턴 이력으로 모델에게도 가므로 글자를 그대로 둔다.
export const WS_ERROR_MESSAGES: Record<string, { genericError: string; partialInterrupted: string; quotaUnavailable: string }> = {
    ko: { genericError: '처리 중 오류가 발생했어요. 잠시 후 다시 시도해 주세요.', partialInterrupted: '오류로 응답이 중단되었습니다. 위 내용은 중단 시점까지의 부분 응답입니다.', quotaUnavailable: QUOTA_UNAVAILABLE_PUBLIC_MESSAGES.ko },
    en: { genericError: 'An error occurred while processing. Please try again later.', partialInterrupted: 'The response was interrupted by an error. The content above is partial, up to the point of interruption.', quotaUnavailable: QUOTA_UNAVAILABLE_PUBLIC_MESSAGES.en },
    ja: { genericError: '処理中にエラーが発生しました。しばらくしてからもう一度お試しください。', partialInterrupted: 'エラーにより応答が中断されました。上記は中断時点までの部分的な応答です。', quotaUnavailable: '使用量上限の確認サービスを一時的に利用できません。しばらくしてからもう一度お試しください。' },
    zh: { genericError: '处理过程中发生错误，请稍后重试。', partialInterrupted: '响应因错误而中断。以上内容为中断时点之前的部分响应。', quotaUnavailable: '用量上限检查服务暂时不可用，请稍后重试。' },
    es: { genericError: 'Se produjo un error durante el procesamiento. Por favor, inténtelo de nuevo más tarde.', partialInterrupted: 'La respuesta fue interrumpida por un error. El contenido anterior es parcial, hasta el punto de la interrupción.', quotaUnavailable: 'El servicio de límites de uso no está disponible temporalmente. Por favor, inténtelo de nuevo en unos momentos.' },
    de: { genericError: 'Bei der Verarbeitung ist ein Fehler aufgetreten. Bitte versuchen Sie es später erneut.', partialInterrupted: 'Die Antwort wurde durch einen Fehler unterbrochen. Der obige Inhalt ist eine Teilantwort bis zum Zeitpunkt der Unterbrechung.', quotaUnavailable: 'Der Dienst für Nutzungslimits ist vorübergehend nicht verfügbar. Bitte versuchen Sie es in Kürze erneut.' },
    fr: { genericError: 'Une erreur est survenue lors du traitement. Veuillez réessayer ultérieurement.', partialInterrupted: 'La réponse a été interrompue par une erreur. Le contenu ci-dessus est partiel, jusqu\'au point d\'interruption.', quotaUnavailable: 'Le service de limites d\'utilisation est temporairement indisponible. Veuillez réessayer dans quelques instants.' },
};

/** 거절한 WS chat 요청의 안내 종류 — 입력 검증·일일 채팅 한도·요청 거절(ChatRequestError.code: 세션 권한·이미지 주소) */
export type WsRequestErrorKey = 'messageRequired' | 'tooManyImages' | 'tooManyFiles' | 'invalidImageFormat' | 'imageTooLarge' | 'dailyChatLimit'
    | 'sessionForbidden' | 'imageUrlTooMany' | 'imageUrlFetchFailed' | 'imageUrlUnsupported';

/**
 * 처리 전 거절 안내(2026-12-05) — 오류 안내 언어(`resolveNoticeLanguage`)로 고른다. ko 는 해요체(2026-12-13 — 종전 합니다체에서 끝맺음만 바꿈).
 * 자리표시자: tooManyImages·tooManyFiles 의 {max}(개수 상한), dailyChatLimit 의 {limit}(하루 횟수 한도).
 */
export const WS_REQUEST_ERROR_MESSAGES: Record<string, Record<WsRequestErrorKey, string>> = {
    ko: {
        messageRequired: '메시지를 입력해 주세요.',
        tooManyImages: '이미지는 최대 {max}개까지 첨부할 수 있어요.',
        tooManyFiles: '파일은 최대 {max}개까지 첨부할 수 있어요.',
        invalidImageFormat: '이미지 형식이 올바르지 않아요.',
        imageTooLarge: '이미지 데이터가 너무 커요.',
        dailyChatLimit: '하루 채팅 한도({limit}회)를 넘었어요.',
        sessionForbidden: '이 대화에 접근할 권한이 없어요.',
        imageUrlTooMany: '이미지 주소가 너무 많아요.',
        imageUrlFetchFailed: '이미지 주소에서 이미지를 가져오지 못했어요.',
        imageUrlUnsupported: '지원하지 않는 이미지 주소 형식이에요.',
    },
    en: {
        messageRequired: 'Please enter a message.',
        tooManyImages: 'You can attach up to {max} images.',
        tooManyFiles: 'You can attach up to {max} files.',
        invalidImageFormat: 'The image format is invalid.',
        imageTooLarge: 'The image data is too large.',
        dailyChatLimit: 'You have reached the daily chat limit ({limit} per day).',
        sessionForbidden: 'You do not have access to this conversation.',
        imageUrlTooMany: 'Too many image URLs.',
        imageUrlFetchFailed: 'Could not fetch the image from the URL.',
        imageUrlUnsupported: 'This image URL format is not supported.',
    },
    ja: {
        messageRequired: 'メッセージを入力してください。',
        tooManyImages: '画像は最大{max}枚まで添付できます。',
        tooManyFiles: 'ファイルは最大{max}個まで添付できます。',
        invalidImageFormat: '画像の形式が正しくありません。',
        imageTooLarge: '画像データが大きすぎます。',
        dailyChatLimit: '1日のチャット上限（1日{limit}回）を超えました。',
        sessionForbidden: 'この会話にアクセスする権限がありません。',
        imageUrlTooMany: '画像URLが多すぎます。',
        imageUrlFetchFailed: '画像URLから画像を取得できませんでした。',
        imageUrlUnsupported: 'この画像URLの形式には対応していません。',
    },
    zh: {
        messageRequired: '请输入消息。',
        tooManyImages: '最多可附加{max}张图片。',
        tooManyFiles: '最多可附加{max}个文件。',
        invalidImageFormat: '图片格式不正确。',
        imageTooLarge: '图片数据过大。',
        dailyChatLimit: '已超出每日聊天次数上限（每天{limit}次）。',
        sessionForbidden: '您无权访问此对话。',
        imageUrlTooMany: '图片网址过多。',
        imageUrlFetchFailed: '无法从网址获取图片。',
        imageUrlUnsupported: '不支持此图片网址格式。',
    },
    es: {
        messageRequired: 'Escriba un mensaje.',
        tooManyImages: 'Puede adjuntar hasta {max} imágenes.',
        tooManyFiles: 'Puede adjuntar hasta {max} archivos.',
        invalidImageFormat: 'El formato de la imagen no es válido.',
        imageTooLarge: 'Los datos de la imagen son demasiado grandes.',
        dailyChatLimit: 'Ha superado el límite diario de chat ({limit} al día).',
        sessionForbidden: 'No tiene acceso a esta conversación.',
        imageUrlTooMany: 'Hay demasiadas URL de imágenes.',
        imageUrlFetchFailed: 'No se pudo obtener la imagen de la URL.',
        imageUrlUnsupported: 'Este formato de URL de imagen no es compatible.',
    },
    de: {
        messageRequired: 'Bitte geben Sie eine Nachricht ein.',
        tooManyImages: 'Sie können bis zu {max} Bilder anhängen.',
        tooManyFiles: 'Sie können bis zu {max} Dateien anhängen.',
        invalidImageFormat: 'Das Bildformat ist ungültig.',
        imageTooLarge: 'Die Bilddaten sind zu groß.',
        dailyChatLimit: 'Sie haben das tägliche Chat-Limit überschritten ({limit} pro Tag).',
        sessionForbidden: 'Sie haben keinen Zugriff auf diese Unterhaltung.',
        imageUrlTooMany: 'Zu viele Bild-URLs.',
        imageUrlFetchFailed: 'Das Bild konnte nicht von der URL abgerufen werden.',
        imageUrlUnsupported: 'Dieses Bild-URL-Format wird nicht unterstützt.',
    },
    fr: {
        messageRequired: 'Veuillez saisir un message.',
        tooManyImages: 'Vous pouvez joindre jusqu\'à {max} images.',
        tooManyFiles: 'Vous pouvez joindre jusqu\'à {max} fichiers.',
        invalidImageFormat: 'Le format de l\'image n\'est pas valide.',
        imageTooLarge: 'Les données de l\'image sont trop volumineuses.',
        dailyChatLimit: 'Vous avez dépassé la limite quotidienne de messages ({limit} par jour).',
        sessionForbidden: 'Vous n\'avez pas accès à cette conversation.',
        imageUrlTooMany: 'Trop d\'URL d\'images.',
        imageUrlFetchFailed: 'Impossible de récupérer l\'image depuis l\'URL.',
        imageUrlUnsupported: 'Ce format d\'URL d\'image n\'est pas pris en charge.',
    },
};

/**
 * 사용자 사용량 한도 초과(WS errorType `quota_exceeded`) 안내 — 한도 종류·사용량(단위)·다시 시도할 수 있는 시점.
 * 자리표시자: template 의 {exceeded}·{usage}·{retryAfter}, 사용량의 {used}·{limit}, retryAfter 의 {duration}.
 * 숫자·통화·기간(분/시간/일)은 locale 로 Intl 서식을 맞춘다 — 기간 단위 낱말은 Intl 이 언어별로 붙인다.
 */
export interface QuotaExceededLocale {
    /** Intl 서식 로케일 */
    locale: string;
    /** 한 문장 — {exceeded} ({usage}). {retryAfter} 의 언어별 어순·문장부호 */
    template: string;
    /** 한도 종류별 문장 — 영문 키(hourly 등)를 그대로 내지 않는다 */
    exceeded: Record<QuotaType, string>;
    /** 토큰 한도의 사용량 */
    tokenUsage: string;
    /** 비용 예산의 사용량 — {used}·{limit} 은 통화 서식 */
    costUsage: string;
    /** retryAfter 가 있을 때만 붙는다 */
    retryAfter: string;
}

export const WS_QUOTA_EXCEEDED_MESSAGES: Record<string, QuotaExceededLocale> = {
    ko: {
        locale: 'ko-KR',
        template: '{exceeded} ({usage}). {retryAfter}',
        exceeded: {
            hourly: '시간당 토큰 사용 한도를 초과했어요',
            weekly: '주간 토큰 사용 한도를 초과했어요',
            both: '시간당·주간 토큰 사용 한도를 초과했어요',
            org_monthly: '조직의 월간 토큰 예산을 초과했어요',
            cost_monthly: '월간 비용 예산을 초과했어요',
            org_cost_monthly: '조직의 월간 비용 예산을 초과했어요',
        },
        tokenUsage: '{used} / {limit} 토큰',
        costUsage: '{used} / {limit}',
        retryAfter: '약 {duration} 후 다시 시도할 수 있어요.',
    },
    en: {
        locale: 'en-US',
        template: '{exceeded} ({usage}). {retryAfter}',
        exceeded: {
            hourly: 'You have exceeded your hourly token limit',
            weekly: 'You have exceeded your weekly token limit',
            both: 'You have exceeded your hourly and weekly token limits',
            org_monthly: 'Your organization\'s monthly token budget has been exceeded',
            cost_monthly: 'You have exceeded your monthly cost budget',
            org_cost_monthly: 'Your organization\'s monthly cost budget has been exceeded',
        },
        tokenUsage: '{used} / {limit} tokens',
        costUsage: '{used} / {limit}',
        retryAfter: 'You can try again in about {duration}.',
    },
    ja: {
        locale: 'ja-JP',
        template: '{exceeded}（{usage}）。{retryAfter}',
        exceeded: {
            hourly: '1時間あたりのトークン使用上限を超えました',
            weekly: '週間のトークン使用上限を超えました',
            both: '1時間あたり・週間のトークン使用上限を超えました',
            org_monthly: '組織の月間トークン予算を超えました',
            cost_monthly: '月間の費用予算を超えました',
            org_cost_monthly: '組織の月間費用予算を超えました',
        },
        tokenUsage: '{used} / {limit} トークン',
        costUsage: '{used} / {limit}',
        retryAfter: '約{duration}後に再試行できます。',
    },
    zh: {
        locale: 'zh-CN',
        template: '{exceeded}（{usage}）。{retryAfter}',
        exceeded: {
            hourly: '已超出每小时令牌使用上限',
            weekly: '已超出每周令牌使用上限',
            both: '已超出每小时及每周令牌使用上限',
            org_monthly: '已超出组织的每月令牌预算',
            cost_monthly: '已超出每月费用预算',
            org_cost_monthly: '已超出组织的每月费用预算',
        },
        tokenUsage: '{used} / {limit} 令牌',
        costUsage: '{used} / {limit}',
        retryAfter: '约{duration}后可重试。',
    },
    es: {
        locale: 'es-ES',
        template: '{exceeded} ({usage}). {retryAfter}',
        exceeded: {
            hourly: 'Ha superado su límite de tokens por hora',
            weekly: 'Ha superado su límite semanal de tokens',
            both: 'Ha superado sus límites de tokens por hora y semanal',
            org_monthly: 'Se ha superado el presupuesto mensual de tokens de su organización',
            cost_monthly: 'Ha superado su presupuesto mensual de costes',
            org_cost_monthly: 'Se ha superado el presupuesto mensual de costes de su organización',
        },
        tokenUsage: '{used} / {limit} tokens',
        costUsage: '{used} / {limit}',
        retryAfter: 'Podrá volver a intentarlo en aproximadamente {duration}.',
    },
    de: {
        locale: 'de-DE',
        template: '{exceeded} ({usage}). {retryAfter}',
        exceeded: {
            hourly: 'Ihr stündliches Token-Limit wurde überschritten',
            weekly: 'Ihr wöchentliches Token-Limit wurde überschritten',
            both: 'Ihr stündliches und wöchentliches Token-Limit wurden überschritten',
            org_monthly: 'Das monatliche Token-Budget Ihrer Organisation wurde überschritten',
            cost_monthly: 'Ihr monatliches Kostenbudget wurde überschritten',
            org_cost_monthly: 'Das monatliche Kostenbudget Ihrer Organisation wurde überschritten',
        },
        tokenUsage: '{used} / {limit} Token',
        costUsage: '{used} / {limit}',
        // "in etwa 2 Tage" 는 격이 틀리므로(Tagen) 주격으로 끝나는 문형을 쓴다
        retryAfter: 'Wartezeit bis zum nächsten Versuch: etwa {duration}.',
    },
    fr: {
        locale: 'fr-FR',
        template: '{exceeded} ({usage}). {retryAfter}',
        exceeded: {
            hourly: 'Vous avez dépassé votre limite horaire de jetons',
            weekly: 'Vous avez dépassé votre limite hebdomadaire de jetons',
            both: 'Vous avez dépassé vos limites horaire et hebdomadaire de jetons',
            org_monthly: 'Le budget mensuel de jetons de votre organisation a été dépassé',
            cost_monthly: 'Vous avez dépassé votre budget mensuel de coûts',
            org_cost_monthly: 'Le budget mensuel de coûts de votre organisation a été dépassé',
        },
        tokenUsage: '{used} / {limit} jetons',
        costUsage: '{used} / {limit}',
        retryAfter: 'Vous pourrez réessayer dans environ {duration}.',
    },
};

// 외부 provider(Anthropic/OpenRouter 등) ProviderError 다국어 메시지
// raw upstream 메시지를 그대로 노출하면 stack/credential 누출 위험 → 코드별 사전 정의 텍스트만 전달
export const WS_PROVIDER_ERROR_MESSAGES: Record<string, Record<ProviderErrorCode, string>> = {
    ko: {
        GUEST_NOT_ALLOWED: '이 모델은 로그인이 필요해요. 로그인한 뒤 다시 시도해 주세요.',
        MISSING_API_KEY: '외부 LLM 제공자의 API 키가 설정되지 않았어요. 관리자에게 문의하거나 다른 모델을 선택해 주세요.',
        API_KEY_DISABLED: '이 모델의 외부 LLM 제공자 API 키가 꺼져 있어요. 설정 → 외부 API 키에서 켜거나 다른 모델을 선택해 주세요.',
        INVALID_API_KEY: '외부 LLM 제공자의 API 키 인증에 실패했어요. 관리자에게 문의해 주세요.',
        QUOTA_EXCEEDED: '외부 LLM 제공자의 사용량 한도를 초과했어요. 잠시 후 다시 시도하거나 다른 모델을 선택해 주세요.',
        INSUFFICIENT_CREDIT: '외부 LLM 제공자의 잔액이 부족해요. 관리자에게 문의하거나 다른 모델을 선택해 주세요.',
        SUBSCRIPTION_REQUIRED: '이 모델은 해당 제공자의 유료 구독(상위 플랜)이 필요해요. 다른 모델을 선택하거나 제공자 사이트에서 플랜을 업그레이드해 주세요.',
        MODEL_ACCESS_RESTRICTED: '이 모델은 제공자 정책상 이 호출 경로(일반 채팅 API)에서 사용할 수 없어요. 다른 모델을 선택해 주세요.',
        MODEL_NOT_FOUND: '선택한 모델을 외부 LLM 제공자에서 찾을 수 없어요. 모델 목록을 새로고침하거나 다른 모델을 선택해 주세요.',
        NOT_SUPPORTED: '선택한 모델이 이 기능을 지원하지 않아요. 다른 모델을 시도해 주세요.',
        UPSTREAM_ERROR: '외부 LLM 제공자에서 일시적인 오류가 발생했어요. 잠시 후 다시 시도해 주세요.',
        UPSTREAM_TIMEOUT: '선택한 모델이 오랫동안 응답하지 않아 중단했어요. 다시 시도하거나 다른 모델을 선택해 주세요.',
        CONTEXT_TOO_LARGE: '입력이 모델의 최대 길이를 초과했어요. 첨부 파일을 줄이거나 대화를 새로 시작한 뒤 다시 시도해 주세요.',
        INVALID_MODEL_ID: '모델 식별자 형식이 올바르지 않아요. 모델 목록에서 다시 선택해 주세요.',
    },
    en: {
        GUEST_NOT_ALLOWED: 'This model requires authentication. Please log in and try again.',
        MISSING_API_KEY: 'The API key for the external LLM provider is not configured. Please contact your administrator or select a different model.',
        API_KEY_DISABLED: 'The API key for this model\'s external LLM provider is turned off. Turn it on under Settings → External API keys, or select a different model.',
        INVALID_API_KEY: 'Authentication with the external LLM provider failed. Please contact your administrator.',
        QUOTA_EXCEEDED: 'The usage limit for the external LLM provider has been exceeded. Please try again later or select a different model.',
        INSUFFICIENT_CREDIT: 'The external LLM provider has insufficient credit. Please contact your administrator or select a different model.',
        SUBSCRIPTION_REQUIRED: 'This model requires a paid subscription (higher plan) at the provider. Please select a different model or upgrade your plan on the provider\'s site.',
        MODEL_ACCESS_RESTRICTED: 'This model is not available through this access path (general chat API) due to the provider\'s policy. Please select a different model.',
        MODEL_NOT_FOUND: 'The selected model was not found at the external LLM provider. Please refresh the model list or select a different model.',
        NOT_SUPPORTED: 'The selected model does not support this feature. Please try a different model.',
        UPSTREAM_ERROR: 'A temporary error occurred at the external LLM provider. Please try again later.',
        UPSTREAM_TIMEOUT: 'The selected model stopped responding for too long, so the request was stopped. Please try again or select a different model.',
        CONTEXT_TOO_LARGE: 'The input exceeds the model context limit. Reduce attachments or start a new conversation, then try again.',
        INVALID_MODEL_ID: 'The model identifier format is invalid. Please reselect from the model list.',
    },
    ja: {
        GUEST_NOT_ALLOWED: 'このモデルはログインが必要です。ログイン後に再度お試しください。',
        MISSING_API_KEY: '外部LLMプロバイダーのAPIキーが設定されていません。管理者にお問い合わせいただくか、別のモデルを選択してください。',
        API_KEY_DISABLED: 'このモデルの外部LLMプロバイダーのAPIキーがオフになっています。設定 → 外部 API キーでオンにするか、別のモデルを選択してください。',
        INVALID_API_KEY: '外部LLMプロバイダーのAPIキー認証に失敗しました。管理者にお問い合わせください。',
        QUOTA_EXCEEDED: '外部LLMプロバイダーの使用上限を超過しました。しばらくしてから再度お試しいただくか、別のモデルを選択してください。',
        INSUFFICIENT_CREDIT: '外部LLMプロバイダーの残高が不足しています。管理者にお問い合わせいただくか、別のモデルを選択してください。',
        SUBSCRIPTION_REQUIRED: 'このモデルはプロバイダーの有料サブスクリプション（上位プラン）が必要です。別のモデルを選択するか、プロバイダーのサイトでプランをアップグレードしてください。',
        MODEL_ACCESS_RESTRICTED: 'このモデルはプロバイダーのポリシーにより、この呼び出し経路（一般チャットAPI）では利用できません。別のモデルを選択してください。',
        MODEL_NOT_FOUND: '選択したモデルが外部LLMプロバイダーで見つかりません。モデル一覧を更新するか、別のモデルを選択してください。',
        NOT_SUPPORTED: '選択したモデルはこの機能をサポートしていません。別のモデルをお試しください。',
        UPSTREAM_ERROR: '外部LLMプロバイダーで一時的なエラーが発生しました。しばらくしてから再度お試しください。',
        UPSTREAM_TIMEOUT: '選択したモデルが長時間応答しなかったため中断しました。再度お試しいただくか、別のモデルを選択してください。',
        CONTEXT_TOO_LARGE: '入力がモデルの最大長を超えました。添付を減らすか、新しい会話を開始してから再度お試しください。',
        INVALID_MODEL_ID: 'モデル識別子の形式が正しくありません。モデル一覧から再選択してください。',
    },
    zh: {
        GUEST_NOT_ALLOWED: '此模型需要登录。请登录后重试。',
        MISSING_API_KEY: '未配置外部LLM提供商的API密钥。请联系管理员或选择其他模型。',
        API_KEY_DISABLED: '此模型的外部LLM提供商API密钥已关闭。请在 设置 → 外部 API 密钥 中开启，或选择其他模型。',
        INVALID_API_KEY: '外部LLM提供商的API密钥认证失败。请联系管理员。',
        QUOTA_EXCEEDED: '已超过外部LLM提供商的使用限制。请稍后重试或选择其他模型。',
        INSUFFICIENT_CREDIT: '外部LLM提供商的余额不足。请联系管理员或选择其他模型。',
        SUBSCRIPTION_REQUIRED: '此模型需要该提供商的付费订阅（更高套餐）。请选择其他模型，或在提供商网站升级套餐。',
        MODEL_ACCESS_RESTRICTED: '根据提供商政策，此模型无法通过当前调用路径（通用聊天 API）使用。请选择其他模型。',
        MODEL_NOT_FOUND: '外部LLM提供商找不到所选模型。请刷新模型列表或选择其他模型。',
        NOT_SUPPORTED: '所选模型不支持此功能。请尝试其他模型。',
        UPSTREAM_ERROR: '外部LLM提供商发生临时错误。请稍后重试。',
        UPSTREAM_TIMEOUT: '所选模型长时间没有响应,已中止。请重试或选择其他模型。',
        CONTEXT_TOO_LARGE: '输入超出模型的最大长度。请减少附件或开始新对话后重试。',
        INVALID_MODEL_ID: '模型标识符格式无效。请从模型列表中重新选择。',
    },
    es: {
        GUEST_NOT_ALLOWED: 'Este modelo requiere autenticación. Por favor, inicie sesión e inténtelo de nuevo.',
        MISSING_API_KEY: 'La clave API del proveedor LLM externo no está configurada. Por favor, contacte al administrador o seleccione un modelo diferente.',
        API_KEY_DISABLED: 'La clave API del proveedor LLM externo de este modelo está desactivada. Actívela en Configuración → Claves API externas o seleccione un modelo diferente.',
        INVALID_API_KEY: 'La autenticación con el proveedor LLM externo falló. Por favor, contacte al administrador.',
        QUOTA_EXCEEDED: 'Se ha superado el límite de uso del proveedor LLM externo. Por favor, inténtelo más tarde o seleccione un modelo diferente.',
        INSUFFICIENT_CREDIT: 'El proveedor LLM externo tiene saldo insuficiente. Por favor, contacte al administrador o seleccione un modelo diferente.',
        SUBSCRIPTION_REQUIRED: 'Este modelo requiere una suscripción de pago (plan superior) en el proveedor. Por favor, seleccione un modelo diferente o actualice su plan en el sitio del proveedor.',
        MODEL_ACCESS_RESTRICTED: 'Este modelo no está disponible a través de esta vía de acceso (API de chat general) por la política del proveedor. Por favor, seleccione un modelo diferente.',
        MODEL_NOT_FOUND: 'El modelo seleccionado no se encontró en el proveedor LLM externo. Por favor, actualice la lista de modelos o seleccione un modelo diferente.',
        NOT_SUPPORTED: 'El modelo seleccionado no admite esta función. Por favor, pruebe un modelo diferente.',
        UPSTREAM_ERROR: 'Se produjo un error temporal en el proveedor LLM externo. Por favor, inténtelo de nuevo más tarde.',
        UPSTREAM_TIMEOUT: 'El modelo seleccionado no respondió durante demasiado tiempo y se detuvo la solicitud. Inténtelo de nuevo o seleccione otro modelo.',
        CONTEXT_TOO_LARGE: 'La entrada supera el límite de contexto del modelo. Reduzca los archivos adjuntos o inicie una nueva conversación e inténtelo de nuevo.',
        INVALID_MODEL_ID: 'El formato del identificador del modelo no es válido. Por favor, vuelva a seleccionar de la lista de modelos.',
    },
    de: {
        GUEST_NOT_ALLOWED: 'Dieses Modell erfordert eine Anmeldung. Bitte melden Sie sich an und versuchen Sie es erneut.',
        MISSING_API_KEY: 'Der API-Schlüssel des externen LLM-Anbieters ist nicht konfiguriert. Bitte wenden Sie sich an den Administrator oder wählen Sie ein anderes Modell.',
        API_KEY_DISABLED: 'Der API-Schlüssel des externen LLM-Anbieters für dieses Modell ist ausgeschaltet. Schalten Sie ihn unter Einstellungen → Externe API-Schlüssel ein oder wählen Sie ein anderes Modell.',
        INVALID_API_KEY: 'Die Authentifizierung beim externen LLM-Anbieter ist fehlgeschlagen. Bitte wenden Sie sich an den Administrator.',
        QUOTA_EXCEEDED: 'Das Nutzungslimit des externen LLM-Anbieters wurde überschritten. Bitte versuchen Sie es später erneut oder wählen Sie ein anderes Modell.',
        INSUFFICIENT_CREDIT: 'Der externe LLM-Anbieter verfügt über unzureichendes Guthaben. Bitte wenden Sie sich an den Administrator oder wählen Sie ein anderes Modell.',
        SUBSCRIPTION_REQUIRED: 'Dieses Modell erfordert ein kostenpflichtiges Abonnement (höherer Tarif) beim Anbieter. Bitte wählen Sie ein anderes Modell oder upgraden Sie Ihren Tarif auf der Anbieterseite.',
        MODEL_ACCESS_RESTRICTED: 'Dieses Modell ist gemäß der Richtlinie des Anbieters über diesen Zugriffsweg (allgemeine Chat-API) nicht verfügbar. Bitte wählen Sie ein anderes Modell.',
        MODEL_NOT_FOUND: 'Das ausgewählte Modell wurde beim externen LLM-Anbieter nicht gefunden. Bitte aktualisieren Sie die Modellliste oder wählen Sie ein anderes Modell.',
        NOT_SUPPORTED: 'Das ausgewählte Modell unterstützt diese Funktion nicht. Bitte versuchen Sie ein anderes Modell.',
        UPSTREAM_ERROR: 'Beim externen LLM-Anbieter ist ein vorübergehender Fehler aufgetreten. Bitte versuchen Sie es später erneut.',
        UPSTREAM_TIMEOUT: 'Das ausgewählte Modell hat zu lange nicht geantwortet, daher wurde die Anfrage abgebrochen. Bitte versuchen Sie es erneut oder wählen Sie ein anderes Modell.',
        CONTEXT_TOO_LARGE: 'Die Eingabe überschreitet das Kontextlimit des Modells. Reduzieren Sie die Anhänge oder starten Sie eine neue Unterhaltung und versuchen Sie es erneut.',
        INVALID_MODEL_ID: 'Das Format der Modellkennung ist ungültig. Bitte wählen Sie aus der Modellliste neu aus.',
    },
    fr: {
        GUEST_NOT_ALLOWED: 'Ce modèle nécessite une authentification. Veuillez vous connecter et réessayer.',
        MISSING_API_KEY: 'La clé API du fournisseur LLM externe n\'est pas configurée. Veuillez contacter l\'administrateur ou sélectionner un autre modèle.',
        API_KEY_DISABLED: 'La clé API du fournisseur LLM externe de ce modèle est désactivée. Activez-la dans Paramètres → Clés API externes ou sélectionnez un autre modèle.',
        INVALID_API_KEY: 'L\'authentification auprès du fournisseur LLM externe a échoué. Veuillez contacter l\'administrateur.',
        QUOTA_EXCEEDED: 'La limite d\'utilisation du fournisseur LLM externe a été dépassée. Veuillez réessayer plus tard ou sélectionner un autre modèle.',
        INSUFFICIENT_CREDIT: 'Le fournisseur LLM externe dispose d\'un crédit insuffisant. Veuillez contacter l\'administrateur ou sélectionner un autre modèle.',
        SUBSCRIPTION_REQUIRED: 'Ce modèle nécessite un abonnement payant (offre supérieure) chez le fournisseur. Veuillez sélectionner un autre modèle ou mettre à niveau votre offre sur le site du fournisseur.',
        MODEL_ACCESS_RESTRICTED: 'Ce modèle n\'est pas disponible via ce chemin d\'accès (API de chat générale) en raison de la politique du fournisseur. Veuillez sélectionner un autre modèle.',
        MODEL_NOT_FOUND: 'Le modèle sélectionné est introuvable chez le fournisseur LLM externe. Veuillez actualiser la liste des modèles ou sélectionner un autre modèle.',
        NOT_SUPPORTED: 'Le modèle sélectionné ne prend pas en charge cette fonctionnalité. Veuillez essayer un autre modèle.',
        UPSTREAM_ERROR: 'Une erreur temporaire s\'est produite chez le fournisseur LLM externe. Veuillez réessayer plus tard.',
        UPSTREAM_TIMEOUT: 'Le modèle sélectionné n\'a pas répondu pendant trop longtemps, la requête a donc été interrompue. Veuillez réessayer ou choisir un autre modèle.',
        CONTEXT_TOO_LARGE: 'L\'entrée dépasse la limite de contexte du modèle. Réduisez les pièces jointes ou démarrez une nouvelle conversation, puis réessayez.',
        INVALID_MODEL_ID: 'Le format de l\'identifiant du modèle est invalide. Veuillez resélectionner dans la liste des modèles.',
    },
};

/**
 * 외부 provider 가 요청 자체를 거절한 응답(HTTP 400) — 다시 시도해도 같으므로 "일시적 오류·잠시 후 다시 시도" 안내를 쓰지 않는다.
 * (400 은 로컬로 폴백하지 않아 이 문구가 사용자에게 그대로 보인다.)
 */
export const WS_PROVIDER_REJECTED_MESSAGES: Record<string, string> = {
    ko: '선택한 모델이 이 요청을 처리할 수 없다고 응답했어요. 다시 시도해도 같은 결과이니 다른 모델을 선택하거나 요청 내용을 바꿔 주세요.',
    en: 'The selected model rejected this request. Retrying will give the same result — choose another model or change the request.',
    ja: '選択したモデルがこのリクエストを処理できないと応答しました。再試行しても同じ結果になるため、別のモデルを選ぶかリクエスト内容を変更してください。',
    zh: '所选模型表示无法处理此请求。重试结果相同,请选择其他模型或修改请求内容。',
    es: 'El modelo seleccionado rechazó esta solicitud. Reintentar dará el mismo resultado: elija otro modelo o cambie la solicitud.',
    de: 'Das ausgewählte Modell hat diese Anfrage abgelehnt. Ein erneuter Versuch führt zum selben Ergebnis – wählen Sie ein anderes Modell oder ändern Sie die Anfrage.',
    fr: 'Le modèle sélectionné a rejeté cette requête. Réessayer donnera le même résultat : choisissez un autre modèle ou modifiez la requête.',
};

/**
 * 언어 코드로 템플릿 맵에서 값을 조회 — 미지원 언어는 en, 그것도 없으면 첫 항목 fallback.
 * 언어 코드는 클라이언트가 보낸 검증 안 된 문자열일 수 있다(WS 설정 언어) — 맵의 자기 키일 때만 쓴다
 * (`toString`·`constructor`·`__proto__` 같은 프로토타입 키는 모르는 언어처럼 en).
 */
export function getLocalizedTemplate<T>(map: Record<string, T>, lang: string): T {
    const own = Object.prototype.hasOwnProperty.call(map, lang) ? map[lang] : undefined;
    return own || map['en'] || Object.values(map)[0];
}

/**
 * WS 오류 안내의 언어 — 클라이언트가 보낸 화면 언어(`uiLanguage`)에 안내 문구가 있으면 그 언어, 없거나 모르는 값이면 답변 언어.
 * 답변 언어(설정 `language`·메시지 감지)는 바꾸지 않는다. 화면에 그리는 오류 안내만 화면 언어를 따른다.
 */
export function resolveNoticeLanguage(uiLanguage: unknown, userLang: string): string {
    if (typeof uiLanguage !== 'string') return userLang;
    const lang = uiLanguage.trim();
    return Object.prototype.hasOwnProperty.call(WS_ERROR_MESSAGES, lang) ? lang : userLang;
}

/** 외부 provider 오류의 사용자 안내 — 코드별 문구, 단 요청이 거절된 400(UPSTREAM_ERROR + status 400)은 거절 안내 */
export function providerErrorMessage(lang: string, code: ProviderErrorCode, status?: number): string {
    if (code === 'UPSTREAM_ERROR' && status === 400) return getLocalizedTemplate(WS_PROVIDER_REJECTED_MESSAGES, lang);
    return getLocalizedTemplate(WS_PROVIDER_ERROR_MESSAGES, lang)[code];
}

/** 비용 예산 표시 — 원장 단위(USD micros)를 USD 통화 서식으로 */
const USD_MICROS_PER_USD = 1_000_000;
const COST_CURRENCY = 'USD';
/** 재시도 시점 표시 단위 — 큰 단위부터, 그 단위로 1 이상이면 그 단위로 반올림 */
const RETRY_DURATION_UNITS = [['day', 86_400], ['hour', 3_600], ['minute', 60]] as const;

function fillTemplate(template: string, vars: Record<string, string>): string {
    return Object.entries(vars).reduce((text, [key, value]) => text.replaceAll(`{${key}}`, value), template);
}

/** 처리 전 거절 안내 — lang 은 오류 안내 언어(`resolveNoticeLanguage` 결과), vars 는 {max}·{limit} 자리의 숫자 */
export function requestErrorMessage(lang: string, key: WsRequestErrorKey, vars: Record<string, number> = {}): string {
    const values = Object.fromEntries(Object.entries(vars).map(([name, n]) => [name, String(n)]));
    return fillTemplate(getLocalizedTemplate(WS_REQUEST_ERROR_MESSAGES, lang)[key], values);
}

function formatRetryDuration(seconds: number, locale: string): string {
    const [unit, size] = RETRY_DURATION_UNITS.find(([, s]) => seconds >= s) ?? RETRY_DURATION_UNITS[RETRY_DURATION_UNITS.length - 1];
    const value = Math.max(1, Math.round(seconds / size));
    return new Intl.NumberFormat(locale, { style: 'unit', unit, unitDisplay: 'long' }).format(value);
}

/** 사용량 한도 초과 안내 — 한도 종류 문장 + 사용량(토큰 수 또는 비용) + retryAfter 가 있으면 다시 시도할 수 있는 시점 */
export function quotaExceededMessage(lang: string, quota: { quotaType: QuotaType; used: number; limit: number; retryAfterSeconds?: number }): string {
    const t = getLocalizedTemplate(WS_QUOTA_EXCEEDED_MESSAGES, lang);
    const isCost = QUOTA_TYPE_UNIT[quota.quotaType] === 'usd_micros';
    const number = isCost
        ? new Intl.NumberFormat(t.locale, { style: 'currency', currency: COST_CURRENCY })
        : new Intl.NumberFormat(t.locale);
    const show = (n: number): string => number.format(isCost ? n / USD_MICROS_PER_USD : n);
    const usage = fillTemplate(isCost ? t.costUsage : t.tokenUsage, { used: show(quota.used), limit: show(quota.limit) });
    const retryAfter = quota.retryAfterSeconds && quota.retryAfterSeconds > 0
        ? fillTemplate(t.retryAfter, { duration: formatRetryDuration(quota.retryAfterSeconds, t.locale) })
        : '';
    return fillTemplate(t.template, { exceeded: t.exceeded[quota.quotaType], usage, retryAfter }).trim();
}
