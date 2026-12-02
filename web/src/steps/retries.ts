// Runs a read again after each wait in `waits` when it fails, and throws the last failure once the waits are spent.
// `live` says whether the page still wants the answer: when it does not, the failure is thrown at once.
export async function withRetries<T>(read: () => Promise<T>, waits: readonly number[], live: () => boolean = () => true, sleep: (ms: number) => Promise<void> = (ms) => new Promise<void>((r) => setTimeout(r, ms))): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await read();
    } catch (e) {
      if (i >= waits.length || !live()) throw e;
      await sleep(waits[i]!);
    }
  }
}
