import { AppError } from '../../utils/error-handler';

/** 사용하지 않도록 꺼 둔 서버 — 어느 경로로도 연결하지 않는다("사용 안 함" 인데 도구는 제공되는 모순을 막는다) */
export class McpServerDisabledError extends AppError {
    constructor() {
        super('사용하지 않도록 꺼 둔 서버입니다 — 사용으로 바꾼 뒤 연결하세요', 409, true, 'MCP_SERVER_DISABLED');
        this.name = 'McpServerDisabledError';
    }
}
