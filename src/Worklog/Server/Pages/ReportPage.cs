using Worklog.Logic;
using Worklog.Sources;

namespace Worklog.Server.Pages;

/// <summary>稼働表の画面のデータ (reports/[month]/+page.server.ts の load)。Locked で形が分かれる</summary>
/// <param name="SourceLabels">ソースの種別 → 表示名</param>
public abstract record ReportPageModel(bool Locked, string Month, string Plan, IReadOnlyDictionary<string, string> SourceLabels);

/// <summary>Free で作れない月 (freeFloor より前)</summary>
public sealed record ReportLockedModel(string Month, string Plan, string FreeFloor, IReadOnlyDictionary<string, string> SourceLabels)
    : ReportPageModel(true, Month, Plan, SourceLabels);

/// <summary>作れる月。集計 (Result) は後から流し込む</summary>
/// <param name="DayStartTime">稼働日の始まりの "05:00" (input type="time" の value)</param>
/// <param name="Saved">保存した既定値 (無ければ null)</param>
/// <param name="DefaultsFlag">?defaults= (保存の結果の表示用)</param>
/// <param name="RulesFlag">?rules= (労務条件の保存の結果の表示用)</param>
/// <param name="Result">集計と出力一式。失敗も値で返す (reject させない)</param>
/// <param name="Sync">x-worklog-sync: Result を待ってから返す (curl・E2E 用)。true なら Result は完了済み</param>
public sealed record ReportReadyModel(
    string Month,
    ReportParams Params,
    string Plan,
    IReadOnlyDictionary<string, string> SourceLabels,
    ConnectionSummary Connections,
    string DayStartTime,
    EstimationParams? Saved,
    EstimationParams GlobalDefaults,
    WorkRules WorkRules,
    string? DefaultsFlag,
    string? RulesFlag,
    Task<ReportResult> Result,
    bool Sync) : ReportPageModel(false, Month, Plan, SourceLabels);

/// <summary>集計と出力一式。Failed なら Report は null で出力は空</summary>
/// <param name="Failed">想定外の失敗の定型文 (メッセージはトークン等が混ざりうるので出さない)</param>
public sealed record ReportResult(string? Failed, Report? Report, string Csv, string Tsv, string NotesTsv, string XlsxBase64);

/// <summary>稼働表の画面 (旧 TS 版の routes/reports/[month]/+page.server.ts)</summary>
public sealed class ReportPage(Settings settings, Connections connections, Entitlements entitlements, UserSettings userSettings, WorkRulesStore workRules, Reports reports, Notify notify, ILogger<ReportPage> log)
{
    static IReadOnlyDictionary<string, string> SourceLabels() => Logic.Sources.All.ToDictionary(s => s.Kind, s => s.Label);

    public async Task<ReportPageModel> Load(HttpContext http, string month)
    {
        var user = http.RequireUser();
        if (!Dates.IsValidMonth(month)) throw new KitError(400, "月は YYYY-MM 形式で指定してください。");

        if (!connections.Summary(user.Id).HasAny) throw new KitRedirect(303, "/connect");

        var plan = entitlements.GetPlan(user.Id);
        var access = entitlements.CheckMonthAccess(plan, month);
        var labels = SourceLabels();

        if (access.Future) throw new KitError(400, "まだ来ていない月の稼働表は作れません。");

        // どの月を作ろうとしたかは制限なしでも記録する (Free の境界を数字で決めるため)
        if (access.WouldBeLocked) entitlements.RecordPaywallHit(user.Id, month);

        if (!access.Allowed) return new ReportLockedModel(month, plan, access.Floor, labels);

        var p = Reports.ParseParams(month, http.Request.Query, userSettings.GetEffectiveDefaults(user.Id));

        // 集計は後から流し込む (待ってからページを出すと、活動の多い月は十数秒なにも起きない)
        var result = BuildResult(user.Id, p, plan, E2E.InjectedFailure(http.Request, settings));
        var sync = http.Request.Headers.ContainsKey("x-worklog-sync");
        if (sync) await result;

        return new ReportReadyModel(
            month, p, plan, labels,
            connections.Summary(user.Id),
            UserSettings.ToTimeInput(p.DayStartMinutes),
            userSettings.GetSaved(user.Id),
            EstimationParams.Global,
            workRules.Get(user.Id),
            http.Request.Query["defaults"].FirstOrDefault(),
            http.Request.Query["rules"].FirstOrDefault(),
            result,
            sync);
    }

    /// <summary>集計と出力一式。失敗も値で返す (ストリーミングした Promise が reject するとページ全体がエラーに飛ぶ)</summary>
    async Task<ReportResult> BuildResult(string userId, ReportParams p, string plan, Exception? fault)
    {
        try
        {
            if (fault is not null) throw fault;
            var report = await reports.Generate(userId, p, plan);
            return new(null, report, report.ToCsv(), report.ToTsv(), report.ToNotesTsv(), report.ToXlsxBase64());
        }
#pragma warning disable CA1031 // 想定外の失敗も表の場所にだけ出す (設定は触れるまま)
        catch (Exception e)
#pragma warning restore CA1031
        {
            // ストリーミングの結果は handleServerError を通らないので、通知は自分で出す
            log.LogError(e, "[report]");
            notify.Error("稼働表の集計に失敗", e, $"/reports/{p.Month}");
            return new("集計中にエラーが発生しました。時間をおいて開き直してください。", null, "", "", "", "");
        }
    }
}
