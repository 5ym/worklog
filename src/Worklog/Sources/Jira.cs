using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Worklog.Logic;
using Worklog.Server;

namespace Worklog.Sources;

/// <summary>
/// Jira の活動 (sources/jira.ts)。自分が assignee / reporter の課題を JQL で集め、各課題の changelog から自分の操作だけ抜く。
/// changelog は本文を含まないのでコメント API は使わない。accountId などの個人を識別する値は保存しない
/// </summary>
public sealed partial class JiraSource(HttpClient http, Credentials credentials, JiraOAuth oauth)
{
    /// <summary>1 回の生成で見る課題数の上限</summary>
    const int MaxIssues = 200;
    /// <summary>変更履歴を同時に取る数。直列だと 1 分を超えるが、上げすぎるとレート制限を踏む</summary>
    const int Concurrency = 5;

    /// <summary>認証方式の違いを「API のベース URL」と「Authorization ヘッダ」の 2 つに畳む</summary>
    sealed record Access(string ApiBase, string Authorization);

    /// <summary>secret は "メールアドレス:APIトークン"。メールに : は入らないので先頭で割る</summary>
    static string BasicAuth(string secret)
    {
        var i = secret.IndexOf(':', StringComparison.Ordinal);
        var (email, token) = i < 0 ? ("", secret) : (secret[..i], secret[(i + 1)..]);
        return Req.Basic($"{email}:{token}");
    }

    async Task<JsonNode?> Call(Access access, string path)
    {
        using var res = await SourceHttp.FetchWithRetry(http, () => Req.Get($"{access.ApiBase}{path}", ("Authorization", access.Authorization), ("Accept", "application/json")), new RetryOptions(SourceKind.Jira));
        await SourceHttp.EnsureOk(res, SourceKind.Jira, "Jira API", "Jira の認証に失敗しました。連携し直してください。", [401, 403]);
        return await J.Read(res);
    }

    /// <summary>
    /// 接続から API の手段を作る。OAuth はアクセストークンを毎回取り直し、
    /// ローテーションするリフレッシュトークンを API を叩く前に保存し直す
    /// </summary>
    async Task<Access> AccessFor(string userId, StoredCredential cred)
    {
        if (J.Str(cred.Meta["auth"]) != "oauth")
            return new($"{J.ToStr(cred.Meta["baseUrl"])}/rest/api/3", BasicAuth(cred.Secret));

        var tokens = await oauth.RefreshTokens(cred.Secret);
        credentials.Save(userId, SourceKind.Jira, cred.ExternalKey, tokens.RefreshToken, cred.Meta);
        return new($"{oauth.CloudApiBase}/ex/jira/{J.ToStr(cred.Meta["cloudId"])}/rest/api/3", $"Bearer {tokens.AccessToken}");
    }

    public async Task<JsonObject> Connect(string userId, string url, string rawEmail, string rawApiToken, string projects)
    {
        var baseUrl = Normalize.BaseUrl(url);
        var email = rawEmail.Trim();
        var apiToken = rawApiToken.Trim();
        if (baseUrl.Length == 0) throw new SourceError(SourceKind.Jira, "サイトの URL を入力してください。");
        if (email.Length == 0) throw new SourceError(SourceKind.Jira, "Atlassian アカウントのメールアドレスを入力してください。");
        if (apiToken.Length == 0) throw new SourceError(SourceKind.Jira, "API トークンを入力してください。");

        var secret = $"{email}:{apiToken}";
        // 疎通確認だけ。accountId は保存せず、生成のたびに取り直す
        var me = await Call(new($"{baseUrl}/rest/api/3", BasicAuth(secret)), "/myself");
        if (!J.Truthy(J.Get(me, "accountId"))) throw new SourceError(SourceKind.Jira, "Jira のユーザー情報を取得できませんでした。");

        var meta = J.Obj(("auth", "token"), ("baseUrl", baseUrl), ("projects", J.StrArray(Normalize.SplitList(projects))));
        // サイト単位で同一性を見る
        credentials.Save(userId, SourceKind.Jira, baseUrl, secret, meta);
        return meta;
    }

    /// <summary>
    /// OAuth の認可から接続を作る。サイトごとに 1 接続にし、既にある接続の projects は引き継ぐ
    /// </summary>
    public async Task<int> ConnectOAuth(string userId, JiraTokens tokens, IReadOnlyList<JiraSite> sites)
    {
        // 疎通確認だけ。accountId は保存しない
        var firstId = sites.Count > 0 ? sites[0].Id : "undefined";
        var me = await Call(new($"{oauth.CloudApiBase}/ex/jira/{firstId}/rest/api/3", $"Bearer {tokens.AccessToken}"), "/myself");
        if (!J.Truthy(J.Get(me, "accountId"))) throw new SourceError(SourceKind.Jira, "Jira のユーザー情報を取得できませんでした。");

        var previous = new Dictionary<string, JsonObject>();
        foreach (var c in List(userId)) previous[c.ExternalKey] = c.Meta;

        foreach (var site in sites)
        {
            var meta = J.Obj(
                ("auth", "oauth"),
                ("baseUrl", site.Url),
                ("siteName", site.Name),
                ("cloudId", site.Id),
                ("projects", previous.TryGetValue(site.Id, out var p) && p["projects"] is { } projects ? projects.DeepClone() : new JsonArray()));
            // サイト単位で同一性を見る (cloudId は URL が変わっても不変)
            credentials.Save(userId, SourceKind.Jira, site.Id, tokens.RefreshToken, meta);
        }
        return sites.Count;
    }

    public List<CredentialMeta> List(string userId) => credentials.ListMeta(userId, SourceKind.Jira);

    sealed record IssueInfo(string? Summary, string? Project);

    /// <summary>
    /// 期間に自分が触った課題を JQL で集める。/search/jql (トークン方式) が 404/410 なら旧 /search (startAt) に落とす
    /// </summary>
    async Task<OrderedDictionary<string, IssueInfo>> SearchIssues(Access access, string jql)
    {
        var issues = new OrderedDictionary<string, IssueInfo>();
        void Add(IList<JsonNode?> list)
        {
            foreach (var it in list)
            {
                var key = J.Str(J.Get(it, "key"));
                if (string.IsNullOrEmpty(key) || issues.Count >= MaxIssues) continue;
                issues[key] = new(Ev.CleanLabel(J.Get(it, "fields", "summary")), Ev.CleanLabel(J.Get(it, "fields", "project", "name") ?? J.Get(it, "fields", "project", "key")));
            }
        }

        var q = $"jql={Js.EncodeURIComponent(jql)}&fields=summary,project&maxResults=100";
        try
        {
            string? token = null;
            for (; ; )
            {
                var r = await Call(access, $"/search/jql?{q}" + (string.IsNullOrEmpty(token) ? "" : $"&nextPageToken={token}"));
                Add(J.Arr(J.Get(r, "issues")));
                token = J.Truthy(J.Get(r, "nextPageToken")) ? J.ToStr(J.Get(r, "nextPageToken")) : null;
                if (token is null || J.Truthy(J.Get(r, "isLast")) || issues.Count >= MaxIssues) break;
            }
            return issues;
        }
        catch (SourceError e) when (Gone().IsMatch(e.Message))
        {
        }

        // 旧エンドポイント (startAt によるページング)
        for (var startAt = 0; issues.Count < MaxIssues; startAt += 100)
        {
            var list = J.Arr(J.Get(await Call(access, $"/search?{q}&startAt={startAt}"), "issues"));
            Add(list);
            if (list.Count < 100) break;
        }
        return issues;
    }

    public async Task<List<SourceEvent>> Fetch(string userId, DateRange range, IReadOnlySet<string>? allowed = null)
    {
        var results = await credentials.ForEachConnection(userId, SourceKind.Jira, cred => FetchOne(userId, cred, range), allowed);
        return Ev.SortByTs(results.SelectMany(r => r));
    }

    async Task<List<SourceEvent>> FetchOne(string userId, StoredCredential cred, DateRange range)
    {
        var projects = J.Strings(cred.Meta["projects"]);
        var access = await AccessFor(userId, cred);

        // 誰の操作かの判別に要るが保存はしていないので、ここで取り直す
        var accountId = J.Get(await Call(access, "/myself"), "accountId");
        if (!J.Truthy(accountId)) throw new SourceError(SourceKind.Jira, "Jira のユーザー情報を取得できませんでした。");
        var me = J.ToStr(accountId);
        var after = Dates.AddDays(range.Start, -2);
        var before = Dates.AddDays(range.End, 2);

        var scope = projects.Count > 0 ? $" AND project in ({string.Join(',', projects.Select(p => $"\"{p.Replace("\"", "", StringComparison.Ordinal)}\""))})" : "";
        var jql = $"updated >= \"{after}\" AND updated <= \"{before}\" AND (assignee = currentUser() OR reporter = currentUser()){scope} ORDER BY updated DESC";

        var issues = await SearchIssues(access, jql);

        var afterMs = JsDate.Parse($"{after}T00:00:00Z");
        var beforeMs = JsDate.Parse($"{before}T23:59:59Z");
        var batches = await Pool.MapLimit(issues.ToList(), Concurrency, async (entry, _) =>
        {
            var (key, info) = (entry.Key, entry.Value);
            // changelog は本文を含まない。expand で課題と一緒に取れる
            var r = await Call(access, $"/issue/{key}?fields=summary&expand=changelog");
            var output = new List<SourceEvent>();
            foreach (var h in J.Arr(J.Get(r, "changelog", "histories")))
            {
                if (J.Str(J.Get(h, "author", "accountId")) != me || !J.Truthy(J.Get(h, "created"))) continue;
                var ms = JsDate.Parse(J.Get(h, "created"));
                if (!double.IsFinite(ms) || ms < afterMs || ms > beforeMs) continue;
                // 課題が作業の単位。プロジェクト名は粗すぎて「その日なにをしたか」にならない
                output.Add(new(JsDate.Sec(ms), info.Summary is { Length: > 0 } s ? $"{key}: {s}" : key, info.Summary ?? info.Project));
            }
            return output;
        });

        return Ev.SortByTs(batches.SelectMany(b => b));
    }

    [GeneratedRegex("HTTP (404|410)")]
    private static partial Regex Gone();
}
