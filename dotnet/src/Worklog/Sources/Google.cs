using System.Text;
using System.Text.Json.Nodes;
using Worklog.Logic;
using Worklog.Server;

namespace Worklog.Sources;

/// <summary>
/// Google ドライブの活動時刻 (sources/google.ts)。資料を書く仕事の稼働はコミットにもチャットにも出ないので、そこを埋める。
/// 階層 (マイドライブ・共有ドライブ) 単位でまとめて引き、自分の操作だけ残す (ファイル単位では 1 分を超えた)
/// </summary>
public sealed class GoogleSource(HttpClient http, Credentials credentials, GoogleOAuth oauth)
{
    /// <summary>共有ドライブをいくつまで見るか (一覧 API は中身を読めるスコープが要るので、最近触ったファイルから拾う)</summary>
    const int MaxSharedDrives = 3;
    /// <summary>共有ドライブの ID を拾うために読むファイル一覧のページ数</summary>
    const int MaxDiscoveryPages = 2;
    /// <summary>1 つの階層あたりの活動記録のページ数</summary>
    const int MaxActivityPages = 8;
    /// <summary>1 接続あたりの打ち切り時間。共有ドライブには組織全員の操作が入り、API で人を絞れない</summary>
    const int DeadlineMs = 20_000;

    async Task<JsonNode?> Call(string url, string accessToken, string? jsonBody = null)
    {
        using var res = await SourceHttp.FetchWithRetry(http, () => jsonBody is null
                ? Req.Get(url, ("Authorization", $"Bearer {accessToken}"))
                : Req.Make(HttpMethod.Post, url, new StringContent(jsonBody, Encoding.UTF8, "application/json"), ("Authorization", $"Bearer {accessToken}")),
            new RetryOptions(SourceKind.Google) { IsRateLimited = RateLimited.StatusOrRemaining });
        await SourceHttp.EnsureOk(res, SourceKind.Google, "Google Drive API", "Google の連携が無効です。連携画面から繋ぎ直してください。");
        return await J.Read(res);
    }

    public async Task<JsonObject> Connect(string userId, GoogleTokens tokens)
    {
        if (string.IsNullOrEmpty(tokens.RefreshToken)) throw new SourceError(SourceKind.Google, "Google のリフレッシュトークンを取得できませんでした。");
        var account = await oauth.FetchAccount(tokens.AccessToken);
        var meta = J.Obj(("sub", account.Sub), ("email", account.Email));
        credentials.Save(userId, SourceKind.Google, account.Sub, tokens.RefreshToken, meta);
        return meta;
    }

    public List<CredentialMeta> List(string userId) => credentials.ListMeta(userId, SourceKind.Google);

    /// <summary>最近自分が触ったファイルから共有ドライブの ID を拾う (modifiedByMeTime の降順なので先頭が今使っているもの)</summary>
    async Task<List<string>> SharedDriveIds(string accessToken)
    {
        var ids = new List<string>();
        string? pageToken = null;
        for (var page = 0; page < MaxDiscoveryPages; page++)
        {
            var ps = new List<KeyValuePair<string, string>>
            {
                new("q", "trashed = false"),
                new("fields", "nextPageToken, files(driveId)"),
                new("orderBy", "modifiedByMeTime desc"),
                new("pageSize", "100"),
                new("corpora", "allDrives"),
                new("includeItemsFromAllDrives", "true"),
                new("supportsAllDrives", "true"),
            };
            if (!string.IsNullOrEmpty(pageToken)) ps.Add(new("pageToken", pageToken));

            var json = await Call($"{oauth.DriveApiBase}/drive/v3/files?{Js.FormEncode(ps)}", accessToken);
            foreach (var f in J.Arr(J.Get(json, "files")))
                if (J.Truthy(J.Get(f, "driveId")) && J.ToStr(J.Get(f, "driveId")) is var id && !ids.Contains(id)) ids.Add(id);
            pageToken = J.Truthy(J.Get(json, "nextPageToken")) ? J.ToStr(J.Get(json, "nextPageToken")) : null;
            if (pageToken is null || ids.Count >= MaxSharedDrives) break;
        }
        return [.. ids.Take(MaxSharedDrives)];
    }

    /// <summary>
    /// 本人の活動か。実データでは isCurrentUser は付かず personName (people/&lt;sub&gt;) だけが返るので両方見る
    /// </summary>
    static bool IsMine(JsonNode? a, string sub) =>
        J.Arr(J.Get(a, "actors")).Any(actor =>
            J.IsTrue(J.Get(actor, "user", "knownUser", "isCurrentUser")) ||
            J.Str(J.Get(actor, "user", "knownUser", "personName")) == $"people/{sub}");

    /// <summary>活動 1 件の時刻。まとめられた編集は期間で返るので開始と終了の両方を使う (間を休憩に食わせない)</summary>
    static List<double> TimesOf(JsonNode? a)
    {
        var seconds = new List<double>();
        foreach (var iso in new[] { J.Get(a, "timestamp"), J.Get(a, "timeRange", "startTime"), J.Get(a, "timeRange", "endTime") })
        {
            if (J.Str(iso) is null) continue;
            var ms = JsDate.Parse(iso);
            if (double.IsFinite(ms) && !seconds.Contains(JsDate.Sec(ms))) seconds.Add(JsDate.Sec(ms));
        }
        return seconds;
    }

    /// <summary>階層ひとつ分の活動を読む</summary>
    async Task<List<SourceEvent>> ScanAncestor(string accessToken, string ancestorName, string group, string filter, string sub, (double From, double To) range, double deadline)
    {
        var output = new List<SourceEvent>();
        string? pageToken = null;
        for (var page = 0; page < MaxActivityPages; page++)
        {
            if (JsDate.Now() > deadline) break;

            var body = J.Obj(("ancestorName", ancestorName), ("filter", filter), ("pageSize", 100), ("pageToken", pageToken));
            var json = await Call($"{oauth.DriveActivityApiBase}/v2/activity:query", accessToken, J.Stringify(body));

            foreach (var a in J.Arr(J.Get(json, "activities")))
            {
                if (!IsMine(a, sub)) continue;
                var target = J.Arr(J.Get(a, "targets")).FirstOrDefault(t => J.Truthy(J.Get(t, "driveItem", "title")));
                var title = Ev.CleanLabel(J.Get(target, "driveItem", "title"));
                foreach (var ts in TimesOf(a))
                {
                    if (ts < range.From || ts > range.To) continue;
                    // ファイルが作業の単位。名前が取れないときだけ階層に落とす
                    output.Add(new(ts, title, title ?? group));
                }
            }

            pageToken = J.Truthy(J.Get(json, "nextPageToken")) ? J.ToStr(J.Get(json, "nextPageToken")) : null;
            if (pageToken is null) break;
        }
        return output;
    }

    public async Task<List<SourceEvent>> Fetch(string userId, DateRange range, IReadOnlySet<string>? allowed = null)
    {
        var results = await credentials.ForEachConnection(userId, SourceKind.Google, cred => FetchOne(cred, range), allowed);
        return Ev.SortByTs(results.SelectMany(r => r));
    }

    async Task<List<SourceEvent>> FetchOne(StoredCredential cred, DateRange period)
    {
        // リフレッシュトークンはローテーションしないので保存し直さない。失効は GoogleReauthRequired で画面に出る
        var accessToken = await oauth.RefreshAccessToken(cred.Secret);
        var deadline = JsDate.Now() + DeadlineMs;

        // 稼働日の境界とタイムゾーンの分だけ前後に広げて取り、絞り込みは集計側に任せる
        var from = $"{Dates.AddDays(period.Start, -2)}T00:00:00Z";
        var to = $"{Dates.AddDays(period.End, 2)}T23:59:59Z";
        var range = (JsDate.Parse(from) / 1000, JsDate.Parse(to) / 1000);
        var filter = $"time >= \"{from}\" AND time <= \"{to}\"";

        // マイドライブは必ず見る。共有ドライブは拾えた分だけ (名前は取れないので階層の別を見出しに)
        var ancestors = new List<(string Name, string Group)> { ("items/root", "マイドライブ") };
        try
        {
            foreach (var id in await SharedDriveIds(accessToken)) ancestors.Add(($"items/{id}", "共有ドライブ"));
        }
#pragma warning disable CA1031 // 共有ドライブの探索に失敗しても、マイドライブの分は返す
        catch (Exception)
#pragma warning restore CA1031
        {
        }

        var events = new List<SourceEvent>();
        foreach (var (name, group) in ancestors)
            events.AddRange(await ScanAncestor(accessToken, name, group, filter, J.ToStr(cred.Meta["sub"]), range, deadline));
        return Ev.SortByTs(events);
    }
}
