describe('TOOL_DIGEST — 이미지 보기 한 줄 설정', () => {
    const load = (env: Record<string, string>) => {
        jest.resetModules();
        for (const [k, v] of Object.entries(env)) process.env[k] = v;
        return require('../agent-task-context').TOOL_DIGEST as typeof import('../agent-task-context').TOOL_DIGEST;
    };
    afterEach(() => { delete process.env.AGENT_TASK_TOOL_DIGEST_IMAGE_RESULT_MAX_CHARS; });

    it('기본값: 도구 analyze_image·vision_ocr, 경로 인자 image_path, 앞부분 120자', () => {
        const d = load({});
        expect(d.IMAGE_TOOLS).toEqual(['analyze_image', 'vision_ocr']);
        expect(d.IMAGE_PATH_ARG_KEYS).toEqual(['image_path']);
        expect(d.IMAGE_RESULT_MAX_CHARS).toBe(120);
    });

    it('앞부분 글자 수는 환경변수로 바꾼다', () => {
        expect(load({ AGENT_TASK_TOOL_DIGEST_IMAGE_RESULT_MAX_CHARS: '200' }).IMAGE_RESULT_MAX_CHARS).toBe(200);
    });
});
