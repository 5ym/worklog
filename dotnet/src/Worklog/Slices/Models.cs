using Worklog.Logic;
using Worklog.Server;
using Worklog.Server.Pages;

namespace Worklog.Slices;

/// <summary>「始める」の並び (Start.svelte)。トップ・日報・稼働表の LP で同じもの</summary>
public sealed record StartModel(bool Github, bool Google);

public sealed record ErrorModel(Chrome Chrome, int Status, string Message);


public sealed record LoginModel(Chrome Chrome);


public sealed record DocModel(Chrome Chrome);

/// <summary>アカウントの画面。Form はフォームアクションの結果 (発行したキーは再描画のこのときだけ出す)</summary>
public sealed record AccountModel(Chrome Chrome, string Plan, IReadOnlyList<string> ConnectedKinds, string FreeFloor, bool ConfirmError, ApiKeyInfo? ApiKey, string ApiOrigin, ActionData? Form);

public sealed record AdminModel(
    Chrome Chrome,
    bool EnforcePlanLimits,
    AdminOverview Overview,
    IReadOnlyList<SourceRequestRow> Requests,
    IReadOnlyList<PaywallMonthRow> Paywall,
    IReadOnlyList<SettingsDistributionRow> Settings,
    IReadOnlyList<AdminUserRow> Users,
    IReadOnlyList<string> AllowlistedIdentifiers,
    string SelfId,
    ActionData? Form)
{
    /// <summary>環境変数由来の管理者か (login でもメールでも一致する)。こちらはフラグを外しても権限が残る</summary>
    public bool Allowlisted(string? login, string? email) =>
        new[] { login, email }.Any(v => !string.IsNullOrEmpty(v) && AllowlistedIdentifiers.Contains(v.ToLowerInvariant()));

    /// <summary>到達率の割合 (%)</summary>
    public long Pct(long n) => Overview.Funnel.Users > 0 ? (long)Dates.JsRound((double)n / Overview.Funnel.Users * 100) : 0;
}


/// <summary>画面のデータ (Server/Pages の load の結果) に枠の分を添えたもの</summary>
public sealed record PageModel<T>(Chrome Chrome, T Data);

/// <summary>連携の画面。Form はアクションの結果、Query は OAuth の往復から戻ったときの結果</summary>
public sealed record ConnectView(Chrome Chrome, ConnectPageModel Data, ConnectForm? Form, IQueryCollection Query, IFormCollection? Posted = null, bool AfterConnect = false);

/// <summary>稼働表の集計の部分。Streamed なら末尾の template に入る (tbody は書かずパーサに補わせる。流した HTML の表は差し込むまで表として読ませない)</summary>
public sealed record ReportOutModel(ReportReadyModel Data, bool Streamed);

/// <summary>日報の本文の部分</summary>
public sealed record NippouOutModel(NippouDayModel Data);
