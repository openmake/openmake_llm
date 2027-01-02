/**
 * ============================================================
 * Artifact Stream Parser — incremental XML 태그 분리
 * ============================================================
 *
 * LLM 토큰 스트림에서 `<artifact id="..." kind="..." title="..." lang="...">`
 * 본문을 incremental 하게 감지·분리. reasoning-tag-parser.ts 와 동일한 철학
 * (vLLM 토큰이 태그 중간에 잘려 도착해도 buffer 로 처리).
 *
 * 콜백 발행 순서:
 *   - outside 본문 토큰   → onContent(delta)
 *   - 시작 태그 감지       → onArtifactStart(info)
 *   - inside 본문 토큰     → onArtifactChunk(id, delta)
 *   - 닫는 태그 감지       → onArtifactEnd(id)
 *
 * 호출 패턴:
 *   const parser = new ArtifactStreamParser({ onContent, onStart, onChunk, onEnd });
 *   for await (const delta of stream) parser.feed(delta);
 *   parser.flush();  // 스트림 종료 시 잔여 buffer 처리
 *
 * 코드 안의 태그는 글이다(2026-12-12): 코드 펜스 · 인라인 코드 안에 예시로 적은 `<artifact …>` 는 아티팩트로 나누지 않고
 * 받은 글 그대로 onContent 로 낸다(판정은 @openmake/config MarkdownCodeTracker — 웹 raw-artifacts 와 같은 단일 출처).
 * 줄의 나머지를 봐야 아는 자리(앞에 닫히지 않은 백틱 묶음 · 백틱 펜스 여는 줄)의 태그는 그 줄이 끝날 때까지 기다린다.
 *
 * @module llm/artifact-parser
 * @see apps/api/src/llm/reasoning-tag-parser.ts (같은 패턴)
 */

import { MarkdownCodeTracker } from '@openmake/config';
import { verifyArtifact, type ArtifactValidation } from './artifact-verifier';

export interface ArtifactInfo {
    id: string;
    kind: string;
    title: string;
    lang: string | null;
}

/** 산출물 결정론 검증 게이트 on/off (기본 ON). 비차단 — 결과는 annotate 만 함. */
const ARTIFACT_VERIFY_ENABLED = process.env.ARTIFACT_VERIFY_ENABLED !== 'false';

export interface ArtifactStreamCallbacks {
    /** 일반 본문 토큰 (artifact 외부) */
    onContent(delta: string): void;
    /** 시작 태그 감지 — id/kind/title 메타 노출 */
    onArtifactStart(info: ArtifactInfo): void;
    /** artifact 본문 토큰 (incremental) */
    onArtifactChunk(id: string, delta: string): void;
    /** 닫는 태그 감지 — 완성 */
    onArtifactEnd(id: string): void;
}

const OPEN_TAG_PATTERN = /<artifact\s+([^>]*)>/i;
const CLOSE_TAG = '</artifact>';
// 잘림 검출: '<', '<a', '<ar', ... '<artifact ' 모두 partial — 다음 청크 기다림.
const OPEN_PREFIX_PATTERN = /<a?r?t?i?f?a?c?t?(\s[^>]*)?$/i;
// 닫는 태그도 '<' 하나부터 partial — 조각이 '<' 바로 뒤에서 끊기면 '<' 를 본문으로 내보내 닫는 태그를 놓쳤다(2026-12-12).
const CLOSE_PREFIX_PATTERN = /<(?:\/a?r?t?i?f?a?c?t?)?$/i;

export interface ArtifactStreamParserOptions {
    /**
     * flush 때 코드 밖 끝에 남은 끊긴 여는 태그 조각(`<artifact id="…" ki`, `<arti`)을 글로 내지 않는다 — 끊긴 답 저장용
     * (stripArtifactMarkup). 기본은 종전처럼 남은 글을 모두 onContent 로 낸다(WS 정상 종료).
     */
    dropCutOpenTagAtEnd?: boolean;
}

export class ArtifactStreamParser {
    private buffer = '';
    private state: 'outside' | 'inside' = 'outside';
    private currentId: string | null = null;
    /** 바깥 글의 코드 영역 — 코드 안의 `<artifact …>` 는 예시 글이다 */
    private readonly code = new MarkdownCodeTracker();
    /** flush 중 — 줄 끝을 기다리던 태그를 답 끝을 줄 끝으로 보고 정한다 */
    private final = false;

    constructor(private readonly cb: ArtifactStreamCallbacks, private readonly options: ArtifactStreamParserOptions = {}) {}

    feed(delta: string): void {
        if (!delta) return;
        this.buffer += delta;
        this.drain();
    }

    /**
     * 스트림 종료 시 호출. 잔여 buffer 를 마저 emit.
     * 닫는 태그 없이 끝난 artifact 도 강제로 onArtifactEnd 발행 (defensive).
     */
    flush(): void {
        this.final = true;
        this.drain();
        if (this.state === 'inside' && this.currentId) {
            if (this.buffer) {
                this.cb.onArtifactChunk(this.currentId, this.buffer);
                this.buffer = '';
            }
            this.cb.onArtifactEnd(this.currentId);
            this.currentId = null;
            this.state = 'outside';
        } else if (this.buffer) {
            this.cb.onContent(this.buffer);
            this.buffer = '';
        }
    }

    private drain(): void {
        while (this.buffer.length > 0) {
            if (this.state === 'outside') {
                if (!this.drainOutside()) return;
            } else {
                if (!this.drainInside()) return;
            }
        }
    }

    /**
     * outside 상태 — `<artifact ...>` 시작 태그 찾기. 못 찾으면 onContent 로 flush.
     * 코드 안의 시작 태그는 글로 지나가고 다음 태그를 찾는다. 줄 끝을 봐야 아는 태그면 기다린다(buffer 는 그 `<` 부터).
     */
    private drainOutside(): boolean {
        let text = '';
        const pass = (s: string) => {
            if (!s) return;
            this.code.advance(s);
            text += s;
        };
        const emit = () => {
            if (text) this.cb.onContent(text);
            text = '';
        };
        for (;;) {
            const m = OPEN_TAG_PATTERN.exec(this.buffer);
            if (!m) {
                const prefixM = OPEN_PREFIX_PATTERN.exec(this.buffer);
                if (this.final) {
                    // 답 끝 — 남은 글을 낸다. 끊긴 여는 태그 조각은 옵션이면 뺀다(코드 안이면 예시 글이라 둔다).
                    const tailAt = prefixM ? prefixM.index : this.buffer.length;
                    pass(this.buffer.slice(0, tailAt));
                    const tail = this.buffer.slice(tailAt);
                    const drop = !!tail && !!this.options.dropCutOpenTagAtEnd && isCutOpenTag(tail) && this.code.check(tail, 0, true) !== 'code';
                    emit();
                    if (tail && !drop) {
                        this.code.advance(tail);
                        this.cb.onContent(tail);
                    }
                    this.buffer = '';
                    return false;
                }
                // 시작 태그 partial (잘림) — 다음 청크 기다림. partial 도 없으면 전체 flush
                const safeEnd = prefixM ? prefixM.index : this.buffer.length;
                pass(this.buffer.slice(0, safeEnd));
                this.buffer = this.buffer.slice(safeEnd);
                emit();
                return false;
            }
            pass(this.buffer.slice(0, m.index));
            this.buffer = this.buffer.slice(m.index);
            const verdict = this.code.check(this.buffer, 0, this.final);
            if (verdict === 'wait') {
                emit();
                return false; // 줄 끝을 기다림
            }
            if (verdict === 'code') {
                // 코드 안 예시 — `<` 를 글로 넘기고 그 뒤에서 다시 찾는다
                pass('<');
                this.buffer = this.buffer.slice(1);
                continue;
            }
            // 시작 태그 발견 — 앞부분 onContent, 태그 자체는 메타 추출 후 inside 전환
            emit();
            const info = parseAttrs(m[1] || '');
            this.cb.onArtifactStart(info);
            this.code.skipBlock();
            this.currentId = info.id;
            this.state = 'inside';
            this.buffer = this.buffer.slice(m[0].length);
            return true;
        }
    }

    /** inside 상태 — `</artifact>` 닫는 태그 찾기. 못 찾으면 chunk 로 발행. */
    private drainInside(): boolean {
        const closeIdx = this.buffer.indexOf(CLOSE_TAG);
        if (closeIdx >= 0) {
            const inner = this.buffer.slice(0, closeIdx);
            if (inner && this.currentId) this.cb.onArtifactChunk(this.currentId, inner);
            if (this.currentId) this.cb.onArtifactEnd(this.currentId);
            this.currentId = null;
            this.state = 'outside';
            this.buffer = this.buffer.slice(closeIdx + CLOSE_TAG.length);
            return true;
        }
        // 닫는 태그 partial — 다음 청크 기다림.
        const prefixM = CLOSE_PREFIX_PATTERN.exec(this.buffer);
        if (prefixM && prefixM.index >= 0) {
            const safeEnd = prefixM.index;
            if (safeEnd > 0 && this.currentId) {
                this.cb.onArtifactChunk(this.currentId, this.buffer.slice(0, safeEnd));
            }
            this.buffer = this.buffer.slice(safeEnd);
            return false; // 더 기다림
        }
        // partial 도 없으면 전체 chunk 로 발행
        if (this.currentId) this.cb.onArtifactChunk(this.currentId, this.buffer);
        this.buffer = '';
        return false;
    }
}

/**
 * Post-hoc 추출: 완성된 응답 본문에서 `<artifact>...</artifact>` 블록을 분리.
 *
 * ws-handler 의 incremental parser 와 grammar 동일하지만, 책임 분리 패턴 —
 * incremental = UX (token vs artifact 분리해서 ws.send),
 * post-hoc    = 영속화 (artifact 본문 → DB INSERT, message 본문은 placeholder 로 정리).
 *
 * cleanedContent: `<artifact ...>...</artifact>` → `[[artifact:id]]` placeholder
 * artifacts: 추출된 본문 + 메타 목록 (DB INSERT 입력)
 *
 * @example
 *   const { cleanedContent, artifacts } = extractAndStripArtifacts(rawAssistant);
 *   for (const a of artifacts) await repo.insertArtifact({ ...a, sessionId, userId });
 *   await saveAssistantMessage(cleanedContent);
 */
export interface ExtractedArtifact extends ArtifactInfo {
    content: string;
    /** 결정론 검증 결과 (게이트 ON 시 부착). 비차단 — 영속화/표시를 막지 않음. */
    validation?: ArtifactValidation;
}

/** 추출된 artifact 에 결정론 검증 결과를 부착 (게이트 OFF 면 그대로 반환). */
function attachValidation(a: ExtractedArtifact): ExtractedArtifact {
    if (!ARTIFACT_VERIFY_ENABLED) return a;
    a.validation = verifyArtifact({ kind: a.kind, lang: a.lang, content: a.content });
    return a;
}

const ARTIFACT_BLOCK_PATTERN = /<artifact\s+([^>]*)>([\s\S]*?)<\/artifact>/gi;
// Fallback: ```LANG\n...\n``` (lang 그룹 1, 본문 그룹 2). 길이 임계값 (≥15줄) 은 Anthropic 공식 기준.
const FENCE_FALLBACK_PATTERN = /```([a-zA-Z0-9_+\-#.]+)?\n([\s\S]*?)\n```/g;
const FENCE_MIN_LINES = 15;
/** 펜스 본문 전체가 아티팩트 블록 하나 — 모델이 진짜 아티팩트를 펜스로 감싸 낸 꼴 */
const WRAPPED_BLOCK_PATTERN = /^<artifact\s+([^>]*)>([\s\S]*)<\/artifact>$/i;

/**
 * 다 받은 글에서 코드 밖의 닫힌 `<artifact>` 블록을 onBlock 이 돌려준 글로 바꾼다.
 * - 코드 안(코드 펜스 · 인라인 코드)의 태그는 예시 글이라 그대로 둔다 — 스트리밍 파서와 같은 판정(MarkdownCodeTracker).
 * - 닫는 태그는 종전 정규식처럼 대소문자를 가리지 않고, 닫히지 않은 블록은 원문 그대로 둔다(종전).
 * - 닫히지 않은 펜스(답 끝까지 열린 펜스) 안의 태그는 종전대로 꺼낸다 — 펜스를 닫지 않은 채 낸 답(출력 한도 · 모델 실수)과
 *   그 뒤에 서버가 결정적으로 붙인 아티팩트(보고서 등)를 잃지 않는 쪽. 생성 중 화면엔 글로 흘렀다가 done 의 cleanedContent ·
 *   재전송(replayFallbackArtifacts)으로 카드가 된다(긴 펜스 fallback 과 같은 길).
 */
function replaceArtifactBlocksOutsideCode(raw: string, onBlock: (attrs: string, body: string) => string): string {
    const open = /<artifact\s+([^>]*)>/gi;
    const close = /<\/artifact>/gi;
    const code = new MarkdownCodeTracker();
    let out = '';
    let textStart = 0;
    let scanned = 0;
    let m: RegExpExecArray | null;
    while ((m = open.exec(raw)) !== null) {
        const at = m.index;
        code.advance(raw, scanned, at);
        scanned = at;
        if (code.check(raw, at, true) === 'code') {
            open.lastIndex = at + 1;
            continue;
        }
        close.lastIndex = at + m[0].length;
        const c = close.exec(raw);
        // 닫히지 않은 블록 — 원문 그대로(뒤에 닫는 태그가 없으니 더 꺼낼 블록도 없다)
        if (!c) return out + raw.slice(textStart);
        const end = c.index + c[0].length;
        out += raw.slice(textStart, at) + onBlock(m[1] ?? '', raw.slice(at + m[0].length, c.index));
        code.skipBlock(end - at);
        scanned = end;
        textStart = end;
        open.lastIndex = end;
    }
    code.advance(raw, scanned, raw.length);
    code.finish();
    const fenceAt = code.openFenceStart;
    if (fenceAt !== null && fenceAt >= textStart) {
        const tail = raw.slice(fenceAt).replace(ARTIFACT_BLOCK_PATTERN, (_whole, attrs: string, body: string) => onBlock(attrs, body));
        return out + raw.slice(textStart, fenceAt) + tail;
    }
    return out + raw.slice(textStart);
}

/** 펜스 본문이 아티팩트 블록 하나뿐이면 그 아티팩트 — 블록이 둘 이상이거나 다른 글이 섞였으면 null */
function wrappedArtifactBlock(body: string): ExtractedArtifact | null {
    const m = WRAPPED_BLOCK_PATTERN.exec(body.trim());
    if (!m || /<\/artifact>|<artifact\s/i.test(m[2])) return null;
    return { ...parseAttrs(m[1]), content: m[2].trim() };
}

export function extractAndStripArtifacts(raw: string): {
    cleanedContent: string;
    artifacts: ExtractedArtifact[];
} {
    return extractArtifacts(raw, attachValidation);
}

/**
 * 저장 후처리(extractAndStripArtifacts)가 꺼낼 아티팩트의 메타 — 검증은 돌리지 않는다. 코드 안 예시는 빠지고,
 * 닫히지 않은 펜스 · 감싼 긴 펜스의 아티팩트는 들어간다(저장본과 같은 판정). "모델이 이미 이런 아티팩트를 냈는가" 를 볼 때 쓴다.
 */
export function extractedArtifactInfos(raw: string): ArtifactInfo[] {
    return extractArtifacts(raw, (a) => a).artifacts.map(({ id, kind, title, lang }) => ({ id, kind, title, lang }));
}

function extractArtifacts(raw: string, finish: (a: ExtractedArtifact) => ExtractedArtifact): {
    cleanedContent: string;
    artifacts: ExtractedArtifact[];
} {
    if (!raw) return { cleanedContent: raw, artifacts: [] };
    const artifacts: ExtractedArtifact[] = [];

    // 1) 명시적 <artifact> 태그 추출 (LLM 이 instruction follow 한 경우). 코드 안 예시는 글 그대로(2026-12-12).
    let cleaned = raw;
    if (raw.indexOf('<artifact') !== -1) {
        cleaned = replaceArtifactBlocksOutsideCode(raw, (attrs, body) => {
            const info = parseAttrs(attrs);
            artifacts.push(finish({ ...info, content: body.trim() }));
            return `[[artifact:${info.id}]]`;
        });
    }

    // 2) Fallback: instruction follow 실패 시 — 긴 code fence (≥15줄) 도 artifact 로 자동 변환.
    //    Qwen 35B 등이 시스템 프롬프트의 XML 태그 가이드를 무시하고 raw fence 만 출력하는 경우 대응.
    //    auto- 접두사 id 로 명시적 artifact 와 구분.
    //    펜스가 아티팩트 블록 하나만 감쌌으면(진짜 아티팩트를 펜스에 넣어 낸 꼴) code 대신 그 아티팩트로 꺼낸다 — id·종류·제목을
    //    지켜 같은 id 의 버전이 이어진다. 15줄 미만 펜스는 종전처럼 글로 남는다(코드 블록에 적어 달라는 짧은 예시 포함).
    let fenceIdx = 0;
    cleaned = cleaned.replace(FENCE_FALLBACK_PATTERN, (match, lang: string | undefined, body: string) => {
        const lineCount = body.split('\n').length;
        if (lineCount < FENCE_MIN_LINES) return match; // 짧은 fence 는 inline 유지
        const wrapped = wrappedArtifactBlock(body);
        if (wrapped) {
            artifacts.push(finish(wrapped));
            return `[[artifact:${wrapped.id}]]`;
        }
        fenceIdx += 1;
        const langNorm = (lang || '').toLowerCase().slice(0, 40) || null;
        const id = `auto-${slug(langNorm || 'code')}-${Date.now().toString(36)}-${fenceIdx}`;
        const title = titleFor(langNorm, body);
        artifacts.push(finish({
            id,
            kind: 'code',
            title,
            lang: langNorm,
            content: body.trim(),
        }));
        return `[[artifact:${id}]]`;
    });

    return { cleanedContent: cleaned, artifacts };
}

/**
 * done 없이 끊긴 답의 본문에서 아티팩트 마크업을 걷어 내 바깥 글만 남긴다(저장하지 않는 쪽).
 *
 * 스트리밍 파서(ArtifactStreamParser)를 그대로 돌려 바깥 글(token 으로 나가는 글)만 모은다.
 * - 닫힌 블록도, 닫히지 않은 블록(끊긴 데까지의 본문)도 뺀다. 끊긴 답의 아티팩트는 저장하지 않으므로
 *   placeholder(`[[artifact:id]]`)도 남기지 않는다 — 저장본 없는 표기는 웹에서 빈 카드가 되고 다음 턴 모델이 흉내 낸다.
 * - 바깥 글은 받은 그대로 둔다 — 파서가 다음 조각을 기다리며 붙들던 끝 글(`a < b` 같은)도 flush 로 내보낸다.
 *   다만 끝에 남은 것이 여는 태그가 다 오기 전에 끊긴 조각(`<artifact id="…" ki`, `<arti`)이면 글이 아니라 뺀다(코드 안이면 예시 글이라 둔다).
 * - 코드 펜스 · 인라인 코드 안의 태그 예시는 스트리밍 화면처럼 글로 남는다.
 * 정상 종료의 extractAndStripArtifacts(닫힌 블록 → placeholder + 저장)와 같은 문법이다.
 */
export function stripArtifactMarkup(raw: string): { content: string; artifactIds: string[] } {
    if (!raw) return { content: raw, artifactIds: [] };
    let content = '';
    const artifactIds: string[] = [];
    const parser = new ArtifactStreamParser({
        onContent: (delta) => { content += delta; },
        onArtifactStart: (info) => { artifactIds.push(info.id); },
        onArtifactChunk: () => { /* 본문은 저장하지 않는다 */ },
        onArtifactEnd: () => { /* 닫힘 여부와 무관하게 뺀다 */ },
    }, { dropCutOpenTagAtEnd: true });
    parser.feed(raw);
    parser.flush();
    return { content, artifactIds };
}

/** 글이 아티팩트 안에서 끝났는가 — 닫는 태그가 아직 오지 않았다 */
export function hasOpenArtifact(raw: string): boolean {
    let open = 0;
    const parser = new ArtifactStreamParser({
        onContent: () => { /* 글은 보지 않는다 */ },
        onArtifactStart: () => { open += 1; },
        onArtifactChunk: () => { /* 본문은 보지 않는다 */ },
        onArtifactEnd: () => { open -= 1; },
    });
    parser.feed(`${raw}\n`); // 마지막 줄의 태그가 코드 안인지 정해지게 줄을 끝낸다. flush 는 열린 것도 닫으므로 부르지 않는다
    return open > 0;
}

/**
 * 화면(스트리밍 파서)이 아티팩트로 연 태그의 메타 — 닫힘과 무관하고 코드 안 예시는 빠진다.
 * extractedArtifactInfos 와 함께 "모델이 이미 이런 아티팩트를 냈는가" 를 볼 때 쓴다(답이 잘려 닫히지 않은 아티팩트도 낸 것으로 친다).
 */
export function openedArtifactInfos(raw: string): ArtifactInfo[] {
    const infos: ArtifactInfo[] = [];
    if (!raw) return infos;
    const parser = new ArtifactStreamParser({
        onContent: () => { /* 글은 보지 않는다 */ },
        onArtifactStart: (info) => { infos.push(info); },
        onArtifactChunk: () => { /* 본문은 보지 않는다 */ },
        onArtifactEnd: () => { /* 닫힘과 무관 */ },
    });
    parser.feed(raw);
    parser.flush();
    return infos;
}

/** 끝 조각이 끊긴 여는 태그인지 — `<artifact` 의 앞부분(2자 이상)이거나 `<artifact` + 공백으로 시작한다 */
function isCutOpenTag(tail: string): boolean {
    const OPEN_WORD = '<artifact';
    const lower = tail.toLowerCase();
    if (lower.length >= 2 && lower.length <= OPEN_WORD.length) return OPEN_WORD.startsWith(lower);
    return lower.startsWith(OPEN_WORD) && lower.charAt(OPEN_WORD.length).trim() === '';
}

// [[artifact:id]] / [[artifact:id:vN]] placeholder 스캔 — 시스템이 삽입하는 표기와 동일 grammar.
const PLACEHOLDER_SCAN_PATTERN = /\[\[artifact:([^\]]+?)(?::v\d+)?\]\]/g;

/**
 * 본문에 등장하는 `[[artifact:id]]` placeholder 의 id 목록 (중복 제거, 등장 순서 유지).
 *
 * 유령 placeholder 가드용: 정상 placeholder 는 extractAndStripArtifacts 가 삽입한
 * 것뿐이므로, 이 목록에서 이번 턴 추출분·세션 영속분에 없는 id 는 모델이
 * 히스토리 표기를 모방(hallucination)한 것이다.
 */
export function findArtifactPlaceholderIds(content: string): string[] {
    const ids: string[] = [];
    for (const m of content.matchAll(PLACEHOLDER_SCAN_PATTERN)) {
        if (!ids.includes(m[1])) ids.push(m[1]);
    }
    return ids;
}

/** placeholder 를 lookup 이 돌려준 내용으로 펼친다 — lookup 이 undefined 면 표시를 그대로 둔다. */
export function expandArtifactPlaceholders(content: string, lookup: (id: string) => string | undefined): string {
    return content.replace(PLACEHOLDER_SCAN_PATTERN, (whole, id: string) => lookup(id) ?? whole);
}

/** 지정 id 들의 placeholder(`[[artifact:id]]`/`[[artifact:id:vN]]`)를 본문에서 제거. */
export function stripArtifactPlaceholders(content: string, ids: readonly string[]): string {
    let out = content;
    for (const id of ids) {
        const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        out = out.replace(new RegExp(`\\[\\[artifact:${escaped}(?::v\\d+)?\\]\\]`, 'g'), '');
    }
    return out;
}

function slug(s: string): string {
    return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 30) || 'code';
}

/** code fence 첫 함수/클래스 이름을 title 후보로 추출 — 못 찾으면 lang + 'snippet'. */
function titleFor(lang: string | null, body: string): string {
    const m = body.match(/^[^\S\n\r\u2028\u2029]*(?:def|function|class|fn|func|public|private|static|export)\s+([a-zA-Z_][a-zA-Z0-9_]*)/m);
    if (m) return m[1];
    return lang ? `${lang} snippet` : 'code';
}

/**
 * 시작 태그 속성 문자열 파싱. 견고하지 않은 LLM 출력에도 대응:
 *   id="..." kind=...  title='...' lang="js"
 *   id=todo-app kind=react title="Todo App"
 */
function parseAttrs(s: string): ArtifactInfo {
    const out: Record<string, string> = {};
    // 더블/싱글 quote 또는 unquoted (공백 전까지). XML 표준은 아니지만 LLM 출력은 종종 lazy.
    const re = /(\w+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(s)) !== null) {
        const key = m[1].toLowerCase();
        const val = m[2] ?? m[3] ?? m[4] ?? '';
        out[key] = val;
    }
    return {
        id: (out.id || '').slice(0, 80) || `artifact-${Date.now().toString(36)}`,
        kind: (out.kind || 'code').toLowerCase().slice(0, 20),
        title: (out.title || '제목 없음').slice(0, 200),
        lang: out.lang || out.language || null,
    };
}
