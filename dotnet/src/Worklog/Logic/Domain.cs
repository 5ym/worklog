namespace Worklog.Logic;

/// <summary>
/// 取得ソースの種別 (entitlement.ts の SourceKind)。DB・URL・JSON にそのまま出る文字列なので string で持つ
/// </summary>
public static class SourceKind
{
    public const string Slack = "slack";
    public const string Github = "github";
    public const string Gitlab = "gitlab";
    public const string Backlog = "backlog";
    public const string Jira = "jira";
    public const string OpenProject = "openproject";
    public const string Redmine = "redmine";
    public const string Plane = "plane";
    public const string Google = "google";

    /// <summary>画面の並び順 (src/lib/sources.ts の SOURCES と同じ)</summary>
    public static readonly string[] All = [Slack, Github, Gitlab, Backlog, Jira, OpenProject, Redmine, Plane, Google];

    public static bool IsKnown(string? kind) => kind is not null && Array.IndexOf(All, kind) >= 0;
}

/// <summary>プラン (entitlement.ts の Plan)。'free' か 'pro'</summary>
public static class Plan
{
    public const string Free = "free";
    public const string Pro = "pro";
}

/// <summary>労務条件 (overtime.ts の WorkRules)</summary>
/// <param name="ScheduledDailyMinutes">所定労働時間 (1 日あたりの分)</param>
/// <param name="LegalHolidayDow">法定休日の曜日。0 = 日曜</param>
/// <param name="FixedOvertimeMinutes">固定残業 (みなし残業) の月あたりの分。0 なら無し</param>
/// <param name="Enabled">稼働表に内訳の列を出すか</param>
public sealed record WorkRules(int ScheduledDailyMinutes, int LegalHolidayDow, int FixedOvertimeMinutes, bool Enabled)
{
    public static readonly WorkRules Default = new(8 * 60, 0, 0, false);
}
