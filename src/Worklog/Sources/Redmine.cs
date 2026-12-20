using System.Text.Json.Nodes;
using Worklog.Logic;
using Worklog.Server;

namespace Worklog.Sources;

/// <summary>
/// Redmine の活動 (sources/redmine.ts)。ユーザー横断の活動一覧 API が無いので、
/// 期間に更新された自分のチケットを集め、各チケットの journals から自分の操作だけ抜く
/// </summary>
public sealed class RedmineSource(HttpClient http, Credentials credentials)
{
    /// <summary>チケットごとの更新履歴を同時に引く数</summary>
    const int Concurrency = 5;

    async Task<JsonNode?> Call(string url, string apiKey)
    {
        using var res = await SourceHttp.FetchWithRetry(http, () => Req.Get(url, ("X-Redmine-API-Key", apiKey), ("Accept", "application/json")), new RetryOptions(SourceKind.Redmine));
        await SourceHttp.EnsureOk(res, SourceKind.Redmine, "Redmine API", "Redmine の API キーが無効です。URL と API キーを確認してください。", [401, 403]);
        return await J.Read(res);
    }

    public async Task<JsonObject> Connect(string userId, string url, string rawApiKey, string projects)
    {
        var baseUrl = Normalize.BaseUrl(url);
        var apiKey = rawApiKey.Trim();
        if (baseUrl.Length == 0) throw new SourceError(SourceKind.Redmine, "インスタンスの URL を入力してください。");
        if (apiKey.Length == 0) throw new SourceError(SourceKind.Redmine, "API キーを入力してください。");

        var me = J.Get(await Call($"{baseUrl}/users/current.json", apiKey), "user");
        if (J.Num(J.Get(me, "id")) is null) throw new SourceError(SourceKind.Redmine, "Redmine のユーザー情報を取得できませんでした。");

        var name = Ev.JoinTruthy(" ", J.Str(J.Get(me, "lastname")), J.Str(J.Get(me, "firstname")));
        var meta = J.Obj(
            ("baseUrl", baseUrl),
            ("userId", J.Get(me, "id")!.DeepClone()),
            ("userName", name.Length > 0 ? name : J.Get(me, "login")?.DeepClone() ?? ""),
            ("projects", J.StrArray(Normalize.SplitList(projects))));
        // インスタンス単位で同一性を見る
        credentials.Save(userId, SourceKind.Redmine, baseUrl, apiKey, meta);
        return meta;
    }

    public List<CredentialMeta> List(string userId) => credentials.ListMeta(userId, SourceKind.Redmine);

    public async Task<List<SourceEvent>> Fetch(string userId, DateRange range, IReadOnlySet<string>? allowed = null)
    {
        var results = await credentials.ForEachConnection(userId, SourceKind.Redmine, cred => FetchOne(cred, range), allowed);
        return Ev.SortByTs(results.SelectMany(r => r));
    }

    sealed record Info(string? Subject, string? Project);

    async Task<List<SourceEvent>> FetchOne(StoredCredential cred, DateRange period)
    {
        var baseUrl = J.ToStr(cred.Meta["baseUrl"]);
        var redmineUserId = J.Num(cred.Meta["userId"]);
        var projects = J.Strings(cred.Meta["projects"]);
        var apiKey = cred.Secret;
        var after = Dates.AddDays(period.Start, -2);
        var before = Dates.AddDays(period.End, 2);

        // Redmine の範囲指定は updated_on=><from|to>
        var range = Js.EncodeURIComponent($"><{after}|{before}");
        var projectScope = projects.Count > 0 ? $"&project_id={Js.EncodeURIComponent(string.Join('|', projects))}" : "";

        // 件名とプロジェクト名も控える。コメント本文は取らない (件名は本人が付けた作業の見出し)
        var issues = new OrderedDictionary<double, Info>();
        foreach (var role in new[] { "author_id", "assigned_to_id" })
        {
            for (var offset = 0; ; offset += 100)
            {
                var r = await Call($"{baseUrl}/issues.json?status_id=*&{role}=me&updated_on={range}{projectScope}&limit=100&offset={offset}", apiKey);
                var page = J.Arr(J.Get(r, "issues"));
                foreach (var i in page)
                {
                    if (J.Num(J.Get(i, "id")) is not { } id) continue;
                    issues[id] = new(Ev.CleanLabel(J.Get(i, "subject")), Ev.CleanLabel(J.Get(i, "project", "name")));
                }
                if (page.Count < 100) break;
            }
        }

        var afterMs = JsDate.Parse($"{after}T00:00:00Z");
        var beforeMs = JsDate.Parse($"{before}T23:59:59Z");

        // 更新履歴はチケットごとにしか引けない。直列だと件数 × 往復がそのまま生成時間になるので同時に投げる
        var batches = await Pool.MapLimit(issues.ToList(), Concurrency, async (entry, _) =>
        {
            var (id, info) = (entry.Key, entry.Value);
            var r = await Call($"{baseUrl}/issues/{J.NumStr(id)}.json?include=journals", apiKey);
            var output = new List<SourceEvent>();
            foreach (var j in J.Arr(J.Get(r, "issue", "journals")))
            {
                if (J.Num(J.Get(j, "user", "id")) != redmineUserId || !J.Truthy(J.Get(j, "created_on"))) continue;
                var ms = JsDate.Parse(J.Get(j, "created_on"));
                if (!double.IsFinite(ms) || ms < afterMs || ms > beforeMs) continue;
                // 課題が作業の単位。プロジェクト名は粗すぎて「その日なにをしたか」にならない
                output.Add(new(JsDate.Sec(ms), Ev.JoinTruthy(" ", $"#{J.NumStr(id)}", info.Subject), info.Subject ?? info.Project));
            }
            return output;
        });

        return Ev.SortByTs(batches.SelectMany(b => b));
    }
}
