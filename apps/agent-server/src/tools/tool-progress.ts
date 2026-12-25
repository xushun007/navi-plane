// Wake the event stream only when a transfer actually received bytes.
export function transfers() {
  let notify: (() => void) | undefined;
  let last = 0;
  return {
    wake() {
      notify?.();
    },
    received() {
      if (Date.now() - last < 5000 || !notify) return;
      last = Date.now();
      notify();
    },
    async *observe<T>(stream: AsyncIterable<T>) {
      const it = stream[Symbol.asyncIterator]();
      let next = it.next();
      try {
        while (true) {
          const progress = new Promise<null>((resolve) => {
            notify = () => resolve(null);
          });
          const item = await Promise.race([next, progress]);
          notify = undefined;
          if (item === null) {
            yield null;
            continue;
          }
          if (item.done) return;
          yield item.value;
          next = it.next();
        }
      } finally {
        notify = undefined;
        await it.return?.();
      }
    },
  };
}
