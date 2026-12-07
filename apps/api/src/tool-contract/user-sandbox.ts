/**
 * ============================================================
 * UserSandbox - 사용자 데이터 격리 환경
 * ============================================================
 *
 * 각 사용자별로 독립된 작업 디렉토리를 제공하고,
 * 다른 사용자의 데이터에 접근하지 못하도록 격리합니다.
 *
 * @module mcp/user-sandbox
 * @description
 * - 사용자별 격리된 디렉토리 구조: workspace/, data/, temp/
 * - Path Traversal 공격 방어 (trailing separator 검사)
 * - 상대 경로 → 안전한 절대 경로 변환
 * - 사용자별 SQLite DB, 대화 DB, 설정 파일 경로 관리
 * - 사용자 데이터 삭제, 임시 파일 정리, 디스크 사용량 계산
 * - UserContext 인터페이스 정의 (MCP 요청 시 사용자 정보 전달)
 *
 * @security
 * - validatePath(): trailing separator 추가로 prefix 우회 공격 방지
 * - resolvePath(): 절대/상대 경로 모두 사용자 루트 내로 제한
 *
 * 디렉토리 구조:
 * ```
 * USER_DATA_ROOT/
 * └── {userId}/
 *     ├── workspace/    # 작업 디렉토리 (fs_read_file 등의 기준)
 *     ├── data/          # 사용자 DB 및 데이터 파일
 *     │   └── user.db
 *     ├── temp/          # 임시 파일 (자동 정리 대상)
 *     └── config.json    # 사용자 설정
 * ```
 */

import * as path from 'path';
import * as fs from 'fs';
import { getConfig } from '../config/env';
import { createLogger } from '../utils/logger';

/** 사용자 데이터 루트 경로 (config에서 로드 — 지연 평가로 Bun 병렬 테스트 레이스 방어) */
function getUserDataRoot(): string {
    return getConfig().userDataPath ?? './data/users';
}
const logger = createLogger('UserSandbox');

/**
 * 사용자별 격리된 작업 환경 관리 클래스
 *
 * 모든 메서드가 static으로 정의되어 인스턴스 생성 없이 사용합니다.
 * UnifiedMCPClient(mcp/unified-client.ts)가 도구 결과 경로 정규화에 사용합니다.
 *
 * @class UserSandbox
 */
export class UserSandbox {
    /**
     * 사용자별 작업 디렉토리 경로 반환
     *
     * 파일시스템 도구의 상대 경로 기준점으로 사용됩니다.
     *
     * @param userId - 사용자 ID
     * @returns 절대 경로 (USER_DATA_ROOT/{userId}/workspace)
     */
    static getWorkDir(userId: string | number): string {
        return path.resolve(getUserDataRoot(), String(userId), 'workspace');
    }

    /**
     * 경로 접근 권한 검증
     *
     * 사용자가 자신의 디렉토리 외부로 접근하려는 시도를 차단합니다.
     *
     * @param userId - 사용자 ID
     * @param targetPath - 검증할 대상 경로
     * @returns 접근 허용이면 true, 거부이면 false
     *
     * @security Path Traversal 공격 방어
     * - trailing separator 추가로 prefix 우회 차단
     * - 예: 사용자 "1"이 "/data/users/10" 접근 시도 차단
     * - 기존: "/data/users/10".startsWith("/data/users/1") = true (취약)
     * - 수정: "/data/users/10/".startsWith("/data/users/1/") = false (안전)
     */
    static validatePath(userId: string | number, targetPath: string): boolean {
        const userRoot = path.resolve(getUserDataRoot(), String(userId));
        const resolvedPath = path.resolve(targetPath);

        // 🔒 보안 강화: trailing separator 추가로 prefix 우회 방지
        // 예: 사용자 "1"의 userRoot = "/data/users/1"
        // 공격자가 "/data/users/10"에 접근 시도 시:
        // - 기존: "/data/users/10".startsWith("/data/users/1") = true (취약!)
        // - 수정: "/data/users/10/".startsWith("/data/users/1/") = false (안전!)
        const userRootWithSep = userRoot + path.sep;
        const resolvedPathWithSep = resolvedPath + path.sep;

        // 정확히 userRoot이거나 userRoot 하위 경로인지 확인
        const isExactMatch = resolvedPath === userRoot;
        const isSubPath = resolvedPathWithSep.startsWith(userRootWithSep);

        if (!isExactMatch && !isSubPath) {
            logger.warn(`⚠️ 경로 접근 거부: ${resolvedPath} (사용자: ${userId})`);
            return false;
        }

        // 🔒 심링크 탈출 차단 (2026-09-02 보안 리뷰 B5 NV): 어휘적 검사는 사용자 루트 안의 심링크가
        // 루트 밖을 가리키는 경우를 못 막는다. 존재하는 가장 깊은 조상의 realpath 가 루트 realpath 안에
        // 있어야 한다(아직 없는 경로는 조상만 검사 — 생성 자체는 허용). realpath 실패는 거부(fail-closed).
        if (!this.realPathStaysInside(resolvedPath, userRoot)) {
            logger.warn(`⚠️ 경로 접근 거부(심링크 탈출): ${resolvedPath} (사용자: ${userId})`);
            return false;
        }

        return true;
    }

    /**
     * resolvedPath 의 존재하는 가장 깊은 조상을 realpath 로 풀어 userRoot(realpath) 안에 있는지.
     * ⚠️ realpath 는 커널(realpath(3)) 판인 `.native` 로 — JS 판 `fs.realpathSync` 는 Node 26.14 이전에 링크 대상 속
     * `..` 를 글자로 먼저 접어, 링크 대상에 `..` 가 든 심링크 사슬을 커널과 다른 폴더로 풀고 루트 밖 경로를 통과시켰다.
     * 판정 뒤에는 풀지 않은 경로를 그대로 쓰므로 판정이 서버 Node 판에 기대면 안 된다(브리지 코어 safeFrom 과 같은 부류, 2026-12-08).
     */
    private static realPathStaysInside(resolvedPath: string, userRoot: string): boolean {
        let rootReal: string;
        try {
            rootReal = fs.existsSync(userRoot) ? fs.realpathSync.native(userRoot) : userRoot;
        } catch {
            return false;
        }
        // ⚠️ existsSync 는 심링크를 따라가므로 대상이 없는(dangling) 심링크를 "미존재" 로 봐 부모만
        // 검사하고 통과시킨다 — 이후 writeFile 이 그 심링크를 따라 루트 밖에 파일을 만든다. lstat 로
        // 링크 자체의 존재를 보고, dangling 이면 realpath 가 실패해 fail-closed 로 거부된다(2026-09-06).
        const existsNoFollow = (p: string): boolean => { try { fs.lstatSync(p); return true; } catch { return false; } };
        let probe = resolvedPath;
        for (;;) {
            if (existsNoFollow(probe)) break;
            const parent = path.dirname(probe);
            if (parent === probe) return true; // 파일시스템 루트까지 아무것도 없음 — 루트 자체가 미생성
            probe = parent;
        }
        let real: string;
        try {
            real = fs.realpathSync.native(probe);
        } catch {
            return false;
        }
        return real === rootReal || (real + path.sep).startsWith(rootReal + path.sep);
    }

    /**
     * 사용자 경로를 안전한 절대 경로로 변환
     *
     * 절대 경로는 validatePath()로 검증, 상대 경로는 작업 디렉토리 기준으로 해석합니다.
     * 접근이 거부되면 null을 반환합니다.
     *
     * @param userId - 사용자 ID
     * @param inputPath - 변환할 경로 (절대 또는 상대)
     * @returns 안전한 절대 경로 또는 접근 거부 시 null
     */
    static resolvePath(userId: string | number, inputPath: string): string | null {
        // 절대 경로인 경우 검증
        if (path.isAbsolute(inputPath)) {
            return this.validatePath(userId, inputPath) ? inputPath : null;
        }

        // 상대 경로는 사용자 작업 디렉토리 기준
        const resolved = path.resolve(this.getWorkDir(userId), inputPath);
        return this.validatePath(userId, resolved) ? resolved : null;
    }
}

/**
 * 사용자 컨텍스트 인터페이스
 *
 * MCP 도구 실행 시 서버에서 강제 주입하는 사용자 정보입니다.
 * MCPToolHandler의 두 번째 인자로 전달됩니다.
 *
 * @interface UserContext
 */
// UserContext 는 도구 계약(tool-contract/types)으로 옮겼다 — 이 런타임 밖에서도 쓰이기 때문이다 (2026-09-19).
export type { UserContext } from './types';

