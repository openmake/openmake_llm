// 이 PR 이 release-please 가 만든 출시 PR 이고 판 번호와 변경 기록만 바꾸는가 — ci.yml 이 묻고, 그럴 때만 시험 묶음을 건너뛴다.
// 하나라도 어긋나거나 알 수 없으면 false(전체 묶음)다. PR 이 고칠 수 있는 제목·라벨·본문은 보지 않는다.
// 바꿔도 되는 파일과 값은 기준 브랜치 쪽 release-please 설정으로 정한다(pipeline/github.mjs 의 릴리스 판정과 같은 규칙).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { basename, dirname } from 'node:path/posix';
import { isEntrypoint } from './entrypoint.mjs';
import { onlyMetadataSince } from '../pipeline/github.mjs';

const MANIFEST = '.release-please-manifest.json';
const LOCK = 'package-lock.json';
const BASE_BRANCH = 'main';
const TEAM = ['OWNER', 'MEMBER', 'COLLABORATOR'];
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).trim();
const json = (ref, path) => JSON.parse(git('show', `${ref}:${path}`));

// release-please 가 쓰는 머리 브랜치 이름
export const releaseBranch = (config) => `release-please--branches--${BASE_BRANCH}--components--${config.packages['.']['package-name']}`;

// 출시 PR 로 볼 수 없는 이유들. 비어 있으면 출시 PR 이다. HEAD 는 pull_request 체크아웃의 머지 커밋이어야 한다.
export function whyNotReleaseOnly(event, head = 'HEAD') {
  const pr = event?.pull_request;
  if (!pr) return ['pull_request 이벤트가 아니다'];
  const why = [];
  const parents = git('rev-list', '--parents', '-n', '1', head).split(' ').slice(1);
  if (parents.length !== 2 || parents[1] !== pr.head.sha) return ['체크아웃이 이 PR 머리의 머지 커밋이 아니다'];
  const [base] = parents;

  if (pr.base.ref !== BASE_BRANCH) why.push(`대상 브랜치가 ${BASE_BRANCH} 이 아니다`);
  if (pr.head.ref !== releaseBranch(json(base, 'release-please-config.json'))) why.push('머리 브랜치가 release-please 의 것이 아니다');
  if (!event.repository?.full_name || pr.head.repo?.full_name !== event.repository.full_name) why.push('머리 브랜치가 이 저장소에 있지 않다');
  if (!TEAM.includes(pr.author_association)) why.push(`만든 쪽이 이 저장소의 구성원이 아니다(${pr.author_association})`);

  const changed = git('diff', '--no-renames', '--name-only', base, head).split('\n').filter(Boolean);
  if (!changed.includes(MANIFEST) || !onlyMetadataSince(base, head)) {
    why.push(`판 번호와 변경 기록 말고도 바뀌었거나 판이 오르지 않았다(파일 ${changed.length}개)`);
    return why;
  }
  // release-please 는 모든 파일의 판을, 잠금 파일 안의 것까지 매니페스트와 같은 값으로 쓴다
  const version = json(head, MANIFEST)['.'];
  const packages = changed.filter((path) => basename(path) === 'package.json');
  const locked = json(head, LOCK).packages;
  const odd = [
    ...[LOCK, ...packages].filter((path) => json(head, path).version !== version),
    ...packages.map((path) => (dirname(path) === '.' ? '' : dirname(path))).filter((key) => locked[key]?.version !== version).map((key) => `${LOCK} 의 "${key}"`),
  ];
  if (odd.length) why.push(`매니페스트와 판이 다르다: ${odd.join(', ')}`);
  return why;
}

if (isEntrypoint(import.meta.url)) {
  let why;
  try {
    why = whyNotReleaseOnly(JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')));
  } catch (error) {
    why = [`확인하지 못했다: ${error instanceof Error ? error.message.split('\n')[0] : error}`];
  }
  console.error(why.length ? `전체 묶음을 돌린다 — ${why.join(' / ')}` : '출시 PR — 판 번호와 변경 기록만 바뀌어 시험 묶음을 건너뛴다');
  console.log(`release_only=${why.length === 0}`);
}
