/**
 * 카탈로그 템플릿 원본 — 관리자가 등록해 둔 MCP 서버. 사용자는 이름과 실행 인자만 정하고 접속 값은 확인 화면에서 넣는다.
 *
 * 정식 주소는 `template:<id>?<인자>` — 업데이트 때 같은 인자로 다시 만든다. 같은 템플릿을 이름을 달리해 여러 번 설치할 수 있다.
 *
 * @module install/template-source
 */
import { UNVERSIONED } from '../config/install';
import { InstallError } from '../errors/install.error';
import { McpCatalogInputError } from '../security/spawn-env-policy';
import { synthesizeManifest } from './declared';
import { assertTemplateAllowed } from './policy';
import { digest, sourceOf } from './serverless-source';
import { SOURCE_SCHEMES, type InstallSource, type SourceDeps, type SourceRequest } from './source';

export function templateUrl(id: string, args: Readonly<Record<string, string>>): string {
    const query = new URLSearchParams(args).toString();
    return `${SOURCE_SCHEMES.template}${encodeURIComponent(id)}${query ? `?${query}` : ''}`;
}

/** `template:<id>?…` → 템플릿 id 와 인자 */
export function parseTemplateUrl(url: string): { id: string; args: Record<string, string> } {
    const [id, query = ''] = url.slice(SOURCE_SCHEMES.template.length).split('?', 2);
    return { id: decodeURIComponent(id), args: Object.fromEntries(new URLSearchParams(query)) };
}

export async function resolveTemplateSource(deps: SourceDeps, req: SourceRequest): Promise<InstallSource> {
    const { id, args } = parseTemplateUrl(req.url);
    const template = await deps.serverTemplate(id, args).catch((e: unknown) => {
        throw e instanceof McpCatalogInputError ? new InstallError('TEMPLATE_INPUT_INVALID', e.message) : e;
    });
    if (!template) throw new InstallError('TEMPLATE_NOT_FOUND', '카탈로그에서 찾지 못했습니다 — 관리자가 껐거나 지운 항목입니다');
    await assertTemplateAllowed(id, req.userId);
    if (template.transport === 'sse') throw new InstallError('TEMPLATE_TRANSPORT_UNSUPPORTED', '더 쓰이지 않는 연결 방식(SSE)의 항목이라 설치할 수 없습니다');
    const key = req.choice || template.id;
    const server = template.transport === 'stdio'
        ? { command: template.command ?? '', args: template.args }
        : { type: 'http', url: template.url ?? '' };
    const manifest = synthesizeManifest({
        name: key, version: UNVERSIONED, ...(template.description ? { description: template.description } : {}), mcpServers: { [key]: server },
    });
    return {
        ...sourceOf({ ...req, choice: key }, {
            owner: 'catalog', repo: template.id, commit: digest(JSON.stringify([template.transport, template.command, template.args, template.url, template.inputs])),
            path: 'mcp.json', manifest,
        }),
        url: templateUrl(id, {}),
        template,
    };
}
