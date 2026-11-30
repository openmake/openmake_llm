/**
 * 승인 대기 MCP 서버 입력 스키마 — POST /api/mcp/servers/:id/approve
 *
 * @module addons/mcp-runtime/schemas/mcp-server-drafts.schema
 */
import { z } from 'zod';
import { SCHEMA_LIMITS } from '../../../config/http-data-limits';

const { mcpServerDraft: L } = SCHEMA_LIMITS;

export const approveMcpServerDraftSchema = z.object({
    envOverrides: z.record(z.string().min(1).max(L.ENV_KEY_MAX), z.string().max(L.ENV_VALUE_MAX)).optional(),
    enableImmediately: z.boolean().optional(),
});
