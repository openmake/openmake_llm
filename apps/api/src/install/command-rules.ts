/**
 * MCP 서버 실행 명령의 정적 위험 검사 — error 판정은 설치를 막는다. 규칙은 `config/install` `RISKY_COMMAND_RULES`.
 *
 * @module install/command-rules
 */
import { RISKY_COMMAND_RULES } from '../config/install';

export interface ConventionFinding {
    severity: 'info' | 'warn' | 'error';
    rule: string;
    message: string;
    snippet?: string;
    source?: string;
}

const SNIPPET_MAX_CHARS = 60;

export function checkMcpServerStatic(spec: { command?: string; args?: readonly string[] }): ConventionFinding[] {
    const line = [spec.command ?? '', ...(spec.args ?? [])].join(' ');
    return RISKY_COMMAND_RULES.filter((r) => r.pattern.test(line)).map((r) => ({
        severity: r.severity, rule: r.rule, message: r.message, snippet: line.slice(0, SNIPPET_MAX_CHARS), source: 'static',
    }));
}

/** 승인을 막는 판정이 있는가 — 정적 규칙의 error 만 막는다(참고용 판정이 남아 있는 옛 초안도 같은 기준) */
export function isBlockedByConvention(findings: readonly ConventionFinding[] | undefined): boolean {
    return Array.isArray(findings) && findings.some((f) => f.severity === 'error' && f.source !== 'llm');
}
