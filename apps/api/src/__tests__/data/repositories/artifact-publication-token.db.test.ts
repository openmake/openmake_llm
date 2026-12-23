/**
 * 산출물 공유 토큰의 수명 — 실제 Postgres(TEST_DATABASE_URL — 일회용 DB 전용, 없으면 skip).
 *  ① link 를 그대로 다시 게시하면 토큰이 유지된다(이미 나눠 준 주소가 계속 열린다)
 *  ② 다른 공개 범위로 바꾸면 토큰이 사라지고, 다시 link 로 바꾸면 새 토큰이다 — 예전에 나눠 준 `?k=` 는 되살아나지 않는다
 *  ③ 고치기 전에 토큰이 남은 채 비공개로 바뀐 행도 다시 link 로 바꿀 때 새 토큰을 받는다
 */
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';

import { ArtifactPublicationRepository, type ArtifactPublicationRow, type ArtifactVisibility } from '../../../data/repositories/artifact-publication-repository';

const CONN = process.env.TEST_DATABASE_URL;
const describeOrSkip = CONN ? describe : describe.skip;
const TAG = randomUUID().slice(0, 8);
const USER = `apub-${TAG}`;
const SESSION = `apub-s-${TAG}`;

describeOrSkip('ArtifactPublicationRepository.upsert — 공유 토큰 (실제 Postgres)', () => {
    let pool: Pool;
    let repo: ArtifactPublicationRepository;
    const publish = (artifactId: string, visibility: ArtifactVisibility): Promise<ArtifactPublicationRow> =>
        repo.upsert({ sessionId: SESSION, artifactId, ownerUserId: USER, visibility });

    beforeAll(async () => {
        pool = new Pool({ connectionString: CONN, max: 2 });
        repo = new ArtifactPublicationRepository(pool);
        await pool.query(`INSERT INTO users (id, username, password_hash, role) VALUES ($1, $1, 'x', 'user')`, [USER]);
        await pool.query(`INSERT INTO conversation_sessions (id, user_id, title) VALUES ($1, $2, 't')`, [SESSION, USER]);
    });

    afterAll(async () => {
        await pool.query('DELETE FROM users WHERE id = $1', [USER]);
        await pool.end();
    });

    it('① link 재게시는 같은 토큰', async () => {
        const first = await publish('a1', 'link');
        expect(first.share_token).toMatch(/^[\w-]{43}$/);
        const again = await publish('a1', 'link');
        expect(again).toMatchObject({ publication_id: first.publication_id, share_token: first.share_token });
    });

    it.each(['private', 'authenticated'] as const)('② link → %s → link 는 새 토큰', async (between) => {
        const first = await publish(`a2-${between}`, 'link');
        expect((await publish(`a2-${between}`, between)).share_token).toBeNull();
        const back = await publish(`a2-${between}`, 'link');
        expect(back.publication_id).toBe(first.publication_id);
        expect(back.share_token).toMatch(/^[\w-]{43}$/);
        expect(back.share_token).not.toBe(first.share_token);
    });

    it('③ 옛 토큰이 남은 비공개 행도 새 토큰을 받는다', async () => {
        const first = await publish('a3', 'link');
        await pool.query(`UPDATE artifact_publications SET visibility = 'private' WHERE publication_id = $1`, [first.publication_id]);
        expect((await publish('a3', 'link')).share_token).not.toBe(first.share_token);
    });
});
