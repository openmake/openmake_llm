/**
 * 도구 작업 공간 포트 — 내장 도구(add-on 기여 포함)가 실행 중인 에이전트 작업의 작업 공간에 파일을 놓는다.
 *
 * 작업 공간은 서버 샌드박스뿐이다. 채팅이나 사용자 컴퓨터에서 실행하는 작업에는 없다.
 *
 * @module runtime-ports/tool-workspace
 */
import { getToolMediaSink } from '../utils/tool-media-sink';

export interface ToolWorkspace {
    /** 작업 공간의 파일 — 없거나 읽지 못하면 null */
    read(relPath: string): Promise<string | null>;
    /** 작업 공간 상대 경로에 쓴다 — 경로 검사·용량 상한은 작업 공간이 적용하고, 어기면 throw. `executable` 이면 실행 권한을 주어 쓴다(작업 공간이 지원할 때) */
    write(relPath: string, data: Buffer, opts?: { executable?: boolean }): Promise<void>;
}

export function getToolWorkspace(): ToolWorkspace | undefined {
    const sink = getToolMediaSink();
    return sink?.workspace ? {
        read: async (relPath) => {
            try { return await sink.read?.(relPath) ?? null; } catch { return null; }
        },
        write: async (relPath, data, opts) => {
            await (opts?.executable && sink.saveExecutable ? sink.saveExecutable(relPath, data) : sink.save(relPath, data));
        },
    } : undefined;
}
