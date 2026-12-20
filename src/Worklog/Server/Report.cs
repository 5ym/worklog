using System.Globalization;
using Worklog.Logic;
using Worklog.Sources;

namespace Worklog.Server;

/// <summary>稼働表を作る条件 (report.ts の ReportParams)。既定はユーザーの保存設定、URL のクエリで上書きする</summary>
/// <param name="DayStartMinutes">稼働日の始まり (0 時からの分)。深夜の活動を前日に寄せる</param>
/// <param name="NoteLevel">作業の材料の粒度。既定は案件単位</param>
/// <param name="Sources">集計に使うソース。既定は全部で、外したいものだけ落とす</param>
/// <param name="ConnectionIds">集計に使う接続の ID。null なら全部 (常駐先ごとの稼働表を出すため)</param>
public sealed record ReportParams(
    string Month,
    string Tz,
    int BreakMinutes,
    int PerMsgMinutes,
    int DayStartMinutes,
    NoteLevel NoteLevel,
    IReadOnlyList<string> Sources,
    IReadOnlyList<string>? ConnectionIds)
{
    /// <summary>取得する期間。無ければ月初〜月末。month の中に収めること (外側の日は summarize が黙って落とす)</summary>
    public DateRange? Range { get; init; }
    /// <summary>1 日に並べる作業の材料の上限。無ければ稼働表の既定。日報は int.MaxValue (= Infinity)</summary>
    public int? MaxNotes { get; init; }
    /// <summary>Plane を待つ時間 (ms)。無ければ画面用の 12 秒。CSV の API だけ長く待つ (docs/decisions/0018)</summary>
    public int? PlaneDeadlineMs { get; init; }
}

/// <summary>ソースごとの取得の結果</summary>
/// <param name="Selected">今回の生成で使う対象に選ばれているか</param>
/// <param name="Entitled">プランの上限内にある連携があるか</param>
/// <param name="ConnectionCount">接続数 (複数ワークスペースなど)。0 なら未接続</param>
/// <param name="UsedConnections">そのうち今回の集計に使った数</param>
/// <param name="Error">取得中にエラーが出たときだけ入る。他ソースの集計は続ける</param>
/// <param name="Ms">取得にかかった時間 (遅いソースを画面から特定する)</param>
/// <param name="Pending">時間切れで途中までのとき、見終えた数と全体。全部入っていれば null</param>
public sealed record SourceResult(string Kind, bool Connected, bool Selected, bool Entitled, int ConnectionCount, int UsedConnections, int Count, string? Error, long Ms, SourcePending? Pending);

/// <summary>月の合計</summary>
public sealed record ReportTotals(int Days, int WorkMin, int BreakMin, int BreakCount);

/// <summary>生成した稼働表。保存はしない (推定値の下書きであって記録ではない)</summary>
/// <param name="Truncated">Slack の検索で取りこぼした (実際より短く出うる)</param>
/// <param name="Overtime">労基法の区分ごとの内訳。設定で有効にした人だけ画面に出す</param>
public sealed record Report(ReportParams Params, IReadOnlyList<DaySummary> Summaries, IReadOnlyList<SourceResult> Sources, int EventCount, bool Truncated, OvertimeReport Overtime, ReportTotals Totals)
{
    public string ToCsv() => Output.ToCsv(Summaries, Overtime.Rules.Enabled ? Overtime : null);

    public string ToTsv() => Output.ToPasteTsv(Summaries, Params.Month);

    /// <summary>「業務内容」の欄だけを貼るための 1 列 TSV</summary>
    public string ToNotesTsv() => Output.ToNotesTsv(Summaries, Params.Month);

    /// <summary>提出できる形の稼働表 (.xlsx)。ページのデータに載せて渡すので base64 (取り直すと十数秒待たせる)</summary>
    public string ToXlsxBase64() => Convert.ToBase64String(Xlsx.TimesheetXlsx(Summaries, Params.Month));
}

/// <summary>
/// 稼働表の生成 (旧 TS 版の lib/server/report.ts)。1 ソースが落ちても残りで集計を続け、落ちたことは画面に出す
/// </summary>
public sealed class Reports(
    Connections connections,
    SlackSource slack,
    GithubSource github,
    GitlabSource gitlab,
    BacklogSource backlog,
    JiraSource jira,
    OpenProjectSource openProject,
    RedmineSource redmine,
    PlaneSource plane,
    GoogleSource google,
    Entitlements entitlements,
    WorkRulesStore workRules,
    ReportLog reportLog,
    Notify notify,
    ILogger<Reports> log)
{
    /// <summary>これを超えたら通知する (Cloudflare は 100 秒で切る)</summary>
    const long SlowReportMs = 45_000;
    /// <summary>API で Plane を長く待たせたときでも、これを超えたら通知する</summary>
    const long NearLimitMs = 90_000;

    /// <summary>
    /// URL のクエリを解釈する。不正な値は既定へ落とす (tz は特に)。
    /// 全部外したと「指定なし」は srcset / connset の有無で区別する
    /// </summary>
    public static ReportParams ParseParams(string month, IQueryCollection q, EstimationParams defaults)
    {
        string? Get(string name) => q.TryGetValue(name, out var v) && v.Count > 0 ? v[0] : null;
        var picked = q["src"].Where(v => v is not null && SourceKind.IsKnown(v)).Select(v => v!).ToList();
        return new(
            month,
            q.ContainsKey("tz") ? UserSettings.SanitizeTimeZone(Get("tz"), defaults.Tz) : defaults.Tz,
            q.ContainsKey("break") ? UserSettings.SanitizeMinutes(Get("break"), defaults.BreakMinutes) : defaults.BreakMinutes,
            q.ContainsKey("perMsg") ? UserSettings.SanitizeMinutes(Get("perMsg"), defaults.PerMsgMinutes) : defaults.PerMsgMinutes,
            q.ContainsKey("dayStart") ? UserSettings.SanitizeMinutesOfDay(Get("dayStart"), defaults.DayStartMinutes) : defaults.DayStartMinutes,
            Get("notes") == "detail" ? NoteLevel.Detail : NoteLevel.Project,
            q.ContainsKey("srcset") ? picked : SourceKind.All,
            q.ContainsKey("connset") ? [.. q["conn"].Select(v => v ?? "")] : null);
    }

    /// <summary>同じ条件の生成が並走しないよう、進行中のものに相乗りさせる (リロードの連打で積み上がらない)</summary>
    readonly Dictionary<string, Task<Report>> inFlight = [];

    public Task<Report> Generate(string userId, ReportParams p, string plan)
    {
        var key = string.Join(':',
            userId, p.Month, p.Tz, p.BreakMinutes, p.PerMsgMinutes, p.DayStartMinutes, p.NoteLevel == NoteLevel.Detail ? "detail" : "project",
            p.Range is { } r ? $"{r.Start}..{r.End}" : "month",
            p.MaxNotes?.ToString(CultureInfo.InvariantCulture) ?? "default",
            // 待つ時間が違えば結果 (途中かどうか) も違う。画面の生成に API が相乗りすると 12 秒で返ってしまう
            p.PlaneDeadlineMs?.ToString(CultureInfo.InvariantCulture) ?? "default",
            string.Join('+', p.Sources.Order(StringComparer.Ordinal)),
            p.ConnectionIds is { } ids ? string.Join('+', ids.Order(StringComparer.Ordinal)) : "all",
            plan);
        TaskCompletionSource<Report> tcs;
        lock (inFlight)
        {
            if (inFlight.TryGetValue(key, out var running)) return running;
            tcs = new(TaskCreationOptions.RunContinuationsAsynchronously);
            inFlight[key] = tcs.Task;
        }
        _ = Task.Run(async () =>
        {
            try
            {
                tcs.TrySetResult(await Run(userId, p, plan));
            }
#pragma warning disable CA1031 // 例外は待っている側に渡す
            catch (Exception e)
#pragma warning restore CA1031
            {
                tcs.TrySetException(e);
            }
            finally
            {
                lock (inFlight) inFlight.Remove(key);
            }
        });
        return tcs.Task;
    }

    sealed record Ran(string Kind, List<SourceEvent> Events, string? Error, long Ms, SourcePending? Pending);

    async Task<Ran> RunSource(string kind, bool shouldRun, Func<Task<(List<SourceEvent> Events, SourcePending? Pending)>> fn)
    {
        if (!shouldRun) return new(kind, [], null, 0, null);
        var t0 = Environment.TickCount64;
        try
        {
            var (events, pending) = await fn();
            return new(kind, events, null, Environment.TickCount64 - t0, pending);
        }
#pragma warning disable CA1031 // 1 ソースの失敗で稼働表そのものを落とさない
        catch (Exception e)
#pragma warning restore CA1031
        {
            // 画面には出しているが、放置すると「特定のソースだけ全員落ちている」に気づけない
            notify.Error("ソースの取得に失敗", e, kind);
            return new(kind, [], e.Message, Environment.TickCount64 - t0, null);
        }
    }

    async Task<Report> Run(string userId, ReportParams p, string plan)
    {
        var summary = connections.Summary(userId);
        var truncated = false;

        var selected = p.Sources.ToHashSet();
        // プランの上限を超えた連携は集計から外す (消しはしない)
        var planUsable = entitlements.UsableConnections(userId, plan);
        IReadOnlySet<string> usable = p.ConnectionIds is { } chosen ? planUsable.Where(chosen.Contains).ToHashSet() : planUsable;
        int UsableCount(string kind) => summary[kind].Count(c => usable.Contains(c.Id));
        bool Ok(string kind) => selected.Contains(kind) && UsableCount(kind) > 0;

        var startedAt = Environment.TickCount64;
        var range = p.Range ?? Dates.MonthBounds(p.Month);

        static Func<Task<(List<SourceEvent>, SourcePending?)>> Plain(Func<Task<List<SourceEvent>>> f) => async () => (await f(), null);

        // ソース間は並列 (1 つが遅くても他を待たせない)。ソース内の複数接続は直列 (同じ接続先のレート制限を踏まない)
        var results = await Task.WhenAll(
            RunSource(SourceKind.Slack, Ok(SourceKind.Slack), async () =>
            {
                var r = await slack.Fetch(userId, range, usable);
                truncated = r.Truncated;
                return (r.Events, null);
            }),
            RunSource(SourceKind.Github, Ok(SourceKind.Github), Plain(() => github.Fetch(userId, range, usable))),
            RunSource(SourceKind.Gitlab, Ok(SourceKind.Gitlab), Plain(() => gitlab.Fetch(userId, range, usable))),
            RunSource(SourceKind.Backlog, Ok(SourceKind.Backlog), Plain(() => backlog.Fetch(userId, range, usable))),
            RunSource(SourceKind.Jira, Ok(SourceKind.Jira), Plain(() => jira.Fetch(userId, range, usable))),
            RunSource(SourceKind.OpenProject, Ok(SourceKind.OpenProject), Plain(() => openProject.Fetch(userId, range, usable))),
            RunSource(SourceKind.Redmine, Ok(SourceKind.Redmine), Plain(() => redmine.Fetch(userId, range, usable))),
            // Plane は毎分 60 回の枠で待たされるので、決まった時間で取れた分だけを使う (docs/decisions/0017)
            RunSource(SourceKind.Plane, Ok(SourceKind.Plane), async () =>
            {
                var r = await plane.Fetch(userId, range, usable, p.PlaneDeadlineMs ?? PlaneFetcher.DeadlineMs);
                return (r.Events, r.Pending);
            }),
            RunSource(SourceKind.Google, Ok(SourceKind.Google), Plain(() => google.Fetch(userId, range, usable))));

        // どのソースに時間がかかったかを残す (「生成が遅い」を当てずっぽうで探さないため)
        var elapsed = Environment.TickCount64 - startedAt;
        var breakdown = string.Join(' ', results.Where(r => r.Ms > 0).OrderByDescending(r => r.Ms)
            .Select(r => $"{r.Kind}={Sec(r.Ms)}s" + (r.Pending is { } pd ? $"(途中 {pd.Done}/{pd.Total})" : "")));
        log.LogInformation("[report] {Start}..{End} {Elapsed}s {Breakdown}", range.Start, range.End, Sec(elapsed), breakdown);

        // API で Plane を長く待たせた分は、待つと決めた時間の中なので数えない (毎朝の初回で鳴り続ける)
        var slowMs = p.PlaneDeadlineMs is > 0 ? results.Where(r => r.Kind != SourceKind.Plane).Select(r => r.Ms).Append(0).Max() : elapsed;
        if (slowMs >= SlowReportMs || elapsed >= NearLimitMs)
        {
            notify.Event("稼働表の生成が遅い",
                [new("対象月", p.Month), new("全体", $"{Sec(elapsed)} 秒")],
                body: breakdown.Length > 0 ? breakdown : "(内訳なし)",
                emoji: ":hourglass:",
                color: "#ca8a04",
                throttleKey: $"{p.Month}|{breakdown}");
        }

        // どのソース由来かでバッファの重みが変わるので、種別を保ったまま渡す
        var events = results.SelectMany(r => r.Events.Select(e => new ActivityEvent(e.Ts, r.Kind, e.Label, e.Group))).OrderBy(e => e.Ts).ToList();
        var summaries = Summary.Summarize(events, new SummarizeOptions(p.Tz, p.Month, p.BreakMinutes, p.PerMsgMinutes)
        {
            DayStartMinutes = p.DayStartMinutes,
            NoteLevel = p.NoteLevel,
            MaxNotes = p.MaxNotes ?? Summary.MaxNotesPerDay,
        });

        // 生成したという事実だけを残す (中身は保存しない)。到達率を測る唯一の材料
        reportLog.Record(userId, p.Month, results.Where(r => r.Events.Count > 0).Select(r => r.Kind), usable.Count, events.Count);

        return new(
            p,
            summaries,
            [.. results.Select(r => new SourceResult(
                r.Kind,
                summary[r.Kind].Count > 0,
                selected.Contains(r.Kind),
                UsableCount(r.Kind) > 0 || summary[r.Kind].Count == 0,
                summary[r.Kind].Count,
                UsableCount(r.Kind),
                r.Events.Count,
                r.Error,
                r.Ms,
                r.Pending))],
            events.Count,
            truncated,
            Overtime.ComputeOvertime(summaries, workRules.Get(userId)),
            new(summaries.Count, summaries.Sum(s => s.WorkMin), summaries.Sum(s => s.BreakMin), summaries.Sum(s => s.Breaks.Count)));
    }

    static string Sec(long ms) => (ms / 1000.0).ToString("F1", CultureInfo.InvariantCulture);
}
