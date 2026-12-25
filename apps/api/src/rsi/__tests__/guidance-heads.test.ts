/** 제안 모델에게 주는 글(prompts/rsi-proposal)이 판정에서 떨어져 있는지 — 그 글을 고쳐도 겹침 셈·원장 해시·거절 판정과 Ring 0 이 그대로여야 이미 잰 탐색이 무효가 되지 않는다. */
import * as fs from 'fs';
import * as path from 'path';
import { readModule, resolveModule } from '../../evaluation/rsi/__tests__/access-boundary-scan';
import { candidateHash, rejectionHashes } from '../candidate-types';
import { staticFindings } from '../critic';
import { judgeCandidate } from '../gate-runner';
import { BOUNDARY_LABEL, startsWithToolHead, withBoundary, withoutToolName, withToolName } from '../guidance-heads';

// 게이트와 원장이 이 글을 조금이라도 읽으면 이 파일을 싣는 것부터 실패한다
jest.mock('../../prompts/rsi-proposal', () => { throw new Error('판정이 제안 모델에게 주는 글을 읽었다'); });

const SRC = path.resolve(__dirname, '../..');
const PROMPT = 'prompts/rsi-proposal.ts';
const guide = { kind: 'tool_guide', surface: 'chat', scopeType: 'agent', scopeId: 'a', target: 'bash', replaces: '', content: withToolName(withBoundary('오래 걸리는 명령은 나눠 쓴다.', '짧은 조회'), 'bash') } as const;

it('제안 모델에게 주는 글 없이도 게이트의 겹침 셈과 원장 해시가 같은 값을 낸다', () => {
    expect(guide.content).toBe('bash 도구를 쓸 때: 오래 걸리는 명령은 나눠 쓴다.\n적용하지 않는 경우: 짧은 조회');
    // 이미 저장된 후보와 물린 글을 이 값으로 찾는다 — 바뀌면 물린 글이 다시 들어온다
    expect(candidateHash(guide)).toBe('ad0898b45c564c00c9164b2d85159e1ac040b8b57c72e961592fa40ba63f3338');
    expect(rejectionHashes(guide)).toEqual(['ad0898b45c564c00c9164b2d85159e1ac040b8b57c72e961592fa40ba63f3338', 'e17e3751bb61e6b21f630989bcdb35227a24c8f32990d7d8e804a0b0cf020f68']);
    const near = (ref: string, target: string, body: string) => ({ ref, in_force: true, kind: 'tool_guide', target, content: withToolName(withBoundary(body, '짧은 조회'), target) }) as unknown as Parameters<typeof staticFindings>[1][number];
    expect(staticFindings({ ...guide, hypothesis: '덜 끊긴다' }, [near('같은 글', 'grep', '오래 걸리는 명령은 나눠 쓴다.'), near('다른 글', 'bash', '출력이 길면 파일로 받는다.')])).toEqual({ reasons: ['duplicate'], matched: ['같은 글'] });
    expect([startsWithToolHead(guide.content), withoutToolName(guide.content, 'bash').includes(BOUNDARY_LABEL), typeof judgeCandidate]).toEqual([true, true, 'function']);
});

it('Ring 0 에 등록된 어느 파일도 제안 모델에게 주는 글에 닿지 않는다 — 다른 모듈을 거쳐서도', () => {
    const manifest = JSON.parse(fs.readFileSync(path.resolve(SRC, '../../../docs/rsi/ring0-manifest.json'), 'utf8')) as { files: Record<string, unknown> };
    const registered = Object.keys(manifest.files).filter((f) => f.startsWith('apps/api/src/') && f.endsWith('.ts')).map((f) => f.slice('apps/api/src/'.length));
    expect(registered).toEqual(expect.arrayContaining(['rsi/critic.ts', 'rsi/candidate-types.ts', 'rsi/guidance-heads.ts', 'rsi/gate-runner.ts']));
    expect(registered).not.toContain(PROMPT);
    const from = new Map(registered.map((f) => [path.join(SRC, f), f]));
    for (const [file, trail] of from) {
        for (const next of readModule(file).specifiers.flatMap((s) => resolveModule(SRC, file, s) ?? [])) {
            if (/\.ts$/.test(next) && !from.has(next)) from.set(next, `${trail} → ${path.relative(SRC, next)}`);
        }
    }
    expect(from.size).toBeGreaterThan(registered.length);
    expect(from.get(path.join(SRC, PROMPT))).toBeUndefined();
    // 살피는 길이 막혀 있지 않다 — 제안기에서는 닿는다
    const proposer = path.join(SRC, 'rsi/proposer.ts');
    expect(readModule(proposer).specifiers.flatMap((s) => resolveModule(SRC, proposer, s) ?? [])).toContain(path.join(SRC, PROMPT));
});
