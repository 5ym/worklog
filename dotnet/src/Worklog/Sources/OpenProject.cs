using System.Globalization;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Worklog.Logic;
using Worklog.Server;

namespace Worklog.Sources;

/// <summary>
/// OpenProject の活動 (sources/openproject.ts)。API v3 にユーザー横断の活動一覧が無いので、
/// 自分が author/assignee の work package を集め、各 work package の活動から本人の分だけ抜く
/// </summary>
public sealed partial class OpenProjectSource(HttpClient http, Credentials credentials)
{
    /// <summary>work package ごとの活動取得を同時に投げる数</summary>
    const int Concurrency = 5;
    /// <summary>1 つのコレクションで読むページ数の上限 (壊れた相手でも必ず止める)</summary>
    const int MaxPages = 20;
    /// <summary>1 回の生成で見る work package の上限。Cloudflare は 100 秒で切るので頭を止める</summary>
    const int MaxPackages = 300;

    /// <summary>
    /// コレクションを読み進める。活動は pageSize と offset を無視して全件返すので、
    /// 「pageSize 未満なら最後」ではなく total と読んだ件数を突き合わせる (本番で終わらなくなった)
    /// </summary>
    async Task<List<JsonNode?>> Collect(string apiKey, Func<int, string> url)
    {
        var output = new List<JsonNode?>();
        for (var offset = 1; offset <= MaxPages; offset++)
        {
            var r = await Call(url(offset), apiKey);
            var elements = J.Arr(J.Get(r, "_embedded", "elements"));
            output.AddRange(elements);

            if (elements.Count == 0) break;
            var total = J.Num(J.Get(r, "total")) ?? output.Count;
            if (output.Count >= total) break;
        }
        return output;
    }

    async Task<JsonNode?> Call(string url, string apiKey)
    {
        var auth = Req.Basic($"apikey:{apiKey}");
        using var res = await SourceHttp.FetchWithRetry(http, () => Req.Get(url, ("Authorization", auth), ("Accept", "application/json")), new RetryOptions(SourceKind.OpenProject) { FallbackWaitSec = 5 });
        await SourceHttp.EnsureOk(res, SourceKind.OpenProject, "OpenProject API", "OpenProject の API キーが無効です。URL と API キーを確認してください。", [401, 403]);
        return await J.Read(res);
    }

    public async Task<JsonObject> Connect(string userId, string url, string rawApiKey, string projects)
    {
        var baseUrl = Normalize.BaseUrl(url);
        var apiKey = rawApiKey.Trim();
        if (baseUrl.Length == 0) throw new SourceError(SourceKind.OpenProject, "インスタンスの URL を入力してください。");
        if (apiKey.Length == 0) throw new SourceError(SourceKind.OpenProject, "API キーを入力してください。");

        var me = await Call($"{baseUrl}/api/v3/users/me", apiKey);
        if (J.Num(J.Get(me, "id")) is null) throw new SourceError(SourceKind.OpenProject, "OpenProject のユーザー情報を取得できませんでした。");

        var meta = J.Obj(
            ("baseUrl", baseUrl),
            ("userId", J.Get(me, "id")!.DeepClone()),
            ("userName", J.Get(me, "name")?.DeepClone() ?? ""),
            ("projects", J.StrArray(Normalize.SplitList(projects))));
        // インスタンス単位で同一性を見る
        credentials.Save(userId, SourceKind.OpenProject, baseUrl, apiKey, meta);
        return meta;
    }

    public List<CredentialMeta> List(string userId) => credentials.ListMeta(userId, SourceKind.OpenProject);

    public async Task<List<SourceEvent>> Fetch(string userId, DateRange range, IReadOnlySet<string>? allowed = null)
    {
        var results = await credentials.ForEachConnection(userId, SourceKind.OpenProject, cred => FetchOne(cred, range), allowed);
        return Ev.SortByTs(results.SelectMany(r => r));
    }

    sealed record Info(string? Subject, string? Project);

    async Task<List<SourceEvent>> FetchOne(StoredCredential cred, DateRange range)
    {
        var baseUrl = J.ToStr(cred.Meta["baseUrl"]);
        var opUserId = J.Num(cred.Meta["userId"]);
        var projects = J.Strings(cred.Meta["projects"]);
        var apiKey = cred.Secret;
        var afterIso = $"{Dates.AddDays(range.Start, -2)}T00:00:00Z";
        var beforeIso = $"{Dates.AddDays(range.End, 2)}T00:00:00Z";

        // 件名とプロジェクト名も控える。コメント本文は取らない
        var packages = new OrderedDictionary<double, Info>();
        foreach (var role in new[] { "author", "assignee" })
        {
            var filters = new JsonArray
            {
                (JsonNode)new JsonObject { [role] = new JsonObject { ["operator"] = "=", ["values"] = J.StrArray([J.NumStr(opUserId ?? double.NaN)]) } },
                (JsonNode)new JsonObject { ["updatedAt"] = new JsonObject { ["operator"] = "<>d", ["values"] = J.StrArray([afterIso, beforeIso]) } },
            };
            if (projects.Count > 0) filters.Add((JsonNode)new JsonObject { ["project"] = new JsonObject { ["operator"] = "=", ["values"] = J.StrArray(projects) } });
            var q = Js.EncodeURIComponent(J.Stringify(filters));
            var elements = await Collect(apiKey, offset => $"{baseUrl}/api/v3/work_packages?filters={q}&pageSize=100&offset={offset}");

            foreach (var wp in elements)
            {
                if (J.Num(J.Get(wp, "id")) is not { } id || packages.Count >= MaxPackages) continue;
                packages[id] = new(Ev.CleanLabel(J.Get(wp, "subject")), Ev.CleanLabel(J.Get(wp, "_links", "project", "title")));
            }
        }

        var afterMs = JsDate.Parse(afterIso);
        var beforeMs = JsDate.Parse(beforeIso);

        // 活動 (誰がいつ書いたか) は work package ごとにしか引けないので同時に投げる
        var batches = await Pool.MapLimit(packages.ToList(), Concurrency, async (entry, _) =>
        {
            var (wpId, info) = (entry.Key, entry.Value);
            var output = new List<SourceEvent>();
            var elements = await Collect(apiKey, offset => $"{baseUrl}/api/v3/work_packages/{J.NumStr(wpId)}/activities?pageSize=100&offset={offset}");
            foreach (var a in elements)
            {
                var m = J.Str(J.Get(a, "_links", "user", "href")) is { } href ? UserHref().Match(href) : null;
                if (m is not { Success: true } || double.Parse(m.Groups[1].Value, CultureInfo.InvariantCulture) != opUserId || !J.Truthy(J.Get(a, "createdAt"))) continue;
                var ms = JsDate.Parse(J.Get(a, "createdAt"));
                if (!double.IsFinite(ms) || ms < afterMs || ms > beforeMs) continue;
                // 課題が作業の単位。プロジェクト名は粗すぎる
                output.Add(new(JsDate.Sec(ms), Ev.JoinTruthy(" ", $"#{J.NumStr(wpId)}", info.Subject), info.Subject ?? info.Project));
            }
            return output;
        });

        return Ev.SortByTs(batches.SelectMany(b => b));
    }

    [GeneratedRegex("/users/([0-9]+)")]
    private static partial Regex UserHref();
}
