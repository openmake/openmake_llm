/**
 * 고지를 다루지 않는 DB 시험이 쓴다 — 257 을 적용하고, 지금 있는 사용자와 뒤에 만드는 사용자를 모두 오래전에 지금 판의 고지를 본 것으로 적는다.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { RSI_NOTICE_VERSION } from '../../../config/rsi';

const MIGRATION = readFileSync(resolve(__dirname, '../../../../../../db/migrations/257_rsi_notice_seen.sql'), 'utf8');
const SEEN = `INSERT INTO rsi_collection_prefs (user_id, collecting, changed_at, notice_seen_at, notice_version)`;

/** users 와 254 를 만든 뒤에, 한 번에 돌린다 */
export const EVERYONE_SAW_NOTICE = `BEGIN; ${MIGRATION}; COMMIT;
    CREATE FUNCTION saw_notice() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
        IF to_regclass('rsi_collection_prefs') IS NOT NULL THEN ${SEEN} VALUES (NEW.id, TRUE, '2000-01-01', '2000-01-01', ${RSI_NOTICE_VERSION}) ON CONFLICT DO NOTHING; END IF;
        RETURN NEW;
    END $$;
    CREATE TRIGGER saw_notice AFTER INSERT ON users FOR EACH ROW EXECUTE FUNCTION saw_notice();
    ${SEEN} SELECT id, TRUE, '2000-01-01', '2000-01-01', ${RSI_NOTICE_VERSION} FROM users;`;
