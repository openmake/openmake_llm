#!/usr/bin/env node
/**
 * 게시할 데스크톱 설치 파일의 서명을 같은 폴더의 `SIGNATURES.json` 에서 찾아 latest.json 블록에 더할 값을 찍는다.
 * publish-desktop.sh·publish-desktop-windows.sh 가 파일을 복사하기 전에 부른다 — 실패하면 게시 폴더는 그대로다.
 *
 * `SIGNATURES.json` 은 openmake/openmake_code 의 `tools/release.mjs sign` 이 만든다:
 *   { "<파일 이름>": { version, os, sha256, size, signatures: ["<16진 128자>", …] } }
 * 서명이 맞는지는 공개 키를 가진 앱이 본다. 여기서는 이 파일의 서명인지(판·sha256·크기)와 꼴만 본다.
 *
 * 사용: node scripts/desktop-signature.mjs <설치 파일> <판> <sha256>
 * stdout: `{"size":…,"signatures":[…]}`, SIGNATURES.json 이 없으면 `{}`. 안내와 오류는 stderr.
 * @module scripts/desktop-signature
 */
import fs from 'node:fs';
import path from 'node:path';

const SIGNATURES_FILE = 'SIGNATURES.json';
/** Ed25519 서명 64바이트의 16진 — 서버 config/desktop-update.ts 의 SIGNATURE_PATTERN 과 글자 그대로 같다(라우트 시험이 대조한다). */
const SIGNATURE_PATTERN = /^[0-9a-fA-F]{128}$/;

function signatureFields(artifact, version, sha256) {
    const file = path.basename(artifact);
    let text;
    try {
        text = fs.readFileSync(path.join(path.dirname(artifact), SIGNATURES_FILE), 'utf8');
    } catch (e) {
        if (e.code !== 'ENOENT') throw e;
        console.error(`서명 없음: 설치 파일 옆에 ${SIGNATURES_FILE} 이 없어 서명 없이 게시합니다 — ${file}`);
        return {};
    }
    const all = JSON.parse(text);
    const entry = all && Object.hasOwn(all, file) ? all[file] : null;
    if (!entry) throw new Error(`${file} 항목이 없습니다`);
    if (entry.version !== version) throw new Error(`${file} 의 version 이 다릅니다: ${entry.version} ≠ ${version}`);
    if (entry.sha256 !== sha256) throw new Error(`${file} 의 sha256 이 다릅니다: ${entry.sha256} ≠ ${sha256}`);
    const size = fs.statSync(artifact).size;
    if (entry.size !== size) throw new Error(`${file} 의 size 가 다릅니다: ${entry.size} ≠ ${size}`);
    const { signatures } = entry;
    if (!Array.isArray(signatures) || !signatures.length || !signatures.every((s) => typeof s === 'string' && SIGNATURE_PATTERN.test(s))) {
        throw new Error(`${file} 의 signatures 가 16진 128자 문자열의 배열이 아닙니다`);
    }
    return { size, signatures };
}

try {
    console.log(JSON.stringify(signatureFields(...process.argv.slice(2))));
} catch (e) {
    console.error(`게시하지 않았습니다 — ${SIGNATURES_FILE}: ${e.message}`);
    process.exit(1);
}
