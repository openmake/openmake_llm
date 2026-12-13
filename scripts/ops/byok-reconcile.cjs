// 사용자 키(BYOK) 외부 사용량 대조 — 사용량 표(external_provider_usage)와 비용 원장(cost_ledger, llm.external·byok)의
// 모델별 토큰 합계·멱등 키·단가 근거를 닫힌 구간 [from, until) 에서 비교한다. 읽기 전용(BEGIN READ ONLY → ROLLBACK), 쓰기 없음.
//
// 앱 루트에서:  node --env-file=.env scripts/ops/byok-reconcile.cjs <from ISO+시간대> <until ISO+시간대>
// 서버에 저장소가 없으면 표준 입력으로:  node --env-file=.env - <from> <until> < byok-reconcile.cjs
//
// 종료 코드: 0 일치 · 2 인자/환경 오류 · 3 불일치(토큰 합계·멱등 키 중복·누락, 또는 구간에 행이 없음) · 4 일치하지만 단가 근거 미등록·미기록 행 있음 · 1 조회 실패
//
// 실패 호출만 있는 모델(사용량 표 토큰 0, 원장 행 없음)은 일치로 본다 — 원장은 수량 0 행을 적지 않는다.
// 종전(~/.openmake/ops/byok-reconcile-1213.cjs)은 SQL 의 coalesce(tokens=ledger_tokens,false) 가 NULL 비교로 false 가 되어 종료 코드 3(오탐)을 냈다.
// 멱등 키가 생기기 전(운영 2026-12-02 23:17Z 이전) 원장 행이 든 구간은 "멱등 키 누락"으로 3 이 나는 것이 정의대로다(오탐 아님).
'use strict';
/* eslint-disable @typescript-eslint/no-require-imports */ // 서버에 표준 입력으로 흘려 넣어 돌리는 평범한 Node CLI — 빌드 없이 require 로 pg 를 찾는다.

const SQL = `
 WITH u AS (
 SELECT provider_id||':'||model_id AS model, count(*) AS calls,
 sum(coalesce(input_tokens,0)+coalesce(output_tokens,0)+coalesce(thinking_tokens,0)) AS tokens,
 count(error_code) AS errors
 FROM external_provider_usage WHERE occurred_at >= $1 AND occurred_at < $2 GROUP BY 1
 ), l AS (
 SELECT rate_key AS model, sum(quantity) AS ledger_tokens,
 count(*) FILTER (WHERE meta->>'rateSource'='unpriced') AS unpriced_rows,
 count(*) FILTER (WHERE meta->>'rateSource' IS NULL) AS unknown_rows,
 count(*)-count(distinct idempotency_key) AS missing_or_duplicate_ids,
 array_agg(distinct meta->>'rateSource') AS sources
 FROM cost_ledger WHERE occurred_at >= $1 AND occurred_at < $2
 AND kind='llm.external' AND cost_owner='byok' GROUP BY 1)
 SELECT * FROM u FULL JOIN l USING (model) ORDER BY model`;

const TZ = /(Z|[+-]\d\d:\d\d)$/;

/** 인자 검사 — 시간대가 붙은 지난 시각 두 개, 앞이 뒤보다 이르다. 틀리면 null. */
function parseArgs(args, now = Date.now()) {
    if (args.length !== 2 || args.some((x) => !TZ.test(x) || !Number.isFinite(Date.parse(x)))) return null;
    const [from, until] = args;
    if (Date.parse(from) >= Date.parse(until) || Date.parse(until) > now) return null;
    return { from, until };
}

/** SQL 집계값(문자열·NULL)을 수로 — 없는 쪽(FULL JOIN 의 NULL)은 0. */
function num(v) {
    return v === null || v === undefined ? 0 : Number(v);
}

/** PURE: 모델별 행 → 일치 여부와 종료 코드. 한쪽이 없는 모델은 그쪽 토큰을 0 으로 본다. */
function judge(rows) {
    const out = rows.map((r) => ({ ...r, totals_match: num(r.tokens) === num(r.ledger_tokens) }));
    let exitCode = 0;
    if (!out.length || out.some((r) => !r.totals_match || num(r.missing_or_duplicate_ids) > 0)) exitCode = 3;
    else if (out.some((r) => num(r.unpriced_rows) > 0 || num(r.unknown_rows) > 0)) exitCode = 4;
    return { rows: out, exitCode };
}

async function main() {
    const range = parseArgs(process.argv.slice(2));
    if (!range || !process.env.DATABASE_URL) {
        console.error('Supply DATABASE_URL and two ordered past timestamps with timezone');
        process.exit(2);
    }
    const { createRequire } = require('node:module');
    const { Client } = createRequire(process.cwd() + '/apps/api/package.json')('pg');
    const db = new Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000, statement_timeout: 15000 });
    try {
        await db.connect();
        await db.query('BEGIN READ ONLY');
        const { rows } = await db.query(SQL, [range.from, range.until]);
        await db.query('ROLLBACK');
        const verdict = judge(rows);
        console.log(JSON.stringify({ from: range.from, until: range.until, rows: verdict.rows }));
        process.exitCode = verdict.exitCode;
    } catch (e) {
        console.error('audit failed', e && e.code);
        process.exitCode = 1;
    } finally {
        await db.end();
    }
}

module.exports = { SQL, parseArgs, judge };

// 직접 실행(파일 경로) 또는 표준 입력(node -)으로 실행할 때만 조회한다 — require 로 불러온 시험은 조회하지 않는다.
if (require.main === module || module.id === '[stdin]') void main();
