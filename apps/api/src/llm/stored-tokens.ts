/** 원장에 적힌 토큰을 적히는 대로 알린다. 듣기 전에 적힌 것도 빠뜨리지 않는다 */
export class StoredTokens {
    private total = 0;
    private readonly listeners: Array<(tokens: number) => void> = [];
    add(tokens: number): void {
        this.total += tokens;
        for (const listener of this.listeners) listener(tokens);
    }
    onAdd(listener: (tokens: number) => void): void {
        this.listeners.push(listener);
        if (this.total > 0) listener(this.total);
    }
}
