using Worklog.Logic;
using Worklog.Sources;

namespace Worklog.Server.Pages;

/// <summary>トップのデータ (旧 TS 版の routes/+page.server.ts の load)</summary>
/// <param name="Sample">繋ぐ前に見せる成果物 (3 日分)。ログイン後は null</param>
/// <param name="Connections">ログイン後だけ</param>
/// <param name="Plan">ログイン後だけ</param>
/// <param name="CanAdd">連携をもう 1 つ増やせるか (種別ではなく数で決まる)</param>
/// <param name="DefaultMonth">既定の月。「先月の稼働表を今から作れる」が売り物なので先月</param>
/// <param name="Deleted">?deleted (アカウントを消した直後)</param>
public sealed record HomeModel(
    ConfigStatus Config,
    IReadOnlyList<SourceInfo> Sources,
    IReadOnlyList<DaySummary>? Sample,
    ConnectionSummary? Connections,
    string? Plan,
    bool CanAdd,
    string FreeFloor,
    string CurrentMonth,
    string DefaultMonth,
    bool Deleted);

/// <summary>トップ (旧 TS 版の routes/+page.server.ts)</summary>
public sealed class HomePage(Settings settings, Connections connections, Entitlements entitlements)
{
    public HomeModel Load(HttpContext http)
    {
        var user = http.SessionUser();
        var plan = user is null ? null : entitlements.GetPlan(user.Id);
        var now = DateTimeOffset.UtcNow;
        return new(
            ConfigStatus.From(settings),
            Logic.Sources.All,
            user is null ? [.. Logic.Sample.SampleSummaries().Take(3)] : null,
            user is null ? null : connections.Summary(user.Id),
            plan,
            user is not null && plan is not null && entitlements.CanAddConnection(user.Id, plan),
            Entitlements.FreeMonthFloor(),
            Dates.CurrentMonth(now, Defaults.Tz),
            Dates.PreviousMonth(now, Defaults.Tz),
            http.Request.Query.ContainsKey("deleted"));
    }
}

/// <summary>稼働表の LP のデータ (kadouhyou/+page.server.ts)。見本は本番と同じ summarize を通す</summary>
public sealed record KadouhyouModel(ConfigStatus Config, IReadOnlyList<DaySummary> Sample);

/// <summary>稼働表の LP。ログイン後の稼働表はトップにあるので、ログイン済みならそちらへ</summary>
public sealed class KadouhyouPage(Settings settings)
{
    public KadouhyouModel Load(HttpContext http)
    {
        if (http.SessionUser() is not null) throw new KitRedirect(303, "/");
        // 日報で入った人が稼働表の LP に来たら、こちらの人として扱い直す
        Intent.Remember(http, Intent.Kadouhyou, http.IsHttps());
        return new(ConfigStatus.From(settings), Logic.Sample.SampleSummaries());
    }
}
