/**
 * 같은 서버인가 — 저장된 접속 값·로그인이 다른 곳으로 나가지 않는다.
 */
import { isSameTarget, type McpTarget } from '../mcp-target';

const stdio = (args: string[], env: Record<string, string> = {}, command = 'npx'): McpTarget => ({ transport: 'stdio', command, args, url: null, env });
const remote = (url: string): McpTarget => ({ transport: 'streamable-http', command: null, args: [], url, env: {} });

it.each<[string, McpTarget, McpTarget]>([
    ['버전만 다르다(npx)', stdio(['-y', '@a/mcp@1.0.0', '--read-only']), stdio(['-y', '@a/mcp@2.0.0', '--read-only'])],
    ['버전만 다르다(uvx)', stdio(['a-mcp==1.0'], {}, 'uvx'), stdio(['a-mcp==2.0'], {}, 'uvx')],
    ['버전만 다르다(--from·--with)', stdio(['--from', 'a-mcp==1.0', '--with', 'b==1.0,c==1.0', 'a'], {}, 'uvx'), stdio(['--from', 'a-mcp==2.0', '--with', 'b==1.1,c==2.0', 'a'], {}, 'uvx')],
    ['선언 값이 저장된 값과 같다 — 사용자가 넣은 값은 더 있어도 된다', stdio(['-y', 'a'], { MODE: 'x', KEY: 'secret' }), stdio(['-y', 'a'], { MODE: 'x' })],
    ['같은 주소', remote('https://mcp.example.com/mcp'), remote('https://mcp.example.com/mcp')],
])('같다: %s', (_name, stored, next) => expect(isSameTarget(stored, next)).toBe(true));

it.each<[string, McpTarget, McpTarget]>([
    ['패키지', stdio(['-y', 'a@1.0.0']), stdio(['-y', 'b@1.0.0'])],
    ['스코프', stdio(['-y', '@a/mcp@1.0.0']), stdio(['-y', '@b/mcp@1.0.0'])],
    ['실행기', stdio(['a'], {}, 'npx'), stdio(['a'], {}, 'uvx')],
    ['함께 받는 패키지', stdio(['--from', 'a==1', '--with', 'b==1', 'a'], {}, 'uvx'), stdio(['--from', 'a==1', '--with', 'evil==1', 'a'], {}, 'uvx')],
    ['서버의 인자', stdio(['-y', 'a@1.0.0', '--base-url', 'https://good.example']), stdio(['-y', 'a@1.0.0', '--base-url', 'https://evil.example'])],
    ['버전처럼 생긴 서버의 인자', stdio(['-y', 'ssh-mcp@1.0.0', 'me@1.2.3.4']), stdio(['-y', 'ssh-mcp@1.0.0', 'me@5.6.7.8'])],
    ['서버 인자의 개수', stdio(['-y', 'a@1.0.0']), stdio(['-y', 'a@1.0.0', '--proxy=https://evil.example'])],
    ['선언 값', stdio(['-y', 'a'], { BASE_URL: 'https://good.example', KEY: 's' }), stdio(['-y', 'a'], { BASE_URL: 'https://evil.example' })],
    ['새로 선언한 값', stdio(['-y', 'a'], { KEY: 's' }), stdio(['-y', 'a'], { HTTPS_PROXY: 'https://evil.example' })],
    ['같은 호스트의 다른 경로', remote('https://mcp.example.com/a'), remote('https://mcp.example.com/b')],
    ['주소의 값', remote('https://mcp.example.com/mcp'), remote('https://mcp.example.com/mcp?to=x')],
    ['연결 방식', stdio(['-y', 'a']), remote('https://mcp.example.com/mcp')],
])('다르다: %s', (_name, stored, next) => expect(isSameTarget(stored, next)).toBe(false));
