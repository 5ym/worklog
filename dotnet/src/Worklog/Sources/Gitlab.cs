using System.Text.Json.Nodes;
using Worklog.Logic;
using Worklog.Server;

namespace Worklog.Sources;

/// <summary>
/// GitLab の活動 (sources/gitlab.ts)。Events API が本人の活動を日付範囲つきで返すので素直に取れる。
/// 自ホストが多いのでインスタンスの URL を入力してもらう
/// </summary>
public sealed class GitlabSource(HttpClient http, Credentials credentials)
{
    /// <summary>名前を引くプロジェクト数の上限。1 つにつき 1 要求増える</summary>
    const int MaxProjects = 30;

    async Task<JsonNode?> Call(string url, string token)
    {
        using var res = await SourceHttp.FetchWithRetry(http, () => Req.Get(url, ("PRIVATE-TOKEN", token)), new RetryOptions(SourceKind.Gitlab));
        await SourceHttp.EnsureOk(res, SourceKind.Gitlab, "GitLab API", "GitLab のトークンが無効です。read_user スコープのアクセストークンを貼り直してください。", [401, 403]);
        return await J.Read(res);
    }

    public async Task<JsonObject> Connect(string userId, string url, string rawToken)
    {
        var baseUrl = Normalize.BaseUrl(url) is { Length: > 0 } b ? b : "https://gitlab.com";
        var token = rawToken.Trim();
        if (token.Length == 0) throw new SourceError(SourceKind.Gitlab, "アクセストークンを入力してください。");

        var username = J.Get(await Call($"{baseUrl}/api/v4/user", token), "username");
        if (!J.Truthy(username)) throw new SourceError(SourceKind.Gitlab, "GitLab のユーザー情報を取得できませんでした。");

        var meta = J.Obj(("baseUrl", baseUrl), ("username", username!.DeepClone()));
        // インスタンス単位で同一性を見る (自ホストと gitlab.com の併用がありうる)
        credentials.Save(userId, SourceKind.Gitlab, baseUrl, token, meta);
        return meta;
    }

    public List<CredentialMeta> List(string userId) => credentials.ListMeta(userId, SourceKind.Gitlab);

    public async Task<List<SourceEvent>> Fetch(string userId, DateRange range, IReadOnlySet<string>? allowed = null)
    {
        var results = await credentials.ForEachConnection(userId, SourceKind.Gitlab, cred => FetchOne(cred, range), allowed);
        return Ev.SortByTs(results.SelectMany(r => r));
    }

    async Task<List<SourceEvent>> FetchOne(StoredCredential cred, DateRange range)
    {
        var baseUrl = J.ToStr(cred.Meta["baseUrl"]);
        // after / before は排他的な境界なので、いつもの前後 2 日よりさらに 1 日ずつ広げる
        var after = Dates.AddDays(range.Start, -3);
        var before = Dates.AddDays(range.End, 3);

        var events = new List<SourceEvent>();
        for (var page = 1; page <= 20; page++)
        {
            var items = J.Arr(await Call($"{baseUrl}/api/v4/events?after={after}&before={before}&per_page=100&page={page}", cred.Secret));
            foreach (var it in items)
            {
                var ms = J.Truthy(J.Get(it, "created_at")) ? JsDate.Parse(J.Get(it, "created_at")) : double.NaN;
                if (!double.IsFinite(ms)) continue;
                // issue/MR のタイトル、または push のコミットタイトル。どちらも本人が書いた見出し
                var label = Ev.CleanLabel(J.Get(it, "target_title")) ?? Ev.CleanLabel(J.Get(it, "push_data", "commit_title"));
                var projectId = J.Get(it, "project_id");
                events.Add(new(JsDate.Sec(ms), label, projectId is null ? "" : J.ToStr(projectId)));
            }
            if (items.Count < 100) break;
        }

        events = await NameProjects(cred, baseUrl, events);
        return Ev.SortByTs(events);
    }

    /// <summary>
    /// イベントは project_id しか持たないので、出てきたプロジェクトだけ名前を引く。
    /// read_user では読めない (read_api が要る) ので、1 回失敗したらそこで打ち切る
    /// </summary>
    async Task<List<SourceEvent>> NameProjects(StoredCredential cred, string baseUrl, List<SourceEvent> events)
    {
        var ids = events.Select(e => e.Group).Where(g => !string.IsNullOrEmpty(g)).Distinct().Take(MaxProjects).ToList();
        var names = new Dictionary<string, string?>();

        foreach (var id in ids)
        {
            try
            {
                var p = await Call($"{baseUrl}/api/v4/projects/{id}", cred.Secret);
                names[id!] = Ev.CleanLabel(J.Get(p, "name") ?? J.Get(p, "path"));
            }
#pragma warning disable CA1031 // read_api が無いと必ず失敗する。以降も同じなので打ち切る
            catch (Exception)
#pragma warning restore CA1031
            {
                break;
            }
        }

        return [.. events.Select(e => e with { Group = !string.IsNullOrEmpty(e.Group) ? names.GetValueOrDefault(e.Group) : null })];
    }
}
