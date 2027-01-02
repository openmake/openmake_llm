/**
 * 길이로 끝난 답의 안내문 — 답 끝에 붙고 답과 함께 저장된다. 다음 턴의 모델도 읽으므로 "계속" 이라고 하면 이어 쓸 수 있다.
 *
 * @module prompts/chat-output-limit
 */
import type { CallEnd } from '../llm/call-limits';

const NOTICES: Record<string, Record<CallEnd, string>> = {
    ko: {
        length: '답이 길이 상한에 닿아 여기서 끝났습니다. 이어서 보려면 "계속"이라고 보내 주세요.',
        time_limit: '답이 시간 상한에 닿아 여기서 끝났습니다. 이어서 보려면 "계속"이라고 보내 주세요.',
        repetition: '같은 내용이 되풀이되어 여기서 끝냈습니다. 질문을 나누거나 다시 시도해 주세요.',
    },
    en: {
        length: 'The answer reached the length limit and ended here. Send "continue" to go on.',
        time_limit: 'The answer reached the time limit and ended here. Send "continue" to go on.',
        repetition: 'The answer kept repeating itself, so it was ended here. Try splitting the question or asking again.',
    },
    ja: {
        length: '回答が長さの上限に達したため、ここで終了しました。続きは「続けて」と送信してください。',
        time_limit: '回答が時間の上限に達したため、ここで終了しました。続きは「続けて」と送信してください。',
        repetition: '同じ内容が繰り返されたため、ここで終了しました。質問を分けるか、もう一度お試しください。',
    },
    zh: {
        length: '回答已达到长度上限，在此结束。如需继续，请发送“继续”。',
        time_limit: '回答已达到时间上限，在此结束。如需继续，请发送“继续”。',
        repetition: '内容一直在重复，已在此结束。请拆分问题或重试。',
    },
    es: {
        length: 'La respuesta alcanzó el límite de longitud y terminó aquí. Envía "continúa" para seguir.',
        time_limit: 'La respuesta alcanzó el límite de tiempo y terminó aquí. Envía "continúa" para seguir.',
        repetition: 'La respuesta se repetía, así que terminó aquí. Divide la pregunta o inténtalo de nuevo.',
    },
    de: {
        length: 'Die Antwort hat die Längengrenze erreicht und endet hier. Sende „weiter“, um fortzufahren.',
        time_limit: 'Die Antwort hat die Zeitgrenze erreicht und endet hier. Sende „weiter“, um fortzufahren.',
        repetition: 'Die Antwort hat sich wiederholt und wurde hier beendet. Teile die Frage auf oder versuche es erneut.',
    },
    fr: {
        length: 'La réponse a atteint la limite de longueur et se termine ici. Envoyez « continue » pour poursuivre.',
        time_limit: 'La réponse a atteint la limite de temps et se termine ici. Envoyez « continue » pour poursuivre.',
        repetition: 'La réponse se répétait et a été arrêtée ici. Divisez la question ou réessayez.',
    },
};

/** 사용자 언어의 안내문 — 모르는 언어면 영어 */
export function getOutputLimitNotice(end: CallEnd, langCode: string | undefined): string {
    return (NOTICES[(langCode ?? 'ko').toLowerCase().split('-')[0]] ?? NOTICES.en)[end];
}
