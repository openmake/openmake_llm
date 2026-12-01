/**
 * 카탈로그 템플릿 → 설치할 서버 — 실행 인자·주소의 빈 자리를 채우고 접속 값 칸을 정한다.
 *
 * @module addons/mcp-runtime/data/mcp-server-template
 */
import type { Pool } from 'pg';
import type { McpServerTemplate, McpTemplateInput, StoreDb } from '../../../runtime-ports/component-stores';
import type { McpCatalogTemplate } from '../schemas/mcp-catalog.schema';
import { renderArgs, renderUrl } from './mcp-catalog-helpers';
import { isControlEnvKey, validateCatalogArgs } from './mcp-catalog-input';
import { McpCatalogRepository } from './mcp-catalog-repository';

interface EnvField { title?: string; description?: string; secret?: boolean; default?: unknown }

function inputsOf(template: McpCatalogTemplate): McpTemplateInput[] {
    const schema = template.env_schema as { properties?: Record<string, EnvField>; required?: unknown };
    const required = new Set(Array.isArray(schema.required) ? schema.required : []);
    return Object.entries(schema.properties ?? {}).filter(([key]) => !isControlEnvKey(key)).map(([key, f]) => ({
        key,
        ...(f?.title ? { title: f.title } : {}),
        ...(f?.description ? { description: f.description } : {}),
        sensitive: f?.secret === true,
        required: required.has(key),
        ...(typeof f?.default === 'string' ? { defaultValue: f.default } : {}),
    }));
}

/** 켜져 있는 템플릿만 — 꺼진 add-on 의 템플릿과 관리자가 끈 템플릿은 없는 것이다 */
export async function renderServerTemplate(db: StoreDb, id: string, args: Readonly<Record<string, string>>): Promise<McpServerTemplate | null> {
    const template = await new McpCatalogRepository(db as unknown as Pool).getCatalogTemplate(id);
    if (!template) return null;
    validateCatalogArgs(template, args);
    return {
        id: template.id,
        displayName: template.display_name,
        description: template.description ?? '',
        transport: template.transport_type,
        command: template.transport_type === 'stdio' ? (template.command_template ?? '').split(/\s+/).filter(Boolean)[0] ?? null : null,
        args: renderArgs(template, args).map(String),
        url: renderUrl(template, args),
        inputs: inputsOf(template),
    };
}
