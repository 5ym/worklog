namespace Worklog.Logic;

/// <summary>同時に走らせる数を決めて配列を処理する (pool.ts)。区切ってまとめて待たず、手が空いた順に次を取る</summary>
public static class Pool
{
    public static async Task<TResult[]> MapLimit<T, TResult>(IReadOnlyList<T> items, int limit, Func<T, int, Task<TResult>> fn)
    {
        if (items.Count == 0) return [];
        var results = new TResult[items.Count];
        var next = -1;

        async Task Worker()
        {
            for (; ; )
            {
                var i = Interlocked.Increment(ref next);
                if (i >= items.Count) return;
                results[i] = await fn(items[i], i).ConfigureAwait(false);
            }
        }

        await Task.WhenAll(Enumerable.Range(0, Math.Min(limit, items.Count)).Select(_ => Worker())).ConfigureAwait(false);
        return results;
    }
}
