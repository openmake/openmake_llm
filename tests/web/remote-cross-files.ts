/** 두 저장소의 약속 — `$OMK_CROSS_DIR` 의 파일들 */
import { appendFileSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as rest } from 'node:timers/promises';

const DIR = process.env.OMK_CROSS_DIR || '/private/tmp/omk-cross';
export const FILES = ['relay.json', 'qr.txt', 'digits.txt', 'phone.log'] as const;
type File = (typeof FILES)[number];

/** PC 가 붙을 곳. `site` 는 PC 가 제 서버로 알 주소다 — 패스키의 `origin` 과 `rpId` 가 여기서 나온다 */
export interface RelayFile { url: string; key: string; site: string }

export const clean = (files: readonly File[]): void => {
    mkdirSync(DIR, { recursive: true, mode: 0o700 });
    for (const f of files) rmSync(join(DIR, f), { force: true });
};
/** 다 적은 것만 보이게 한다 */
export const put = (file: File, text: string): void => {
    writeFileSync(join(DIR, `${file}.part`), text, { mode: 0o600 });
    renameSync(join(DIR, `${file}.part`), join(DIR, file));
};
export const add = (file: File, text: string): void => appendFileSync(join(DIR, file), text, { mode: 0o600 });

/** 파일이 생기기를 기다린다. 그만두면 null */
export async function wait(file: File, isOver: () => boolean): Promise<string | null> {
    while (!isOver()) {
        try {
            return readFileSync(join(DIR, file), 'utf8').trim();
        } catch (e) {
            if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
        }
        await rest(100);
    }
    return null;
}
