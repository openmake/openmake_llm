// Preload (`node --import`) that makes the CLI's stdin pipe look like a terminal, so the interactive paths run without a
// pseudo-terminal. As with a terminal, what is typed waits until someone reads it.
import { PassThrough } from 'node:stream';

/** An input stream that looks like a terminal. */
export function fakeTty() {
  return Object.assign(new PassThrough(), {
    isTTY: true,
    isRaw: false,
    setRawMode(on) { this.isRaw = on; return this; },
  });
}

if (process.execArgv.includes(import.meta.url)) {
  const fake = fakeTty();
  process.stdin.pipe(fake);
  Object.defineProperty(process, 'stdin', { configurable: true, value: fake });
}
