/**
 * 서버는 맞고 도구 이름만 틀렸을 때 그 서버의 도구 이름을 알려 준다(2026-12-19).
 *
 * 운영(v1.191.1): 모델이 `desktop-commander::execute_command` 를 불렀지만 실제 명령 실행 도구는 `start_process` 였다.
 * 비슷한 이름이 없어 후보가 비었고 not-found 문구만 돌아가 모델이 포기했다.
 */
import { sameServerToolNames, withToolNameSuggestions } from '../tool-name-suggest';
import { TOOL_NAME_SUGGEST } from '../../config/tool-name-suggest';
import { classifyToolError } from '../tool-error-classifier';

const DC_TOOLS = [
    'get_config', 'set_config_value', 'read_file', 'read_multiple_files', 'write_file', 'write_pdf', 'create_directory',
    'list_directory', 'move_file', 'start_search', 'get_more_search_results', 'stop_search', 'list_searches', 'get_file_info',
    'edit_block', 'start_process', 'read_process_output', 'interact_with_process', 'force_terminate', 'list_sessions',
    'list_processes', 'kill_process', 'get_usage_stats', 'get_recent_tool_calls', 'give_feedback_to_desktop_commander',
];
const AVAILABLE = ['web_search', 'bash', ...DC_TOOLS.map((t) => `desktop-commander::${t}`), 'other-server::start_process'];

describe('sameServerToolNames', () => {
    it('서버가 있고 도구가 없으면 그 서버의 도구 원본 이름을 목록 순서로 돌려준다', () => {
        expect(sameServerToolNames('desktop-commander::execute_command', AVAILABLE)).toEqual({ server: 'desktop-commander', tools: DC_TOOLS });
    });

    it('서버 이름의 대소문자·구분자 차이는 무시한다', () => {
        expect(sameServerToolNames('Desktop_Commander::execute_command', AVAILABLE)?.server).toBe('desktop-commander');
    });

    it('도구가 실제로 있거나, 서버가 없거나, `::` 꼴이 아니면 null', () => {
        expect(sameServerToolNames('desktop-commander::start_process', AVAILABLE)).toBeNull();
        expect(sameServerToolNames('no-such-server::start_process', AVAILABLE)).toBeNull();
        expect(sameServerToolNames('execute_command', AVAILABLE)).toBeNull();
    });
});

describe('withToolNameSuggestions — 같은 서버의 도구 목록', () => {
    const name = 'desktop-commander::execute_command';
    const msg = withToolNameSuggestions(`외부 도구를 찾을 수 없습니다: ${name}`, name, AVAILABLE);

    it('편집거리 후보가 없어도 그 서버의 도구 이름을 붙인다(다른 서버의 도구는 넣지 않는다)', () => {
        expect(msg.startsWith(`외부 도구를 찾을 수 없습니다: ${name}`)).toBe(true);
        expect(msg).toContain(`'desktop-commander' 서버의 도구(${DC_TOOLS.length}개)`);
        expect(msg).toContain('start_process');
        expect(msg).toContain('give_feedback_to_desktop_commander');
        expect(msg).not.toContain('other-server');
    });

    it('not_found 로 분류된다(서킷이 세지 않는 분류)', () => {
        expect(classifyToolError(msg).category).toBe('not_found');
    });

    it('목록이 상한을 넘으면 "외 N개" 로 줄인다', () => {
        const many = Array.from({ length: TOOL_NAME_SUGGEST.maxServerToolsListed + 5 }, (_, i) => `big::tool_${i}`);
        const out = withToolNameSuggestions('x', 'big::missing', many);
        expect(out).toContain('tool_0');
        expect(out).not.toContain(`tool_${TOOL_NAME_SUGGEST.maxServerToolsListed}`);
        expect(out).toContain('외 5개');
    });

    it('서버가 없는 이름은 종전과 같다', () => {
        expect(withToolNameSuggestions('x', 'zzzz::qqqq', AVAILABLE)).toBe('x');
    });
});
