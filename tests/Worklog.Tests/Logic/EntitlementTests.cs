using Worklog.Logic;

namespace Worklog.Tests.Logic;

/// <summary>プランの判定ルール (entitlement.test.ts)。2026-07-30 12:00 JST: 当月 2026-07、Free の下限 2026-06</summary>
[TestClass]
public sealed class EntitlementTests
{
    const string Tz = "Asia/Tokyo";
    static readonly DateTimeOffset Now = DateTimeOffset.Parse("2026-07-30T03:00:00Z", System.Globalization.CultureInfo.InvariantCulture);

    static MonthAccess Access(string plan, string month, bool enforce = true) => Entitlement.CheckMonthAccess(plan, month, Now, Tz, enforce);

    [TestMethod]
    public void Freeの下限は今月と先月()
    {
        Assert.AreEqual("2026-06", Entitlement.FreeMonthFloor(Now, Tz));
        Assert.AreEqual("2025-12", Entitlement.FreeMonthFloor(DateTimeOffset.Parse("2026-01-15T03:00:00Z", System.Globalization.CultureInfo.InvariantCulture), Tz));
    }

    [TestMethod]
    public void タイムゾーンで境界が動く()
    {
        var boundary = DateTimeOffset.Parse("2026-07-31T16:00:00Z", System.Globalization.CultureInfo.InvariantCulture);
        Assert.AreEqual("2026-07", Entitlement.FreeMonthFloor(boundary, "Asia/Tokyo"));
        Assert.AreEqual("2026-06", Entitlement.FreeMonthFloor(boundary, "UTC"));
    }

    [TestMethod]
    public void Freeは今月と先月だけ作れる()
    {
        Assert.IsTrue(Access("free", "2026-07").Allowed);
        Assert.IsTrue(Access("free", "2026-06").Allowed);
        var r = Access("free", "2026-05");
        Assert.IsFalse(r.Allowed);
        Assert.IsFalse(r.Future);
        Assert.AreEqual("2026-06", r.Floor);
    }

    [TestMethod]
    public void Proは全期間で未来は誰も作れない()
    {
        Assert.IsTrue(Access("pro", "2026-05").Allowed);
        Assert.IsTrue(Access("pro", "2020-01").Allowed);
        foreach (var plan in new[] { "free", "pro" })
        {
            var r = Access(plan, "2026-08");
            Assert.IsFalse(r.Allowed);
            Assert.IsTrue(r.Future);
        }
    }

    [TestMethod]
    public void 制限なしならFreeでも全期間_ただし未来は開かない()
    {
        Assert.IsTrue(Access("free", "2020-01", false).Allowed);
        Assert.IsFalse(Access("free", "2026-08", false).Allowed);
    }

    [TestMethod]
    public void WouldBeLockedは制限を外しても立つ()
    {
        Assert.AreEqual((true, true), (Access("free", "2026-05", false).Allowed, Access("free", "2026-05", false).WouldBeLocked));
        Assert.AreEqual((false, true), (Access("free", "2026-05", true).Allowed, Access("free", "2026-05", true).WouldBeLocked));
        Assert.IsFalse(Access("free", "2026-06", false).WouldBeLocked);
        Assert.IsFalse(Access("pro", "2020-01", false).WouldBeLocked);
        Assert.IsFalse(Access("free", "2026-08", false).WouldBeLocked);
    }

    static readonly ConnectionRef[] Conns = [new("c3", 300), new("c1", 100), new("c2", 200)];

    [TestMethod]
    public void 連携の上限()
    {
        Assert.AreEqual(1, Entitlement.ConnectionLimit("free", true));
        Assert.AreEqual(Entitlement.Unlimited, Entitlement.ConnectionLimit("pro", true));
        Assert.AreEqual(Entitlement.Unlimited, Entitlement.ConnectionLimit("free", false));
    }

    [TestMethod]
    public void 上限を超えた分は落とすが古いほうを残す()
    {
        Assert.IsTrue(Entitlement.UsableConnectionIds("free", true, Conns).SetEquals(["c1"]));
        Assert.IsTrue(Entitlement.UsableConnectionIds("pro", true, Conns).SetEquals(["c1", "c2", "c3"]));
        Assert.IsTrue(Entitlement.UsableConnectionIds("free", false, Conns).SetEquals(["c1", "c2", "c3"]));
    }

    [TestMethod]
    public void 作成日時が同じでも結果が揺れない() =>
        Assert.IsTrue(Entitlement.UsableConnectionIds("free", true, [new("b", 100), new("a", 100)]).SetEquals(["a"]));
}
