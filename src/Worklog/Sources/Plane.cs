using System.Text.Json.Nodes;
using Worklog.Logic;
using Worklog.Server;

namespace Worklog.Sources;

/// <summary>
/// Plane (自ホスト・Cloud) の接続の保存と DB からの読み出し (sources/plane.ts)。取得の中身は PlaneFetcher。
/// 認証は本人の Personal Access Token を X-API-Key で送る
/// </summary>
public sealed class PlaneSource(Credentials credentials, PlaneFetcher fetcher)
{
    public async Task<JsonObject> Connect(string userId, string url, string rawWorkspace, string rawApiKey, string projects)
    {
        var (baseUrl, workspace) = Normalize.PlaneInput(url, rawWorkspace);
        var apiKey = rawApiKey.Trim();
        if (baseUrl.Length == 0) throw new SourceError(SourceKind.Plane, "インスタンスの URL を入力してください。");
        if (workspace.Length == 0) throw new SourceError(SourceKind.Plane, "ワークスペースの slug を入力してください。");
        if (apiKey.Length == 0) throw new SourceError(SourceKind.Plane, "API キーを入力してください。");

        var client = fetcher.NewClient(baseUrl, apiKey);
        // 疎通確認だけ。本人の ID は保存せず、生成のたびに取り直す
        await client.Me();
        // slug の誤りはここで分かる。キーは通っているので、403 も「そのワークスペースに入れない」
        var r = await client.Get($"{PlaneFetcher.WorkspacePath(workspace)}/projects/?per_page=1", [403, 404]);
        if (r.Missing is not null)
            throw new SourceError(SourceKind.Plane, $"ワークスペース「{workspace}」が見つからないか、参加していません。slug を確認してください。");

        var meta = J.Obj(("baseUrl", baseUrl), ("workspace", workspace), ("projects", J.StrArray(Normalize.SplitList(projects))));
        // インスタンスとワークスペースの組で同一性を見る
        credentials.Save(userId, SourceKind.Plane, $"{baseUrl}/{workspace}", apiKey, meta);
        return meta;
    }

    public List<CredentialMeta> List(string userId) => credentials.ListMeta(userId, SourceKind.Plane);

    /// <summary>稼働表の生成から呼ぶ。deadlineMs を過ぎたら取れた分だけを返し、残りは裏で取り続ける</summary>
    public async Task<PlaneFetch> Fetch(string userId, DateRange range, IReadOnlySet<string>? allowed = null, int deadlineMs = PlaneFetcher.DeadlineMs)
    {
        var conns = await credentials.ForEachConnection(userId, SourceKind.Plane,
            cred => Task.FromResult(new PlaneConn(cred.Id, cred.Secret, J.ToStr(cred.Meta["baseUrl"]), J.ToStr(cred.Meta["workspace"]), J.Strings(cred.Meta["projects"]))), allowed);
        return await fetcher.FetchConnections(conns, range, deadlineMs);
    }
}
