import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { releaseBranch } from './release-only-pr.mjs';

const script = fileURLToPath(new URL('./release-only-pr.mjs', import.meta.url));
const config = readFileSync(new URL('../../release-please-config.json', import.meta.url), 'utf8');
const BRANCH = 'release-please--branches--main--components--openmake-llm';
// release-please 가 실제로 바꾸는 파일 열 개
const PACKAGES = ['package.json', 'apps/api/package.json', 'apps/discord-bot/package.json', 'apps/web/package.json',
  'packages/api-client/package.json', 'packages/config/package.json', 'packages/shared-types/package.json'];
const WORKSPACES = PACKAGES.slice(1).map(dirname);
const lock = (version) => JSON.stringify({ version, packages: { '': { version }, ...Object.fromEntries(WORKSPACES.map((ws) => [ws, { version }])), 'node_modules/a': { version: '3.0.0' } } });
const release = (version) => ({
  '.release-please-manifest.json': JSON.stringify({ '.': version }),
  'CHANGELOG.md': `# ${version}\n`,
  'package-lock.json': lock(version),
  ...Object.fromEntries(PACKAGES.map((path) => [path, JSON.stringify({ name: path, scripts: { test: 'jest' }, version })])),
});

// 기준 브랜치와 PR 머리, 그 머지 커밋을 만들고 그 자리에서 스크립트를 돌린 답을 준다
function ask({ files = release('1.1.0'), pr = {}, event, checkoutHead = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'release-only-'));
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  const write = (entries) => {
    for (const [path, text] of Object.entries(entries)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
    git('add', '.');
  };
  try {
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'test');
    write({ ...release('1.0.0'), 'release-please-config.json': config, 'code.js': 'safe' });
    git('commit', '-qm', 'base');
    git('checkout', '-qb', 'topic');
    write(files);
    git('commit', '-qm', 'topic');
    const sha = git('rev-parse', 'HEAD');
    if (!checkoutHead) {
      git('checkout', '-q', 'main');
      git('merge', '-q', '--no-ff', '-m', 'merge', 'topic');
    }
    const eventPath = join(dir, '.git', 'event.json');
    writeFileSync(eventPath, JSON.stringify(event ?? {
      repository: { full_name: 'org/repo' },
      pull_request: { title: 'chore(main): release 1.1.0', author_association: 'MEMBER', base: { ref: 'main' }, ...pr, head: { ref: BRANCH, sha, repo: { full_name: 'org/repo' }, ...pr.head } },
    }));
    const { status, stdout, stderr } = spawnSync(process.execPath, [script], { cwd: dir, encoding: 'utf8', env: { ...process.env, GITHUB_EVENT_PATH: eventPath } });
    assert.equal(status, 0, stderr);
    return { answer: stdout.trim(), why: stderr };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
const full = (options, reason) => {
  const { answer, why } = ask(options);
  assert.equal(answer, 'release_only=false');
  assert.match(why, reason);
};

test('release-please 가 만든 출시 PR 은 건너뛴다', () => {
  assert.equal(releaseBranch(JSON.parse(config)), BRANCH);
  assert.equal(ask().answer, 'release_only=true');
});

test('출시 PR 에 다른 변경이 끼면 전체를 돌린다', () => {
  const next = release('1.1.0');
  const other = /말고도 바뀌었거나/;
  full({ files: { ...next, 'code.js': 'changed' } }, other);
  full({ files: { ...next, 'new.js': 'new' } }, other);
  // 허용된 파일이라도 판이 아닌 값이 바뀌면 안 된다
  full({ files: { ...next, 'apps/api/package.json': JSON.stringify({ name: 'apps/api/package.json', scripts: { test: 'true' }, version: '1.1.0' }) } }, other);
  full({ files: { ...next, 'package-lock.json': lock('1.1.0').replace('3.0.0', '4.0.0') } }, other);
  // 허용 범위는 기준 쪽 설정으로 정한다 — PR 이 설정을 넓혀도 소용없다
  full({ files: { ...next, 'release-please-config.json': config.replace('"extra-files": [', '"extra-files": [{ "type": "json", "path": "x.json", "jsonpath": "$.version" },') } }, other);
});

test('판이 오르지 않았거나 파일마다 다르면 전체를 돌린다', () => {
  full({ files: { 'CHANGELOG.md': 'only notes' } }, /판이 오르지 않았다/);
  full({ files: { ...release('1.1.0'), 'apps/web/package.json': release('1.2.0')['apps/web/package.json'] } }, /매니페스트와 판이 다르다: apps\/web\/package\.json/);
  // 잠금 파일만 옛 판이거나, 그 안의 작업공간 하나만 다르다
  full({ files: { ...release('1.1.0'), 'package-lock.json': lock('1.0.0') } }, /매니페스트와 판이 다르다: package-lock\.json/);
  const oneOff = lock('1.1.0').replace('"apps/web":{"version":"1.1.0"}', '"apps/web":{"version":"1.2.0"}');
  full({ files: { ...release('1.1.0'), 'package-lock.json': oneOff } }, /매니페스트와 판이 다르다: package-lock\.json 의 "apps\/web"/);
});

test('이름·자리·만든 쪽이 release-please 의 것이 아니면 전체를 돌린다', () => {
  // 제목은 출시 PR 이지만 머리 브랜치가 다르다
  full({ pr: { head: { ref: 'fix/something' } } }, /머리 브랜치가 release-please 의 것이 아니다/);
  full({ pr: { head: { ref: `${BRANCH}-2` } } }, /머리 브랜치가 release-please 의 것이 아니다/);
  full({ pr: { head: { repo: { full_name: 'fork/repo' } } } }, /이 저장소에 있지 않다/);
  full({ pr: { head: { repo: null } } }, /이 저장소에 있지 않다/);
  full({ pr: { base: { ref: 'dev' } } }, /대상 브랜치가 main 이 아니다/);
  full({ pr: { author_association: 'CONTRIBUTOR' } }, /구성원이 아니다/);
  // 이름만 흉내 내고 코드를 바꿨다
  full({ files: { 'code.js': 'changed' } }, /말고도 바뀌었거나/);
});

test('push 이벤트이거나 머지 커밋이 아니거나 읽지 못하면 전체를 돌린다', () => {
  full({ event: { ref: 'refs/heads/main' } }, /pull_request 이벤트가 아니다/);
  full({ checkoutHead: true }, /머지 커밋이 아니다/);
  full({ pr: { head: { sha: '0'.repeat(40) } } }, /머지 커밋이 아니다/);
  full({ event: { pull_request: {} } }, /확인하지 못했다/);
});
