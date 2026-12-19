using System.Text.Json.Nodes;
using Worklog.Logic;
using Worklog.Server;

namespace Worklog.Sources;

/// <summary>
/// Backlog の行動履歴 (sources/backlog.ts)。API キーは個人に紐づくので管理者の承認は要らない
/// </summary>
public sealed class BacklogSource(Settings settings, HttpClient http, Credentials credentials)
{
    /// <summary>スペースから API のベース URL を組む。E2E ではスタブへ向ける</summary>
    string ApiBase(string space) => settings.BacklogApiBase ?? $"https://{space}";

    async Task<JsonNode?> Call(string url)
    {
        using var res = await SourceHttp.FetchWithRetry(http, () => Req.Get(url), new RetryOptions(SourceKind.Backlog) { IsRateLimited = RateLimited.StatusOrRemaining });
        await SourceHttp.EnsureOk(res, SourceKind.Backlog, "Backlog API", "Backlog の API キーが無効です。スペースと API キーを確認してください。");
        return await J.Read(res);
    }

    public async Task<JsonObject> Connect(string userId, string rawSpace, string rawApiKey)
    {
        var space = Normalize.BacklogSpace(rawSpace);
        var apiKey = rawApiKey.Trim();
        if (space.Length == 0) throw new SourceError(SourceKind.Backlog, "スペース(例: example.backlog.com)を入力してください。");
        if (apiKey.Length == 0) throw new SourceError(SourceKind.Backlog, "API キーを入力してください。");

        var me = await Call($"{ApiBase(space)}/api/v2/users/myself?apiKey={Js.EncodeURIComponent(apiKey)}");
        if (J.Num(J.Get(me, "id")) is null) throw new SourceError(SourceKind.Backlog, "Backlog のユーザー情報を取得できませんでした。");

        var meta = J.Obj(("space", space), ("userId", J.Get(me, "id")!.DeepClone()), ("userName", J.Get(me, "name")?.DeepClone() ?? ""));
        // スペース単位で同一性を見る
        credentials.Save(userId, SourceKind.Backlog, space, apiKey, meta);
        return meta;
    }

    public List<CredentialMeta> List(string userId) => credentials.ListMeta(userId, SourceKind.Backlog);

    /// <summary>行動履歴を maxId のページングで対象期間まで遡る</summary>
    public async Task<List<SourceEvent>> Fetch(string userId, DateRange range, IReadOnlySet<string>? allowed = null)
    {
        var results = await credentials.ForEachConnection(userId, SourceKind.Backlog, cred => FetchOne(cred, range), allowed);
        return Ev.SortByTs(results.SelectMany(r => r));
    }

    async Task<List<SourceEvent>> FetchOne(StoredCredential cred, DateRange range)
    {
        var space = J.ToStr(cred.Meta["space"]);
        var backlogUserId = J.ToStr(cred.Meta["userId"]);
        var afterMs = JsDate.Parse($"{Dates.AddDays(range.Start, -2)}T00:00:00Z");
        var beforeMs = JsDate.Parse($"{Dates.AddDays(range.End, 2)}T00:00:00Z");

        var events = new List<SourceEvent>();
        double? maxId = null;

        for (; ; )
        {
            var ps = new List<KeyValuePair<string, string>> { new("apiKey", cred.Secret), new("count", "100"), new("order", "desc") };
            if (maxId is { } m) ps.Add(new("maxId", J.NumStr(m - 1)));
            var activities = J.Arr(await Call($"{ApiBase(space)}/api/v2/users/{backlogUserId}/activities?{Js.FormEncode(ps)}"));
            if (activities.Count == 0) break;

            var sawOlderThanRange = false;
            foreach (var a in activities)
            {
                if (!J.Truthy(J.Get(a, "created")) || J.Get(a, "id") is null) continue;
                var ms = JsDate.Parse(J.Get(a, "created"));
                if (!double.IsFinite(ms)) continue;
                if (ms < afterMs)
                {
                    sawOlderThanRange = true;
                    continue;
                }
                if (ms > beforeMs) continue;
                // 課題を作業の単位にする。プロジェクトは稼働表の別の欄 (業務項目) に入ることが多い
                var summary = Ev.CleanLabel(J.Get(a, "content", "summary"));
                var projectKey = J.Get(a, "project", "projectKey");
                var keyId = J.Get(a, "content", "key_id");
                var key = J.Truthy(projectKey) && keyId is not null ? $"{J.ToStr(projectKey)}-{J.ToStr(keyId)}" : null;
                var label = Ev.JoinTruthy(" ", key, summary);
                events.Add(new(JsDate.Sec(ms), label.Length > 0 ? label : null,
                    summary ?? Ev.CleanLabel(J.Get(a, "project", "name") ?? projectKey)));
            }

            maxId = J.Num(J.Get(activities[^1], "id"));
            if (sawOlderThanRange || activities.Count < 100 || maxId is null) break;
        }

        return Ev.SortByTs(events);
    }
}
