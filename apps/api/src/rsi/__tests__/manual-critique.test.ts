/**
 * 직접 쓴 글을 비평하고 저장하는 일 — 비평의 답이 그대로 저장되는지, 그리고 그 일을 Ring 0 에 등록된 파일만 하는지.
 * 글을 받는 rsi/manual 은 제안 모델에게 주는 글에 닿아 등록할 수 없다. 거기에 저장하는 길이 다시 생기면 해시가 바뀌지 않은 채 비평을 건너뛸 수 있다.
 */
import * as fs from 'fs';
import * as path from 'path';
import type { Pool } from 'pg';
import * as ts from 'typescript';
import type { ProposableRubric } from '../../data/repositories/rsi-candidate-repository';
import { RsiManualRepository } from '../../data/repositories/rsi-manual-repository';
import { RsiRejectionRepository } from '../../data/repositories/rsi-rejection-repository';
import { candidateHash } from '../candidate-types';
import { createCritic } from '../critic';
import { assertKillSwitchReleased } from '../kill-switch';
import { saveCritiqued, type WrittenCandidate } from '../manual-critique';
import { criticAssigned } from '../role-model';

jest.mock('../critic', () => ({ createCritic: jest.fn(), criticCall: jest.fn(() => jest.fn()) }));
jest.mock('../role-model', () => ({ criticAssigned: jest.fn() }));
jest.mock('../kill-switch', () => ({ assertKillSwitchReleased: jest.fn() }));

const SRC = path.resolve(__dirname, '../..');
const written: WrittenCandidate = {
    kind: 'prompt', surface: 'agent_task', scopeType: 'task_type', scopeId: 'sandbox:interactive', target: null, replaces: '',
    content: '오래 걸리는 명령은 나눠 실행한다\n적용하지 않는 경우: 짧은 조회', hypothesis: '끊기는 작업이 줄어든다', editorId: 'manual',
};
const rubric: ProposableRubric = {
    id: '', surface: 'agent_task', scope_type: 'task_type', scope_id: 'sandbox:interactive', behavior: '오래 걸리는 명령은 나눠 실행한다', context: '끊기는 작업이 줄어든다',
    boundary: '짧은 조회', counterexamples: ['짧은 조회'], tools: [], open_in_scope: 0,
};
const critic = jest.fn();
let insert: jest.SpyInstance;
let claim: jest.SpyInstance;
let finish: jest.SpyInstance;
const onCreated = jest.fn(async () => undefined);
const save = () => saveCritiqued({} as Pool, written, rubric, { by: 'root', onCreated });

beforeEach(() => {
    jest.restoreAllMocks();
    [critic, onCreated].forEach((f) => f.mockReset());
    jest.mocked(createCritic).mockReset().mockReturnValue(critic);
    jest.mocked(criticAssigned).mockReset().mockResolvedValue(true);
    jest.mocked(assertKillSwitchReleased).mockReset().mockResolvedValue(undefined);
    critic.mockResolvedValue({ verdict: 'pass', tokens: 321 });
    jest.spyOn(RsiRejectionRepository.prototype, 'has').mockResolvedValue(false);
    jest.spyOn(RsiManualRepository.prototype, 'blockedBy').mockResolvedValue(null);
    claim = jest.spyOn(RsiManualRepository.prototype, 'claimCheck').mockResolvedValue('claimed');
    finish = jest.spyOn(RsiManualRepository.prototype, 'finishCheck').mockResolvedValue(undefined as never);
    insert = jest.spyOn(RsiManualRepository.prototype, 'insert').mockImplementation(async (_c, p) => { await p.onCreated('7', {} as never); return { id: '7' }; });
});

it('비평을 지난 글은 비평한 그대로, 비평의 답과 든 토큰을 붙여 저장한다', async () => {
    expect(await save()).toEqual({ id: '7', critique: 'passed' });
    const [saved, how] = insert.mock.calls[0];
    const [judged, against] = critic.mock.calls[0];
    expect(saved).toEqual({ ...written, budgetUsed: 321, candidateHash: candidateHash(written) });
    expect(judged).toMatchObject({ ...written, candidateHash: candidateHash(written) });
    expect(how).toMatchObject({ by: 'root', critique: 'passed', behavior: against.behavior, boundary: against.boundary });
    expect(onCreated).toHaveBeenCalledWith('7', 'passed', expect.anything());
});

it('비평할 모델이 없을 때만 비평하지 않은 채로 저장한다', async () => {
    jest.mocked(criticAssigned).mockResolvedValue(false);
    critic.mockResolvedValue({ verdict: 'pass', tokens: 0 });
    expect(await save()).toEqual({ id: '7', critique: null });
    expect(insert.mock.calls[0][1]).toMatchObject({ critique: null });
    expect(onCreated).toHaveBeenCalledWith('7', null, expect.anything());
});

const refusals: Array<[string, () => unknown, object]> = [
    ['비평에서 물림', () => critic.mockResolvedValue({ verdict: 'reject', reasons: ['overfit'], matched: ['candidate:3'], tokens: 9 }), { refused: 'critique_rejected', reasons: ['overfit'], matched: ['candidate:3'] }],
    ['모델이 답하지 못함', () => critic.mockResolvedValue({ verdict: 'unavailable', reason: 'schema', tokens: 9 }), { refused: 'not_critiqued', missing: 'no_answer' }],
    ['하루 예산이 다함', () => critic.mockResolvedValue({ verdict: 'unavailable', reason: 'budget', tokens: 0 }), { refused: 'not_critiqued', missing: 'daily_budget' }],
    ['다른 요청이 비평하고 있음', () => claim.mockResolvedValue('running'), { refused: 'not_critiqued', missing: 'running' }],
    ['하루 안에 물린 글', () => claim.mockResolvedValue('refused'), { refused: 'refused_recently' }],
    ['거부 원장에 있는 글', () => jest.mocked(RsiRejectionRepository.prototype.has).mockResolvedValue(true), { refused: 'rejected_before' }],
    ['자리가 없음', () => jest.mocked(RsiManualRepository.prototype.blockedBy).mockResolvedValue({ reason: 'pending_full', matched: [] }), { refused: 'blocked', block: { reason: 'pending_full', matched: [] } }],
];
it.each(refusals)('저장하지 않는다: %s', async (_name, given, expected) => {
    given();
    expect(await save()).toEqual(expected);
    expect(insert).not.toHaveBeenCalled();
});

it('비평이 도는 사이에 kill-switch 가 걸리면 저장하지 않고, 비평하던 자리를 비운다', async () => {
    jest.mocked(assertKillSwitchReleased).mockRejectedValue(new Error('멈춤'));
    await expect(save()).rejects.toThrow('멈춤');
    expect(insert).not.toHaveBeenCalled();
    expect(finish).toHaveBeenCalledWith(candidateHash(written), false);
});

/** 파일이 가져오는 것 — 모듈마다 값으로 쓰는 이름과 타입으로만 쓰는 이름 */
function importsOf(file: string): Array<{ from: string; values: string[] }> {
    return ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true).statements.filter(ts.isImportDeclaration).map((d) => {
        const named = d.importClause?.namedBindings;
        const whole = !d.importClause || d.importClause.name || (named && ts.isNamespaceImport(named));
        const values = d.importClause?.isTypeOnly ? [] : whole ? ['*'] : (named as ts.NamedImports).elements.filter((e) => !e.isTypeOnly).map((e) => (e.propertyName ?? e.name).text);
        return { from: (d.moduleSpecifier as ts.StringLiteral).text, values };
    });
}

it('글을 받는 파일에는 비평의 답을 정하거나 저장하는 길이 없다', () => {
    const file = path.join(SRC, 'rsi/manual.ts');
    const imports = importsOf(file);
    const valuesFrom = (part: RegExp) => imports.filter(({ from }) => part.test(from)).flatMap(({ values }) => values);
    // 등록된 파일에서 가져오는 것은 "비평하고 저장한다" 하나다
    expect(valuesFrom(/manual-critique$/)).toEqual(['saveCritiqued']);
    // 저장소를 직접 쓰지 않는다. 남는 것은 누가 썼는지의 감사 기록뿐이다
    expect(valuesFrom(/\/data\//)).toEqual(['insertAuditRow']);
    expect(valuesFrom(/\/(?:critic|gate|gate-runner|llm-json|candidate-types)$/)).toEqual([]);
    const text = fs.readFileSync(file, 'utf8');
    expect(text).not.toMatch(/\.query\(|\brequire\(|\bimport\(/);
});

it('비평의 답을 저장하는 파일은 모두 Ring 0 에 등록돼 있다', () => {
    const registered = (JSON.parse(fs.readFileSync(path.resolve(SRC, '../../../docs/rsi/ring0-manifest.json'), 'utf8')) as { files: Record<string, unknown> }).files;
    const files = (fs.readdirSync(SRC, { recursive: true }) as string[]).filter((f) => f.endsWith('.ts') && !f.includes('__tests__') && !f.includes('node_modules'));
    const writers = files.filter((f) => /(?:INTO|UPDATE)\s+rsi_manual_rubrics|\bnew RsiManualRepository\(/.test(fs.readFileSync(path.join(SRC, f), 'utf8')));
    expect(writers).toEqual(expect.arrayContaining(['rsi/manual-critique.ts', 'data/repositories/rsi-manual-repository.ts']));
    expect(writers.filter((f) => !(`apps/api/src/${f}` in registered))).toEqual([]);
});
