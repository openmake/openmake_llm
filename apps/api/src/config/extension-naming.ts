/**
 * 확장 이름 규칙 — 저장할 MCP 서버 이름과 갤러리의 원본 묶음.
 *
 * Claude Code 마켓플레이스 원본은 플러그인이 수십 개라 갤러리가 원본별 카드로 묶고(`EXTENSION_GALLERY_GROUP_SOURCES`,
 * system_settings 실시간), MCP 서버는 선언한 키 그대로 저장해 스킬 본문의 참조(`mcp__<키>__…`)가 그대로 이어진다.
 *
 * @module config/extension-naming
 */
import { readSettingValue } from './env';

export const EXTENSION_GALLERY_GROUP_SOURCES_FLAG = 'EXTENSION_GALLERY_GROUP_SOURCES';

/** 켜면 갤러리 응답에 `groupSources: true` 를 실어, 웹이 플러그인이 여럿인 원본을 카드 하나로 묶는다 */
export function extensionGalleryGroupSourcesEnabled(): boolean {
    return readSettingValue(EXTENSION_GALLERY_GROUP_SOURCES_FLAG) === 'true';
}

/** PURE: 확장 MCP 서버 이름 후보 — 앞에서부터 비어 있는 첫 이름을 쓴다(호출측이 중복을 확인) */
export function mcpServerNameCandidates(extensionName: string, serverKey: string): string[] {
    const prefixed = `${extensionName}-${serverKey}`;
    return serverKey === prefixed ? [serverKey] : [serverKey, prefixed];
}
