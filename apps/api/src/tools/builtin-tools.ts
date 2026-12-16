/**
 * ============================================================
 * MCP Tools - 내장 MCP 도구 정의
 * ============================================================
 *
 * MCP 시스템에서 제공하는 내장(built-in) 도구들을 정의합니다.
 * 웹 검색, 웹 스크래핑 등의 도구를 포함합니다.
 *
 * @module mcp/tools
 * @description
 * - 웹 검색 도구 (web-search.ts에서 가져오기)
 * - 웹 스크래핑 도구 (web-scraper-tools.ts에서 가져오기)
 *
 * @security
 * - 2026-02-07 보안 패치: run_command(RCE), read_file/write_file(샌드박스 미적용) 제거
 * - 안전한 파일 도구는 ./filesystem에서 제공
 */

import { MCPToolDefinition } from '../tool-contract/types';
import { contributedBuiltInTools } from '../runtime-ports/builtin-tool-contributions';
import { agentTaskTools } from './agent-task-tools';

// 이미지 보기(analyze_image·vision_ocr)는 내장 도구가 아니라 에이전트 작업 도구다(services/task-sandbox/tools-vision) —
// 작업 공간의 이미지 파일을 배정 비전 모델에 실제로 보인다. 종전 이 자리의 같은 이름 도구는 안내문만 돌려주는 스텁이었다(2026-12-16 제거).

// 웹 검색 도구 가져오기
import { webSearchTools } from './web-search';
// 웹 스크래핑 MCP 도구 가져오기 (Firecrawl 대체 — API 키 불필요, 항상 활성)
import { webScraperTools } from './web-scraper-tools';
// 설치 — 주소 하나로 확장·스킬·MCP 서버의 설치 계획을 만든다(설치는 사용자가 확인할 때)
import { installTool } from './install-tool';
// 보안 리뷰 (P-2) — 코드 취약점 분석 (읽기 전용)
import { securityReviewTool } from './security-review-tool';
// Plan Mode (P-3) — 구현 전 읽기 전용 실행 계획 생성
import { createPlanTool } from './plan-tool';
// 코드 리뷰 (P-1) — 다각도 코드 검토 (읽기 전용)
import { codeReviewTool } from './code-review-tool';
// 운영 지표 (관리자 전용, 읽기 전용) — 노출은 getAllowedTools 가 관리자+의도 턴에만, 실행은 tool-role-gate
import { opsMetricsTool } from './ops-metrics-tool';

/**
 * 전체 내장 도구 배열
 *
 * ToolRouter와 MCPServer에서 사용하는 모든 내장 도구 목록입니다.
 *
 * 포함된 도구:
 * - webSearchTools: 웹 검색, 사실 검증, 웹페이지 추출, 주제 연구
 * - webScraperTools: 스크래핑, URL 매핑, 크롤링 (항상 활성)
 *
 * @security 2026-02-07 보안 패치: runCommandTool(RCE), readFileTool/writeFileTool(샌드박스 미적용) 제거
 */
const baseBuiltInTools: MCPToolDefinition[] = [
    ...webSearchTools,
    ...webScraperTools,
    ...agentTaskTools,
    installTool as MCPToolDefinition,
    securityReviewTool,
    createPlanTool,
    codeReviewTool,
    opsMetricsTool as MCPToolDefinition,
];

/**
 * 전체 내장 도구 — Base 도구 + add-on 이 기여한 도구(`runtime-ports/builtin-tool-contributions`).
 *
 * ⚠️ 상수 배열이 아니라 함수인 이유: add-on 의 기여는 **부팅 시점**에 등록되므로 import 시점 스냅샷으로는
 * 잡히지 않는다(스킬 도구 `load_skill`·`create_skill`, MCP 메타 도구가 그렇다). 호출할 때마다 합친다.
 */
export function getBuiltInTools(): MCPToolDefinition[] {
    return [...baseBuiltInTools, ...contributedBuiltInTools()];
}
