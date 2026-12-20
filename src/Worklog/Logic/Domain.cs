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

    /// <summary>画面の並び順 (旧 TS 版の lib/sources.ts の SOURCES と同じ)</summary>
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

/// <summary>対応ソースの 1 件 (旧 TS 版の lib/sources.ts の SourceInfo)</summary>
public sealed record SourceInfo(string Kind, string Label, string Description);

/// <summary>対応ソースの一覧 (旧 TS 版の lib/sources.ts)。並びはそのまま画面の並び。規約・ポリシーもここから並べる</summary>
public static class Sources
{
    public static readonly SourceInfo[] All =
    [
        new(SourceKind.Slack, "Slack", "自分の投稿時刻。チャットが主な作業記録なら、これだけで稼働表が成立する。"),
        new(SourceKind.Github, "GitHub", "コミット時刻。App を入れるだけで繋がる。"),
        new(SourceKind.Gitlab, "GitLab", "本人の活動イベント（プッシュ・コメント・MR など）。自ホストにも対応。"),
        new(SourceKind.Backlog, "Backlog", "課題コメント・更新などの行動履歴。"),
        new(SourceKind.Jira, "Jira", "課題の変更履歴（ステータス変更・項目の編集など）。"),
        new(SourceKind.OpenProject, "OpenProject", "work package のコメント・更新。"),
        new(SourceKind.Redmine, "Redmine", "チケットの更新履歴。自ホストにも対応。"),
        new(SourceKind.Plane, "Plane", "作業項目の更新・状態の変化・コメント・作業時間の記録。自ホストにも対応。"),
        new(SourceKind.Google, "Google ドライブ", "ドキュメントやスプレッドシートを編集した時刻。資料を書く時間は他のソースに出ないので、そこを埋める。"),
    ];

    /// <summary>規約やポリシーで列挙するときの表記</summary>
    public static readonly string[] Labels = [.. All.Select(s => s.Label)];

    public static string LabelOf(string kind) => All.FirstOrDefault(s => s.Kind == kind)?.Label ?? kind;
}

/// <summary>推定の既定値 (entitlement.ts の DEFAULT_*)</summary>
public static class Defaults
{
    public const string Tz = "Asia/Tokyo";
    /// <summary>休憩とみなす無活動の長さ (分)。法定最低の 45 分に昼休みを合わせる職場が多いので 45</summary>
    public const int BreakMinutes = 45;
    public const int PerMsgMinutes = 15;
}
