/**
 * WS 연결 단계 오류 안내 — chat 요청보다 먼저(또는 chat 과 상관없이) 나가는 error 이벤트의 문구(2026-12-05).
 *
 * 언어는 연결마다 하나다: 연결 주소 쿼리 `?uiLanguage=`(@openmake/config WS_CONNECT_QUERY)로 정하고,
 * chat 요청이 서버에 문구가 있는 uiLanguage 를 실어 오면 그 값으로 바꾼다(화면 언어 전환 — 웹은 다시 연결하지 않는다).
 * 없거나 모르는 값이면 한국어 — 종전 동작이고, 값을 보내지 않는 클라이언트(iOS·CLI)도 그대로다.
 * ko 는 해요체다(2026-12-13 — 종전 합니다체에서 끝맺음만 바꿈, 채팅 오류 안내와 같은 말투).
 *
 * @module sockets/ws-connection-locales
 */
import { WS_CONNECT_QUERY } from '@openmake/config';
import { getLocalizedTemplate, resolveNoticeLanguage } from './ws-chat-locales';

/** 화면 언어를 모를 때 연결 단계 안내의 언어 — 종전처럼 한국어 */
export const DEFAULT_CONNECTION_NOTICE_LANGUAGE = 'ko';

export type WsConnectionErrorKey =
    | 'originRejected' | 'connectionRateLimited' | 'userConnectionRateLimited' | 'connectionLimitExceeded'
    | 'tokenExpired' | 'messageTooLarge' | 'invalidMessage' | 'messageRateLimited'
    | 'authRefreshFailed' | 'refreshUserMismatch' | 'earlyBufferOverflow' | 'apiKeyScopeDenied';

/** 연결 단계 오류 안내 — 언어 코드는 WS_ERROR_MESSAGES 와 같은 7개 */
export const WS_CONNECTION_ERROR_MESSAGES: Record<string, Record<WsConnectionErrorKey, string>> = {
    ko: {
        originRejected: '허용되지 않은 Origin이에요.',
        connectionRateLimited: '연결 요청이 너무 많아요. 잠시 후 다시 시도해 주세요.',
        userConnectionRateLimited: '사용자 연결 요청 한도를 초과했어요. 잠시 후 다시 시도해 주세요.',
        connectionLimitExceeded: '동시 WebSocket 세션 한도를 초과했어요. 기존 세션을 종료한 뒤 다시 시도해 주세요.',
        tokenExpired: '인증 토큰이 만료됐어요. 다시 로그인해 주세요.',
        messageTooLarge: '메시지가 너무 커요.',
        invalidMessage: '잘못된 메시지 형식이에요.',
        messageRateLimited: '메시지 전송이 너무 빨라요. 잠시 후 다시 시도해 주세요.',
        authRefreshFailed: '인증 갱신에 실패했어요. 다시 로그인해 주세요.',
        refreshUserMismatch: '다른 사용자 토큰으로는 세션을 갱신할 수 없어요.',
        apiKeyScopeDenied: '이 API 키의 스코프로는 할 수 없는 요청이에요. 필요한 스코프의 키를 발급해 주세요.',
        earlyBufferOverflow: '인증이 끝나기 전에 보낸 메시지가 너무 많거나 커요. 연결 후 init 을 받고 다시 보내 주세요.',
    },
    en: {
        originRejected: 'This origin is not allowed.',
        connectionRateLimited: 'Too many connection attempts. Please try again shortly.',
        userConnectionRateLimited: 'You have exceeded the connection request limit for your account. Please try again shortly.',
        connectionLimitExceeded: 'You have reached the limit of concurrent WebSocket sessions. Close an existing session and try again.',
        tokenExpired: 'Your sign-in has expired. Please sign in again.',
        messageTooLarge: 'The message is too large.',
        invalidMessage: 'The message format is invalid.',
        messageRateLimited: 'You are sending messages too quickly. Please try again shortly.',
        authRefreshFailed: 'Failed to refresh your sign-in. Please sign in again.',
        refreshUserMismatch: 'Refreshing the session with another user\'s token is not allowed.',
        apiKeyScopeDenied: 'This API key\'s scope does not allow this request. Create a key with the required scope.',
        earlyBufferOverflow: 'Too many or too large messages were sent before authentication finished. Wait for init after connecting, then send again.',
    },
    ja: {
        originRejected: 'このオリジンは許可されていません。',
        connectionRateLimited: '接続リクエストが多すぎます。しばらくしてからもう一度お試しください。',
        userConnectionRateLimited: 'ユーザーの接続リクエスト上限を超えました。しばらくしてからもう一度お試しください。',
        connectionLimitExceeded: '同時WebSocketセッションの上限を超えました。既存のセッションを終了してからもう一度お試しください。',
        tokenExpired: '認証トークンの有効期限が切れました。もう一度ログインしてください。',
        messageTooLarge: 'メッセージが大きすぎます。',
        invalidMessage: 'メッセージの形式が正しくありません。',
        messageRateLimited: 'メッセージの送信が速すぎます。しばらくしてからもう一度お試しください。',
        authRefreshFailed: '認証の更新に失敗しました。もう一度ログインしてください。',
        refreshUserMismatch: '別のユーザーのトークンでセッションを更新することはできません。',
        apiKeyScopeDenied: 'このAPIキーのスコープでは許可されていないリクエストです。必要なスコープのキーを発行してください。',
        earlyBufferOverflow: '認証が完了する前に送信されたメッセージが多すぎるか、大きすぎます。接続後に init を受け取ってから再送してください。',
    },
    zh: {
        originRejected: '不允许此来源（Origin）。',
        connectionRateLimited: '连接请求过多，请稍后再试。',
        userConnectionRateLimited: '已超出用户连接请求上限，请稍后再试。',
        connectionLimitExceeded: '已超出并发 WebSocket 会话上限。请关闭现有会话后再试。',
        tokenExpired: '认证令牌已过期，请重新登录。',
        messageTooLarge: '消息过大。',
        invalidMessage: '消息格式无效。',
        messageRateLimited: '消息发送过快，请稍后再试。',
        authRefreshFailed: '认证刷新失败，请重新登录。',
        refreshUserMismatch: '不允许使用其他用户的令牌刷新会话。',
        apiKeyScopeDenied: '此 API 密钥的权限范围不允许该请求。请创建具有所需权限范围的密钥。',
        earlyBufferOverflow: '认证完成前发送的消息过多或过大。请在连接后收到 init 再重新发送。',
    },
    es: {
        originRejected: 'Este origen no está permitido.',
        connectionRateLimited: 'Demasiadas solicitudes de conexión. Inténtelo de nuevo en unos momentos.',
        userConnectionRateLimited: 'Ha superado el límite de solicitudes de conexión de su cuenta. Inténtelo de nuevo en unos momentos.',
        connectionLimitExceeded: 'Ha alcanzado el límite de sesiones WebSocket simultáneas. Cierre una sesión existente e inténtelo de nuevo.',
        tokenExpired: 'Su sesión ha caducado. Inicie sesión de nuevo.',
        messageTooLarge: 'El mensaje es demasiado grande.',
        invalidMessage: 'El formato del mensaje no es válido.',
        messageRateLimited: 'Está enviando mensajes demasiado rápido. Inténtelo de nuevo en unos momentos.',
        authRefreshFailed: 'No se pudo renovar la autenticación. Inicie sesión de nuevo.',
        refreshUserMismatch: 'No se permite renovar la sesión con el token de otro usuario.',
        apiKeyScopeDenied: 'El alcance de esta clave de API no permite esta solicitud. Cree una clave con el alcance necesario.',
        earlyBufferOverflow: 'Se enviaron demasiados mensajes, o mensajes demasiado grandes, antes de completar la autenticación. Espere a recibir init tras conectarse y vuelva a enviarlos.',
    },
    de: {
        originRejected: 'Dieser Ursprung ist nicht zulässig.',
        connectionRateLimited: 'Zu viele Verbindungsanfragen. Bitte versuchen Sie es gleich noch einmal.',
        userConnectionRateLimited: 'Das Limit für Verbindungsanfragen Ihres Kontos wurde überschritten. Bitte versuchen Sie es gleich noch einmal.',
        connectionLimitExceeded: 'Das Limit gleichzeitiger WebSocket-Sitzungen ist erreicht. Beenden Sie eine bestehende Sitzung und versuchen Sie es erneut.',
        tokenExpired: 'Ihre Anmeldung ist abgelaufen. Bitte melden Sie sich erneut an.',
        messageTooLarge: 'Die Nachricht ist zu groß.',
        invalidMessage: 'Das Nachrichtenformat ist ungültig.',
        messageRateLimited: 'Sie senden Nachrichten zu schnell. Bitte versuchen Sie es gleich noch einmal.',
        authRefreshFailed: 'Die Anmeldung konnte nicht erneuert werden. Bitte melden Sie sich erneut an.',
        refreshUserMismatch: 'Die Sitzung darf nicht mit dem Token eines anderen Benutzers erneuert werden.',
        apiKeyScopeDenied: 'Der Geltungsbereich dieses API-Schlüssels erlaubt diese Anfrage nicht. Erstellen Sie einen Schlüssel mit dem erforderlichen Geltungsbereich.',
        earlyBufferOverflow: 'Vor Abschluss der Anmeldung wurden zu viele oder zu große Nachrichten gesendet. Warten Sie nach dem Verbinden auf init und senden Sie sie dann erneut.',
    },
    fr: {
        originRejected: 'Cette origine n\'est pas autorisée.',
        connectionRateLimited: 'Trop de demandes de connexion. Veuillez réessayer dans un instant.',
        userConnectionRateLimited: 'Vous avez dépassé la limite de demandes de connexion de votre compte. Veuillez réessayer dans un instant.',
        connectionLimitExceeded: 'Vous avez atteint la limite de sessions WebSocket simultanées. Fermez une session existante et réessayez.',
        tokenExpired: 'Votre connexion a expiré. Veuillez vous reconnecter.',
        messageTooLarge: 'Le message est trop volumineux.',
        invalidMessage: 'Le format du message n\'est pas valide.',
        messageRateLimited: 'Vous envoyez des messages trop rapidement. Veuillez réessayer dans un instant.',
        authRefreshFailed: 'Impossible de renouveler l\'authentification. Veuillez vous reconnecter.',
        refreshUserMismatch: 'Il n\'est pas permis de renouveler la session avec le jeton d\'un autre utilisateur.',
        apiKeyScopeDenied: 'La portée de cette clé API n\'autorise pas cette requête. Créez une clé avec la portée requise.',
        earlyBufferOverflow: 'Trop de messages, ou des messages trop volumineux, ont été envoyés avant la fin de l\'authentification. Attendez init après la connexion, puis renvoyez-les.',
    },
};

/** 연결(upgrade) 요청 주소의 화면 언어 쿼리로 정한 안내 언어 — 없거나 모르는 값이면 한국어 */
export function connectionNoticeLanguage(requestUrl: string | undefined): string {
    const url = requestUrl ?? '';
    const queryStart = url.indexOf('?');
    const value = queryStart >= 0 ? new URLSearchParams(url.slice(queryStart + 1)).get(WS_CONNECT_QUERY.UI_LANGUAGE) : null;
    return resolveNoticeLanguage(value, DEFAULT_CONNECTION_NOTICE_LANGUAGE);
}

/** chat 요청이 실어 온 화면 언어로 연결의 안내 언어를 바꾼다 — 없거나 모르는 값이면 지금 언어 그대로 */
export function nextConnectionNoticeLanguage(current: string | undefined, uiLanguage: unknown): string {
    return resolveNoticeLanguage(uiLanguage, current ?? DEFAULT_CONNECTION_NOTICE_LANGUAGE);
}

/** 연결 단계 오류 안내 문구 — 언어를 아직 정하지 않은 연결이면 한국어 */
export function connectionErrorMessage(lang: string | undefined, key: WsConnectionErrorKey): string {
    return getLocalizedTemplate(WS_CONNECTION_ERROR_MESSAGES, lang ?? DEFAULT_CONNECTION_NOTICE_LANGUAGE)[key];
}

/** 연결 단계 error 이벤트 프레임(직렬화한 것) */
export function connectionErrorFrame(lang: string | undefined, key: WsConnectionErrorKey): string {
    return JSON.stringify({ type: 'error', message: connectionErrorMessage(lang, key) });
}
