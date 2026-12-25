/**
 * 채팅 피드백 → RSI 증거. 꺼져 있으면 종전과 같고, 켜져 있으면 신호와 담당 에이전트만 남긴다.
 */
import express, { type NextFunction, type Request, type Response } from 'express';
import request from 'supertest';

jest.mock('../../auth', () => {
    const pass = (req: Request & { user?: object }, _res: Response, next: NextFunction) => { req.user = { userId: '7', id: '7', role: 'user' } as never; next(); };
    return { optionalAuth: pass, requireAuth: pass, requireAdmin: pass };
});
const query = jest.fn();
jest.mock('../../data/models/unified-database', () => ({ getPool: () => ({ query }) }));
jest.mock('../../agents/learning', () => ({ getAgentLearningSystem: () => ({ collectFeedback: jest.fn() }) }));

import { applySettingsOverlay } from '../../config/env';
import router from '../../routes/chat-feedback.routes';
import { errorHandler } from '../../utils/error-handler';

const app = express();
app.use(express.json());
app.use('/api/chat/feedback', router);
app.use(errorHandler);

const send = (signal: string) => request(app).post('/api/chat/feedback').send({ messageId: 'msg-1', sessionId: 's-1', signal });
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };
const written = () => query.mock.calls.filter(([sql]) => String(sql).includes('INSERT INTO rsi_evidence')).flatMap(([, params]) => JSON.parse(params[0]));

describe('채팅 피드백의 RSI 증거', () => {
    beforeEach(() => {
        query.mockReset();
        query.mockImplementation(async (sql: string) => (sql.includes('client_message_id = $1')
            ? { rows: [{ id: 1, session_id: 's-1', agent_id: 'writer', content: '답변 본문', turn_started_at: new Date() }], rowCount: 1 }
            : { rows: [], rowCount: 1 }));
    });
    afterEach(() => applySettingsOverlay({}));

    it('꺼져 있으면 증거를 남기지 않고 응답은 종전과 같다', async () => {
        const res = await send('thumbs_down');
        await settle();
        expect(res.body.data).toEqual({ recorded: true });
        expect(written()).toEqual([]);
    });

    it.each([['thumbs_up', 'success'], ['thumbs_down', 'failure'], ['regenerate', 'failure']])('%s → %s, 답변 본문은 싣지 않는다', async (signal, outcome) => {
        applySettingsOverlay({ RSI_ENABLED: 'true' });
        expect((await send(signal)).body.data).toEqual({ recorded: true });
        await settle();
        expect(written()).toEqual([expect.objectContaining({
            surface: 'chat', signal_type: 'user_feedback', outcome, scope_type: 'agent', scope_id: 'writer', agent_id: 'writer',
            user_id: '7', task_ref: 'msg-1', masked_payload: { signal },
        })]);
        expect(JSON.stringify(written())).not.toContain('답변 본문');
    });

    it('증거 저장이 실패해도 피드백은 성공한다', async () => {
        applySettingsOverlay({ RSI_ENABLED: 'true' });
        query.mockImplementation(async (sql: string) => { if (sql.includes('rsi_evidence')) throw new Error('down'); return { rows: [], rowCount: 1 }; });
        expect((await send('thumbs_up')).status).toBe(200);
        await settle();
    });
});
