using Worklog.Logic;
using Worklog.Sources;

namespace Worklog.Server.Pages;

/// <summary>連携の画面のデータ (connect/+page.server.ts の load)</summary>
/// <param name="CanAdd">上限に達していなければ true (種別では絞らない)</param>
/// <param name="ConnectionLimit">持てる連携の上限。無制限は int.MaxValue (TS の Infinity)</param>
/// <param name="UsableIds">集計に入る接続の ID (上限を超えた分は画面でも区別する)</param>
/// <param name="SlackAppCreateUrl">内部アプリを Manifest つきで作る URL</param>
/// <param name="MaxRequestLength">「繋ぎたいサービスが無い」の文字数の上限</param>
public sealed record ConnectPageModel(
    string Plan,
    bool CanAdd,
    long ConnectionCount,
    int ConnectionLimit,
    IReadOnlyList<string> UsableIds,
    ConnectionSummary Connections,
    string SlackAppCreateUrl,
    bool GithubAppReady,
    bool JiraOAuthReady,
    bool GoogleOAuthReady,
    bool SlackOAuthReady,
    int MaxRequestLength);

/// <summary>連携の画面のアクションが返す form。どのソースのフォームでエラーが出たかを出し分けるため Kind を返す</summary>
/// <param name="Kind">接続・切断したソース</param>
/// <param name="Error">接続・切断の失敗の文言 (入力されたトークンは載せない)</param>
/// <param name="Ok">接続・切断ができた</param>
/// <param name="Disconnected">切断できた</param>
/// <param name="Requested">「繋ぎたいサービスが無い」を受け付けた</param>
/// <param name="RequestError">その失敗の文言</param>
public sealed record ConnectForm(string? Kind = null, string? Error = null, bool? Ok = null, bool? Disconnected = null, bool? Requested = null, string? RequestError = null);

/// <summary>連携の画面 (旧 TS 版の routes/connect/+page.server.ts)</summary>
public sealed class ConnectPage(
    Entitlements entitlements,
    Connections connections,
    GithubApp githubApp,
    JiraOAuth jiraOAuth,
    GoogleOAuth googleOAuth,
    SlackOAuth slackOAuth,
    FunnelEvents funnel,
    Feedback feedback,
    Credentials credentials,
    Notify notify,
    SlackSource slack,
    GitlabSource gitlab,
    BacklogSource backlog,
    JiraSource jira,
    RedmineSource redmine,
    OpenProjectSource openProject,
    PlaneSource plane)
{
    /// <summary>
    /// 内部アプリの Manifest (slack-manifest.ts)。search:read は配布アプリでは拒否されるので、ユーザー自身が作る。
    /// bot スコープを持たないので Slack は「Installation was not completed」と出すが、作成はできている
    /// </summary>
    // 改行は \n で書く (ファイルの改行コードに左右されない)
    public const string SlackAppManifestYaml =
        "display_information:\n" +
        "  name: worklog\n" +
        "  description: 自分の投稿履歴から稼働表の下書きを作ります\n" +
        "  background_color: \"#1f2937\"\n" +
        "oauth_config:\n" +
        "  scopes:\n" +
        "    user:\n" +
        "      - search:read\n" +
        "settings:\n" +
        "  org_deploy_enabled: false\n" +
        "  socket_mode_enabled: false\n" +
        "  token_rotation_enabled: false\n";

    public static string SlackAppCreateUrl() => $"https://api.slack.com/apps?new_app=1&manifest_yaml={Js.EncodeURIComponent(SlackAppManifestYaml)}";

    /// <summary>connect_view はここでは記録しない (先読みでも load が走る。/connect/seen が受ける)</summary>
    public ConnectPageModel Load(HttpContext http)
    {
        var user = http.RequireUser();
        var plan = entitlements.GetPlan(user.Id);
        return new(
            plan,
            entitlements.CanAddConnection(user.Id, plan),
            entitlements.ConnectionCount(user.Id),
            entitlements.ConnectionLimitFor(plan),
            [.. entitlements.UsableConnections(user.Id, plan)],
            connections.Summary(user.Id),
            SlackAppCreateUrl(),
            githubApp.IsConfigured,
            jiraOAuth.IsConfigured,
            googleOAuth.IsConfigured,
            slackOAuth.IsConfigured,
            Feedback.MaxBodyLength);
    }

    static string Str(IFormCollection form, string key) => form.TryGetValue(key, out var v) && v.Count > 0 ? v[0] ?? "" : "";

    /// <summary>ソースごとに違うのはフォームの読み取りだけ。GitHub は App のインストールで繋ぐのでフォームを持たない</summary>
    Func<string, IFormCollection, Task>? Connector(string kind) => kind switch
    {
        SourceKind.Slack => (u, f) => slack.Connect(u, Str(f, "token")),
        SourceKind.Gitlab => (u, f) => gitlab.Connect(u, Str(f, "url"), Str(f, "token")),
        SourceKind.Backlog => (u, f) => backlog.Connect(u, Str(f, "space"), Str(f, "apiKey")),
        SourceKind.Jira => (u, f) => jira.Connect(u, Str(f, "url"), Str(f, "email"), Str(f, "apiToken"), Str(f, "projects")),
        SourceKind.Redmine => (u, f) => redmine.Connect(u, Str(f, "url"), Str(f, "apiKey"), Str(f, "projects")),
        SourceKind.OpenProject => (u, f) => openProject.Connect(u, Str(f, "url"), Str(f, "apiKey"), Str(f, "projects")),
        SourceKind.Plane => (u, f) => plane.Connect(u, Str(f, "url"), Str(f, "workspace"), Str(f, "apiKey"), Str(f, "projects")),
        _ => null,
    };

    /// <summary>フォームから繋げるソース (?/slack など、アクション名と同じ)</summary>
    public static readonly string[] FormKinds = [SourceKind.Slack, SourceKind.Gitlab, SourceKind.Backlog, SourceKind.Jira, SourceKind.OpenProject, SourceKind.Redmine, SourceKind.Plane];

    /// <summary>接続のアクション。プラン外はサーバー側でも弾く (UI を隠すだけでは防御にならない)</summary>
    public async Task<ActionResult<ConnectForm>> Connect(HttpContext http, string kind)
    {
        var user = http.RequireUser();
        funnel.Record(user.Id, FunnelEvents.ConnectAttempt, kind);

        if (!entitlements.CanAddConnection(user.Id, entitlements.GetPlan(user.Id)))
        {
            // 上限で弾かれたのも「試したのに繋げなかった」。到達率の上では失敗と同じ
            funnel.Record(user.Id, FunnelEvents.ConnectError, kind);
            return ActionResult<ConnectForm>.Fail(403, new(kind, "Free で繋げる連携は1つまでです。増やすには管理者に Pro を付けてもらってください。"));
        }

        if (Connector(kind) is not { } connector) return ActionResult<ConnectForm>.Fail(400, new(kind, "このソースはフォームからは接続できません。"));

        try
        {
            await connector(user.Id, await http.Request.ReadFormAsync());
            funnel.Record(user.Id, FunnelEvents.ConnectSuccess, kind);
            return ActionResult<ConnectForm>.Ok(new(kind, Ok: true));
        }
#pragma warning disable CA1031 // 失敗は画面に出す (どのソースで詰まったかを残す)
        catch (Exception e)
#pragma warning restore CA1031
        {
            // メッセージは記録しない (URL 等を含みうる)
            funnel.Record(user.Id, FunnelEvents.ConnectError, kind);
            // 画面に出すだけだと、繋げなかった人がいることに誰も気づけない
            notify.ConnectFailure(kind, user.Email, e.Message);
            // 入力されたトークンは絶対に返さない
            return ActionResult<ConnectForm>.Fail(400, new(kind, e.Message));
        }
    }

    /// <summary>「繋ぎたいサービスが無い」の受け口。何を繋いでいたかも一緒に残す</summary>
    public async Task<ActionResult<ConnectForm>> SourceRequest(HttpContext http)
    {
        var user = http.RequireUser();
        var body = Str(await http.Request.ReadFormAsync(), "body");
        var connected = connections.Summary(user.Id).ConnectedKinds;
        var error = feedback.RecordSourceRequest(user.Id, body, connected);
        return error is not null ? ActionResult<ConnectForm>.Fail(400, new(RequestError: error)) : ActionResult<ConnectForm>.Ok(new(Requested: true));
    }

    /// <summary>接続は 1 ソースに複数ありうるので、種別ではなく接続 ID で消す (本人の行であることを条件に入れる)</summary>
    public async Task<ActionResult<ConnectForm>> Disconnect(HttpContext http)
    {
        var user = http.RequireUser();
        var form = await http.Request.ReadFormAsync();
        var kind = Str(form, "kind");
        if (!SourceKind.IsKnown(kind)) return ActionResult<ConnectForm>.Fail(400, new(Error: "不正なソース指定です。"));
        if (!credentials.DeleteById(user.Id, Str(form, "id"))) return ActionResult<ConnectForm>.Fail(400, new(kind, "その接続は見つかりませんでした。"));
        return ActionResult<ConnectForm>.Ok(new(kind, Ok: true, Disconnected: true));
    }
}
