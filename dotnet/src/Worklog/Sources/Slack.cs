using System.Net.Http.Headers;
using System.Text;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Worklog.Logic;
using Worklog.Server;

namespace Worklog.Sources;

/// <summary>Slack の取得の結果。1 ワークスペースでも取りこぼしたら Truncated</summary>
public sealed record SlackFetch(List<SourceEvent> Events, bool Truncated);

/// <summary>
/// Slack Web API (sources/slack.ts)。search.messages はユーザートークン (xoxp-) 専用で、スコープは search:read。
/// 配布アプリでは使えないので、ユーザー自身が内部アプリを作る前提
/// </summary>
public sealed partial class SlackSource(Settings settings, HttpClient http, Credentials credentials)
{
    /// <summary>search.messages は Tier 2 (20 req/min)。1 ページ 100 件なので上限 5000 件で打ち切る</summary>
    const int MaxPages = 50;

    static string DescribeSlackError(string method, string error) => error switch
    {
        "not_allowed_token_type" => "このトークンでは search.messages を呼べません。ボットトークン(xoxb-)ではなくユーザートークン(xoxp-)を貼ってください。",
        "missing_scope" => "トークンに search:read スコープがありません。アプリの User Token Scopes に search:read を追加して再インストールしてください。",
        "invalid_auth" or "token_revoked" or "account_inactive" => "Slack トークンが無効になっています。貼り直してください。",
        "ratelimited" => "Slack のレート制限に達しました。しばらく待ってからやり直してください。",
        _ => $"Slack API {method} でエラーが返りました: {error}",
    };

    async Task<JsonNode?> Call(string method, string token, params (string Key, string Value)[] ps)
    {
        using var res = await SourceHttp.FetchWithRetry(http, () =>
        {
            var content = new StringContent(Js.FormEncode(ps.Select(p => KeyValuePair.Create(p.Key, p.Value))), Encoding.UTF8);
            content.Headers.ContentType = MediaTypeHeaderValue.Parse("application/x-www-form-urlencoded; charset=utf-8");
            return Req.Make(HttpMethod.Post, settings.SlackApiBase + method, content, ("Authorization", $"Bearer {token}"));
        }, new RetryOptions(SourceKind.Slack) { FallbackWaitSec = 5 });

        // Slack は HTTP 200 で ok:false を返すので、ステータスではなく本文で判定する
        var json = await J.Read(res);
        if (!J.Truthy(J.Get(json, "ok"))) throw new SourceError(SourceKind.Slack, DescribeSlackError(method, J.Str(J.Get(json, "error")) ?? "unknown_error"));
        return json;
    }

    /// <summary>トークンの持ち主とワークスペース (meta の形: slackUserId / teamName / teamId)</summary>
    public async Task<JsonObject> VerifyToken(string token)
    {
        var auth = await Call("auth.test", token);
        return J.Obj(("slackUserId", J.Get(auth, "user_id")?.DeepClone()), ("teamName", J.Get(auth, "team")?.DeepClone()), ("teamId", J.Get(auth, "team_id")?.DeepClone()));
    }

    public async Task<JsonObject> Connect(string userId, string rawToken)
    {
        var token = rawToken.Trim();
        if (token.Length == 0) throw new SourceError(SourceKind.Slack, "トークンが空です。");
        if (token.StartsWith("xoxb-", StringComparison.Ordinal))
            throw new SourceError(SourceKind.Slack, "ボットトークン(xoxb-)が貼られています。検索 API はユーザートークン(xoxp-)専用です。OAuth & Permissions ページの \"User OAuth Token\" をコピーしてください。");
        if (!token.StartsWith("xoxp-", StringComparison.Ordinal))
            throw new SourceError(SourceKind.Slack, "ユーザートークンは xoxp- で始まります。貼り付け内容を確認してください。");

        var meta = await VerifyToken(token); // 保存前に必ず疎通確認する
        // ワークスペース単位で同一性を見る。貼り直したら更新、別のワークスペースなら追加
        credentials.Save(userId, SourceKind.Slack, J.ToStr(meta["teamId"]), token, meta);
        return meta;
    }

    public List<CredentialMeta> List(string userId) => credentials.ListMeta(userId, SourceKind.Slack);

    /// <summary>期間の本人の投稿時刻。タイムゾーン差でこぼさないよう前後 2 日広げ、集計側で絞る</summary>
    public async Task<SlackFetch> Fetch(string userId, DateRange range, IReadOnlySet<string>? allowed = null)
    {
        var results = await credentials.ForEachConnection(userId, SourceKind.Slack, cred => FetchOne(cred, range), allowed);
        return new(Ev.SortByTs(results.SelectMany(r => r.Events)), results.Any(r => r.Truncated));
    }

    /// <summary>
    /// 投稿先の見出し。DM の name は相手のユーザー ID、複数人 DM は相手の名前が入るので、
    /// どちらも「DM」「グループDM」にまとめる (フラグと名前の形の両方で見る)
    /// </summary>
    static string? ChannelLabel(JsonNode? channel)
    {
        var name = Ev.CleanLabel(J.Get(channel, "name"));
        if (J.Truthy(J.Get(channel, "is_mpim")) || (name?.StartsWith("mpdm-", StringComparison.Ordinal) ?? false)) return "グループDM";
        if (J.Truthy(J.Get(channel, "is_im")) || (name is { Length: > 0 } && DmName().IsMatch(name))) return "DM";
        return name is { Length: > 0 } ? $"#{name}" : null;
    }

    [GeneratedRegex(@"^U[A-Z0-9]{6,}\z")]
    private static partial Regex DmName();

    async Task<SlackFetch> FetchOne(StoredCredential cred, DateRange range)
    {
        var slackUserId = J.ToStr(cred.Meta["slackUserId"]);
        var query = $"from:<@{slackUserId}> after:{Dates.AddDays(range.Start, -2)} before:{Dates.AddDays(range.End, 2)}";

        var events = new List<SourceEvent>();
        var page = 1;
        double pages;
        do
        {
            var r = await Call("search.messages", cred.Secret, ("query", query), ("count", "100"), ("page", J.NumStr(page)), ("sort", "timestamp"), ("sort_dir", "asc"));
            pages = J.Num(J.Get(r, "messages", "paging", "pages")) ?? 1;
            foreach (var m in J.Arr(J.Get(r, "messages", "matches")))
            {
                var user = J.Get(m, "user");
                if (J.Truthy(user) && J.ToStr(user) != slackUserId) continue; // 念のため
                var ts = J.ToNumber(J.Get(m, "ts"));
                if (!double.IsFinite(ts)) continue;
                // 本文は取らない。投稿先だけを「どこで動いていたか」の手がかりにする (チャンネルは案件の単位でもある)
                var name = ChannelLabel(J.Get(m, "channel"));
                events.Add(new(ts, name, name));
            }
            page++;
        } while (page <= pages && page <= MaxPages);

        return new(Ev.SortByTs(events), pages > MaxPages);
    }
}
