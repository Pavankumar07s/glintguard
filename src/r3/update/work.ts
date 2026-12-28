// Work that an update must not cut off: a backup, an export, deleting everything. Pure.

let running = 0;

export const work = {
  /** Counts as running until [job] ends, however it ends. */
  async during<T>(job: () => Promise<T>): Promise<T> {
    running++;
    try {
      return await job();
    } finally {
      running--;
    }
  },
  runs: () => running > 0,
};
