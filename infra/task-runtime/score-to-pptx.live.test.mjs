/**
 * 악보 → PPTX 실증 시험 — 작업 샌드박스 이미지에서 실제로 기보하고, PPTX 를 만들고, 그려 본다.
 * OMK_SCORE_LIVE_TEST=1 일 때만 돈다(그 밖에는 건너뛴다). 파이썬만으로 되는 부분은
 * apps/api/src/addons/skill-runtime/__tests__/score-to-pptx-scripts.test.ts 가 CI 에서 돈다.
 *
 * 컨테이너는 서버와 같은 조건(sandbox-docker-cli.ts — 네트워크 없음, 읽기 전용 루트, 1GB, 1CPU)으로 띄운다. 이름은 omk-test-score-*, 끝나면 지운다.
 * 악보는 이 시험을 위해 지은 것이다(못갖춘마디·도돌이표·1·2번 괄호·D.S. al Coda 를 한 번씩 지난다).
 *
 *   OMK_SCORE_LIVE_TEST=1 node --test infra/task-runtime/score-to-pptx.live.test.mjs
 *   OMK_SCORE_LIVE_CONTEXT(기본 colima-openmake) · OMK_SCORE_LIVE_IMAGE(기본 openmake-task-runtime:local)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ENABLED = process.env.OMK_SCORE_LIVE_TEST === '1';
const CONTEXT = process.env.OMK_SCORE_LIVE_CONTEXT || 'colima-openmake';
const IMAGE = process.env.OMK_SCORE_LIVE_IMAGE || 'openmake-task-runtime:local';
const NAME = `omk-test-score-${randomBytes(4).toString('hex')}`;
const SKILL = join(dirname(fileURLToPath(import.meta.url)), '../../apps/api/addons/builtin/skill-runtime/skills/score-to-pptx');
const TOOL = 'python3 /skill/scripts/score_deck.py';

const SCORE = {
    title: '-시험 노래', key: 'G', time: '4/4', verses: [1, 2], verse_by: 'repeat',
    measures: [
        { n: 1, src: '1-1-1', pickup: true, notes: 'D4/4', lyrics: { 1: '봄-' } },
        { n: 2, src: '1-1-2', marks: ['repeat-start'], notes: 'G4/8 A4/8 B4/8. C5/16 D5/4 B4/4', lyrics: { 1: '이 오는 길 따라', 2: '산에 오는 비를' } },
        { n: 3, src: '1-1-3', notes: 'A4/4t B4/4t C5/4t B4/2', lyrics: { 1: '꽃이 핀', 2: '새가 운' } },
        { n: 4, src: '1-1-4', ending: [1], marks: ['repeat-end'], notes: 'F#4/2. D4/4', lyrics: { 1: '다 뒷-' } }, // 2절의 첫 음절은 1절 차례의 끝 박에서 부른다
        { n: 5, src: '1-2-1', ending: [2], notes: 'G4/2. R/4', lyrics: { 2: '다' } },
        { n: 6, src: '1-2-2', marks: ['segno'], notes: 'E5/4 D5/4 D5/4 C#5/4!', lyrics: '노래하자' },
        { n: 7, src: '1-2-3', marks: ['to-coda'], notes: 'D5/2 B4/2', lyrics: '다 함' },
        { n: 8, src: '1-2-4', marks: ['ds-al-coda'], notes: 'A4/2. R/4', lyrics: '께' },
        { n: 9, src: '1-2-5', marks: ['coda'], notes: 'G4/1', lyrics: '끝' },
    ],
};

function docker(args, input) {
    return new Promise((resolve) => {
        const child = spawn('docker', ['--context', CONTEXT, ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
        let stdout = '';
        let stderr = '';
        child.stdout.setEncoding('utf8').on('data', (d) => { stdout += d; });
        child.stderr.setEncoding('utf8').on('data', (d) => { stderr += d; });
        child.on('close', (code) => resolve({ code, stdout, stderr }));
        child.stdin.on('error', () => {});
        child.stdin.end(input ?? '');
    });
}

const sh = (command, input) => docker(['exec', '-i', '-w', '/workspace', NAME, 'bash', '-c', command], input);

describe('악보 → PPTX 실증', { skip: !ENABLED && 'OMK_SCORE_LIVE_TEST=1 일 때만', timeout: 180_000 }, () => {
    before(async () => {
        const r = await docker(['run', '-d', '--init', '--name', NAME, '--network', 'none', '--cap-drop', 'ALL',
            '--security-opt', 'no-new-privileges', '--pids-limit', '512', '--memory', '1g', '--memory-swap', '1g', '--cpus', '1.0',
            '--user', '1000:1000', '--read-only', '--tmpfs', '/tmp:rw,exec', '--tmpfs', '/run:rw',
            '--tmpfs', '/workspace:rw,uid=1000,gid=1000', '-v', `${SKILL}:/skill:ro`, '-e', 'PYTHONDONTWRITEBYTECODE=1',
            IMAGE, 'sleep', '600']);
        assert.equal(r.code, 0, r.stderr);
        await sh('mkdir -p .score && cat > .score/score.json', JSON.stringify(SCORE));
    });
    after(() => docker(['rm', '-f', NAME]));

    it('필요한 도구가 이미지에 모두 있고, 설치 목록에도 적혀 있다', async () => {
        const env = await sh(`${TOOL} env`);
        assert.equal(env.code, 0, env.stdout + env.stderr);
        const inventory = (await sh('cat /opt/task-runtime/inventory.txt')).stdout;
        for (const name of ['soffice', 'verovio', 'resvg-py', 'python-pptx', '나눔고딕 ExtraBold']) assert.ok(inventory.includes(name), name);
    });

    it('부르는 순서대로 만들고, 그려서 검사를 통과한다', async () => {
        const plan = await sh(`${TOOL} plan --staff engrave --transpose A`);
        assert.equal(plan.code, 0, plan.stdout + plan.stderr);
        const unread = await sh(`${TOOL} build`);
        assert.notEqual(unread.code, 0, '두 번째 판독 없이 만들어졌다');
        const draft = await sh(`${TOOL} build --draft`);
        assert.equal(draft.code, 0, draft.stdout + draft.stderr);
        assert.match(draft.stdout, /초안입니다[\s\S]*두 번째 판독이 없습니다/);
        assert.equal((await sh('test -s 시험_노래-초안.pptx && test -s 시험_노래-초안-미리보기.png')).code, 0);
        const build = await sh(`${TOOL} build --answered --title 시험`);
        assert.equal(build.code, 0, build.stdout + build.stderr);
        assert.match(build.stdout, /자동 검사 통과/);
        assert.doesNotMatch(build.stderr, /Fontconfig|dconf/);
        assert.equal((await sh('test -s 시험.pptx && test -s 시험-미리보기.png && ls .score/render/check-*.png')).code, 0);
        assert.equal((await sh('ls | grep -c 초안')).stdout.trim(), '0', '정식으로 만든 뒤에도 초안이 남았다');
        const lyrics = await sh(`python3 -c "
from pptx import Presentation
print(''.join(s.text_frame.text for p in Presentation('시험.pptx').slides for s in p.shapes if s.has_text_frame).replace(' ', ''))"`);
        assert.equal(lyrics.stdout.trim(), '봄이오는길따라꽃이핀다뒷산에오는비를새가운다노래하자다함께노래하자다함끝');
    });

    it("'-' 로 시작하는 곡명도 파일 이름과 옵션이 섞이지 않는다", async () => {
        const build = await sh(`${TOOL} build --answered`);
        assert.equal(build.code, 0, build.stdout + build.stderr);
        assert.match(build.stdout, /만듦: 시험_노래\.pptx/);
        assert.equal((await sh(`cp 시험.pptx ./-draft.pptx && ${TOOL} verify -- -draft.pptx`)).code, 0);
    });

    it('부를 절의 가사가 없으면 분할표도 PPTX 도 만들지 않는다', async () => {
        const broken = { ...SCORE, measures: SCORE.measures.map((m) => (m.n === 3 ? { ...m, lyrics: { 1: '꽃이 핀' } } : m)) };
        await sh('mkdir -p /tmp/broken/.score && cat > /tmp/broken/.score/score.json && cp .score/plan.json /tmp/broken/.score/', JSON.stringify(broken));
        for (const step of ['check', 'plan --staff engrave', 'build --answered']) {
            const r = await sh(`cd /tmp/broken && ${TOOL} ${step}`);
            assert.notEqual(r.code, 0, step);
            assert.match(r.stdout + r.stderr, /2절 가사가 없습니다/, step);
        }
    });

    it('빈 그림이 끼어든 PPTX 는 검사가 잡는다', async () => {
        await sh(`python3 -c "
from pptx import Presentation
from PIL import Image
Image.new('RGBA', (4, 70)).save('/tmp/empty.png')
deck = Presentation('시험.pptx'); slide = deck.slides[0]
old = next(s for s in slide.shapes if s.shape_type == 13)
slide.shapes.add_picture('/tmp/empty.png', old.left, old.top, old.width, old.height)
old._element.getparent().remove(old._element)
deck.save('망가진.pptx')"`);
        const verify = await sh(`${TOOL} verify 망가진.pptx`);
        assert.notEqual(verify.code, 0);
        assert.match(verify.stdout + verify.stderr, /1번 슬라이드/);
    });

    it('준비 없이 부른 soffice 도 읽기 전용 홈에서 끝나고, 가사 글꼴이 실제로 쓰인다', async () => {
        const convert = await sh('soffice --headless --convert-to pdf --outdir /tmp/out 시험.pptx');
        assert.equal(convert.code, 0, convert.stderr);
        assert.doesNotMatch(convert.stderr, /Fontconfig|dconf/);
        const fonts = await sh(`python3 -c "
import pymupdf
print({f[3] for page in pymupdf.open('/tmp/out/시험.pdf') for f in page.get_fonts()})"`);
        assert.match(fonts.stdout, /NanumGothicExtraBold/);
    });
});
