#!/usr/bin/env node
/**
 * 게시할 데스크톱 설치 파일의 서명을 같은 폴더의 `SIGNATURES.json` 에서 찾아 latest.json 블록에 더할 값을 찍는다.
 * publish-desktop.sh·publish-desktop-windows.sh 가 파일을 복사하기 전에 부른다 — 실패하면 게시 폴더는 그대로다.
 *
 * `SIGNATURES.json` 은 openmake/openmake_code 의 `tools/release.mjs sign` 이 만든다:
 *   { "<파일 이름>": { version, os, sha256, size, signatures: ["<16진 128자>", …] } }
 * 서명이 맞는지는 공개 키를 가진 앱이 본다. 여기서는 이 파일의 서명인지(판·sha256·크기)와 꼴만 본다.
 *
 * 서명이 없으면 멈춘다. SIGNATURES.json 자체가 없을 때만 LAST_UNSIGNED_VERSION 까지는 알리고 지나간다.
 * --allow-unsigned 는 없는 서명만 넘긴다 — 있는 서명이 이 파일과 맞지 않으면 이 플래그로도 멈춘다.
 *
 * 사용: node scripts/desktop-signature.mjs <설치 파일> <판> <sha256> [--allow-unsigned]
 * stdout: `{"size":…,"signatures":[…]}`, 서명 없이 게시하면 `{}`. 안내와 오류는 stderr.
 * @module scripts/desktop-signature
 */
import fs from 'node:fs';
import path from 'node:path';

const SIGNATURES_FILE = 'SIGNATURES.json';
/** Ed25519 서명 64바이트의 16진 — 서버 config/desktop-update.ts 의 SIGNATURE_PATTERN 과 글자 그대로 같다(라우트 시험이 대조한다). */
const SIGNATURE_PATTERN = /^[0-9a-fA-F]{128}$/;
/** 공개 키 없이 나간 마지막 판. 그 뒤의 앱은 서명 없는 업데이트를 받지 않으므로, 서명 없이 게시하면 그 앱에는 업데이트가 닿지 않는다. */
const LAST_UNSIGNED_VERSION = '0.9.0';
const ALLOW_UNSIGNED = '--allow-unsigned';

/** 숫자와 점으로 읽을 수 없는 판은 서명이 필요한 쪽으로 본다. */
function requiresSignature(version) {
    if (!/^\d+(\.\d+)*$/.test(version)) return true;
    const [a, b] = [version, LAST_UNSIGNED_VERSION].map((v) => v.split('.').map(Number));
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
        const diff = (a[i] ?? 0) - (b[i] ?? 0);
        if (diff !== 0) return diff > 0;
    }
    return false;
}

function signatureFields(artifact, version, sha256, flag) {
    const file = path.basename(artifact);
    const unsigned = (why, required = true) => {
        if (required && flag !== ALLOW_UNSIGNED) {
            throw new Error(`${why}. ${LAST_UNSIGNED_VERSION} 보다 높은 판의 앱은 서명 없는 업데이트를 받지 않습니다. 그래도 서명 없이 게시하려면 파일 앞에 ${ALLOW_UNSIGNED} 를 붙이세요`);
        }
        console.error(`서명 없음: ${why}. 서명 없이 게시합니다`);
        return {};
    };
    let text;
    try {
        text = fs.readFileSync(path.join(path.dirname(artifact), SIGNATURES_FILE), 'utf8');
    } catch (e) {
        if (e.code !== 'ENOENT') throw e;
        return unsigned(`${file} 옆에 ${SIGNATURES_FILE} 이 없습니다`, requiresSignature(version));
    }
    const all = JSON.parse(text);
    const entry = all && Object.hasOwn(all, file) ? all[file] : null;
    if (!entry) return unsigned(`${file} 항목이 없습니다`);
    if (entry.version !== version) throw new Error(`${file} 의 version 이 다릅니다: ${entry.version} ≠ ${version}`);
    if (entry.sha256 !== sha256) throw new Error(`${file} 의 sha256 이 다릅니다: ${entry.sha256} ≠ ${sha256}`);
    const size = fs.statSync(artifact).size;
    if (entry.size !== size) throw new Error(`${file} 의 size 가 다릅니다: ${entry.size} ≠ ${size}`);
    const { signatures } = entry;
    if (signatures === undefined || (Array.isArray(signatures) && !signatures.length)) return unsigned(`${file} 의 signatures 가 비어 있습니다`);
    if (!Array.isArray(signatures) || !signatures.every((s) => typeof s === 'string' && SIGNATURE_PATTERN.test(s))) {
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
