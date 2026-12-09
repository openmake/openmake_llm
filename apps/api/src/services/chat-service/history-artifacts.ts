/**
 * 모델에게 보내는 이력의 아티팩트 펼치기.
 *
 * 저장된 답변에는 아티팩트 본문 대신 `[[artifact:id]]` 표기만 남는다(chat/request-artifacts). 그대로 보내면 ① 모델은 고칠
 * 원본을 보지 못하고 ② 이력에 보이는 표기를 흉내 내 새 `<artifact>` 없이 표기만 낸다 — "막대 색을 바꿔서 다시 만들어줘" 가
 * 이전 버전 칩만 다시 띄우고 끝났다(2026-12-09 운영 라이브. 같은 이력으로 옛·새 아티팩트 가이드 모두 대부분 표기만 냈다).
 *
 * 그래서 아티팩트마다 가장 최근 답변의 표기 하나를 같은 대화의 최신 버전 `<artifact>` 블록으로 바꾼다. 최신 답변부터
 * 상한(`CHAT_HISTORY_ARTIFACT`)까지만 펼치고, 넘치거나 조회에 실패하면 표기를 그대로 둔다(fail-open). 저장본은 바꾸지 않는다.
 *
 * @module services/chat-service/history-artifacts
 */
import { CHAT_HISTORY_ARTIFACT } from '../../config/runtime-limits';
import { getPool } from '../../data/models/unified-database';
import { ArtifactRepository } from '../../data/repositories/artifact-repository';
import { expandArtifactPlaceholders, findArtifactPlaceholderIds } from '../../llm/artifact-parser';
import { createLogger } from '../../utils/logger';
import type { ChatMessageRequest } from '../chat-service-types';

const logger = createLogger('HistoryArtifacts');

/** 펼치는 데 쓰는 아티팩트 최신 버전 행 */
export interface HistoryArtifactRow {
    artifact_id: string;
    kind: string;
    title: string;
    language: string | null;
    content: string;
    user_id?: string | null;
}

export interface HistoryArtifactLimits {
    totalMaxChars: number;
    itemMaxChars: number;
}

type HistoryItem = NonNullable<ChatMessageRequest['history']>[number];

/** 속성 값 안의 큰따옴표는 작은따옴표로 — 태그가 깨지지 않게 */
function attr(v: string): string {
    return v.replace(/"/g, "'");
}

/** 모델이 낸 것과 같은 꼴의 `<artifact>` 블록(llm/artifact-parser 가 읽는 속성 id·kind·title·lang) */
export function artifactBlock(row: HistoryArtifactRow): string {
    const lang = row.language ? ` lang="${attr(row.language)}"` : '';
    return `<artifact id="${attr(row.artifact_id)}" kind="${attr(row.kind)}" title="${attr(row.title)}"${lang}>\n${row.content}\n</artifact>`;
}

/**
 * PURE: 이력의 표기를 펼친다. 최신 답변부터 보며 아티팩트마다 처음 만난(=가장 최근) 표기 하나만 펼치고,
 * 그보다 오래된 같은 표기·상한을 넘는 것·행이 없는 것은 그대로 둔다.
 */
export function expandHistoryArtifacts(
    history: readonly HistoryItem[],
    rows: readonly HistoryArtifactRow[],
    limits: HistoryArtifactLimits,
): { history: HistoryItem[]; expanded: string[]; chars: number } {
    const byId = new Map(rows.map((r) => [r.artifact_id, r]));
    const out = [...history];
    const seen = new Set<string>();
    const expanded: string[] = [];
    let chars = 0;
    for (let i = out.length - 1; i >= 0; i--) {
        const h = out[i];
        if (h.role !== 'assistant' || typeof h.content !== 'string') continue;
        const picked = new Map<string, string>();
        for (const id of findArtifactPlaceholderIds(h.content)) {
            const row = byId.get(id);
            if (!row || seen.has(id)) continue;
            seen.add(id);
            const block = artifactBlock(row);
            if (row.content.length > limits.itemMaxChars || chars + block.length > limits.totalMaxChars) continue;
            picked.set(id, block);
            chars += block.length;
            expanded.push(id);
        }
        if (picked.size === 0) continue;
        const used = new Set<string>();
        const content = expandArtifactPlaceholders(h.content, (id) => {
            if (!picked.has(id) || used.has(id)) return undefined;
            used.add(id);
            return picked.get(id);
        });
        out[i] = { ...h, content };
    }
    return { history: out, expanded, chars };
}

/**
 * 요청의 이력을 펼친 사본을 돌려준다 — 펼칠 것이 없거나 조회에 실패하면 받은 요청 그대로.
 * 다른 사용자의 행은 쓰지 않는다(세션 소유는 앞단이 확인하지만 한 번 더).
 */
export async function withHistoryArtifacts(
    req: ChatMessageRequest,
    deps: { listLatestBySession?: (sessionId: string) => Promise<HistoryArtifactRow[]> } = {},
): Promise<ChatMessageRequest> {
    const history = req.history ?? [];
    if (!req.sessionId || CHAT_HISTORY_ARTIFACT.TOTAL_MAX_CHARS <= 0) return req;
    const hasMarker = history.some((h) => h.role === 'assistant' && typeof h.content === 'string' && findArtifactPlaceholderIds(h.content).length > 0);
    if (!hasMarker) return req;
    try {
        const list = deps.listLatestBySession ?? ((sessionId: string) => new ArtifactRepository(getPool()).listLatestBySession(sessionId));
        const rows = (await list(req.sessionId)).filter((r) => !r.user_id || !req.userId || String(r.user_id) === String(req.userId));
        const result = expandHistoryArtifacts(history, rows, {
            totalMaxChars: CHAT_HISTORY_ARTIFACT.TOTAL_MAX_CHARS,
            itemMaxChars: CHAT_HISTORY_ARTIFACT.ITEM_MAX_CHARS,
        });
        if (result.expanded.length === 0) return req;
        logger.info(`[HistoryArtifacts] 이력 아티팩트 펼침 ${result.expanded.join(', ')} (${result.chars}자)`);
        return { ...req, history: result.history };
    } catch (e) {
        logger.warn(`[HistoryArtifacts] 조회 실패 — 표기 유지: ${e instanceof Error ? e.message : String(e)}`);
        return req;
    }
}
