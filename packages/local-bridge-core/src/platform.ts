/**
 * OS 별 차이 — 셸·PATH 구분자·폴더 이름·일괄 승인 (Companion P4, Windows 지원).
 * 플랫폼을 인자로 받는 순수 함수로 둔다 — macOS 개발 장비에서 Windows 분기를 테스트할 수 있어야 한다.
 */
import { SANDBOX_ENABLED } from './constants';

/** 셸 명령을 실행할 실행 파일과 인자. Windows 는 cmd.exe, 그 밖은 bash. */
export function shellInvocation(command: string, platform: NodeJS.Platform = process.platform, comSpec = process.env.ComSpec): { file: string; args: string[] } {
    if (platform === 'win32') return { file: comSpec || 'cmd.exe', args: ['/d', '/s', '/c', command] };
    return { file: '/bin/bash', args: ['-c', command] };
}

/** PATH 환경변수의 구분자 */
export function pathListSeparator(platform: NodeJS.Platform = process.platform): string {
    return platform === 'win32' ? ';' : ':';
}

/** 경로의 마지막 구간(폴더 이름) — 두 구분자를 모두 본다. 루트면 경로 그대로. */
export function folderNameOf(root: string): string {
    const parts = root.split(/[\\/]+/).filter(Boolean);
    return parts.length > 0 ? parts[parts.length - 1] : root;
}

/**
 * 같은 작업 안의 일괄 승인("이 작업 동안 모두 허용")을 받을 수 있는가 — exec 를 OS 샌드박스로 실제로 가두고 있을 때만 받는다.
 * 지금 샌드박스는 macOS `sandbox-exec` 뿐이라 macOS 이고 exec 샌드박스가 켜져 있을 때(`SANDBOX_ENABLED` — `OMK_BRIDGE_SANDBOX=0`
 * 이 아님)만 참이다. Linux·Windows, 샌드박스를 끈 macOS 는 받지 않는다 — 대체 격리 수단이 준비될 때까지 명령마다 확인한다
 * (코어는 'all' 을 이번 명령만 허용으로 낮춘다). `sandboxEnabled` 는 코어가 exec 를 감싸는 값과 같아야 한다(기본값이 그 값).
 */
export function bulkApprovalAllowed(platform: NodeJS.Platform = process.platform, sandboxEnabled: boolean = SANDBOX_ENABLED): boolean {
    return platform === 'darwin' && sandboxEnabled;
}
