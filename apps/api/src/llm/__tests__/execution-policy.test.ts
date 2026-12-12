import { guardedProviderFetch, modelFailure } from '../execution-policy';

it.each([401, 403])('rejects repeated calls for the same rejected credential only (%i)', async status => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(1000);
    try {
        const send = jest.fn(async () => new Response('{"violation_code":"invalid_api_key"}', { status }));
        const client = (key: string) => guardedProviderFetch(send, 'p' + status, key);
        await client('first')('https://example.org');
        const blocked = await client('first')('https://example.org');
        expect(blocked.status).toBe(status);
        expect(send).toHaveBeenCalledTimes(1);
        await client('rotated')('https://example.org');
        await guardedProviderFetch(send, 'other' + status, 'first')('https://example.org');
        expect(send).toHaveBeenCalledTimes(3);
        now.mockReturnValue(301001);
        await client('first')('https://example.org');
        expect(send).toHaveBeenCalledTimes(4);
    } finally { now.mockRestore(); }
});

it('does not block a valid key on a model access denial', async () => {
    const send = jest.fn(async () => new Response('subscription required', { status: 403 }));
    const fetcher = guardedProviderFetch(send, 'plan', 'valid');
    await fetcher('https://example.org');
    await fetcher('https://example.org');
    expect(send).toHaveBeenCalledTimes(2);
});

it('uses one retry decision for SDK and HTTP errors', () => {
    expect(modelFailure({ response: { status: 429 } }).kind).toBe('rate_limit');
    expect(modelFailure({ statusCode: 503 }).retryable).toBe(true);
    expect(modelFailure({ status: 401, message: 'connection error' }).retryable).toBe(false);
    expect(modelFailure({ name: 'AbortError', status: 503 }).retryable).toBe(false);
    expect(modelFailure(new Error('fetch failed')).retryable).toBe(true);
});
