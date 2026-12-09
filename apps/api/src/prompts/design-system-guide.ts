/**
 * 디자인 시스템(Astryx) 아티팩트 가이드 — 사용자가 앱의 디자인 시스템(Astryx, `@astryxdesign/core`)으로 산출물을
 * 원하는 턴에만 시스템 프롬프트 동적 구역에 붙는다(판정 `config/artifact-design-system`).
 *
 * 채팅 미리보기·공유 뷰어는 `@astryxdesign/` 를 import 하는 react 아티팩트를 디자인 시스템 런타임(React 19 + Astryx +
 * neutral 테마·서체, `infra/artifact-runtime`)으로 그린다 — 그래서 이 턴은 html 토큰 블록 대신 kind="react" + Astryx
 * 컴포넌트로 만들게 한다. 컴포넌트 props 는 손으로 적지 않고 설치된 판의 문서에서 뽑은 참조(`astryx-reference.generated.ts`)를 싣는다.
 *
 * @module prompts/design-system-guide
 */
import { ASTRYX_COMPONENT_REFERENCE, ASTRYX_SPACE_SCALE } from './astryx-reference.generated';

/**
 * 검증된 예시 — infra/artifact-runtime/runtime.test.mjs 가 이 코드를 실제 런타임으로 그려 본다(그래서 템플릿 치환·백틱 없이 쓴다).
 */
export const ASTRYX_ARTIFACT_EXAMPLE = `import { useState } from "react";
import { VStack, HStack, Grid, Card, Heading, Text, Badge, Button, Table, TabList, Tab, ProgressBar } from "@astryxdesign/core";

const rows = [
  { id: 1, month: "Jan", amount: 120 },
  { id: 2, month: "Feb", amount: 150 },
  { id: 3, month: "Mar", amount: 170 },
];

export default function App() {
  const [tab, setTab] = useState("table");
  const total = rows.reduce((sum, r) => sum + r.amount, 0);
  const best = Math.max(...rows.map((r) => r.amount));
  return (
    <VStack gap={4}>
      <HStack justify="between">
        <Heading level={1}>Q1 revenue</Heading>
        <Badge label="2026" variant="info" />
      </HStack>
      <Grid columns={{ minWidth: 180 }} gap={3}>
        <Card><VStack gap={1}><Text type="supporting">Total</Text><Text type="display-3" hasTabularNumbers>{total}</Text></VStack></Card>
        <Card><VStack gap={1}><Text type="supporting">Best month</Text><Text type="display-3" hasTabularNumbers>{best}</Text></VStack></Card>
      </Grid>
      <TabList value={tab} onChange={setTab}>
        <Tab value="table" label="Table" />
        <Tab value="bars" label="Bars" />
      </TabList>
      {tab === "table" ? (
        <Table data={rows} idKey="id" columns={[{ key: "month", header: "Month" }, { key: "amount", header: "Amount", align: "end" }]} />
      ) : (
        <VStack gap={2}>{rows.map((r) => <ProgressBar key={r.id} label={r.month} value={r.amount} max={best} hasValueLabel />)}</VStack>
      )}
      <Button label="Show bars" variant="primary" onClick={() => setTab("bars")} />
    </VStack>
  );
}`;

const koGuide = (): string => `## 🎨 디자인 시스템(Astryx) 아티팩트 — 이번 턴
사용자가 Astryx 디자인(앱과 같은 디자인 시스템)을 원하거나 Astryx 아티팩트를 고치는 턴입니다. 위 html 토큰 블록·html 최종 점검 대신 아래를 따르세요.
- 출력은 **\`<artifact id="…" kind="react" title="…">\` 블록 하나**(html 아님, 코드펜스로 내지 않는다) — 디자인 토큰을 조회할 필요 없이 바로 만든다. \`import { … } from "@astryxdesign/core"\` 와 \`import { useState } from "react"\`, \`export default function App()\`.
- 쓸 수 있는 모듈은 react · react-dom · @astryxdesign/core 뿐 — 다른 패키지·CDN \`<script>\`·CSS import 는 쓰지 않는다(테마·서체·CSS 는 렌더러가 넣는다). 차트 라이브러리가 없으니 수치는 Table·ProgressBar·Card 로 보인다.
- 색·서체·여백을 직접 정하지 않는다(style·className·CSS 금지) — 배치는 VStack·HStack·Grid 의 gap·padding(Space 척도), 강조는 컴포넌트의 variant 로.
- 아래 목록의 컴포넌트와 props 만 쓴다(\`*\` 필수). Button·Badge·Tab·Switch·TextInput 등은 children 이 아니라 **label** 로 글자를 받고, 입력은 value + onChange 로 제어한다.
- Table: \`data\` 배열 + \`columns={[{ key, header, align?, width?, renderCell?: (row) => ReactNode }]}\` + \`idKey="id"\`. Selector: \`options={[{ value, label }]}\`.
- 화면 글자는 사용자 언어로. 데이터 규칙(실제 데이터 전부·인라인)은 위와 같다.
Space = ${ASTRYX_SPACE_SCALE}
${ASTRYX_COMPONENT_REFERENCE}
예시:
\`\`\`tsx
${ASTRYX_ARTIFACT_EXAMPLE}
\`\`\``;

const enGuide = (): string => `## 🎨 Design system (Astryx) artifact — this turn
The user wants the Astryx design (the app's own design system) or is revising an Astryx artifact. Follow this instead of the html token block and the html final check above.
- Output **one \`<artifact id="…" kind="react" title="…">\` block** (not html, not a code fence) — build it right away; no design-token lookup is needed. \`import { … } from "@astryxdesign/core"\` and \`import { useState } from "react"\`, \`export default function App()\`.
- Only react, react-dom and @astryxdesign/core are available — no other packages, CDN \`<script>\`s or CSS imports (the renderer provides the theme, fonts and CSS). There is no chart library; show numbers with Table, ProgressBar and Card.
- Do not set colors, fonts or spacing yourself (no style, className or CSS) — lay out with the gap/padding of VStack, HStack and Grid (Space scale) and emphasize with component variants.
- Use only the components and props listed below (\`*\` = required). Button, Badge, Tab, Switch, TextInput and similar take their text as **label**, not children; inputs are controlled with value + onChange.
- Table: a \`data\` array + \`columns={[{ key, header, align?, width?, renderCell?: (row) => ReactNode }]}\` + \`idKey="id"\`. Selector: \`options={[{ value, label }]}\`.
- Write UI text in the user's language. The data rules above (all real data, inline) still apply.
Space = ${ASTRYX_SPACE_SCALE}
${ASTRYX_COMPONENT_REFERENCE}
Example:
\`\`\`tsx
${ASTRYX_ARTIFACT_EXAMPLE}
\`\`\``;

/** 사용자 언어의 디자인 시스템 가이드 — ko 외에는 영어. */
export function getDesignSystemGuide(language?: string): string {
    return language === 'ko' ? koGuide() : enGuide();
}
