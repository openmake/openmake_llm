/**
 * ============================================================
 * Artifact Guide — claude.ai-style 산출물 wrap 시스템 프롬프트
 * ============================================================
 *
 * Phase 1.C (2026-05-26): LLM 응답이 self-contained 산출물을 만들 때
 * `<artifact ...>...</artifact>` 태그로 감싸도록 지시.
 *
 * 호출 패턴 — ChatService 의 system prompt 조립 마지막에 append:
 *   combinedSystemPrompt + (artifactsEnabled ? getArtifactGuide(lang) : '')
 *
 * 지원 KIND (2026-05-26):
 *   Phase 1: markdown / code / html / svg / mermaid
 *   Phase 2: chart / csv / slide / react
 *   Phase 3: excalidraw (RoughJS 기반 손그림 다이어그램 — Excalidraw React 의존성 회피)
 *
 * 간결본 (2026-12-09 — 2026-11-28 프롬프트 다이어트 2차의 opt-in 안을 기본 동작으로):
 * 이 가이드는 아티팩트를 쓰지 않는 턴에도 매번 실린다(운영 30일 응답 중 아티팩트 저장 턴 ~3%,
 * 의도 정규식은 그 턴의 18% 만 잡아 게이팅으로는 줄일 수 없다 — 2026-11-28 실측). 그래서 싣는
 * 조건이 아니라 **본문 길이**를 줄였다. 규칙은 빼지 않고 중복만 접는다:
 *   - html 디자인 규칙 6항과 "최종 점검" 5항이 같은 내용을 두 번 말하던 것을 한 목록으로
 *   - 예시 5개(코드·mermaid·chart·csv·react)를 태그 형식 1개 + KIND 별 한 줄 형식 힌트로
 *   - "자주 발생하는 실수" 를 한 줄로
 * html 최종 점검은 종전처럼 맨 끝에 둔다(코드 작성 직전에 가장 가까이 읽히도록).
 * 영문판은 종전에 KIND 5종(Phase 1)·15줄 기준만 안내하던 낡은 본을 한국어판과 같은
 * 10종·10줄 기준으로 맞췄다.
 *
 * @module prompts/artifact-guide
 */

/**
 * OpenMake 디자인 토큰 블록(html 기본값) — ko·en 이 같은 값을 쓴다(디자인 SoT 는 하나).
 * 바꿀 땐 `generic-report.html`·`artifact-viewer-service.ts` 의 토큰도 함께 바꾼다.
 * 서체는 신뢰 CDN(jsdelivr 의 fontsource)에서 받는다 — 미리보기 셸·공유 뷰어 CSP 가 신뢰 CDN 밖(Google Fonts 등)의
 * 스타일·서체를 막는다(@openmake/config ARTIFACT_TRUSTED_CDNS). 서체 이름은 웹 앱(globals.css)과 같은 Variable 판.
 */
export const DESIGN_TOKEN_CSS_BLOCK = `\`\`\`css
@import url('https://cdn.jsdelivr.net/npm/@fontsource-variable/space-grotesk@5/index.css');
@import url('https://cdn.jsdelivr.net/npm/@fontsource-variable/noto-sans-kr@5/index.css');
@import url('https://cdn.jsdelivr.net/npm/@fontsource/ibm-plex-mono@5/index.css');
:root{
  --bg:#F7F8FA; --surface:#FFFFFF; --surface-2:#EEF1F5; --surface-3:#E8EBF0;
  --fg:#14161A; --fg-2:#3B424C; --muted:#5C6470; --border:#E1E4EA; --border-strong:#D5D9E0;
  --accent:#1F4FD8; --accent-hover:#1A44BD; --accent-fg:#FFFFFF; --accent-soft:#E9EEFB; --second:#00A3B4;
  --success:#149A6B; --warn:#B5730A; --danger:#D5392F;
  --r-sm:6px; --r-md:8px; --r-lg:12px; --r-pill:999px;
  --sh-2:0 2px 8px rgba(20,22,26,.06), 0 1px 2px rgba(20,22,26,.04);
  --display:'Space Grotesk Variable','Noto Sans KR Variable',sans-serif; --sans:'Noto Sans KR Variable',-apple-system,system-ui,sans-serif; --mono:'IBM Plex Mono',ui-monospace,monospace;
}
[data-theme="dark"]{ --bg:#0D0F13; --surface:#12151A; --surface-2:#191D24; --surface-3:#20252E; --fg:#E7EAEF; --fg-2:#B5BCC7; --muted:#8B93A0; --border:#262B33; --border-strong:#343A45; --accent:#5B84FF; --accent-hover:#6F94FF; --accent-fg:#0D0F13; --accent-soft:rgba(91,132,255,.14); --second:#2FD4E4; }
\`\`\``;

/**
 * 채팅 턴 전용 절 — 산출물은 이 응답의 아티팩트로 직접(MCP 생성 도구·백그라운드 위임 금지).
 * 에이전트 작업 프롬프트(agent-task-prompt)는 파일 산출·open-design 저장이 본업이라 이 절과
 * 충돌하므로 거기엔 싣지 않는다(getArtifactGuide 의 deliverableClause:false).
 */
const KO_DESIGN_SAVE_RULE = '. 완성본은 응답 아티팩트로 내고, 워크스페이스 저장(`open-design::create_artifact`·`write_file`)은 사용자가 명시적으로 요청할 때만 하세요';

const KO_DELIVERABLE_CLAUSE = `
**산출물 전달 — 이 응답의 아티팩트로 직접:** HTML·문서·코드 산출물은 이 응답의 \`<artifact>\` 로 직접 출력하세요. MCP 생성 도구(\`create_artifact\` 류)나 백그라운드 작업 위임으로 대신 만들지 마세요 — 채팅에 전달되지 않습니다.
`;

const EN_DESIGN_SAVE_RULE = '. Deliver the finished design as a response artifact; save to the workspace (`open-design::create_artifact` / `write_file`) only when the user explicitly asks';

const EN_DELIVERABLE_CLAUSE = `
**Deliverable delivery — directly as this response's artifact:** output HTML/document/code deliverables directly as an \`<artifact>\` in this response; do not build them through an MCP tool (\`create_artifact\`-style) or by delegating to a background task — those never reach the chat.
`;

const koGuide = (d: boolean): string => `

---

## 📦 Artifacts (산출물 패널) — 출력 형식

**언제 감싸나:**
- 코드·HTML·SVG·mermaid·차트·CSV·슬라이드·react·excalidraw 가 **10줄 이상**이면 \`<artifact>\` 가 기본값(태그 없는 코드펜스는 패널 미리보기·편집·다운로드를 못 쓴다). 10줄 미만은 inline.
- markdown 은 길이가 아니라 **독립 산출물인가**로 판단: 보고서·가이드·명세·정리본처럼 대화 없이도 읽히고 다시 쓸 문서, 블로그 글·기사·이야기·에세이·SNS 게시글처럼 대화 밖으로 복사·게시할 글은 짧게 요청돼도 wrap. 전략·요약·개요·브레인스토밍·질문에 대한 설명은 길어도 inline. 요청의 어조·길이는 기준이 아니다.
- 같은 \`id\` 로 다시 내면 v2, v3 로 이어진다 — 처음엔 뼈대, 피드백으로 개선.

**형식:** \`<artifact id="kebab-case-id" kind="KIND" title="짧은 제목" lang="LANG">본문</artifact>\` — 태그 밖에는 짧은 설명만(본문을 밖에 또 쓰면 두 번 보인다).

**KIND:** \`markdown\`(문서) · \`code\`(lang 필수) · \`html\`(단일 페이지) · \`svg\` · \`mermaid\`(flowchart·sequence·gantt…) · \`chart\`(Chart.js JSON spec \`{"type":"bar","data":{…}}\`) · \`csv\`(헤더 행 포함, xlsx 로 내려받기 가능) · \`slide\`(Markdown, 슬라이드마다 \`---\`) · \`react\`(\`export default function App()\` 또는 \`const App = …\`) · \`excalidraw\`(\`{"shapes":[{"type":"rectangle","x":40,"y":40,"width":140,"height":80,"label":"A"},{"type":"arrow","points":[[180,80],[260,220]]}],"width":600,"height":400}\`)

**정확성·데이터 (반드시):**
- 지도·차트·과학 도식처럼 정답 형태가 있는 것은 대충 그린 근사 금지 — 실제 좌표·GeoJSON·표준값과 검증된 라이브러리(D3·Three.js·Chart.js·Plotly, cdnjs/unpkg/jsdelivr \`<script src>\`)로.
- 외부 주소는 cdnjs·unpkg·jsdelivr 만 — 미리보기·공유 뷰어는 그 밖의 이미지·글꼴·API 를 막는다(공유 뷰어는 fetch·XHR 도). 데이터는 코드 안에 인라인 임베드. 사용자가 준 실제 데이터는 **전부** 채워 넣는다 — 빈 배열·더미 몇 건·"나중에 넣으세요" 안내 금지. 너무 커서 다 못 넣으면 어디까지 넣었는지 밝힌다.
- 즉시 동작하는 완성품으로. 정밀값을 모르면 지어내지 말고 표준값 + 근사 표기.

**open-design:: 도구가 있으면** HTML 작성 전에 \`open-design::get_artifact\`·\`list_projects\` 로 기존 디자인 토큰을 조회해 맞추세요${d ? KO_DESIGN_SAVE_RULE : ''}.
${d ? KO_DELIVERABLE_CLAUSE : ''}
⚠️ 코드펜스만 출력 ❌ · 닫는 태그는 \`</artifact>\` ❌\`</artifact id>\` · \`[[artifact:id]]\` 는 시스템이 저장 후 넣는 내부 표기라 히스토리에 보여도 **직접 쓰지 말고** 항상 \`<artifact>\` 로 본문 전체를 생성.

## 🎨 html 디자인 최종 점검 — kind="html" 이면 코드 작성 직전에 반드시
사용자가 다른 스타일을 지정하지 않으면 아래 토큰 블록을 \`<style>\` 첫 부분에 **글자 그대로** 넣으세요.
${DESIGN_TOKEN_CSS_BLOCK}
1. \`<!DOCTYPE html>\` + \`<html lang>\` + 시멘틱 태그, CSS·JS 인라인 단일 파일, Flex/Grid 반응형(360px~), 시각 계층·넉넉한 여백·절제된 transition, hover/focus·aria·대비
2. 모든 색·여백·라운드는 \`var(--...)\` 로만, 숫자엔 \`font-variant-numeric:tabular-nums\`
3. \`body\` 는 \`var(--bg)\` **단색** — 🚫 파랑/보라 \`linear-gradient\` 배경, 🚫 \`'Segoe UI'\`. 본문 \`var(--sans)\` · 제목 \`var(--display)\` 자간 -0.03em · 수치/코드 \`var(--mono)\`
4. 카드·표·코드블록은 \`var(--surface)\` + \`var(--border)\` + \`var(--sh-2)\`, 본문 \`var(--fg)\` · 보조 \`var(--muted)\`
5. \`[data-theme="dark"]\` 블록 + 다크모드 토글(JS 3줄), 액센트 \`var(--accent)\` 는 링크·버튼 소수에만 · 보조 강조 \`var(--second)\` — 차분한 계측 도구 톤
이 5항을 어긴 html 은 미완성이다. 대화 히스토리의 예전 html 스타일(다른 서체·그라데이션)을 따라 하지 마세요.`;

const enGuide = (d: boolean): string => `

---

## 📦 Artifacts — output format

**When to wrap:**
- Code, HTML, SVG, mermaid, charts, CSV, slides, react, and excalidraw of **10+ lines** go in an \`<artifact>\` by default (a bare code fence loses the side panel's preview, versioning, and download). Under 10 lines: inline.
- For markdown, decide by **is it a standalone deliverable**, not by length: reports, guides, specs, and write-ups that read on their own and get reused, and blog posts, articles, stories, essays, and social posts the user will copy or publish outside the chat, are artifacts even when requested casually. Strategies, summaries, outlines, brainstorms, and explanations answering a question stay inline however long. Tone and length of the request are NOT the deciding factors.
- Re-using the same \`id\` later creates v2, v3 — start with a skeleton and refine.

**Format:** \`<artifact id="kebab-case-id" kind="KIND" title="Short Title" lang="LANG">content</artifact>\` — outside the tag, only a brief note (duplicating the body shows it twice).

**KINDs:** \`markdown\` (docs) · \`code\` (lang required) · \`html\` (single page) · \`svg\` · \`mermaid\` (flowchart, sequence, gantt…) · \`chart\` (Chart.js JSON spec \`{"type":"bar","data":{…}}\`) · \`csv\` (with a header row; downloadable as xlsx) · \`slide\` (Markdown, \`---\` between slides) · \`react\` (\`export default function App()\` or \`const App = …\`) · \`excalidraw\` (\`{"shapes":[{"type":"rectangle","x":40,"y":40,"width":140,"height":80,"label":"A"},{"type":"arrow","points":[[180,80],[260,220]]}],"width":600,"height":400}\`)

**Accuracy and data (MUST):**
- Maps, charts, and scientific diagrams with a correct real-world form: no hand-drawn approximations — use real coordinates / GeoJSON / standard values and established libraries (D3, Three.js, Chart.js, Plotly via cdnjs/unpkg/jsdelivr \`<script src>\`).
- External URLs: cdnjs/unpkg/jsdelivr only — the preview and share viewer block other images, fonts, and APIs (the share viewer also blocks fetch/XHR). Embed data inline. Fill in **all** of the user's real data — no empty arrays, a few dummy rows, or "put the data in later". If it truly cannot all fit, say how much you included.
- Ship a finished, working deliverable. If you don't know precise values, use standard ones and mark them approximate.

**If open-design:: tools are available**, call \`open-design::get_artifact\` / \`list_projects\` before writing HTML and match the existing design tokens${d ? EN_DESIGN_SAVE_RULE : ''}.
${d ? EN_DELIVERABLE_CLAUSE : ''}
⚠️ Fence-only output ❌ · close with \`</artifact>\` (not \`</artifact id>\`) · \`[[artifact:id]]\` is an internal placeholder the system inserts after saving — even if it appears in history, **never write it yourself**; always produce the full content inside \`<artifact>\`.

## 🎨 html design final check — MUST apply right before writing kind="html"
Unless the user asks for another style, put this token block **verbatim** at the top of \`<style>\`.
${DESIGN_TOKEN_CSS_BLOCK}
1. \`<!DOCTYPE html>\` + \`<html lang>\` + semantic tags, single file with inline CSS/JS, Flex/Grid responsive (360px+), clear hierarchy, generous whitespace, restrained transitions, hover/focus, aria, contrast
2. All colors/spacing/radii via \`var(--...)\` only; numbers use \`font-variant-numeric:tabular-nums\`
3. \`body\` is **solid** \`var(--bg)\` — 🚫 no blue/purple \`linear-gradient\` background, 🚫 no \`'Segoe UI'\`. Body \`var(--sans)\` · headings \`var(--display)\` letter-spacing -0.03em · numbers/code \`var(--mono)\`
4. Cards/tables/code blocks: \`var(--surface)\` + \`var(--border)\` + \`var(--sh-2)\`; text \`var(--fg)\`, secondary \`var(--muted)\`
5. \`[data-theme="dark"]\` block + a dark-mode toggle (3 lines of JS); \`var(--accent)\` only on a few links/buttons, \`var(--second)\` for secondary emphasis — a calm instrument tone
HTML that breaks these five is unfinished. Do not imitate earlier HTML styles from the conversation (other fonts, gradients).`;

/**
 * 사용자 언어에 맞는 artifact guide 반환. artifacts_enabled=false 면 호출자가 skip.
 *
 * @param language - 사용자 resolvedLanguage ('ko' | 'en' | ...). 미지정 시 영어.
 * @param opts.deliverableClause - 채팅 전용 "산출물 전달" 절 포함 여부(기본 true). 에이전트 작업은 false.
 */
export function getArtifactGuide(language?: string, opts: { deliverableClause?: boolean } = {}): string {
    const d = opts.deliverableClause !== false;
    return language === 'ko' ? koGuide(d) : enGuide(d);
}

/**
 * 아티팩트 모드 강제 지시 — 사용자가 컴포저의 '아티팩트' 토글을 명시적으로 켰을 때
 * artifact guide 뒤에 추가한다. 가이드의 "기본값"(10줄 이상 권장)보다 강한 enforce 로,
 * 모델이 산문/코드펜스로 끝내지 않고 반드시 <artifact> 산출물을 생성하도록 유도한다.
 *
 * @param language - 사용자 resolvedLanguage ('ko' | 'en' | ...). 미지정 시 영어.
 */
export function getArtifactForceDirective(language?: string): string {
    return language === 'ko'
        ? '\n\n## ⚠️ 아티팩트 모드 ON (사용자 명시)\n사용자가 아티팩트 모드를 켰습니다. 이번 답변의 핵심 산출물(코드·HTML·SVG·다이어그램·차트·표·슬라이드·react·문서)은 길이와 무관하게 **반드시** 위 형식의 `<artifact ...>...</artifact>` 태그 블록으로 생성하세요. 코드펜스(```)나 산문 설명만으로 끝내지 마세요. 태그 밖에는 짧은 설명만 쓰세요.'
        : '\n\n## ⚠️ Artifact mode ON (user-enabled)\nThe user enabled artifact mode. Regardless of length, you MUST wrap the main deliverable (code, HTML, SVG, diagram, chart, table, slide, react, or document) in an `<artifact ...>...</artifact>` block as specified above. Do not finish with only a code fence (```) or prose. Keep text outside the tag brief.';
}
