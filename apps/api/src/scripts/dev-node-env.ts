/**
 * 로컬 개발 실행(`npm run dev:api`·`dev:worker:knowledge`)의 NODE_ENV 기본값 — ts-node 가 앱보다 먼저 읽는다(`-r`).
 *
 * 서버는 NODE_ENV 가 development·test 가 아니면 운영으로 보고 안전장치를 켠다(config/secure-defaults).
 * 그래서 값을 주지 않은 로컬 개발이 운영 기본값(샌드박스 필수·채팅 도구 승인 등)으로 뜨지 않게 여기서 development 를 준다.
 * 셸이나 루트 `.env` 에 적은 값은 건드리지 않는다 — staging·test 로 골라 띄우는 경우를 덮지 않으려는 것이다.
 *
 * @module scripts/dev-node-env
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as dotenv from 'dotenv';

/** 셸 → `.env` → development 순으로 고른 NODE_ENV */
export function resolveDevNodeEnv(shellValue: string | undefined, envFilePath: string): string {
    if (shellValue) return shellValue;
    try {
        return dotenv.parse(fs.readFileSync(envFilePath)).NODE_ENV || 'development';
    } catch {
        return 'development'; // .env 가 없거나 읽지 못하면 앱의 dotenv 도 아무 값을 주지 않는다
    }
}

process.env.NODE_ENV = resolveDevNodeEnv(process.env.NODE_ENV, path.resolve(__dirname, '../../../../.env'));
