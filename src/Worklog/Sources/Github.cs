using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Worklog.Logic;
using Worklog.Server;

namespace Worklog.Sources;

/// <summary>
/// GitHub のコミット (sources/github.ts)。PAT ではなく GitHub App のインストールで繋ぐ
/// (リポジトリを本人が選べる・発行の手順が要らない)。ログインの OAuth App とは別
/// </summary>
public sealed partial class GithubSource(Settings settings, HttpClient http, Credentials credentials, GithubApp app)
{
    /// <summary>リポジトリ数の上限。1 リポジトリ 1 要求なので青天井にはしない</summary>
    const int MaxRepos = 100;
    /// <summary>リポジトリごとのコミットのページ数の上限 (100 件/ページ)</summary>
    const int MaxCommitPages = 5;
    /// <summary>同時に叩くリポジトリ数。secondary rate limit を踏まない程度</summary>
    const int Concurrency = 6;

    string Api => settings.GithubApiBase;

    Task<HttpResponseMessage> GhFetch(string url, string token) =>
        SourceHttp.FetchWithRetry(http, () => Req.Get(url,
            ("Authorization", $"Bearer {token}"),
            ("Accept", "application/vnd.github+json"),
            ("User-Agent", "worklog"),
            ("X-GitHub-Api-Version", "2022-11-28")),
            new RetryOptions(SourceKind.Github) { IsRateLimited = RateLimited.StatusOrRemaining });

    /// <summary>
    /// インストールが読めるリポジトリ。since 以降に push されていないものは落とす
    /// (期間にコミットがあれば push はそれ以降に起きている)
    /// </summary>
    async Task<List<string>> ListRepos(string token, string? since)
    {
        var sinceMs = since is null ? double.NaN : JsDate.Parse(since);
        var names = new List<string>();
        for (var page = 1; names.Count < MaxRepos; page++)
        {
            using var res = await GhFetch($"{Api}/installation/repositories?per_page=100&page={page}", token);
            if (!res.IsSuccessStatusCode)
                throw new SourceError(SourceKind.Github, $"GitHub のリポジトリ一覧を取得できませんでした (HTTP {(int)res.StatusCode})。");
            var all = J.Arr(J.Get(await J.Read(res), "repositories"));
            foreach (var r in all)
            {
                var fullName = J.Str(J.Get(r, "full_name"));
                if (string.IsNullOrEmpty(fullName)) continue;
                var pushedAt = J.Str(J.Get(r, "pushed_at"));
                if (double.IsFinite(sinceMs) && !string.IsNullOrEmpty(pushedAt))
                {
                    var pushed = JsDate.Parse(pushedAt);
                    if (double.IsFinite(pushed) && pushed < sinceMs) continue;
                }
                names.Add(fullName);
            }
            if (all.Count < 100) break;
        }
        return [.. names.Take(MaxRepos)];
    }

    /// <summary>
    /// インストール後の保存。トークンを一度発行してみて、権限不足や伝播漏れを「保存できた」と誤表示しない
    /// </summary>
    public async Task<JsonObject> ConnectInstallation(string userId, string installationId, string login)
    {
        var id = installationId.Trim();
        if (!Digits().IsMatch(id)) throw new SourceError(SourceKind.Github, "インストール ID が不正です。");

        var token = await app.InstallationToken(Api, id);
        using var res = await GhFetch($"{Api}/installation/repositories?per_page=100", token);
        if (!res.IsSuccessStatusCode)
            throw new SourceError(SourceKind.Github, $"GitHub のリポジトリ一覧を取得できませんでした (HTTP {(int)res.StatusCode})。");
        var json = await J.Read(res);
        var repos = J.Arr(J.Get(json, "repositories"));
        var first = repos.Count > 0 ? repos[0] : null;

        var account = J.Str(J.Get(first, "owner", "login")) ?? J.Str(J.Get(first, "full_name"))?.Split('/')[0] ?? "";
        var meta = J.Obj(
            ("installationId", id),
            ("account", account),
            ("login", login),
            ("repositorySelection", J.Get(json, "repository_selection")?.DeepClone() ?? "selected"),
            ("repoCount", J.Get(json, "total_count")?.DeepClone() ?? repos.Count));

        // secret は暗号化前提の必須列。App では秘密鍵がサーバー側にあるのでインストール ID を入れる (単体では何もできない)
        credentials.Save(userId, SourceKind.Github, id, id, meta);
        return meta;
    }

    public List<CredentialMeta> List(string userId) => credentials.ListMeta(userId, SourceKind.Github);

    /// <summary>
    /// author date と committer date の両方を活動時刻にする。rebase・amend では
    /// 「書いた時刻」と「入れ直した時刻」のどちらも手を動かしていた瞬間なので
    /// </summary>
    async Task<List<SourceEvent>> RepoCommits(string fullName, string token, string login, string since, string until)
    {
        var output = new List<SourceEvent>();
        for (var page = 1; page <= MaxCommitPages; page++)
        {
            var url = $"{Api}/repos/{fullName}/commits?author={Js.EncodeURIComponent(login)}&since={since}&until={until}&per_page=100&page={page}";
            using var res = await GhFetch(url, token);

            // 空リポジトリは 409、権限の外れたリポジトリは 404。1 リポジトリの都合で月全体を落とさない
            if ((int)res.StatusCode is 409 or 404) return output;
            if (!res.IsSuccessStatusCode)
                throw new SourceError(SourceKind.Github, $"GitHub のコミット取得に失敗しました (HTTP {(int)res.StatusCode})。");

            var items = J.Arr(await J.Read(res));
            foreach (var it in items)
            {
                // コミットメッセージの 1 行目を見出しに。どのリポジトリかも添える
                var subject = Ev.CleanLabel(J.Get(it, "commit", "message"));
                var parts = fullName.Split('/');
                var repo = parts.Length > 1 ? parts[1] : fullName;
                var label = subject is not null ? $"{repo}: {subject}" : null;

                // 同じコミット内の重複は落とす (大半のコミットは 2 つの日時が同じ)
                var seconds = new List<double>();
                foreach (var iso in new[] { J.Str(J.Get(it, "commit", "author", "date")), J.Str(J.Get(it, "commit", "committer", "date")) })
                {
                    var ms = string.IsNullOrEmpty(iso) ? double.NaN : JsDate.Parse(iso);
                    if (double.IsFinite(ms) && !seconds.Contains(JsDate.Sec(ms))) seconds.Add(JsDate.Sec(ms));
                }
                foreach (var ts in seconds) output.Add(new(ts, label, repo));
            }
            if (items.Count < 100) break;
        }
        return output;
    }

    public async Task<List<SourceEvent>> Fetch(string userId, DateRange range, IReadOnlySet<string>? allowed = null)
    {
        var results = await credentials.ForEachConnection(userId, SourceKind.Github, cred => FetchOne(cred, range), allowed);
        return Ev.SortByTs(results.SelectMany(r => r));
    }

    async Task<List<SourceEvent>> FetchOne(StoredCredential cred, DateRange range)
    {
        var installationId = J.Str(cred.Meta["installationId"]);
        var login = J.Str(cred.Meta["login"]) ?? "";
        if (string.IsNullOrEmpty(installationId))
            throw new SourceError(SourceKind.Github, "GitHub の連携方式が変わりました。連携画面から接続し直してください。");

        // 月境界をまたぐ稼働を拾うため前後に余白を取る (集計側で当日に丸める)
        var since = $"{Dates.AddDays(range.Start, -2)}T00:00:00Z";
        var until = $"{Dates.AddDays(range.End, 2)}T23:59:59Z";

        var token = await app.InstallationToken(Api, installationId);
        // その期間に push されていないリポジトリは見に行かない
        var repos = await ListRepos(token, since);

        var events = new List<SourceEvent>();
        foreach (var r in await Pool.MapLimit(repos, Concurrency, (repo, _) => RepoCommits(repo, token, login, since, until))) events.AddRange(r);
        return Ev.SortByTs(events);
    }

    [GeneratedRegex(@"^[0-9]+\z")]
    private static partial Regex Digits();
}
