/**
 * 작업을 시작하는 모든 진입점이 dispatchAgentTask 에 승인 정책(approval)을 싣는가 — 승인 정책 저장은 디스패치 한 곳이라(task-queue),
 * 싣지 않은 진입점은 행에 정책을 남기지 못한다(재시작으로 대기열이 사라지면 복구가 실행기 기본값으로 돈다). 소스를 TypeScript
 * 구문 트리로 읽어 호출마다 객체 인자에 approval 속성이 있는지 본다. 새 진입점을 더하면 이 목록에 함께 적는다.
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

function sources(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
        const full = path.join(dir, name);
        if (statSync(full).isDirectory()) return name === '__tests__' || name === 'node_modules' ? [] : sources(full);
        return name.endsWith('.ts') && !name.endsWith('.test.ts') && !name.endsWith('.d.ts') ? [full] : [];
    });
}

/** 파일 안 dispatchAgentTask(...) 호출 — 첫 인자가 객체 리터럴이면 그 속성 이름들, 아니면 null */
function dispatchCalls(file: string): Array<string[] | null> {
    const sf = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.ES2022, true);
    const calls: Array<string[] | null> = [];
    const visit = (node: ts.Node): void => {
        if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'dispatchAgentTask') {
            const arg = node.arguments[0];
            calls.push(arg && ts.isObjectLiteralExpression(arg)
                ? arg.properties.map((p) => (p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) ? p.name.text : '')).filter(Boolean)
                : null);
        }
        ts.forEachChild(node, visit);
    };
    visit(sf);
    return calls;
}

describe('dispatchAgentTask 진입점 — 승인 정책(approval)을 싣는다', () => {
    const found = new Map<string, Array<string[] | null>>();
    for (const file of sources(SRC)) {
        const calls = dispatchCalls(file);
        if (calls.length) found.set(path.relative(SRC, file).split(path.sep).join('/'), calls);
    }

    it('진입점 목록이 소스와 같다(새 진입점은 목록에 더하고 approval 을 싣는다)', () => {
        expect(Object.fromEntries([...found].map(([f, c]) => [f, c.length]))).toEqual(EXPECTED);
    });

    it.each(Object.keys(EXPECTED))('%s — 모든 호출이 객체 인자에 approval 을 싣는다', (file) => {
        const calls = found.get(file) ?? [];
        expect(calls.length).toBe(EXPECTED[file]);
        for (const props of calls) expect(props).toContain('approval');
    });
});
