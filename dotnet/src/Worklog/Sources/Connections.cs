using System.Text.Json.Nodes;
using Worklog.Logic;
using Worklog.Server;

namespace Worklog.Sources;

/// <summary>画面に出す接続 1 件 (sources/index.ts の ConnectionInfo)。meta の形の違いを見出しと補足に潰す</summary>
/// <param name="CreatedAt">上限を超えた分を落とす判定に使う (古い接続から残す)</param>
/// <param name="Detail">接続先の見出し (ワークスペース名・インストール先・スペース・URL)</param>
/// <param name="Sub">補足 (本人のユーザー名など)。無ければ空</param>
public sealed record ConnectionInfo(string Id, long CreatedAt, string Detail, string Sub, long UpdatedAt);

/// <summary>ソースごとの接続の一覧。全ソースの鍵を SourceKind.All の順に持つ</summary>
public sealed class ConnectionSummary(IReadOnlyDictionary<string, IReadOnlyList<ConnectionInfo>> byKind)
{
    public IReadOnlyList<ConnectionInfo> this[string kind] => byKind.TryGetValue(kind, out var v) ? v : [];

    /// <summary>ソースの順に並んだ全体</summary>
    public IEnumerable<KeyValuePair<string, IReadOnlyList<ConnectionInfo>>> All => SourceKind.All.Select(k => KeyValuePair.Create(k, this[k]));

    /// <summary>1 つでも接続があるか</summary>
    public bool HasAny => byKind.Values.Any(l => l.Count > 0);

    /// <summary>接続のあるソース (SourceKind.All の順)</summary>
    public List<string> ConnectedKinds => [.. SourceKind.All.Where(k => this[k].Count > 0)];
}

/// <summary>画面用の接続一覧 (sources/index.ts の connectionSummary)。復号はしない</summary>
public sealed class Connections(Credentials credentials)
{
    static string S(JsonObject meta, string key) => J.Str(meta[key]) ?? "";

    static string ProjectsOf(JsonObject meta) => string.Join(", ", J.Strings(meta["projects"]));

    static (string Detail, string Sub) Describe(string kind, JsonObject m) => kind switch
    {
        SourceKind.Slack => (S(m, "teamName"), S(m, "slackUserId")),
        SourceKind.Github => (S(m, "account") is { Length: > 0 } a ? a : S(m, "login"),
            S(m, "repositorySelection") == "all" ? "すべてのリポジトリ" : $"選択した {J.ToStr(m["repoCount"])} 件"),
        SourceKind.Gitlab => (S(m, "baseUrl"), S(m, "username")),
        SourceKind.Backlog => (S(m, "space"), S(m, "userName")),
        SourceKind.Jira => (S(m, "baseUrl"), Ev.JoinTruthy(" / ", S(m, "siteName"), ProjectsOf(m))),
        SourceKind.OpenProject or SourceKind.Redmine => (S(m, "baseUrl"), Ev.JoinTruthy(" / ", S(m, "userName"), ProjectsOf(m))),
        SourceKind.Plane => ($"{S(m, "baseUrl")}/{S(m, "workspace")}", ProjectsOf(m)),
        SourceKind.Google => (S(m, "email") is { Length: > 0 } e ? e : "Google アカウント", ""),
        _ => ("", ""),
    };

    public ConnectionSummary Summary(string userId)
    {
        var byKind = new Dictionary<string, IReadOnlyList<ConnectionInfo>>();
        foreach (var kind in SourceKind.All)
        {
            byKind[kind] = [.. credentials.ListMeta(userId, kind).Select(c =>
            {
                var (detail, sub) = Describe(kind, c.Meta);
                return new ConnectionInfo(c.Id, c.CreatedAt, detail, sub, c.UpdatedAt);
            })];
        }
        return new(byKind);
    }
}
