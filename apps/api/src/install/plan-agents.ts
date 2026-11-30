/**
 * 계획 — `agents/<이름>.md` → Custom Agent. 본문이 시스템 프롬프트다.
 *
 * @module install/plan-agents
 */
import { discoverMarkdownComponents } from '../agents/git-ingest/extension-discovery';
import { agentFileToCustomAgent, componentNameFromPath } from '../agents/git-ingest/plugin-component-compat';
import { INSTALL_PLAN } from '../config/install';
import { UNSUPPORTED_AGENT_FIELDS } from '../config/skill-compat';
import { agentHash } from './install-record';
import { capListed, componentProblem, defaultSelected, keptNotes, mapConcurrent, readBody, type InstalledAgentRow, type PlanContext } from './plan-context';
import type { InstallNotice, PlanAgent } from './types';

function listAgentPaths(ctx: PlanContext): string[] {
    const { files } = ctx.source;
    const all = discoverMarkdownComponents(files.entries, files.root, 'agents');
    const max = INSTALL_PLAN.MAX_LISTED.agent;
    if (all.length > max) ctx.warnings.push(`AGENTS_TRUNCATED: 에이전트 ${all.length}개 중 ${max}개만 보여 줍니다`);
    return capListed(ctx, all, max, (path) => `agent:${path}`);
}

export async function planAgents(ctx: PlanContext): Promise<PlanAgent[]> {
    const loaded = await mapConcurrent(listAgentPaths(ctx), async (path) => {
        try {
            return { path, agent: agentFileToCustomAgent(path, await readBody(ctx, path)), problem: null };
        } catch (e) {
            return { path, agent: null, problem: componentProblem(e) };
        }
    });
    const used = new Set<string>();
    return loaded.map(({ path, agent, problem }) => {
        const id = `agent:${path}`;
        const name = agent?.name ?? componentNameFromPath(path);
        const storedName = `${ctx.extensionName}-${name}`.slice(0, INSTALL_PLAN.AGENT_NAME_MAX);
        const systemPrompt = agent?.systemPrompt ?? '';
        const blocked: InstallNotice | null = problem
            ?? (systemPrompt.trim().length < INSTALL_PLAN.AGENT_PROMPT_MIN ? { code: 'AGENT_PROMPT_EMPTY', message: '시스템 프롬프트가 비어 있습니다' } : null);
        const row = findRow(ctx, id, storedName, used);
        if (row) used.add(row.id);
        const ignored = Object.keys(agent?.upstreamFields ?? {}).filter((k) => k in UNSUPPORTED_AGENT_FIELDS);
        const description = agent?.description ?? '';
        const state = { declared: ctx.source.isDeclared(path), blocked: !!blocked, row: row ? { archived: !row.active } : null };
        const keepsEdit = !blocked && row !== null && row.active && row.edited;
        const same = row !== null && row.active && (row.edited || (row.systemPrompt === systemPrompt && row.description === description));
        return {
            kind: 'agent' as const,
            id,
            path,
            name,
            storedName,
            description,
            selected: defaultSelected(ctx, id, state),
            ...(blocked ? { blocked } : {}),
            notes: [
                ...(ignored.length > 0
                    ? [{ code: 'AGENT_FIELDS_IGNORED', message: `적용하지 않는 설정: ${ignored.map((k) => UNSUPPORTED_AGENT_FIELDS[k]).join(', ')}`, detail: ignored.join(', ') }]
                    : []),
                ...(keepsEdit ? [{ code: 'AGENT_EDIT_KEPT', message: '직접 고친 에이전트라 그대로 둡니다 — 원본 내용으로 바꾸려면 지우고 다시 설치하세요' }] : []),
                ...keptNotes(state),
            ],
            change: !row ? 'new' as const : same ? 'same' as const : 'changed' as const,
            existingId: row?.id ?? null,
            systemPrompt,
            recordHash: blocked ? row?.installedHash ?? null : agentHash({ description, systemPrompt }),
        };
    });
}

/** 지난번 설치 기록의 행 → 같은 저장 이름의 행 */
function findRow(ctx: PlanContext, id: string, storedName: string, used: ReadonlySet<string>): InstalledAgentRow | null {
    const rows = (ctx.previous?.agents ?? []).filter((r) => !used.has(r.id));
    const recorded = ctx.previous?.installed.get(id);
    return rows.find((r) => r.id === recorded) ?? rows.find((r) => r.name === storedName) ?? null;
}
