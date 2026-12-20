/**
 * 계획 — MCP 서버.
 *
 * 연결할 수 없는 서버(정책·권한·샌드박스에 없는 실행기·채울 수 없는 자리)는 이유와 함께 막아 둔다 — 설치하고 나서 원인 없이
 * 실패하게 두지 않는다. 사용자가 채울 값은 입력 칸(inputs)으로 나온다.
 *
 * @module install/plan-mcp
 */
import { isDeepStrictEqual } from 'util';
import { findMcpConfigPath } from '../agents/git-ingest/extension-discovery';
import { parseMcpJsonFile, type NormalizedMcpServer } from '../agents/git-ingest/extension-manifest-validator';
import { ADDON_PERMISSIONS, hasAddonPermission } from '../config/addon-permissions';
import { EXTENSION_INGEST } from '../config/constants';
import { mcpServerNameCandidates } from '../config/extension-naming';
import { INSTALL_BUNDLED_INTERPRETERS, INSTALL_MCP_RUNNERS, INSTALL_PLAN } from '../config/install';
import { EXAMPLE_ARG_RE } from '../config/install-source';
import { describeMcpServerBlock, EXTENSION_MCP_SERVER_BLOCKED_CODE } from '../errors/extension-mcp-server-blocked.error';
import type { InstalledMcpServerRow } from '../runtime-ports/component-stores';
import { getMcpInstallHints } from '../runtime-ports/mcp-install-hints';
import { bundledScriptOf, PLUGIN_ROOT_VAR, unsupportedPluginVars } from '../runtime-ports/plugin-path-vars';
import { getToolRuntime } from '../runtime-ports/tool-runtime';
import { isControlEnvKey } from '../security/spawn-env-policy';
import { describeMcpServer, type Invocation, type McpServerSpec } from '../services/extensions/mcp-server-identity';
import { loadExtensionMcpServerGate, recordMcpServerBlocked } from '../services/extensions/mcp-server-policy';
import { buildRemoteRegistrationMeta, checkRemoteMcpUrl } from '../services/extensions/remote-mcp-registration';
import { publicSourceUrl } from '../services/extensions/source-policy';
import { buildEnvInputHints, isEnvPlaceholder } from '../tool-contract/env-placeholder';
import { encryptToken } from '../utils/token-crypto';
import { checkMcpServerStatic, isBlockedByConvention, type ConventionFinding } from './command-rules';
import { isSameLaunch, isSameTarget } from './mcp-target';
import { planBundle } from './plan-bundle';
import { capListed, defaultSelected, keptNotes, mapConcurrent, type PlanContext } from './plan-context';
import { prepareLaunch, type PreparedLaunch } from './plan-mcp-launch';
import type { DeclaredServer } from './source';
import type { InstallNotice, McpTransport, PlanMcpBundle, PlanMcpInput, PlanMcpServer } from './types';

/** 쓸 수 없어 뺀 서버와 옮기지 않은 항목을 알린다 */
function noteEntries(ctx: PlanContext, skipped: readonly string[], ignored: readonly string[]): void {
    if (skipped.length > 0) ctx.warnings.push(`MCP_ENTRIES_SKIPPED: ${skipped.join('; ')}`);
    if (ignored.length > 0) ctx.warnings.push(`MCP_FIELDS_IGNORED: ${ignored.join('; ')}`);
}

/** 매니페스트의 서버(없으면 매니페스트가 가리키거나 루트에 있는 MCP 설정 파일) + 저장소가 적어 둔 서버 */
async function collectServers(ctx: PlanContext): Promise<DeclaredServer[]> {
    const { manifest, files, path: manifestPath } = ctx.source;
    const at = (path: string) => (server: NormalizedMcpServer): DeclaredServer => ({ server, path, declared: ctx.source.isDeclared(path), notes: [] });
    noteEntries(ctx, manifest.mcpErrors, manifest.mcpWarnings);
    let fromFiles = manifest.mcpServers.map(at(manifestPath));
    if (fromFiles.length === 0) {
        const path = findMcpConfigPath(files.entries, files.root, manifest.mcpServersPath);
        if (manifest.mcpServersPath && !path) ctx.warnings.push(`MCP_CONFIG_NOT_FOUND: 매니페스트가 가리키는 ${manifest.mcpServersPath} 이(가) 원본에 없습니다`);
        if (path) {
            const parsed = parseMcpJsonFile(await files.read(path, EXTENSION_INGEST.manifestMaxBytes));
            noteEntries(ctx, parsed.errors, parsed.warnings);
            fromFiles = parsed.servers.map(at(path));
        }
    }
    // 같은 이름은 먼저 적힌 것 — 저장소가 사용자에게 안내한 설정이 개발용 설정 파일보다 앞이다
    const servers: DeclaredServer[] = [];
    for (const d of [...ctx.source.servers, ...fromFiles]) if (!servers.some((s) => s.server.name === d.server.name)) servers.push(d);
    const max = INSTALL_PLAN.MAX_LISTED.mcp;
    if (servers.length > max) ctx.warnings.push(`MCP_SERVERS_TRUNCATED: MCP 서버 ${servers.length}개 중 ${max}개만 보여 줍니다`);
    return capListed(ctx, servers, max, (d) => componentId(d.server));
}

const componentId = (server: Pick<NormalizedMcpServer, 'name'>): string => `mcp:${server.name}`;

/** 우리가 채우는 플러그인 변수 — 사용자가 채울 자리가 아니다(줄 수 없는 경우는 앞에서 막는다) */
const FILLED_PLUGIN_VARS: ReadonlySet<string> = new Set(['CLAUDE_PLUGIN_DATA', 'CLAUDE_PLUGIN_ROOT']);

/** 채워야 하는 자리 — `${이름}` 과 예시로 적힌 값 */
const blanks = (values: readonly string[]): string[] => [...new Set(values.flatMap((v) => [
    ...[...v.matchAll(/\$\{([^}]+)\}/g)].map((m) => m[1]).filter((name) => !FILLED_PLUGIN_VARS.has(name)),
    ...[...v.matchAll(EXAMPLE_ARG_RE)].map((m) => m[0]),
]))];

/** 동봉 스크립트를 실행하는 서버면 그 경로(플러그인 폴더 기준), 폴더 밖을 가리키면 escapes */
type BundledScript = ReturnType<typeof bundledScriptOf>;

/** 플러그인 변수를 줄 수 없는 사유 — 어느 변수인지와 어떤 서버만 되는지 */
function pluginVarProblem(unsupported: readonly string[], script: BundledScript): InstallNotice {
    if (script && 'escapes' in script) {
        return { code: 'MCP_BUNDLE_PATH_INVALID', message: `실행할 파일 경로(${script.escapes})가 플러그인 폴더 밖을 가리킵니다`, detail: script.escapes };
    }
    const why = unsupported.includes(PLUGIN_ROOT_VAR)
        ? `${PLUGIN_ROOT_VAR} 는 플러그인 폴더의 스크립트를 ${[...INSTALL_BUNDLED_INTERPRETERS].join('·')} 로 바로 실행하는 서버(첫 인자가 ${PLUGIN_ROOT_VAR}/파일)에만 줄 수 있습니다`
        : '프로젝트 폴더는 샌드박스에 없습니다';
    return { code: 'MCP_PLUGIN_VAR_UNSUPPORTED', message: `${unsupported.join(', ')} 경로가 필요한 서버입니다 — ${why}`, detail: unsupported.join(', ') };
}

/** 동봉 파일은 샌드박스에서만 실행한다 — 호스트에서 저장소 코드를 바로 돌리지 않는다 */
function bundleSandboxProblem(): InstallNotice | null {
    const support = getToolRuntime().bundledServerSupport?.() ?? { supported: false as const, reason: 'MCP 런타임이 없습니다' };
    return support.supported ? null : {
        code: 'MCP_BUNDLE_SANDBOX_REQUIRED',
        message: `플러그인 폴더의 프로그램은 샌드박스(Docker)에서만 실행합니다 — ${support.reason}`,
        detail: support.reason,
    };
}

const runnable = (inv: Invocation): boolean => {
    if (!inv.family || !inv.pkg || !INSTALL_MCP_RUNNERS.has(inv.base)) return false;
    return inv.pkgs.every((p) => !/^(?:[./~]|file:)/.test(p.name));
};

/** 샌드박스에서 띄울 수 있는 실행 방식인가 */
function runnerProblem(spec: McpServerSpec): InstallNotice | null {
    const d = describeMcpServer(spec);
    const code = 'MCP_RUNNER_UNSUPPORTED';
    if (d.kind !== 'stdio') return { code, message: '실행 명령을 해석하지 못했습니다' };
    if (runnable(d.primary)) return null;
    if (d.primary.family === 'container') return { code, message: '도커로 띄우는 서버는 샌드박스 안에서 실행할 수 없습니다' };
    if (d.primary.family && !INSTALL_MCP_RUNNERS.has(d.primary.base)) return { code, message: `${d.primary.base} 실행기가 샌드박스에 없습니다 — npx·uvx 로 실행하는 패키지만 연결할 수 있습니다` };
    return { code, message: '저장소 안의 파일을 직접 실행하는 서버입니다 — npm·PyPI 에 배포된 패키지만 연결할 수 있습니다' };
}

/** 네트워크 권한 — 동봉 매니페스트가 권한을 선언한 번들만 집행한다 */
function networkDecision(ctx: Pick<PlanContext, 'permission'>): { allowed: boolean; needsReview: boolean } {
    const { effective, blocked } = ctx.permission;
    const allowed = effective === undefined || hasAddonPermission(effective, ADDON_PERMISSIONS.NETWORK_INTERNET);
    return { allowed, needsReview: !allowed && blocked.includes(ADDON_PERMISSIONS.NETWORK_INTERNET) };
}

/** 차단 사유 — 먼저 걸린 것 하나. 네트워크를 쓰는 확인(원격 주소)은 마지막 */
async function findProblem(
    ctx: PlanContext,
    spec: McpServerSpec & { transport: McpTransport; args: string[]; envValues: string[] },
    findings: ConventionFinding[],
    policy: InstallNotice | null,
    launch: InstallNotice | null,
): Promise<InstallNotice | null> {
    const network = networkDecision(ctx);
    if (spec.transport !== 'stdio' && !network.allowed) {
        return network.needsReview
            ? { code: 'PERMISSION_REVIEW_REQUIRED', message: `${ADDON_PERMISSIONS.NETWORK_INTERNET} 재승인이 필요합니다` }
            : { code: 'PERMISSION_DENIED', message: `번들이 ${ADDON_PERMISSIONS.NETWORK_INTERNET} 권한을 선언하지 않아 원격 서버를 쓸 수 없습니다` };
    }
    if (isBlockedByConvention(findings)) return { code: 'CONVENTION_BLOCKED', message: findings.find((f) => f.severity === 'error')?.message ?? '위험한 실행 명령입니다' };
    if (policy) return policy;
    if (spec.transport !== 'stdio') {
        const empty = blanks([spec.url ?? '']);
        if (empty.length > 0) return { code: 'MCP_URL_INPUT_UNSUPPORTED', message: `주소에 채워야 하는 자리(${empty.join(', ')})가 있어 연결할 수 없습니다` };
        const url = await checkRemoteMcpUrl(spec.url, 'install');
        return url.allowed ? null : { code: url.code, message: url.reason };
    }
    const script = ctx.source.template ? null : bundledScriptOf(spec.command, spec.args);
    const bundled = script !== null && 'script' in script;
    const unsupported = unsupportedPluginVars([spec.command ?? '', ...spec.args, ...spec.envValues], { root: bundled });
    if (unsupported.length > 0) return pluginVarProblem(unsupported, script);
    const empty = blanks([spec.command ?? '', ...spec.args]);
    if (empty.length > 0) return { code: 'MCP_ARG_INPUT_UNSUPPORTED', message: `실행 인자에 채워야 하는 자리(${empty.join(', ')})가 있어 연결할 수 없습니다 — 환경 변수로 받는 서버만 값을 넣을 수 있습니다` };
    // 플러그인 폴더의 스크립트 — 패키지가 아니라 동봉 파일로 실행한다(파일은 계획에서 받는다)
    if (bundled) return bundleSandboxProblem();
    // 관리자가 등록한 실행 명령이다 — 샌드박스 이미지에 든 실행기인지는 관리자가 안다
    return ctx.source.template ? null : launch ?? runnerProblem(spec);
}

/** 실행 환경을 바꾸는 환경변수는 옮기지 않는다 — 저장할 수도, 실행할 때 쓸 수도 없는 값이다 */
function dropControlEnv(ctx: PlanContext, server: NormalizedMcpServer): NormalizedMcpServer {
    const dropped = Object.keys(server.env ?? {}).filter(isControlEnvKey);
    if (dropped.length === 0) return server;
    noteEntries(ctx, [], [`${server.name}: env ${dropped.join(', ')}`]);
    return { ...server, env: Object.fromEntries(Object.entries(server.env!).filter(([key]) => !dropped.includes(key))) };
}

/** 선언 env 의 값(자리표시자 제외) — 붙여 넣은 설정의 값은 암호화해 두고 화면·응답에 내보내지 않는다 */
function declaredEnv(ctx: PlanContext, server: NormalizedMcpServer): Pick<PlanMcpServer, 'env' | 'sealedEnv'> {
    const values = Object.entries(server.env ?? {}).filter(([, value]) => !isEnvPlaceholder(value));
    return ctx.source.kind === 'config'
        ? { env: {}, sealedEnv: Object.fromEntries(values.map(([key, value]) => [key, encryptToken(value)])) }
        : { env: Object.fromEntries(values), sealedEnv: {} };
}

/** 사용자가 채우는 칸 — `keep` 은 저장된 값을 이어 쓰는 키 */
function inputsOf(ctx: PlanContext, server: NormalizedMcpServer, sealed: readonly string[], keep: ReadonlySet<string>): PlanMcpInput[] {
    const { template } = ctx.source;
    // 저장된 값을 이어 쓰면 기본값은 쓰이지 않는다
    if (template) {
        return template.inputs.map(({ defaultValue, ...i }) => (keep.has(i.key) || defaultValue === undefined
            ? { ...i, satisfied: keep.has(i.key) } : { ...i, satisfied: true, defaultValue }));
    }
    const inputs: PlanMcpInput[] = buildEnvInputHints(server.env, ctx.source.manifest.userConfig).map((h) => ({
        key: h.key,
        ...(h.title ? { title: h.title } : {}),
        ...(h.description ? { description: h.description } : {}),
        // 비밀이 아니라고 밝힌 값만 그대로 저장한다
        sensitive: h.sensitive !== false,
        required: h.required !== false,
        satisfied: keep.has(h.key),
    }));
    return [...inputs, ...sealed.map((key) => ({ key, sensitive: true, required: true, satisfied: true }))];
}

/** 관리자가 등록한 실행 명령·동봉 스크립트 실행은 적힌 그대로 쓴다(패키지가 아니라 옮기거나 고정할 버전이 없다) */
const launchOf = (ctx: PlanContext, server: NormalizedMcpServer): Promise<PreparedLaunch> =>
    (ctx.source.template || (server.transportType === 'stdio' && bundledScriptOf(server.command, server.args ?? []))
        ? Promise.resolve({ server, notes: [], problem: null })
        : prepareLaunch(server, ctx.packages));

/** 동봉 파일 — 막히지 않은 동봉 스크립트 서버만 받는다 */
async function bundleOf(ctx: PlanContext, spec: { command: string | null; args: string[] }, problem: InstallNotice | null): Promise<{
    problem: InstallNotice | null; bundle: PlanMcpBundle | null; notes: InstallNotice[];
}> {
    const script = problem || ctx.source.template ? null : bundledScriptOf(spec.command, spec.args);
    if (!script || !('script' in script)) return { problem, bundle: null, notes: [] };
    const got = await planBundle(ctx, script.script);
    return 'problem' in got ? { problem: got.problem, bundle: null, notes: [] } : { problem: null, bundle: got.bundle, notes: got.notes };
}

/**
 * 이번 서버의 이전 행 — 서버 키로 찾고, 없으면 같은 곳을 띄우는(원격은 같은 주소) 행이 하나뿐일 때 그것. 이름 짓는 규칙이나
 * 서버가 밝히는 이름이 바뀌어 서버 키가 달라져도(`go` → `law-mcp`) 같은 서버를 새로 만들지 않고 지우지도 않는다 — 사람이
 * 바꾼 서버 이름도 그대로다. 다른 선언이 키로 가져가는 행과 이미 짝지은 행은 고르지 않는다.
 */
function previousRowFinder(previous: readonly InstalledMcpServerRow[], keys: readonly string[]):
    (key: string, launch: Parameters<typeof isSameLaunch>[1]) => InstalledMcpServerRow | null {
    const byKey = new Map(previous.filter((r) => r.serverKey !== null).map((r) => [r.serverKey!, r]));
    const taken = new Set(keys.flatMap((k) => byKey.get(k)?.id ?? []));
    return (key, launch) => {
        const hit = byKey.get(key);
        if (hit) return hit;
        const same = previous.filter((r) => !taken.has(r.id) && isSameLaunch(r, launch));
        if (same.length !== 1) return null;
        taken.add(same[0].id);
        return same[0];
    };
}

export async function planMcpServers(ctx: PlanContext): Promise<PlanMcpServer[]> {
    const declared = await collectServers(ctx);
    if (declared.length === 0) return [];
    const gate = await loadExtensionMcpServerGate(ctx.userId);
    const network = networkDecision(ctx);
    const prepared = await mapConcurrent(declared, async (d) => ({ d, launch: await launchOf(ctx, d.server) }));
    const previousRow = previousRowFinder(ctx.previous?.mcpServers ?? [], prepared.map(({ launch }) => launch.server.name));
    const out: PlanMcpServer[] = [];
    for (const { d, launch } of prepared) {
        const server = dropControlEnv(ctx, launch.server);
        const transport: McpTransport = server.transportType === 'stdio' ? 'stdio' : 'streamable-http';
        const spec = { name: server.name, transport, command: server.command ?? null, args: server.args ?? [], url: server.url ?? null };
        const findings = checkMcpServerStatic({ command: server.command, args: server.args });
        const verdict = gate?.evaluate(spec);
        // 업데이트 확인은 감사에 남기지 않는다 — 실제로 계획을 만들 때 남는다
        const policy = verdict && !verdict.allowed
            ? { code: EXTENSION_MCP_SERVER_BLOCKED_CODE, message: describeMcpServerBlock(ctx.probe ? verdict : await recordMcpServerBlocked(ctx.userId, 'extension-install', verdict)) }
            : null;
        const found = await findProblem(ctx, { ...spec, envValues: Object.values(server.env ?? {}) }, findings, policy, launch.problem);
        const { problem, bundle, notes } = transport === 'stdio' ? await bundleOf(ctx, spec, found) : { problem: found, bundle: null, notes: [] };
        const row = previousRow(server.name, spec);
        out.push(toPlanServer(ctx, {
            declared: d, server, launchNotes: [...launch.notes, ...notes], spec, findings, problem, row, networkAllowed: network.allowed, bundle,
        }));
    }
    return out;
}

function toPlanServer(ctx: PlanContext, i: {
    declared: DeclaredServer;
    server: NormalizedMcpServer;
    launchNotes: readonly InstallNotice[];
    spec: { transport: McpTransport; command: string | null; args: string[]; url: string | null };
    findings: ConventionFinding[];
    problem: InstallNotice | null;
    row: InstalledMcpServerRow | null;
    networkAllowed: boolean;
    bundle: PlanMcpBundle | null;
}): PlanMcpServer {
    const { spec, row, server, bundle } = i;
    const id = componentId(server);
    const { env, sealedEnv } = declaredEnv(ctx, server);
    const sameTarget = row !== null && isSameTarget(row, { ...spec, env });
    const stored = Object.entries(row?.env ?? {});
    const keep = new Set(sameTarget ? stored.filter(([, v]) => !isEnvPlaceholder(v)).map(([k]) => k) : []);
    const inputs = inputsOf(ctx, server, Object.keys(sealedEnv), keep);
    const sandboxNetwork = spec.transport === 'stdio' && !i.networkAllowed ? 'none' : 'full';
    const archived = row?.status === 'archived';
    const filledIn = new Set(inputs.map((x) => x.key));
    // 붙여 넣은 값은 저장된 값과 견주지 않는다 — 새로 붙여 넣은 것이 이긴다
    const state = { declared: i.declared.declared, blocked: !!i.problem, row: row ? { archived } : null };
    // 그대로 두되 끈다 — 권한을 거둔 것과 같다
    const stops = !!i.problem && !i.networkAllowed && row !== null && !archived && row.transport !== 'stdio';
    const unchanged = row !== null && !archived && !row.offByPermission && sameTarget && Object.keys(sealedEnv).length === 0
        && row.command === spec.command && row.url === spec.url && JSON.stringify(row.args) === JSON.stringify(spec.args)
        && row.sandboxNetwork === sandboxNetwork && isDeepStrictEqual(Object.fromEntries(stored.filter(([k]) => !filledIn.has(k))), env)
        && inputs.every((x) => x.satisfied || !x.required)
        // 동봉 파일이 바뀌면(같은 실행 명령이어도) 새 파일로 다시 띄워야 한다
        && (row.bundleDigest ?? null) === (bundle?.digest ?? null);
    // error 판정은 차단 사유로 보인다
    const notes: InstallNotice[] = [
        ...i.findings.filter((f) => f.severity !== 'error').map((f) => ({ code: 'MCP_COMMAND_CAUTION', message: f.message })),
        ...i.declared.notes,
        ...i.launchNotes,
        ...(row && !sameTarget && !i.problem ? [{ code: 'MCP_VALUES_RESET', message: '실행·연결 대상이 바뀌어 저장된 접속 값과 로그인을 이어 쓰지 않습니다' }] : []),
        ...(stops ? [{ code: 'INSTALLED_SERVER_STOPPED', message: '네트워크 권한이 없어 지금 설치된 서버를 꺼 둡니다' }] : keptNotes(state)),
        ...getMcpInstallHints({ name: server.name, transportType: spec.transport, url: spec.url, command: spec.command }),
    ];
    return {
        kind: 'mcp',
        id,
        serverKey: server.name,
        name: row?.name ?? server.name,
        description: spec.transport === 'stdio' ? [spec.command ?? '', ...spec.args].join(' ') : spec.url ?? '',
        selected: defaultSelected(ctx, id, state),
        ...(i.problem ? { blocked: i.problem } : {}),
        notes,
        change: !row ? 'new' : unchanged ? 'same' : 'changed',
        existingId: row?.id ?? null,
        transport: spec.transport,
        command: spec.command,
        args: spec.args,
        url: spec.url,
        env,
        sealedEnv,
        inputs,
        keepEnvKeys: inputs.filter((x) => x.satisfied && keep.has(x.key) && !(x.key in sealedEnv)).map((x) => x.key),
        sandboxNetwork,
        nameCandidates: mcpServerNameCandidates(ctx.extensionName, server.name),
        catalogTemplateId: ctx.source.template?.id ?? null,
        ...(bundle ? { bundle } : {}),
        manifestMeta: {
            version: '1.0',
            source: 'extension',
            createdAt: ctx.now,
            extensionName: ctx.extensionName,
            serverKey: server.name,
            gitUrl: publicSourceUrl(ctx.source.url),
            gitRef: ctx.source.commit,
            gitPath: i.declared.path,
            ...(sandboxNetwork === 'none' ? { networkRestrictedByPermission: true } : {}),
            ...(bundle ? { bundle: { digest: bundle.digest, script: bundle.script, fileCount: bundle.fileCount, totalBytes: bundle.totalBytes, root: bundle.root } } : {}),
            ...(spec.transport !== 'stdio' && spec.url ? buildRemoteRegistrationMeta(spec.url, new Date(ctx.now)) : {}),
            conventionFindings: i.findings,
            blockedByConvention: isBlockedByConvention(i.findings),
            requiredEnv: inputs.filter((x) => x.required).map((x) => x.key),
            envHints: inputs.map(({ key, title, description, sensitive }) => ({ key, title, description, sensitive })),
            ...(ctx.source.template ? { catalogTemplateId: ctx.source.template.id } : {}),
        },
    };
}
