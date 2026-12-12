import { historyRecord } from '../harness-history';

it('joins chat, delegation and completion without recording raw request keys or payloads', () => {
    const link = { requestId: 'private-request', taskId: 'job-1', prompt: 'private-text' };
    const start = historyRecord('chat_start', { requestId: link.requestId });
    const handoff = historyRecord('task_delegated', link);
    const done = historyRecord('task_transition', { taskId: link.taskId, status: 'completed' });
    expect(start.requestRef).toHaveLength(32);
    expect(start.requestRef).toBe(handoff.requestRef);
    expect(handoff.taskId).toBe(done.taskId);
    expect(JSON.stringify(handoff)).not.toContain('private');
});
