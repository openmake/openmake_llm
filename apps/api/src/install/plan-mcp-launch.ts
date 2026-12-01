/**
 * 계획 — MCP 서버 실행 명령 정리. 같은 뜻의 실행기를 실행 이미지에 있는 것으로 옮기고, 버전이 없으면 지금 버전으로 고정한다.
 *
 * 본 것과 다른 것이 실행되지 않게, 고정할 수 없으면(패키지가 없거나 확인할 수 없음) 막는다. 적힌 버전이 배포되지 않았으면 그것도 막는다.
 *
 * @module install/plan-mcp-launch
 */
import type { NormalizedMcpServer } from '../agents/git-ingest/extension-manifest-validator';
import { isLauncherCommand, normalizeLaunch, pinLaunchArgs, type LaunchPackage } from './launch-command';
import type { PackageInfo, PackageLookup } from './package-registry';
import { toNotice } from './plan-context';
import type { InstallNotice } from './types';

export interface PreparedLaunch {
    server: NormalizedMcpServer;
    notes: InstallNotice[];
    /** 띄울 수 없는 이유 — 정책·권한 거절이 없을 때만 보여 준다 */
    problem: InstallNotice | null;
}

const problemOf = (server: NormalizedMcpServer, code: string, message: string): PreparedLaunch => ({ server, notes: [], problem: { code, message } });

const deprecatedNote = ({ deprecated }: PackageInfo): InstallNotice[] =>
    (deprecated ? [{ code: 'PACKAGE_DEPRECATED', message: `배포자가 더 쓰지 말라고 표시한 패키지입니다 — ${deprecated}` }] : []);

/** 버전이 적힌 실행 명령 — 확인하지 못하면 그대로 둔다(적힌 버전만 실행된다) */
async function checkPinned(server: NormalizedMcpServer, pkg: LaunchPackage, packages: PackageLookup): Promise<PreparedLaunch> {
    const found = await packages(pkg);
    if (found.status === 'missing') return problemOf(server, 'MCP_PACKAGE_NOT_FOUND', `${pkg.registryType}:${pkg.identifier}@${pkg.version} 은(는) 배포되지 않은 패키지 버전입니다`);
    return { server, problem: null, notes: found.status === 'found' ? deprecatedNote(found.info) : [] };
}

async function pin(server: NormalizedMcpServer, pkg: LaunchPackage, packages: PackageLookup): Promise<PreparedLaunch> {
    const label = `${pkg.registryType}:${pkg.identifier}${pkg.tag ? `@${pkg.tag}` : ''}`;
    const found = await packages(pkg.tag ? { ...pkg, version: pkg.tag } : pkg);
    if (found.status === 'missing') return problemOf(server, 'MCP_PACKAGE_NOT_FOUND', `${label} 은(는) 배포되지 않은 패키지입니다`);
    if (found.status === 'unavailable') return problemOf(server, 'MCP_VERSION_LOOKUP_FAILED', `${label} 의 버전을 확인하지 못했습니다 — 잠시 뒤 다시 시도하세요`);
    const args = pinLaunchArgs({ command: server.command, args: server.args }, pkg, found.info.version);
    if (!args) return problemOf(server, 'MCP_RUNNER_UNSUPPORTED', `${label} 의 버전을 고정할 수 없는 실행 명령입니다`);
    return {
        server: { ...server, args }, problem: null,
        notes: [
            { code: 'MCP_VERSION_PINNED', message: `버전이 정해져 있지 않아 지금 버전 ${found.info.version} 으로 고정했습니다` },
            ...deprecatedNote(found.info),
        ],
    };
}

export async function prepareLaunch(server: NormalizedMcpServer, packages: PackageLookup): Promise<PreparedLaunch> {
    if (server.transportType !== 'stdio') return { server, notes: [], problem: null };
    const words = [server.command ?? '', ...(server.args ?? [])];
    const launch = normalizeLaunch(words, server.env);
    if (!launch.ok) {
        // 옮길 수 없는 옵션이나 셸 문법이 있다 — 설치 원본이 달라질 수 있어 그대로 띄우지 않는다
        return isLauncherCommand(server.command) ? problemOf(server, 'MCP_RUNNER_UNSUPPORTED', launch.reason) : { server, notes: [], problem: null };
    }
    if (launch.server.url) {
        return {
            server: { name: server.name, transportType: 'streamable-http', url: launch.server.url },
            notes: [
                ...launch.warnings.map(toNotice),
                ...(words.includes('--header') ? [{ code: 'MCP_REMOTE_AUTH', message: '접속 헤더는 옮기지 않습니다 — 로그인(OAuth)을 제공하지 않는 서버면 연결되지 않습니다' }] : []),
            ],
            problem: null,
        };
    }
    const { command, args = [], env } = launch.server;
    const next: NormalizedMcpServer = { ...server, command, args, ...(env ? { env } : {}) };
    if (!launch.package) return problemOf(next, 'MCP_RUNNER_UNSUPPORTED', '버전을 고정할 수 없습니다 — npm·PyPI 에 배포된 패키지가 아니거나(저장소 주소·로컬 경로) 버전 범위가 적혀 있습니다');
    return launch.package.version !== null ? checkPinned(next, launch.package, packages) : pin(next, launch.package, packages);
}
