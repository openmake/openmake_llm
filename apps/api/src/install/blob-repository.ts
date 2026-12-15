/**
 * 설치 계획의 동봉 파일 — `extension_install_blobs`(내용 해시 키, 바이너리 안전).
 *
 * 계획 본문(`extension_install_plans.plan`, 상한 INSTALL_PLAN.MAX_BYTES)에는 파일 목록(경로·sha256·크기)만 싣고 내용은 여기 둔다.
 * 적용은 원본을 다시 읽지 않고 이 행을 읽어 해시를 확인한 뒤 서버 쪽 저장소로 옮긴다. 같은 내용은 한 행이다(계획 여럿이 나눠 쓴다).
 * 정리: 마지막으로 쓴 시각(계획을 만들 때 갱신)이 계획 수명보다 오래면 db-retention 이 지운다 — 적용한 서버는 자기 사본을 갖는다.
 *
 * @module install/blob-repository
 */
import type { Pool, PoolClient } from 'pg';
import { sha256Hex } from '../runtime-ports/mcp-bundle';

export interface InstallBlob {
    sha256: string;
    content: Buffer;
}

export class InstallBlobRepository {
    constructor(private readonly db: Pool | PoolClient) {}

    /** 넣는다 — 이미 있으면 쓴 시각만 갱신한다. 내용과 해시가 맞지 않으면 넣지 않고 던진다 */
    async put(blobs: readonly InstallBlob[]): Promise<void> {
        const unique = new Map<string, Buffer>();
        for (const b of blobs) {
            if (sha256Hex(b.content) !== b.sha256) throw new Error(`INSTALL_BLOB_HASH_MISMATCH: ${b.sha256}`);
            unique.set(b.sha256, b.content);
        }
        if (unique.size === 0) return;
        const shas = [...unique.keys()];
        await this.db.query(
            `INSERT INTO extension_install_blobs (sha256, size, content)
             SELECT s, z, c FROM unnest($1::text[], $2::int[], $3::bytea[]) AS t(s, z, c)
             ON CONFLICT (sha256) DO UPDATE SET last_used_at = NOW()`,
            [shas, shas.map((s) => unique.get(s)!.length), shas.map((s) => unique.get(s)!)],
        );
    }

    /** 해시 → 내용. 없거나 내용이 해시와 다른 것은 빠진다(부르는 쪽이 빠진 것을 거절한다) */
    async getMany(shas: readonly string[]): Promise<Map<string, Buffer>> {
        const wanted = [...new Set(shas)];
        if (wanted.length === 0) return new Map();
        const r = await this.db.query<{ sha256: string; content: Buffer }>(
            `SELECT sha256, content FROM extension_install_blobs WHERE sha256 = ANY($1::text[])`, [wanted],
        );
        return new Map(r.rows.filter((row) => sha256Hex(row.content) === row.sha256).map((row) => [row.sha256, row.content]));
    }
}
