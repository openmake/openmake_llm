import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/** 시험 전체가 함께 쓰는 임시 캐시 자리 — 작업자 프로세스가 이 환경변수를 물려받는다. */
export default async function setup(): Promise<void> {
    process.env.OMK_BRIDGE_EXEC_CACHE = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'omk-exec-cache-'));
}
