/** 바이트가 모두 같은가. 비밀을 견주는 데는 쓰지 않는다 */
export const isSame = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((x, i) => x === b[i]);
