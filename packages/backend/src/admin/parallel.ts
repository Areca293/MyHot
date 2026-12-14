/** Leave a connection for interactive writes while a dashboard is loading. */
export async function adminReads<T extends readonly unknown[]>(tasks: readonly [...{ [K in keyof T]: () => PromiseLike<T[K]> }]): Promise<T> {
  const values: unknown[] = [];
  let cursor = 0;
  async function run() {
    while (cursor < tasks.length) {
      const i = cursor++;
      values[i] = await tasks[i]!();
    }
  }
  await Promise.all([run(), run(), run()]);
  return values as unknown as T;
}
