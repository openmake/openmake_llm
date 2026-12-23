// CI 의 DB 시험(Gate 1.5)은 배포되는 DB 이미지로 돌아야 한다 — compose 기본 이미지(infra/docker-compose.yml 의
// ${POSTGRES_IMAGE:-…})와 ci.yml 의 서비스 컨테이너 이미지가 다르면, compose 를 올린 PR 의 CI 통과가 새 판을 시험한
// 것이 아니다(#2565 pgvector 0.8.7 → 1.0.0 이 그랬다). .env.example 의 안내 판도 같이 맞춘다.
// Dependabot 은 compose 만 올리므로 그 PR 은 여기서 실패한다 — ci.yml·dev-checks.yml·.env.example 을 같은 판으로 고친 커밋을 얹는다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import yaml from 'js-yaml';

const read = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');

/** compose 의 `${POSTGRES_IMAGE:-기본}` 에서 기본 이미지. */
export function composeDefaultImage(composeText) {
  const image = yaml.load(composeText).services.postgres.image;
  const m = /^\$\{POSTGRES_IMAGE:-([^}]+)\}$/.exec(image);
  if (!m) throw new Error(`compose postgres image 가 \${POSTGRES_IMAGE:-기본} 꼴이 아닙니다: ${image}`);
  return m[1];
}

/** 워크플로의 모든 job 에서 postgres 서비스 컨테이너 이미지. */
export function workflowPostgresImages(workflowText) {
  const jobs = yaml.load(workflowText).jobs || {};
  return Object.entries(jobs).flatMap(([name, job]) => (job.services?.postgres ? [[name, job.services.postgres.image]] : []));
}

/** 글에 적힌 판 있는 pgvector 이미지 태그(digest 는 뗀다) — `pgvector/pgvector:*-pg16` 같은 일반 표기는 뺀다. */
export function pinnedPgvectorTags(text) {
  // 태그 글자(영숫자·_·.·-) 가운데 마지막은 영숫자·_ — 문장 끝 마침표는 태그가 아니다.
  return [...text.matchAll(/pgvector\/pgvector:(\d[\w.-]*\w)/g)].map((m) => `pgvector/pgvector:${m[1]}`);
}

test('CI 의 DB 시험 이미지가 compose 기본 DB 이미지와 같다', () => {
  const want = composeDefaultImage(read('infra/docker-compose.yml'));
  assert.match(want, /^pgvector\/pgvector:\d/, 'compose 기본은 판이 적힌 pgvector 이미지');
  for (const file of ['ci.yml', 'dev-checks.yml']) {
    const images = workflowPostgresImages(read(`.github/workflows/${file}`));
    assert.ok(images.length > 0, `${file} 에 postgres 서비스가 있다`);
    for (const [job, image] of images) assert.equal(image, want, `${file} job ${job} 의 services.postgres.image`);
  }
});

test('.env.example 이 안내하는 DB 이미지 판이 compose 기본과 같다', () => {
  const want = composeDefaultImage(read('infra/docker-compose.yml'));
  const tags = pinnedPgvectorTags(read('.env.example'));
  assert.ok(tags.length > 0, '.env.example 이 기본 이미지를 안내한다');
  for (const tag of tags) assert.equal(tag, want);
});

test('판 추출은 다른 표기에 속지 않는다', () => {
  assert.equal(composeDefaultImage('services:\n  postgres:\n    image: ${POSTGRES_IMAGE:-pgvector/pgvector:1.0.0-pg16-trixie}\n'), 'pgvector/pgvector:1.0.0-pg16-trixie');
  assert.throws(() => composeDefaultImage('services:\n  postgres:\n    image: pgvector/pgvector:1.0.0-pg16\n'), /POSTGRES_IMAGE/);
  assert.deepEqual(
    pinnedPgvectorTags('기본 pgvector/pgvector:0.8.7-pg16-trixie.\nX=pgvector/pgvector:0.8.7-pg16-trixie@sha256:ab\n(pgvector/pgvector:*-pg16, 참고)'),
    ['pgvector/pgvector:0.8.7-pg16-trixie', 'pgvector/pgvector:0.8.7-pg16-trixie'],
  );
  assert.deepEqual(workflowPostgresImages('jobs:\n  a:\n    runs-on: x\n  b:\n    services:\n      postgres:\n        image: p:1\n'), [['b', 'p:1']]);
});
