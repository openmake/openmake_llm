import express from 'express';
import request from 'supertest';
import developerDocsRouter from '../developer-docs.routes';
import { developerQuickStartCommands } from '../../../../../packages/shared-types/src/developer-quickstart';

describe('developer Quick Start', () => {
    const origin = 'http://localhost:3010';

    test('provides authenticated model discovery and valid request JSON for both chat modes', () => {
        const examples = developerQuickStartCommands(origin);
        expect(examples.models).toContain(`${origin}/api/v1/models`);
        for (const command of Object.values(examples)) expect(command).toContain('Bearer $OPENMAKE_API_KEY');
        expect(examples.chatCompletion).toContain(`${origin}/api/v1/chat/completions`);
        expect(examples.streaming).toMatch(/^curl -N /);
        const body = (command: string) => JSON.parse(command.split("-d '")[1].slice(0, -1));
        expect(body(examples.chatCompletion)).toEqual({
            model: 'MODEL_ID_FROM_LIST',
            messages: [{ role: 'user', content: 'Hello!' }],
        });
        expect(body(examples.streaming)).toEqual({ ...body(examples.chatCompletion), stream: true });
    });

    test('returns the key-management link and retains the port when serving the examples', async () => {
        const saved = process.env.OMK_APP_URL;
        delete process.env.OMK_APP_URL;
        try {
            const app = express().use('/api/docs', developerDocsRouter);
            const result = await request(app).get('/api/docs/quickstart').set('Host', 'localhost:3010').expect(200);
            expect(result.body.data.baseUrl).toBe(origin);
            expect(result.body.data.steps[0]).toMatchObject({ href: '/api-access' });
            expect(result.body.data.steps.slice(1).map((step: { curl: string }) => step.curl))
                .toEqual(Object.values(developerQuickStartCommands(origin)));
        } finally {
            if (saved === undefined) delete process.env.OMK_APP_URL;
            else process.env.OMK_APP_URL = saved;
        }
    });
});
