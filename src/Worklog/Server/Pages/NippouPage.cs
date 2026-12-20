using System.Text.RegularExpressions;
using Worklog.Logic;
using Worklog.Sources;

namespace Worklog.Server.Pages;

/// <summary>日報の画面のデータ (nippou/+page.server.ts の load)。Mode で形が分かれる (landing / connect / locked / day)</summary>
public abstract record NippouModel(string Mode);

/// <summary>ログイン前の着地ページ。見本は本番と同じ FormatNippou を通す</summary>
public sealed record NippouLandingModel(ConfigStatus Config, string SampleNippou) : NippouModel("landing");

/// <summary>接続が 1 つも無い。見本を消さずに接続を頼む</summary>
public sealed record NippouConnectModel(string SampleNippou) : NippouModel("connect");

/// <summary>Free で作れない月の日</summary>
public sealed record NippouLockedModel(string Date, string Month, string Plan, string FreeFloor, string Today) : NippouModel("locked");

/// <summary>その日 1 日分の下書き</summary>
/// <param name="Weekday">曜日の 1 文字 (月・火…)</param>
/// <param name="Next">翌日。今日なら null</param>
/// <param name="Body">集計の結果。失敗も値で返す</param>
/// <param name="Sync">x-worklog-sync: Body を待ってから返す。true なら Body は完了済み</param>
public sealed record NippouDayModel(string Date, string Weekday, string Today, string Prev, string? Next, NoteLevel NoteLevel, Task<NippouBody> Body, bool Sync) : NippouModel("day");

/// <summary>日報の本文と取得の様子</summary>
/// <param name="Text">日報の本文。その日の活動が無ければ null</param>
/// <param name="Pending">時間切れで途中までのソース (黙って少ない日報を出さない)</param>
/// <param name="Failed">想定外の失敗の定型文</param>
public sealed record NippouBody(string? Text, IReadOnlyList<SourceFailure> SourceErrors, IReadOnlyList<PendingSource> Pending, string? Failed);

/// <summary>
/// 日報 (旧 TS 版の routes/nippou/+page.server.ts)。ログイン前は「日報」で探して来た人の着地ページ、
/// ログイン後はその日 1 日分の下書き (集計は稼働表と同じ経路)
/// </summary>
public sealed partial class NippouPage(Settings settings, Connections connections, Entitlements entitlements, UserSettings userSettings, Reports reports, Notify notify, ILogger<NippouPage> log)
{
    public async Task<NippouModel> Load(HttpContext http)
    {
        if (http.SessionUser() is not { } user)
        {
            // ログイン後もこの言葉の画面へ戻すために、入口を覚えておく
            Intent.Remember(http, Intent.Nippou, http.IsHttps());
            return new NippouLandingModel(ConfigStatus.From(settings), SampleNippou());
        }
        return await LoadDay(user.Id, http);
    }

    /// <summary>見本の日報。本番と同じ FormatNippou を通す (1 件ずつのほうが実物に近いので detail)</summary>
    public static string SampleNippou()
    {
        var days = Sample.SampleSummaries(NoteLevel.Detail);
        var day = days.Aggregate((best, d) => d.Notes.Count > best.Notes.Count ? d : best);
        return Nippou.FormatNippou(day);
    }

    async Task<NippouModel> LoadDay(string userId, HttpContext http)
    {
        var q = http.Request.Query;
        // 見本を消してから接続を頼まない (LP で見た成果物が消えると、何のために繋ぐのかが失われる)
        if (!connections.Summary(userId).HasAny) return new NippouConnectModel(SampleNippou());

        var defaults = userSettings.GetEffectiveDefaults(userId);
        // 「今日」は稼働日で数える。深夜 1 時は前日の続き
        var today = Dates.WorkDate(DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() / 1000.0, Dates.Zone(defaults.Tz), defaults.DayStartMinutes);

        var requested = q.TryGetValue("date", out var dv) && dv.Count > 0 ? dv[0] ?? "" : today;
        if (!DateRe().IsMatch(requested) || double.IsNaN(JsDate.Parse($"{requested}T00:00:00Z")))
            throw new KitError(400, "日付は YYYY-MM-DD 形式で指定してください。");
        if (string.CompareOrdinal(requested, today) > 0) throw new KitError(400, "まだ来ていない日の日報は作れません。");
        var date = requested;
        var month = date[..7];

        var plan = entitlements.GetPlan(userId);
        var access = entitlements.CheckMonthAccess(plan, month);
        if (!access.Allowed) return new NippouLockedModel(date, month, plan, access.Floor, today);

        var parsed = Reports.ParseParams(month, q, defaults);
        var p = parsed with
        {
            // 日報は 1 件ずつのほうが実物に近い。稼働表と逆の既定なので、指定が無いときだけ変える
            NoteLevel = q.ContainsKey("notes") ? parsed.NoteLevel : NoteLevel.Detail,
            // その日の分だけ取る (月全体だと日付を動かすたびに十数秒)。翌日の未明は各ソースの余白で拾う
            Range = new DateRange(date, date),
            // 日報は全部並んでいるほうが書きやすい
            MaxNotes = int.MaxValue,
        };

        var body = BuildBody(userId, p, plan, E2E.InjectedFailure(http.Request, settings));
        var sync = http.Request.Headers.ContainsKey("x-worklog-sync");
        if (sync) await body;

        return new NippouDayModel(
            date,
            Nippou.WeekdayLabel(date),
            today,
            Dates.AddDays(date, -1),
            string.CompareOrdinal(date, today) < 0 ? Dates.AddDays(date, 1) : null,
            p.NoteLevel,
            body,
            sync);
    }

    /// <summary>集計の結果。失敗も値で返す (ストリーミングの reject はクライアントで扱いにくい)</summary>
    async Task<NippouBody> BuildBody(string userId, ReportParams p, string plan, Exception? fault)
    {
        try
        {
            if (fault is not null) throw fault;
            var report = await reports.Generate(userId, p, plan);
            var day = report.Summaries.FirstOrDefault(s => s.Date == p.Range?.Start);
            return new(
                day is null ? null : Nippou.FormatNippou(day),
                [.. report.Sources.Where(s => s.Error is not null).Select(s => new SourceFailure(s.Kind, s.Error))],
                // 時間切れで途中までのソース。黙って少ない日報を出すと、貼ってから欠けに気づけない
                [.. report.Sources.Where(s => s.Pending is not null && s.Error is null).Select(s => new PendingSource(Logic.Sources.LabelOf(s.Kind), s.Pending!.Done, s.Pending.Total))],
                null);
        }
#pragma warning disable CA1031 // 想定外の失敗も定型文で返す
        catch (Exception e)
#pragma warning restore CA1031
        {
            // ストリーミングの結果は handleServerError を通らないので、通知は自分で出す
            log.LogError(e, "[nippou]");
            notify.Error("日報の集計に失敗", e, $"/nippou {p.Range?.Start ?? p.Month}");
            return new(null, [], [], "集計中にエラーが発生しました。時間をおいて開き直してください。");
        }
    }

    [GeneratedRegex(@"^[0-9]{4}-[0-9]{2}-[0-9]{2}\z")]
    private static partial Regex DateRe();
}
