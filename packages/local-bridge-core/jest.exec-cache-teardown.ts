import * as fs from 'fs';

/** 위에서 만든 자리만 지운다 — jest 는 준비와 정리를 같은 프로세스에서 부른다. */
export default async function teardown(): Promise<void> {
    fs.rmSync(process.env.OMK_BRIDGE_EXEC_CACHE!, { recursive: true, force: true });
}
