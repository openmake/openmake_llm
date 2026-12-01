/**
 * 설치 계획의 공개 모양 — 검토 화면·채팅 카드가 받는다. 본문은 크기만 싣고(따로 연다) 접속 값은 어떤 형태로도 싣지 않는다.
 *
 * @module install/view
 */
import type { McpServerConnection } from '../runtime-ports/tool-runtime';
import { INSTALL_PLAN } from '../config/install';
import type { StoredInstallPlan } from './plan-repository';
import type { CreatedPlan } from './service';
import type { InstallPlan, InstallResult, PlanComponent, PlanMcpInput } from './types';

/** 비밀 칸의 기본값은 내보내지 않는다 */
function inputView({ defaultValue, ...i }: PlanMcpInput) {
    return defaultValue === undefined || i.sensitive ? i : { ...i, defaultValue };
}

function componentView(c: PlanComponent) {
    const base = {
        id: c.id, kind: c.kind, name: c.name, description: c.description, selected: c.selected, change: c.change, notes: c.notes,
        ...(c.blocked ? { blocked: c.blocked } : {}),
    };
    switch (c.kind) {
        case 'skill':
            return { ...base, path: c.path, fromCommand: c.fromCommand, bytes: Buffer.byteLength(c.content), assets: c.assets.map((a) => a.relPath) };
        case 'agent':
            return { ...base, path: c.path, storedName: c.storedName, bytes: Buffer.byteLength(c.systemPrompt) };
        case 'mcp':
            return { ...base, transport: c.transport, command: c.command, args: c.args, url: c.url, inputs: c.inputs.map(inputView), sandboxNetwork: c.sandboxNetwork };
    }
}

export function planSummary(id: string, plan: InstallPlan, expiresAt: Date) {
    const { kind, address, url, commit, path } = plan.source;
    return {
        id,
        status: 'ready' as const,
        expiresAt: expiresAt.toISOString(),
        mode: plan.mode,
        source: { kind, address, url, commit, path },
        extension: { name: plan.extension.name, version: plan.extension.version, description: plan.extension.description },
        existing: plan.existing ? { extensionId: plan.existing.extensionId, version: plan.existing.version, commit: plan.existing.commit } : null,
        permissions: { requested: plan.permissions.requested, blocked: plan.permissions.blocked, state: plan.permissions.state },
        components: plan.components.map(componentView),
        maxSelected: INSTALL_PLAN.MAX_SELECTED,
        notices: plan.notices,
    };
}

/** 계획 만들기 응답 — 후보가 여럿이면 고를 목록 */
export function createdPlanView(created: CreatedPlan) {
    return created.kind === 'choices'
        ? { choices: created.choices }
        : { plan: planSummary(created.stored.id, created.stored.plan!, created.stored.expiresAt) };
}

export function appliedSummary(stored: Pick<StoredInstallPlan, 'id' | 'address' | 'appliedAt'>, result: InstallResult, connections: McpServerConnection[]) {
    return {
        id: stored.id,
        status: 'applied' as const,
        address: stored.address,
        appliedAt: stored.appliedAt ? stored.appliedAt.toISOString() : null,
        result,
        connections,
    };
}

/** 구성요소 하나의 내용 — 사람이 설치 전에 읽는다 */
export function componentContent(c: PlanComponent) {
    switch (c.kind) {
        case 'skill':
            return { id: c.id, kind: c.kind, name: c.name, content: c.content, assets: c.assets.map(({ relPath, content }) => ({ relPath, content })) };
        case 'agent':
            return { id: c.id, kind: c.kind, name: c.name, content: c.systemPrompt, assets: [] };
        case 'mcp':
            return {
                id: c.id, kind: c.kind, name: c.name, assets: [],
                content: JSON.stringify(c.transport === 'stdio'
                    ? { command: c.command, args: c.args, env: { ...c.env, ...Object.fromEntries(c.inputs.map((i) => [i.key, ''])) } }
                    : { url: c.url }, null, 2),
            };
    }
}
