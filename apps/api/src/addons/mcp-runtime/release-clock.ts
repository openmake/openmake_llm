/**
 * 해제 번호 — 서버를 해제·삭제하거나 설정을 바꿔 닫을 때마다 오른다. 전역 registry 와 사용자 풀이 함께 쓴다.
 * 시작은 첫 DB 조회 전의 번호를 들고 다니며, 띄우기 전과 등록하기 직전에 견준다. 그 뒤에 해제됐으면 뜨지 않는다.
 * 떠 있거나 시작 중인 것이 없어도 오른다 — 아직 조회만 하고 있는 시작도 멈추게.
 *
 * @module addons/mcp-runtime/release-clock
 */
export class ReleaseClock {
    private count = 0;
    private allAt = 0;
    private readonly at = new Map<string, number>();

    now(): number {
        return this.count;
    }

    release(serverId: string): void {
        this.at.set(serverId, ++this.count);
    }

    releaseAll(): void {
        this.allAt = ++this.count;
        this.at.clear();
    }

    /** `since` 뒤로 이 서버를 해제하지 않았는가 */
    isCurrent(serverId: string, since: number): boolean {
        return since >= this.allAt && since >= (this.at.get(serverId) ?? 0);
    }
}

export const releaseClock = new ReleaseClock();
