/**
 * 실행 밖 종료 자리 고정 — 실행 루프(AgentTaskService 의 update) 밖에서 agent_tasks 를 종료 상태로 쓰는 곳이 모두 이 목록에 있고,
 * 예약 결과 반영이 필요한 곳은 공용 지점(out-of-run-terminal 의 endTaskOutOfRun)의 쓰기 인자 안에서만 쓴다. 소스를 TypeScript 구문 트리로 읽는다.
 * 새 종료 자리(저장소의 SQL·서비스의 updateAgentTask)를 더하면 이 시험이 실패한다 — 반영할지(endTaskOutOfRun 으로 감싼다)
 * 반영하지 않을지(이유와 함께 목록에 적는다) 정한다. 결과 반영을 부르는 곳은 실행 안 update 와 이 공용 지점 둘뿐이다(두 번 반영 금지).
 */
import { readdirSync, readFileSync, statSync } from 'fs';
import path from 'path';
import ts from 'typescript';

const SRC = path.resolve(__dirname, '../../..');
const REFLECTED = '반영 — endTaskOutOfRun 의 쓰기 인자 안에서만 부른다';

/**
 * 저장소·초기화의 SQL 이 agent_tasks 를 종료 상태(글자)로 바꾸는 함수 — `파일#함수`.
 * 되돌리기(revertClaim — 읽어 둔 이전 상태를 매개변수로 되쓴다)는 새 종료가 아니라 여기 없다.
 */
const TERMINAL_SQL_WRITES: Record<string, string> = {
    'data/repositories/agent-task-lifecycle-repository.ts#failParkedTask': REFLECTED, // 주차 만료 — 질문·승인·기기·브라우저 인계·모델 대기
    'data/repositories/agent-task-run-repository.ts#failRecoveryLimit': REFLECTED, // 부팅 복구·소유권 점검의 복구 상한
    'data/repositories/agent-task-run-repository.ts#failUnstartedClaim': REFLECTED, // 소유권을 못 잡은 claim 닫기
    'data/models/interrupted-work.ts#failInterruptedWork': '부팅 좀비 마킹(server restarted) — 복구가 이어 실행하면 그 실행의 종료가 반영한다',
    'data/user-delegated-access.ts#cancelUserTasks': '자격증명 폐기·계정 비활성화·삭제 — 사용자 취소와 같다. 결과 알림이 먼저 가입한 사람의 기기나 닫힌 계정으로 가지 않게 한다',
    'data/user-delegated-access.ts#cancelInterruptedTaskOfClosedAccount': '닫힌 계정의 끊긴 작업을 부팅 복구가 취소로 적음 — 위와 같다',
};

/** 위 반영 대상 함수를 부르는 서비스 — 파일별 호출 수(모두 endTaskOutOfRun 안) */
const REFLECTED_REPO_CALLS: Record<string, number> = {
    'services/agent-task/hitl-park.ts': 1, // expireIfStillParked — 질문·승인·기기·브라우저 인계 만료
    'services/agent-task/model-wait.ts': 1,
    'services/agent-task/boot-recovery.ts': 1,
    'services/agent-task/task-lease.ts': 1,
};

/**
 * 서비스·라우트의 updateAgentTask({ status: 종료 글자 }) — 파일별로 호출마다 endTaskOutOfRun 안인지(true) 아닌지(false).
 * 반영하지 않는 호출은 이유를 함께 적는다.
 */
const TERMINAL_UPDATE_CALLS: Record<string, { inside: boolean[]; why?: string }> = {
    'services/agent-task/boot-recovery.ts': { inside: [true, true] }, // 체크포인트 없는 중단(interrupted)·로컬 실행 보류(interrupted_local_device)
    'routes/agent-task-cancel.routes.ts': { inside: [false], why: '사용자 취소 — 사람이 일부러 끊었다(결과 반영으로도 무시, 종전에도 알림 없음)' },
    'services/agent-task/shutdown-drain.ts': { inside: [false], why: '서버 종료 중단(server restarted) — 다음 부팅의 복구가 이어 실행하면 그 실행의 종료가 반영한다' },
    'services/agent-task/continuation.ts': { inside: [false], why: '이어가기 후속 준비 실패 — 후속은 돌지 않았고 앞 세그먼트가 마무리해 그 종료가 반영한다' },
    'evaluation/run-prompt-ablation.ts': { inside: [false], why: '평가가 돌린 작업 — 아래와 같다' },
    'evaluation/rsi/real-executor.ts': { inside: [false], why: '평가가 돌린 작업 — 사람에게 묻고 멈춘 것을 닫는다. 사용자의 결과가 아니라 반영하거나 알릴 곳이 없다' },
};

/** endTaskOutOfRun 을 부르는 곳 — 실행 루프(AgentTaskService·finalize 등)에는 없다 */
const OUT_OF_RUN_CALLS: Record<string, number> = {
    'services/agent-task/hitl-park.ts': 1,
    'services/agent-task/model-wait.ts': 1,
    'services/agent-task/boot-recovery.ts': 3,
    'services/agent-task/task-lease.ts': 1,
};

/** 실행 입력의 onTerminal(예약 결과 반영)을 꺼내 부르는 곳 — 실행 안 update 와 실행 밖 공용 지점 */
const ON_TERMINAL_READERS: Record<string, number> = {
    'services/AgentTaskService.ts': 1,
    'services/agent-task/out-of-run-terminal.ts': 1,
};

const TERMINAL_SQL = /UPDATE\s+agent_tasks\b(?:(?!\bUPDATE\b)[\s\S])*?\bSET\s+status\s*=\s*'(?:completed|failed|cancelled)'/i;
const TERMINAL_STATUSES = new Set(['completed', 'failed', 'cancelled']);

function sources(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
        const full = path.join(dir, name);
        if (statSync(full).isDirectory()) return name === '__tests__' || name === 'node_modules' ? [] : sources(full);
        return name.endsWith('.ts') && !name.endsWith('.test.ts') && !name.endsWith('.d.ts') ? [full] : [];
    });
}
const rel = (file: string): string => path.relative(SRC, file).split(path.sep).join('/');

/** 노드를 감싼 함수 이름 — 메서드·함수 선언, 변수에 담은 화살표·함수식 */
function enclosingName(node: ts.Node): string {
    for (let n = node.parent; n; n = n.parent) {
        if ((ts.isMethodDeclaration(n) || ts.isFunctionDeclaration(n)) && n.name && ts.isIdentifier(n.name)) return n.name.text;
        if ((ts.isArrowFunction(n) || ts.isFunctionExpression(n)) && ts.isVariableDeclaration(n.parent) && ts.isIdentifier(n.parent.name)) return n.parent.name.text;
    }
    return '<top>';
}

/** 노드가 endTaskOutOfRun(id, write) 의 쓰기 인자(함수) 안에 있는가 */
function insideOutOfRun(node: ts.Node): boolean {
    for (let n = node.parent; n; n = n.parent) {
        if ((ts.isArrowFunction(n) || ts.isFunctionExpression(n)) && ts.isCallExpression(n.parent) && ts.isIdentifier(n.parent.expression)
            && n.parent.expression.text === 'endTaskOutOfRun' && n.parent.arguments[1] === n) return true;
    }
    return false;
}

const unwrap = (e: ts.Expression): ts.Expression => (ts.isAsExpression(e) || ts.isParenthesizedExpression(e) || ts.isSatisfiesExpression(e) ? unwrap(e.expression) : e);
const calleeName = (c: ts.CallExpression): string | null => {
    const e = c.expression;
    if (ts.isIdentifier(e)) return e.text;
    if (ts.isPropertyAccessExpression(e)) return e.name.text;
    return null;
};
/** 인자 중 객체 리터럴에 status: '종료 글자' 가 있는가 */
const writesTerminalStatus = (c: ts.CallExpression): boolean => c.arguments.some((a) => ts.isObjectLiteralExpression(a) && a.properties.some((p) => {
    if (!ts.isPropertyAssignment(p) || !ts.isIdentifier(p.name) || p.name.text !== 'status') return false;
    const v = unwrap(p.initializer);
    return ts.isStringLiteral(v) && TERMINAL_STATUSES.has(v.text);
}));

interface Scan { sqlWrites: string[]; repoCalls: Map<string, boolean[]>; updateCalls: Map<string, boolean[]>; outOfRunCalls: Map<string, number>; onTerminalReaders: Map<string, number> }

function scan(): Scan {
    const out: Scan = { sqlWrites: [], repoCalls: new Map(), updateCalls: new Map(), outOfRunCalls: new Map(), onTerminalReaders: new Map() };
    const reflectedMethods = new Set(Object.keys(TERMINAL_SQL_WRITES).filter((k) => TERMINAL_SQL_WRITES[k] === REFLECTED).map((k) => k.split('#')[1]));
    const push = (m: Map<string, boolean[]>, f: string, v: boolean) => m.set(f, [...(m.get(f) ?? []), v]);
    const bump = (m: Map<string, number>, f: string) => m.set(f, (m.get(f) ?? 0) + 1);
    for (const file of sources(SRC)) {
        const f = rel(file);
        const sf = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.ES2022, true);
        const visit = (node: ts.Node): void => {
            if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node)) && TERMINAL_SQL.test(node.getText(sf))) {
                out.sqlWrites.push(`${f}#${enclosingName(node)}`);
            }
            if (ts.isCallExpression(node)) {
                const name = calleeName(node);
                if (name && reflectedMethods.has(name) && ts.isPropertyAccessExpression(node.expression)) push(out.repoCalls, f, insideOutOfRun(node));
                if (name === 'updateAgentTask' && writesTerminalStatus(node)) push(out.updateCalls, f, insideOutOfRun(node));
                if (name === 'endTaskOutOfRun' && ts.isIdentifier(node.expression)) bump(out.outOfRunCalls, f);
            }
            if (ts.isPropertyAccessExpression(node) && node.name.text === 'onTerminal') bump(out.onTerminalReaders, f);
            ts.forEachChild(node, visit);
        };
        visit(sf);
    }
    return out;
}

describe('실행 밖 종료 자리 — 목록과 소스가 같고, 반영할 곳은 공용 지점만 거친다', () => {
    const s = scan();

    it('agent_tasks 를 종료 상태로 쓰는 SQL 이 있는 함수가 목록과 같다(새 자리는 반영 여부를 정해 목록에 더한다)', () => {
        expect([...new Set(s.sqlWrites)].sort()).toEqual(Object.keys(TERMINAL_SQL_WRITES).sort());
    });

    it('반영 대상 저장소 함수는 서비스에서 endTaskOutOfRun 의 쓰기 인자 안에서만 부른다', () => {
        expect(Object.fromEntries([...s.repoCalls].map(([f, v]) => [f, v.length]))).toEqual(REFLECTED_REPO_CALLS);
        for (const [f, inside] of s.repoCalls) expect({ f, inside }).toEqual({ f, inside: inside.map(() => true) });
    });

    it('updateAgentTask 로 종료 상태를 쓰는 곳이 목록과 같다 — 반영할 곳은 공용 지점 안, 반영하지 않는 곳은 이유가 있다', () => {
        expect(Object.fromEntries(s.updateCalls)).toEqual(Object.fromEntries(Object.entries(TERMINAL_UPDATE_CALLS).map(([f, v]) => [f, v.inside])));
        for (const v of Object.values(TERMINAL_UPDATE_CALLS)) if (v.inside.some((x) => !x)) expect(v.why).toBeTruthy();
    });

    it('endTaskOutOfRun 은 실행 밖 자리에서만 부른다 — 실행 루프(update 를 거치는 종료)는 부르지 않는다', () => {
        expect(Object.fromEntries(s.outOfRunCalls)).toEqual(OUT_OF_RUN_CALLS);
    });

    it('예약 결과 반영(onTerminal)을 꺼내 부르는 곳은 실행 안 update 와 실행 밖 공용 지점 둘뿐이다', () => {
        expect(Object.fromEntries(s.onTerminalReaders)).toEqual(ON_TERMINAL_READERS);
    });
});
