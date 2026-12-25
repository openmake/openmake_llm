/** 통합 시험의 준비가 멈추면 어디서 멈췄는지 남는다 — 실제 DB 의 잠금 대기는 end-to-end-boot.db.test.ts 가 본다 */
import { bootOrExplain, bootStage, bootTimeline, relayBootStages } from './helpers/end-to-end-boot';

/** 아무도 듣지 않는 자리 — 설명을 모으지 못해도 멈춘 단계는 남아야 한다 */
const NOWHERE = 'postgres://postgres@127.0.0.1:1/none';

afterEach(() => relayBootStages(() => undefined));

it('제한 안에 끝나지 않으면 멈춘 단계와 앞 단계들을 적어 던진다. DB 를 읽지 못해도 그렇다', async () => {
    const work = async (): Promise<void> => {
        bootStage('모듈 읽기');
        bootStage('마이그레이션');
        await new Promise(() => undefined);
    };
    await expect(bootOrExplain(NOWHERE, work, 30)).rejects.toThrow(/'마이그레이션' 에서 멈췄다[\s\S]*모듈 읽기 0\.0초 → 마이그레이션 0\.0초[\s\S]*DB:\s+읽지 못했다/);
});

it('제 시간에 끝나면 아무 말도 하지 않고, 준비가 던진 오류는 그대로 낸다. 앞 준비의 단계는 남지 않는다', async () => {
    await expect(bootOrExplain(NOWHERE, async () => { bootStage('하나'); }, 1_000)).resolves.toBeUndefined();
    await expect(bootOrExplain(NOWHERE, async () => { bootStage('둘'); throw new Error('접속 거부'); }, 1_000)).rejects.toThrow(/^접속 거부$/);
    expect(bootTimeline()).toMatch(/^둘 \d/);
});

it('다른 프로세스의 단계도 넘겨받을 수 있다', () => {
    const heard: string[] = [];
    relayBootStages((name) => heard.push(name));
    bootStage('클러스터');
    expect(heard).toEqual(['클러스터']);
});
