namespace Worklog.Logic;

/// <summary>月を開けるかの判定 (entitlement.ts の MonthAccess)</summary>
/// <param name="Allowed">作ってよいか</param>
/// <param name="Future">未来の月 (Pro でも作れない)</param>
/// <param name="Floor">Free で遡れる一番古い月</param>
/// <param name="WouldBeLocked">制限を適用していれば Free ではロックされていた月か (制限なしでも立つ。計測用)</param>
public sealed record MonthAccess(bool Allowed, bool Future, string Floor, bool WouldBeLocked);

/// <summary>連携の ID と作った時刻 (上限を超えた分を落とすときに古いほうを残す)</summary>
public sealed record ConnectionRef(string Id, long CreatedAt);

/// <summary>
/// プランの判定ルール (旧 TS 版の lib/worklog/entitlement.ts)。純粋な関数だけで、DB も環境変数も見ない。
/// Free: 連携は 1 つまで・対象は今月と先月。Pro: 連携は無制限・全期間
/// </summary>
public static class Entitlement
{
    /// <summary>Free で遡れる月数 (当月を含む)</summary>
    public const int FreeMonthWindow = 2;

    /// <summary>Free で持てる連携の数 (ソースの種別は問わない)</summary>
    public const int FreeConnectionLimit = 1;

    /// <summary>無制限 (JS の Infinity の代わり)</summary>
    public const int Unlimited = int.MaxValue;

    /// <summary>Free で遡れる一番古い月</summary>
    public static string FreeMonthFloor(DateTimeOffset now, string tz, int window = FreeMonthWindow) =>
        Dates.AddMonths(Dates.CurrentMonth(now, tz), -(window - 1));

    public static MonthAccess CheckMonthAccess(string plan, string month, DateTimeOffset now, string tz, bool enforce)
    {
        var floor = FreeMonthFloor(now, tz);
        if (string.CompareOrdinal(month, Dates.CurrentMonth(now, tz)) > 0) return new(false, true, floor, false);
        var wouldBeLocked = plan == Plan.Free && string.CompareOrdinal(month, floor) < 0;
        return new(!wouldBeLocked || !enforce, false, floor, wouldBeLocked);
    }

    /// <summary>持てる連携の数。Pro と制限なしの運用は無制限 (<see cref="Unlimited"/>)</summary>
    public static int ConnectionLimit(string plan, bool enforce) => plan == Plan.Pro || !enforce ? Unlimited : FreeConnectionLimit;

    /// <summary>集計に使ってよい連携。上限を超えた分は落とすが、古いほうから残す</summary>
    public static HashSet<string> UsableConnectionIds(string plan, bool enforce, IEnumerable<ConnectionRef> connections)
    {
        var limit = ConnectionLimit(plan, enforce);
        if (limit == Unlimited) return [.. connections.Select(c => c.Id)];
        return [.. connections.OrderBy(c => c.CreatedAt).ThenBy(c => c.Id, StringComparer.Ordinal).Take(limit).Select(c => c.Id)];
    }
}
