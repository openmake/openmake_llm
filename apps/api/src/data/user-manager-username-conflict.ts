/**
 * 사용자 만들기의 이름(username) 중복 — users.username 은 UNIQUE 다(users 의 유일 제약은 시퀀스로 만드는 id 와 이것뿐).
 * 이미 있는 이름은 유일성 위반(500) 대신 409 AppError 로 알린다 — 관리자 사용자 추가 모달이 이 문구를 그대로 보인다.
 */
import { AppError } from '../utils/error-handler';

/** PostgreSQL 유일성 위반 */
const PG_UNIQUE_VIOLATION = '23505';

export const USERNAME_TAKEN_ERROR_CODE = 'USERNAME_TAKEN';
export const USERNAME_TAKEN_ERROR_MESSAGE = '이미 사용 중인 이름입니다';

/**
 * createUser 의 INSERT 가 실패했을 때.
 * 이름 자리에 이메일이 들어갔으면(이름을 주지 않음) 유일성 위반은 이메일 중복과 같다 — 앞의 중복 확인 뒤 같은 이메일이
 * 먼저 들어온 경우로, 종전처럼 null. 준 이름이 겹쳤으면 409 를 던지고, 유일성 위반이 아닌 오류는 그대로 던진다.
 */
export function createUserInsertFailure(err: unknown, nameIsEmail: boolean): null {
    if ((err as { code?: string }).code !== PG_UNIQUE_VIOLATION) throw err;
    if (nameIsEmail) return null;
    throw new AppError(USERNAME_TAKEN_ERROR_MESSAGE, 409, true, USERNAME_TAKEN_ERROR_CODE);
}
