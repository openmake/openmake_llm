/**
 * 작업을 시작하는 모든 진입점이 dispatchAgentTask 에 행에 남길 실행 입력(persist — 승인 정책·추론 수준)을 싣는가 — 저장은 디스패치
 * 한 곳이라(task-queue), 싣지 않은 진입점은 행에 값을 남기지 못한다(재시작으로 대기열이 사라지면 복구가 실행기 기본값·추론 off 로 돈다).
 * 두 값 모두 키를 적어야 한다 — 처음부터 다시 시작하는 복구가 추론 수준을 빠뜨리면 저장값을 비워 버린다. 소스를 TypeScript 구문 트리로
 * 읽어 호출마다 객체 인자의 persist 가 객체 리터럴이고 approvalPolicy·thinkingLevel 을 모두 싣는지 본다. 새 진입점을 더하면 이 목록에 함께 적는다.
 */
import { readdirSync, readFileSync, statSync } from 'fs';
import path from 'path';
import ts from 'typescript';

const SRC = path.resolve(__dirname, '../../..');

/** 진입점(시험 밖 소스) — 파일별 dispatchAgentTask 호출 수 */
const EXPECTED: Record<string, number> = {
    'routes/agent-task.routes.ts': 2, // /execute · /resume
    'routes/agent-task-template.routes.ts': 1,
    'services/chat-service/orchestration-dispatch.ts': 1,
    'services/agent-task/schedule-runner.ts': 1,
    'services/agent-task/trigger-service.ts': 1,
    'services/agent-task/continuation.ts': 1,
    'services/agent-task/hitl-park.ts': 1,
    'services/agent-task/boot-recovery.ts': 1,
};

/** persist 에 반드시 적을 키 */
const PERSIST_KEYS = ['approvalPolicy', 'thinkingLevel'];

function sources(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
        const full = path.join(dir, name);
        if (statSync(full).isDirectory()) return name === '__tests__' || name === 'node_modules' ? [] : sources(full);
        return name.endsWith('.ts') && !name.endsWith('.test.ts') && !name.endsWith('.d.ts') ? [full] : [];
    });
}

const propNames = (o: ts.ObjectLiteralExpression): string[] =>
    o.properties.map((p) => (p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) ? p.name.text : '')).filter(Boolean);

/** 디스패치 호출 하나 — 첫 인자의 속성 이름들과, persist 가 객체 리터럴이면 그 속성 이름들(아니면 null) */
interface DispatchCall { props: string[]; persist: string[] | null }

/** 파일 안 dispatchAgentTask(...) 호출 — 첫 인자가 객체 리터럴이 아니면 null */
function dispatchCalls(file: string): Array<DispatchCall | null> {
    const sf = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.ES2022, true);
    const calls: Array<DispatchCall | null> = [];
    const visit = (node: ts.Node): void => {
        if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'dispatchAgentTask') {
            const arg = node.arguments[0];
            if (!arg || !ts.isObjectLiteralExpression(arg)) calls.push(null);
            else {
                const persist = arg.properties.find((p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && p.name.text === 'persist');
                calls.push({ props: propNames(arg), persist: persist && ts.isObjectLiteralExpression(persist.initializer) ? propNames(persist.initializer) : null });
            }
        }
        ts.forEachChild(node, visit);
    };
    visit(sf);
    return calls;
}

describe('dispatchAgentTask 진입점 — 행에 남길 실행 입력(persist)을 싣는다', () => {
    const found = new Map<string, Array<DispatchCall | null>>();
    for (const file of sources(SRC)) {
        const calls = dispatchCalls(file);
        if (calls.length) found.set(path.relative(SRC, file).split(path.sep).join('/'), calls);
    }

    it('진입점 목록이 소스와 같다(새 진입점은 목록에 더하고 persist 를 싣는다)', () => {
        expect(Object.fromEntries([...found].map(([f, c]) => [f, c.length]))).toEqual(EXPECTED);
    });

    it.each(Object.keys(EXPECTED))('%s — 모든 호출이 persist 에 승인 정책·추론 수준을 함께 싣는다', (file) => {
        const calls = found.get(file) ?? [];
        expect(calls.length).toBe(EXPECTED[file]);
        for (const call of calls) {
            expect(call?.props).toContain('persist');
            expect(call?.persist).toEqual(expect.arrayContaining(PERSIST_KEYS));
        }
    });
});
