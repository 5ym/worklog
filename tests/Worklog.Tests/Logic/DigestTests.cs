using Worklog.Logic;

namespace Worklog.Tests.Logic;

/// <summary>到達率の定期通知 (digest.test.ts)</summary>
[TestClass]
public sealed class DigestTests
{
    static readonly TimeZoneInfo Jst = Dates.Zone("Asia/Tokyo");
    // 2026-07-31 09:00 JST = 2026-07-31 00:00 UTC
    static readonly long Jst0900 = new DateTimeOffset(2026, 7, 31, 0, 0, 0, TimeSpan.Zero).ToUnixTimeSeconds();

    static FunnelSnapshot Snap(long users = 0, long connected = 0, long generated = 0, long withEvents = 0, long runs = 0) => new(users, connected, generated, withEvents, runs);

    [TestMethod]
    public void 送る日()
    {
        Assert.IsNull(Digest.DueDay(Jst0900 - 60, Jst));
        Assert.AreEqual("2026-07-31", Digest.DueDay(Jst0900, Jst));
        Assert.AreEqual("2026-07-31", Digest.DueDay(Jst0900 + 8 * 3600, Jst));
        Assert.AreEqual("2026-08-01", Digest.DueDay(Jst0900 + 24 * 3600, Jst));
        Assert.IsNull(Digest.DueDay(Jst0900 + (long)(15.5 * 3600), Jst));
    }

    [TestMethod]
    public void 診断は重い順()
    {
        Assert.Contains("出し先の問題", Digest.Diagnose(Snap()));
        Assert.Contains("連携の手順が重い", Digest.Diagnose(Snap(users: 5)));
        var d = Digest.Diagnose(Snap(5, 4, 4, 1, 6));
        Assert.Contains("最優先", d);
        Assert.Contains("3 人", d);
        Assert.Contains("最優先", Digest.Diagnose(Snap(6, 5, 3, 0, 3)));
        Assert.Contains("生成まで届いていない", Digest.Diagnose(Snap(6, 5, 3, 3, 3)));
        Assert.Contains("本人に精度を聞く", Digest.Diagnose(Snap(3, 3, 3, 3, 5)));
    }

    [TestMethod]
    public void 前回からの増分を添える()
    {
        var output = Digest.FormatDigest(Snap(5, 3, 1, 1, 2), Snap(2, 3, 0, 0, 0));
        Assert.Contains("(+3)", output);
        Assert.Contains("(+1)", output);
        Assert.DoesNotContain("+", output.Split('\n')[1]);
        Assert.DoesNotContain("+", Digest.FormatDigest(Snap(users: 5), null));
    }

    [TestMethod]
    public void 同じスナップショットか()
    {
        Assert.IsTrue(Digest.SameSnapshot(Snap(users: 3, runs: 1), Snap(users: 3, runs: 1)));
        Assert.IsFalse(Digest.SameSnapshot(Snap(users: 3, runs: 2), Snap(users: 3, runs: 1)));
        Assert.IsFalse(Digest.SameSnapshot(Snap(), null));
    }

    [TestMethod]
    public void 昨日の動きを段別に出す()
    {
        var text = Digest.FormatActivity(
        [
            new("connect_view", 2, []),
            new("connect_attempt", 2, [new("slack", 1), new("github", 1)]),
            new("connect_error", 1, [new("slack", 1)]),
        ]);
        Assert.Contains("昨日の動き:", text);
        Assert.Contains("連携画面を見た", text);
        Assert.Contains("2人", text);
        Assert.Contains("（slack 1 / github 1）", text);
        Assert.Contains("連携に失敗した", text);
        Assert.AreEqual("", Digest.FormatActivity([]));
        Assert.AreEqual("", Digest.FormatActivity([new("unknown_event", 1, [])]));
    }

    [TestMethod]
    public void スナップショットのJSONはJSONstringifyと同じ() =>
        Assert.AreEqual("""{"users":1,"connected":2,"generated":3,"withEvents":4,"runs":5}""", Digest.ToJson(Snap(1, 2, 3, 4, 5)));
}
