/**
 * @module prompts/rsi-data-block
 * @description RSI 프롬프트의 데이터 구획 — 믿을 수 없는 값을 JSON 한 줄씩으로만 싣고, 구획을 닫거나 새로 열 글자를 이스케이프한다.
 */
export const dataLine = (value: unknown): string =>
    JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

export const dataBlock = (name: string, values: readonly unknown[]): string => [`<${name}>`, ...values.map(dataLine), `</${name}>`].join('\n');
