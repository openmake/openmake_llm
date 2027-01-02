/**
 * 도구 인자 규칙 포트 — 도구를 보여 주는 add-on 이 막는 규칙을 그대로 읽어 미리 알린다. 글자 목록을 따로 적지 않기 위한 것이다.
 *
 * @module runtime-ports/tool-arg-rules
 */
import { DANGEROUS_ARG_RULES, type DangerousArgRule } from '../tool-contract/tool-execution-guard';

/** 셸 명령 인자 규칙 — 어떤 인자 이름을 보는지(`keyRe`)와 막는 글자(`listed`) */
export const SHELL_ARG_RULE: Pick<DangerousArgRule, 'keyRe' | 'listed'> | undefined = DANGEROUS_ARG_RULES.find((r) => r.label === 'shell');
