/**
 * 도구 결과 미디어 저장처 — 실행 중인 도구 호출이 속한 작업 공간에 파일을 쓰는 통로를 호출 경로 아래
 * (외부 MCP 클라이언트)까지 인자 없이 전한다(utils/tool-call-context 와 같은 방식).
 *
 * 에이전트 작업의 도구 호출은 작업 공간이 있어, 외부 도구가 돌려준 이미지·오디오를 파일로 저장할 수 있다.
 * 채팅 런타임은 계정 소유 저장처를 제공할 수 있다. 저장처가 없으면 호출부가 생략 안내만 적는다.
 *
 * @module utils/tool-media-sink
 */
import { AsyncLocalStorage } from 'node:async_hooks';

export interface ToolMediaSink {
    /** 도구가 실행되는 서버 작업 공간인가 — 모델이 bash·파일 도구로 이 파일을 바로 쓸 수 있다 */
    workspace?: boolean;
    /** 저장처가 경로 가드·쿼터를 적용한다. 전달 URL 이 있으면 반환하고, 실패하면 throw. */
    save(relPath: string, data: Buffer, media?: { kind: 'image' | 'audio'; mime: string }): Promise<void | string>;
    /** 실행 권한을 주어 저장한다 — 작업 공간만 */
    saveExecutable?(relPath: string, data: Buffer): Promise<void>;
    /** 작업 공간의 파일을 읽는다 — 없으면 throw */
    read?(relPath: string): Promise<string>;
}

const storage = new AsyncLocalStorage<ToolMediaSink>();

/** sink 가 없으면 문맥을 열지 않고 그대로 실행한다. */
export function runWithToolMediaSink<T>(sink: ToolMediaSink | undefined, fn: () => T): T {
    return sink ? storage.run(sink, fn) : fn();
}

/** 지금 실행 중인 도구 호출의 미디어 저장처 — 문맥 밖이면 undefined. */
export function getToolMediaSink(): ToolMediaSink | undefined {
    return storage.getStore();
}

/**
 * 작업 런타임 → 저장처. 서버 쪽 작업 공간이 있을 때만 준다 — 로컬 실행 작업의 작업 공간은 사용자의 실제 폴더라
 * 도구 결과를 말없이 써 넣지 않는다.
 */
export function toolMediaSinkFor(
    runtime: { localWorkdir: string | null; writeWorkspaceFile(relPath: string, content: Buffer, opts?: { executable?: boolean }): Promise<void>; readWorkspaceFile(relPath: string): Promise<string> } | null | undefined,
): ToolMediaSink | undefined {
    return runtime && runtime.localWorkdir !== null
        ? {
            workspace: true,
            save: (relPath, data) => runtime.writeWorkspaceFile(relPath, data),
            saveExecutable: (relPath, data) => runtime.writeWorkspaceFile(relPath, data, { executable: true }),
            read: (relPath) => runtime.readWorkspaceFile(relPath),
        }
        : undefined;
}
