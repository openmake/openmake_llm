/**
 * 내장 도구 install_extension — 주소 하나로 확장·스킬·MCP 서버의 설치 계획을 만든다.
 *
 * 아무것도 설치하지 않는다. 답변에 확인 링크를 싣고, 설치는 사용자가 그 화면에서 내용을 보고 누를 때 된다.
 * 이름·사유는 남의 저장소에서 온 글이라 한 줄 글로 다듬어 모델에 준다.
 *
 * @module tools/install-tool
 */
import { INSTALL_ACCESS_CODES, INSTALL_ANSWER, INSTALL_TOOL_NAME } from '../config/install';
import { isAdminRole } from '../data/user-manager';
import { InstallError, toInstallError } from '../errors/install.error';
import { accessAnswer, choiceLabel, choicesAnswer, differsFromSource, planAnswer, plainLine } from '../install/answer';
import { describeAddress, parseInstallAddress } from '../install/address';
import { InstallService } from '../install/service';
import type { InstallChoices, InstallPlan } from '../install/types';
import type { MCPToolDefinition, MCPToolResult } from '../tool-contract/types';
import { AppError } from '../utils/error-handler';
import { createLogger } from '../utils/logger';
import { isPersistableUserId } from '../utils/user-id-validation';

const logger = createLogger('InstallTool');

interface InstallToolArgs extends Record<string, unknown> {
    address?: string;
    choice?: string;
}

const reason = (text: string): string => plainLine(text, INSTALL_ANSWER.REASON_MAX_CHARS);

const failed = (why: string, hint = ''): MCPToolResult => ({ content: [{ type: 'text', text: `설치할 수 없습니다: ${reason(why)}${hint && `\n${hint}`}` }], isError: true });

const ACCESS_HINT = '접근 토큰을 채팅에 적어 달라고 하지 마세요. 토큰은 설치 화면에서 넣고, 그 화면으로 가는 링크는 답변(작업이면 결과) 끝에 자동으로 붙습니다.';

const REVIEW_HINT = '확인 화면은 답변(작업이면 결과) 끝에 자동으로 붙습니다. 설치됐다고 말하거나 링크를 만들지 말고, 화면에서 확인하면 된다고만 짧게 알리세요.';

const CHOICES_HINT = '후보 목록은 답변(작업이면 결과) 끝에 자동으로 붙습니다. 임의로 고르거나 목록·링크를 다시 적지 말고, 골라 달라고만 짧게 알리세요. 사용자가 고르면 같은 address 와 choice 로 다시 호출합니다.';

/** 모델에게 주는 요약 */
function planText(plan: InstallPlan): string {
    const lines = plan.components.map((c) => `- ${c.kind} ${choiceLabel(c.name)}${c.blocked ? ` (설치할 수 없음: ${reason(c.blocked.message)})` : c.selected ? '' : ' (기본으로 고르지 않음)'}`);
    const status = differsFromSource(plan) ? '이미 설치돼 있고 원본도 그대로지만 설치된 내용이 원본과 다릅니다 — 사용자가 적용하면 원본 내용으로 바뀝니다'
        : plan.mode === 'current' ? '이미 최신으로 설치돼 있습니다' : '확인할 계획을 만들었습니다 — 아직 설치되지 않았습니다';
    return [
        `${choiceLabel(plan.extension.name)} ${choiceLabel(plan.extension.version)}: ${status}.`,
        ...lines,
    ].join('\n');
}

function choicesText(found: InstallChoices): string {
    return [
        `${choiceLabel(found.name)} 에는 설치할 수 있는 것이 ${found.choices.length}개 있습니다.`,
        ...found.choices.map((c) => `- ${choiceLabel(c.name)}`),
        CHOICES_HINT,
    ].join('\n');
}

/** 고른 폴더 안에서 다시 고르는 목록인가(`폴더#원격`) — 아니면 고른 이름이 목록에 없는 것이다 */
const isInside = (found: InstallChoices, choice: string): boolean => found.choices.some((c) => {
    const dir = c.name.includes('#') ? choiceLabel(c.name.slice(0, c.name.lastIndexOf('#'))) : '';
    return dir !== '' && (dir === choice || dir.endsWith(`/${choice}`));
});

export const installTool: MCPToolDefinition<InstallToolArgs> = {
    tool: {
        name: INSTALL_TOOL_NAME,
        description: '확장·플러그인·스킬·MCP 서버를 주소 하나로 설치(업데이트 포함)할 준비를 합니다 — 설치는 사용자가 확인 화면에서 누를 때 됩니다. 사용자가 설치를 명시적으로 요청했을 때만 호출하세요. 주소를 모르면 지어내지 말고 물어보세요.',
        inputSchema: {
            type: 'object',
            properties: {
                address: {
                    type: 'string',
                    description: '사용자가 준 주소 그대로: GitHub 저장소·폴더, npm·PyPI 패키지, 실행 명령(npx·uvx), MCP 서버 URL, MCP 설정 JSON, MCP 레지스트리 이름, 플러그인@마켓플레이스',
                },
                choice: { type: 'string', description: '후보 목록에서 사용자가 고른 이름 하나 — 여럿을 골랐으면 이름마다 따로 호출합니다' },
            },
            required: ['address'],
        },
    },
    handler: async (args, context): Promise<MCPToolResult> => {
        const userId = context?.userId === undefined ? undefined : String(context.userId);
        if (!isPersistableUserId(userId)) return failed('로그인한 사용자만 설치할 수 있습니다');
        const address = typeof args.address === 'string' ? args.address.trim() : '';
        const choice = typeof args.choice === 'string' ? args.choice.trim() : '';
        const label = describeAddress(parseInstallAddress(address));
        // 주소의 `?…` 에는 접속 값이 있을 수 있다 — 로그에 남기지 않는다
        const logged = label.split('?')[0];
        try {
            const created = await new InstallService().createPlan({ address, ...(choice ? { choice } : {}) }, { userId, isAdmin: isAdminRole(context?.role) });
            if (created.kind === 'choices') {
                logger.info(`설치 후보 ${created.choices.choices.length}개 (user=${userId}, ${logged})`);
                if (choice && !isInside(created.choices, choice)) {
                    const names = created.choices.choices.map((c) => choiceLabel(c.name)).join(', ');
                    return failed(`목록에 없거나 하나로 정해지지 않는 이름입니다: ${choice}`, `고를 수 있는 이름: ${names}\n이 가운데 사용자가 고른 이름을 하나씩 choice 에 넣어 다시 호출하고, 알 수 없으면 사용자에게 물어보세요.`);
                }
                return { content: [{ type: 'text', text: choicesText(created.choices) }], answer: choicesAnswer(label, created.choices, context?.language) };
            }
            const { id, plan } = created.stored;
            if (!plan) return failed('계획을 저장하지 못했습니다');
            logger.info(`설치 계획 ${id} (user=${userId}, ${logged}, ${plan.mode})`);
            return { content: [{ type: 'text', text: `${planText(plan)}\n${REVIEW_HINT}` }], answer: planAnswer(id, plan, { address: label, choice }, context?.language) };
        } catch (e) {
            const err = toInstallError(e);
            if (err instanceof AppError) {
                logger.info(`설치 계획 거절 (user=${userId}, ${logged}): ${err.message}`);
                const code = err instanceof InstallError ? err.installCode : '';
                return INSTALL_ACCESS_CODES.has(code)
                    ? { ...failed(err.message, ACCESS_HINT), answer: accessAnswer(label, code, context?.language) }
                    : failed(err.message);
            }
            logger.error(`설치 계획 실패 (user=${userId}, ${logged})`, e);
            return failed('설치 계획을 만들지 못했습니다 — 잠시 뒤 다시 시도하세요');
        }
    },
};
