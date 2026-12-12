/**
 * deep-research add-on — 채팅 모드 (2026-09-19). 자율 다단계 리서치로 종합 보고서를 만든다.
 * 종전 ChatService.processMessageWithDeepResearch 의 본문이다.
 *
 * @module addons/deep-research/chat-mode
 */
import type { ChatModeExtension } from '../../services/chat-service/chat-modes';
import { formatResearchResult } from './format';
import type { ResearchProgress } from './service';
import { DeepResearchStrategy } from './strategy';

const strategy = new DeepResearchStrategy();

export const deepResearchChatMode: ChatModeExtension = {
    id: 'deep-research',
    label: 'DeepResearch',
    availableOverRest: false,
    // REST /api/research 와 같은 역할 배정을 먼저 따른다(외부로 해석될 때만).
    modelRole: 'research',
    // 리서치 파이프라인은 message 만 쓴다 — 자체 검색·스크래핑이 URL 을 다루고 첨부 컨텍스트는 소비하지 않는다.
    // 첨부는 무음 폐기 대신 명시 거부한다(첨부가 반영된 것처럼 보이는 UX 기만 방지, 2026-06-13).
    inputPolicy: {
        pdfVision: false,
        urlPreanalysis: false,
        reuseAttachContext: false,
        // 언어별 — WS 오류 안내 언어로 고른다(2026-12-05). ko 는 해요체(2026-12-13, 채팅 오류 안내와 같은 말투)
        rejectFileAttachmentsMessages: {
            ko: '딥 리서치 모드에서는 파일 첨부를 지원하지 않아요. 첨부를 제거하거나 일반 채팅으로 질문해 주세요.',
            en: 'Deep research mode does not support file attachments. Remove the attachments or ask in a regular chat.',
            ja: 'ディープリサーチモードではファイルの添付に対応していません。添付を外すか、通常のチャットで質問してください。',
            zh: '深度研究模式不支持文件附件。请移除附件，或在普通聊天中提问。',
            es: 'El modo de investigación profunda no admite archivos adjuntos. Quite los adjuntos o pregunte en un chat normal.',
            de: 'Der Deep-Research-Modus unterstützt keine Dateianhänge. Entfernen Sie die Anhänge oder stellen Sie die Frage in einem normalen Chat.',
            fr: 'Le mode de recherche approfondie ne prend pas en charge les pièces jointes. Retirez-les ou posez votre question dans un chat normal.',
        },
    },

    // 다출처 수집 도구를 쓰려는 모델에게, 다단계 리서치는 이 모드가 맡는다는 것을 알린다
    relatedToolHints: { research_topic: ' 심층 다단계 리서치가 필요하면 deep research 모드를 사용하세요.' },

    async run({ req, client, onToken, onProgress }) {
        const result = await strategy.execute({
            req,
            client,
            onProgress: onProgress as ((progress: ResearchProgress) => void) | undefined,
            formatResearchResult: (researchResult) => formatResearchResult(researchResult),
            onToken,
        });
        return result.response;
    },
};
