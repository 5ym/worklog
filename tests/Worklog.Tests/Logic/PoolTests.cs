using System.Diagnostics;
using Worklog.Logic;

namespace Worklog.Tests.Logic;

/// <summary>pool.test.ts を写したもの</summary>
[TestClass]
public sealed class PoolTests
{
    public TestContext TestContext { get; set; } = null!;

    [TestMethod]
    public async Task 入力の順序を保って返す()
    {
        var output = await Pool.MapLimit([1, 2, 3, 4, 5], 2, async (n, _) =>
        {
            await Task.Delay((6 - n) * 5, TestContext.CancellationToken);
            return n * 10;
        });
        Assert.AreSequenceEqual(new[] { 10, 20, 30, 40, 50 }, output);
    }

    [TestMethod]
    public async Task 同時に走る数が上限を超えない()
    {
        var running = 0;
        var peak = 0;
        await Pool.MapLimit(Enumerable.Range(0, 20).ToArray(), 4, async (_, _) =>
        {
            var now = Interlocked.Increment(ref running);
            InterlockedMax(ref peak, now);
            await Task.Delay(5, TestContext.CancellationToken);
            Interlocked.Decrement(ref running);
            return 0;
        });
        Assert.AreEqual(4, peak);
    }

    static void InterlockedMax(ref int target, int value)
    {
        int seen;
        while ((seen = Volatile.Read(ref target)) < value && Interlocked.CompareExchange(ref target, value, seen) != seen) { }
    }

    [TestMethod]
    public async Task 空配列では何も呼ばない()
    {
        var calls = 0;
        var output = await Pool.MapLimit(Array.Empty<int>(), 4, (_, _) =>
        {
            calls++;
            return Task.FromResult(1);
        });
        Assert.IsEmpty(output);
        Assert.AreEqual(0, calls);
    }

    [TestMethod]
    public async Task 件数が上限より少なくても動く() =>
        Assert.AreSequenceEqual(new[] { 2, 3 }, await Pool.MapLimit([1, 2], 8, (n, _) => Task.FromResult(n + 1)));

    [TestMethod]
    public async Task 遅い1件が後続を止めない()
    {
        var started = new long[6];
        var sw = Stopwatch.StartNew();
        await Pool.MapLimit([400, 5, 5, 5, 5, 5], 2, async (ms, i) =>
        {
            started[i] = sw.ElapsedMilliseconds;
            await Task.Delay(ms, TestContext.CancellationToken);
            return 0;
        });
        Assert.IsLessThan(400, started[5]);
    }
}
