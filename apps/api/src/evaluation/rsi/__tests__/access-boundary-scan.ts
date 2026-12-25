/**
 * 봉인 경계 검사기 — 제안기 쪽 코드(src/rsi)에서 봉인 케이스 본문에 닿는 길이 있는지 소스만 보고 찾는다.
 *
 * eslint 규칙(no-restricted-imports)은 바로 적은 import 만 본다. 여기서는 다른 모듈을 거쳐 닿는 길, require·동적 import,
 * 평가셋 파일 이름을 문자열로 적어 직접 읽는 길까지 본다. 확인할 수 없는 동적 import(변수로 고른 모듈)는 위반으로 센다.
 */
import * as fs from 'fs';
import * as path from 'path';
import * as ts from 'typescript';

/** 제안기 쪽 폴더(src 기준) — 테스트 파일은 보지 않는다(평가기와 함께 도는 통합 시험이 있을 수 있다) */
export const PROPOSER_DIR = 'rsi';
const EVALUATION_DIR = 'evaluation';
/** 제안기가 써도 되는 평가 모듈 — 탐색 케이스와 탐색 결과의 요약만 내준다 */
export const PROPOSER_PORTS = ['evaluation/rsi/pilot-cases.ts', 'evaluation/rsi/pilot-direction.ts'];
/** 봉인 결과가 섞여 있어 통로를 거쳐야 하는 저장소 */
const MIXED_REPOSITORIES = ['data/repositories/rsi-pareto-repository.ts', 'data/repositories/rsi-prediction-repository.ts'];
/** 평가셋 파일을 직접 읽는 문자열 */
const HOLDOUT_FILE_RE = /golden-[\w-]+\.json|splits\.json|(^|\/)evaluation\/(?!rsi\/pilot-(?:cases|direction))/;

const isTestFile = (file: string): boolean => /\.(test|spec)\.ts$|\/__tests__\//.test(file);

function listSources(dir: string): string[] {
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) return listSources(full);
        return /\.ts$/.test(e.name) && !/\.d\.ts$/.test(e.name) && !isTestFile(full) ? [full] : [];
    });
}

function resolveModule(srcRoot: string, from: string, specifier: string): string | null {
    const base = specifier.startsWith('.') ? path.resolve(path.dirname(from), specifier) : specifier.startsWith('@/') ? path.join(srcRoot, specifier.slice(2)) : null;
    if (!base) return null;
    return [base, `${base}.ts`, path.join(base, 'index.ts')].find((f) => fs.existsSync(f) && fs.statSync(f).isFile()) ?? null;
}

/** 파일 하나에 적힌 import·export from·require·import() 의 모듈 이름과, 문자열로 정해지지 않은 동적 import 의 줄 번호 */
function readModule(file: string): { specifiers: string[]; literals: string[]; dynamicLines: number[] } {
    const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.ES2022, true);
    const specifiers: string[] = [];
    const literals: string[] = [];
    const dynamicLines: number[] = [];
    const visit = (node: ts.Node): void => {
        if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
            specifiers.push(node.moduleSpecifier.text);
            return;
        }
        if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
            specifiers.push(node.argument.literal.text);
            return;
        }
        if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) {
            const [arg] = node.arguments;
            if (arg && ts.isStringLiteralLike(arg)) specifiers.push(arg.text);
            else dynamicLines.push(source.getLineAndCharacterOfPosition(node.getStart()).line + 1);
        } else if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
            literals.push(node.text);
        }
        ts.forEachChild(node, visit);
    };
    visit(source);
    return { specifiers, literals, dynamicLines };
}

/** 위반 목록(빈 배열이면 경계가 지켜진다) */
export function findHoldoutAccess(srcRoot: string): string[] {
    const rel = (f: string): string => path.relative(srcRoot, f).split(path.sep).join('/');
    const violations: string[] = [];
    const roots = listSources(path.join(srcRoot, PROPOSER_DIR));
    const from = new Map<string, string | null>(roots.map((f) => [f, null]));
    const chain = (file: string): string => {
        const steps = [rel(file)];
        for (let p = from.get(file) ?? null; p; p = from.get(p) ?? null) steps.unshift(rel(p));
        return steps.join(' → ');
    };
    const queue = [...roots];
    for (let file = queue.shift(); file; file = queue.shift()) {
        const { specifiers, literals, dynamicLines } = readModule(file);
        if (roots.includes(file)) {
            for (const line of dynamicLines) violations.push(`${rel(file)}:${line} 어떤 모듈을 부르는지 알 수 없는 동적 import`);
            for (const text of literals.filter((t) => HOLDOUT_FILE_RE.test(t))) violations.push(`${rel(file)} 평가셋 파일을 직접 가리킨다: ${text}`);
        }
        for (const specifier of specifiers) {
            const target = resolveModule(srcRoot, file, specifier);
            if (!target || from.has(target)) continue;
            from.set(target, file);
            const name = rel(target);
            if (PROPOSER_PORTS.includes(name)) continue;
            if (name.startsWith(`${EVALUATION_DIR}/`)) violations.push(`${chain(target)} — 평가기 안쪽에 닿는다`);
            else if (MIXED_REPOSITORIES.includes(name)) violations.push(`${chain(target)} — 봉인 결과가 섞인 저장소에 닿는다`);
            else if (/\.ts$/.test(name)) queue.push(target);
        }
    }
    return violations;
}

/** 봉인 본문을 다루는 모듈을 평가 폴더 밖(테스트 제외)에서 부르는 곳 */
export function findOutsideHoldoutImporters(srcRoot: string): string[] {
    return listSources(srcRoot)
        .filter((f) => !path.relative(srcRoot, f).startsWith(`${EVALUATION_DIR}${path.sep}`))
        .filter((f) => /evaluation\/rsi\/(?:sealed-cases|sealed-dataset|case-catalog|code-agent-cases)/.test(fs.readFileSync(f, 'utf8')))
        .map((f) => path.relative(srcRoot, f));
}
