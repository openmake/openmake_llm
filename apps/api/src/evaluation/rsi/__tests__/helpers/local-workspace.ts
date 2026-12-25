/** 임시 폴더를 작업 폴더로 쓰는 실행기 — 컨테이너 없이 코드 에이전트의 도구와 채점을 돌린다. 네트워크 명령은 아무것도 하지 않는 가짜다. */
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { CodeWorkspace } from '../../code-agent-tools';

const TIMEOUT_MS = 30_000;

export interface LocalWorkspace extends CodeWorkspace { root: string; commands: string[] }

export function localWorkspace(): LocalWorkspace {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'rsi-code-'));
    const root = path.join(home, 'work');
    const bin = path.join(home, 'bin');
    const commands: string[] = [];
    const at = (rel: string): string => path.join(root, rel);
    return {
        root, commands,
        create: async () => {
            for (const dir of [root, bin]) fs.mkdirSync(dir, { recursive: true });
            for (const name of ['curl', 'wget', 'git', 'ssh', 'nc']) fs.writeFileSync(path.join(bin, name), '#!/bin/sh\nexit 7\n', { mode: 0o755 });
        },
        exec: async (command) => {
            commands.push(command);
            const started = Date.now();
            const r = spawnSync('bash', ['-c', command], { cwd: root, encoding: 'utf8', timeout: TIMEOUT_MS, env: { PATH: `${bin}:${process.env.PATH ?? ''}`, HOME: home, LANG: 'C.UTF-8' } });
            return { stdout: r.stdout ?? '', stderr: r.stderr ?? '', exitCode: r.status ?? -1, truncated: false, timedOut: r.signal !== null, durationMs: Date.now() - started };
        },
        writeFile: async (rel, content, opts) => {
            fs.mkdirSync(path.dirname(at(rel)), { recursive: true });
            fs.writeFileSync(at(rel), content);
            if (opts?.executable) fs.chmodSync(at(rel), 0o755);
        },
        readFile: async (rel) => fs.readFileSync(at(rel), 'utf8'),
        deleteFile: async (rel) => fs.rmSync(at(rel)),
        cleanup: async () => fs.rmSync(home, { recursive: true, force: true }),
    };
}
