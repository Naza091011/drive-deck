/**
 * 無料の公共サービスとの「1秒に1回まで」という約束を守る順番待ち。
 * 前の問い合わせが終わり、かつ始めてから `gapMs` 過ぎるまで、次を始めない。
 */
export function inTurn(gapMs: number): <T>(work: () => Promise<T>) => Promise<T> {
  let last: Promise<unknown> = Promise.resolve();
  let startedAt = 0;
  return (work) => {
    const run = last.then(async () => {
      const rest = startedAt + gapMs - Date.now();
      if (rest > 0) await new Promise((resolve) => setTimeout(resolve, rest));
      startedAt = Date.now();
      return work();
    });
    last = run.catch(() => {});
    return run;
  };
}
