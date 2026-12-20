using System.Collections.Concurrent;
using System.Diagnostics;
using System.Globalization;
using System.Net;
using System.Text;
using System.Text.RegularExpressions;
using System.Web;
using Microsoft.Extensions.Logging.Abstractions;
using Worklog.Logic;
using Worklog.Sources;

namespace Worklog.Tests.Sources;

/// <summary>
/// Plane の呼ぶ回数・時間切れ・レート制限 (plane-fetch.test.ts)。
/// 本番で 1 か月の稼働表が Plane だけで 122 秒かかったので、スタブで呼んだ回数を数え、使い回しが効いていることを確かめる
/// </summary>
[TestClass]
[DoNotParallelize]
public sealed partial class PlaneFetchTests
{
    const string Me = "me-1";
    const string Other = "other-1";
    static readonly DateRange Oct = new("2026-10-01", "2026-10-31");
    static readonly PlaneConn Conn = new("conn-1", "plane_api_test", "https://plane.example.test", "ws", []);

    public TestContext TestContext { get; set; } = null!;

    sealed record FakeOptions
    {
        /// <summary>作業項目の数。全部が自分の担当で、10 月に更新されている</summary>
        public int Items { get; init; } = 10;
        /// <summary>10 月より前に更新が止まった作業項目の数</summary>
        public int StaleItems { get; init; }
        /// <summary>これを超える per_page を 400 で断る (古い版)</summary>
        public int MaxPerPage { get; init; } = 1000;
        /// <summary>作業時間の記録の応答。404 なら Community 版</summary>
        public int WorklogStatus { get; init; } = 404;
        /// <summary>活動・コメントの応答を遅らせる (ms)</summary>
        public int DelayMs { get; init; }
        /// <summary>本人の応答で枠を使い切ったことにし、このミリ秒後にリセットする</summary>
        public int? ResetInMs { get; init; }
        public int ExtraProjects { get; init; }
        public int NonMemberProjects { get; init; }
        public int ListDelayMs { get; init; }
    }

    /// <summary>Plane のスタブ。呼ばれた API の種類ごとの回数を数える</summary>
    sealed partial class FakePlane(FakeOptions o) : HttpMessageHandler
    {
        public ConcurrentDictionary<string, int> Counts { get; } = new();
        double resetAt;

        void Bump(string k) => Counts.AddOrUpdate(k, 1, (_, n) => n + 1);

        public int Count(string k) => Counts.GetValueOrDefault(k);

        public int Total => Counts.Values.Sum();

        static double Now() => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();

        static HttpResponseMessage Json(string body, int status = 200)
        {
            var res = new HttpResponseMessage((HttpStatusCode)status) { Content = new StringContent(body, Encoding.UTF8, "application/json") };
            res.Headers.TryAddWithoutValidation("x-ratelimit-remaining", "55");
            return res;
        }

        static string Q(string s) => $"\"{s}\"";

        static string Day(int d) => d.ToString("00", CultureInfo.InvariantCulture);

        List<string> Items() =>
        [
            .. Enumerable.Range(0, o.Items).Select(i =>
                // 新しい順に並べて返すので、番号が小さいほど新しい
                $"{{\"id\":{Q($"item-{i}")},\"name\":{Q($"件名 {i}")},\"sequence_id\":{i + 1},\"created_at\":\"2026-09-01T00:00:00Z\",\"updated_at\":\"2026-10-{Day(28 - i % 20)}T09:00:00Z\",\"created_by\":{Q(Other)},\"assignees\":[{Q(Me)}]}}"),
            .. Enumerable.Range(0, o.StaleItems).Select(i =>
                $"{{\"id\":{Q($"stale-{i}")},\"name\":{Q($"古い {i}")},\"sequence_id\":{1000 + i},\"created_at\":\"2026-01-01T00:00:00Z\",\"updated_at\":\"2026-08-01T00:00:00Z\",\"created_by\":{Q(Me)},\"assignees\":[]}}"),
        ];

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            var u = request.RequestUri!;
            var p = u.AbsolutePath;
            var q = HttpUtility.ParseQueryString(u.Query);
            var perPage = int.Parse(q["per_page"] ?? "100", CultureInfo.InvariantCulture);
            if (perPage > o.MaxPerPage)
            {
                Bump("400");
                return Json($"{{\"error\":\"Invalid per_page value. Cannot exceed {o.MaxPerPage}.\"}}", 400);
            }

            if (resetAt != 0 && Now() < resetAt)
            {
                Bump("429");
                return Json("{\"detail\":\"throttled\"}", 429);
            }
            if (p == "/api/v1/users/me/")
            {
                Bump("me");
                var res = Json($"{{\"id\":{Q(Me)}}}");
                if (o.ResetInMs is { } ms)
                {
                    resetAt = Math.Ceiling((Now() + ms) / 1000) * 1000;
                    res.Headers.Remove("x-ratelimit-remaining");
                    res.Headers.TryAddWithoutValidation("x-ratelimit-remaining", "0");
                    res.Headers.TryAddWithoutValidation("x-ratelimit-reset", (resetAt / 1000).ToString(CultureInfo.InvariantCulture));
                }
                return res;
            }
            if (p == "/api/v1/workspaces/ws/projects/")
            {
                Bump("projects");
                // is_member を返さない古い版と同じく、p1 には付けない
                var projects = new List<string> { "{\"id\":\"p1\",\"identifier\":\"WEB\",\"name\":\"Web\"}" };
                projects.AddRange(Enumerable.Range(0, o.ExtraProjects).Select(i => $"{{\"id\":\"x{i}\",\"identifier\":\"X{i}\",\"name\":\"X{i}\",\"is_member\":true}}"));
                projects.AddRange(Enumerable.Range(0, o.NonMemberProjects).Select(i => $"{{\"id\":\"n{i}\",\"identifier\":\"N{i}\",\"name\":\"N{i}\",\"is_member\":false}}"));
                return Json($"{{\"results\":[{string.Join(',', projects)}],\"next_page_results\":false}}");
            }
            if (OtherList().Match(p) is { Success: true } other)
            {
                Bump("list");
                if (o.ListDelayMs > 0) await Task.Delay(o.ListDelayMs, cancellationToken);
                if (other.Groups[1].Value.StartsWith('n')) return Json("{\"error\":\"forbidden\"}", 403);
                return Json("{\"results\":[],\"next_page_results\":false}");
            }
            if (p == "/api/v1/workspaces/ws/projects/p1/work-items/")
            {
                Bump("list");
                if (o.ListDelayMs > 0) await Task.Delay(o.ListDelayMs, cancellationToken);
                var offset = int.Parse((q["cursor"] ?? $"{perPage}:0:0").Split(':')[1], CultureInfo.InvariantCulture);
                var list = Items();
                var page = list.Skip(offset * perPage).Take(perPage);
                var more = (offset + 1) * perPage < list.Count;
                return Json($"{{\"results\":[{string.Join(',', page)}],\"next_page_results\":{(more ? "true" : "false")},\"next_cursor\":\"{perPage}:{offset + 1}:0\"}}");
            }
            if (ItemSub().Match(p) is { Success: true } m)
            {
                var (id, kind) = (m.Groups[1].Value, m.Groups[2].Value);
                Bump(kind);
                if (kind == "worklogs")
                {
                    if (o.WorklogStatus != 200) return Json("{\"error\":\"Page not found\"}", o.WorklogStatus);
                    return Json($"[{{\"logged_by\":{Q(Me)},\"created_at\":\"2026-10-15T10:00:00Z\"}}]");
                }
                if (o.DelayMs > 0) await Task.Delay(o.DelayMs, cancellationToken);
                var n = int.Parse(id.Split('-')[1], CultureInfo.InvariantCulture);
                // 自分の操作が 1 件、他人の操作が 1 件、期間より前の自分の操作が 1 件
                return Json($"{{\"results\":[{{\"actor\":{Q(Me)},\"created_at\":\"2026-10-{Day(10 + n % 15)}T0{(kind == "activities" ? 1 : 2)}:00:00Z\"}},{{\"actor\":{Q(Other)},\"created_at\":\"2026-10-05T00:00:00Z\"}},{{\"actor\":{Q(Me)},\"created_at\":\"2026-09-01T00:00:00Z\"}}],\"next_page_results\":false}}");
            }
            Bump("unknown");
            return Json("{\"error\":\"Page not found\"}", 404);
        }

        [GeneratedRegex("^/api/v1/workspaces/ws/projects/([xn][0-9]+)/work-items/$")]
        private static partial Regex OtherList();

        [GeneratedRegex("/work-items/([^/]+)/(activities|comments|worklogs)/$")]
        private static partial Regex ItemSub();
    }

    static (PlaneFetcher Fetcher, FakePlane Fake, HttpClient Http) Setup(FakeOptions? o = null)
    {
        var fake = new FakePlane(o ?? new());
        var http = new HttpClient(fake);
        return (new PlaneFetcher(http, NullLogger<PlaneFetcher>.Instance), fake, http);
    }

    [TestMethod]
    public async Task 作業時間の記録が無い版では同時に走っていても確かめるのは1回だけ()
    {
        var (f, fake, http) = Setup(new() { Items = 10 });
        using var _ = http;
        var r = await f.FetchConnections([Conn], Oct);

        Assert.IsNull(r.Pending);
        // 自分の操作 (活動 1・コメント 1) × 10 件。他人の操作と期間より前の操作は入らない
        Assert.HasCount(20, r.Events);
        Assert.AreEqual(1, fake.Count("worklogs"));
        Assert.AreEqual(10, fake.Count("activities"));
        Assert.AreEqual(10, fake.Count("comments"));
        // 本人・プロジェクト・一覧 (1 ページ)・作業時間の確かめ・活動とコメント
        Assert.AreEqual(1 + 1 + 1 + 1 + 20, fake.Total);
    }

    [TestMethod]
    public async Task 二回目の生成は作業時間の記録も活動とコメントも呼ばない()
    {
        var (f, fake, http) = Setup(new() { Items = 10 });
        using var _ = http;
        var first = await f.FetchConnections([Conn], Oct);
        fake.Counts.Clear();

        var second = await f.FetchConnections([Conn], Oct);
        Assert.AreSequenceEqual(Sorted(first.Events), Sorted(second.Events));
        // 本人の ID も、読み終えたばかりの一覧も使い回す。何も呼ばない
        Assert.AreEqual(0, fake.Total);
    }

    [TestMethod]
    public async Task 十月を取ったあとに九月を作ると重なる作業項目は取り直さない()
    {
        // 作業項目は全部 9 月 1 日に作られ 10 月に更新されたので、9 月の一覧にも出る
        var (f, fake, http) = Setup(new() { Items = 10 });
        using var _ = http;
        var oct = await f.FetchConnections([Conn], Oct);
        Assert.HasCount(20, oct.Events);
        fake.Counts.Clear();

        var sep = await f.FetchConnections([Conn], new("2026-09-01", "2026-09-30"));
        Assert.AreEqual(0, fake.Count("activities"));
        Assert.AreEqual(0, fake.Count("comments"));
        // 9 月 1 日の自分の操作 (活動とコメントに 1 件ずつ) は、10 月を取ったときに覚えている
        Assert.HasCount(20, sep.Events);
        Assert.IsNull(sep.Pending);
    }

    [TestMethod]
    public async Task 参加していないプロジェクトの作業項目は呼ばない()
    {
        var (f, fake, http) = Setup(new() { Items = 3, ExtraProjects = 1, NonMemberProjects = 4 });
        using var _ = http;
        var r = await f.FetchConnections([Conn], Oct);
        Assert.HasCount(6, r.Events);
        // p1 と、参加している x0 だけ
        Assert.AreEqual(2, fake.Count("list"));
    }

    [TestMethod]
    public async Task プロジェクトごとの一覧は並べて投げる()
    {
        var (f, fake, http) = Setup(new() { Items = 3, ExtraProjects = 5, ListDelayMs = 200 });
        using var _ = http;
        var sw = Stopwatch.StartNew();
        await f.FetchConnections([Conn], Oct);
        Assert.AreEqual(6, fake.Count("list"));
        // 1 つずつなら 6 × 200ms。同時は 4 本までなので 2 回ぶん
        Assert.IsLessThan(800, sw.ElapsedMilliseconds);
    }

    [TestMethod]
    public async Task 長い期間で取ったものはその中の短い期間に使い回せる()
    {
        var (f, fake, http) = Setup(new() { Items = 10 });
        using var _ = http;
        await f.FetchConnections([Conn], Oct);
        fake.Counts.Clear();

        var week = await f.FetchConnections([Conn], new("2026-10-20", "2026-10-26"));
        Assert.AreEqual(0, fake.Count("activities"));
        Assert.AreEqual(0, fake.Count("comments"));
        Assert.IsGreaterThan(0, week.Events.Count);
        Assert.IsLessThan(20, week.Events.Count);
    }

    /// <summary>並べて取ると同じ時刻の並びは終わった順になるので、見出しでも並べてから比べる</summary>
    static List<SourceEvent> Sorted(List<SourceEvent> events) => [.. events.OrderBy(e => e.Ts).ThenBy(e => e.Label, StringComparer.Ordinal)];

    [TestMethod]
    public async Task 同じ期間の生成が並んでも作業項目ごとの取得は1回ずつ()
    {
        var (f, fake, http) = Setup(new() { Items = 10 });
        using var _ = http;
        var results = await Task.WhenAll(f.FetchConnections([Conn], Oct), f.FetchConnections([Conn], Oct));
        Assert.AreSequenceEqual(Sorted(results[0].Events), Sorted(results[1].Events));
        Assert.AreEqual(10, fake.Count("activities"));
        Assert.AreEqual(10, fake.Count("comments"));
        Assert.AreEqual(1, fake.Count("worklogs"));
    }

    [TestMethod]
    public async Task 期間より前に更新が止まった作業項目は見ない()
    {
        var (f, fake, http) = Setup(new() { Items = 5, StaleItems = 50 });
        using var _ = http;
        await f.FetchConnections([Conn], Oct);
        Assert.AreEqual(5, fake.Count("activities"));
        Assert.AreEqual(5, fake.Count("comments"));
    }

    [TestMethod]
    public async Task 一覧は1ページ1000件で読む()
    {
        var (f, fake, http) = Setup(new() { Items = 250 });
        using var _ = http;
        await f.FetchConnections([Conn], Oct);
        Assert.AreEqual(1, fake.Count("list"));
        // 上限 (MaxItems) までしか見ない
        Assert.AreEqual(100, fake.Count("activities"));
    }

    [TestMethod]
    public async Task per_pageが100までの古い版では1回断られたら100で読み直し以後は100で頼む()
    {
        var (f, fake, http) = Setup(new() { Items = 150, MaxPerPage = 100 });
        using var _ = http;
        var r = await f.FetchConnections([Conn], Oct);
        Assert.HasCount(200, r.Events);
        // プロジェクト一覧で 1 回断られ、そこで落とす。作業項目の一覧は最初から 100 で 2 ページ
        Assert.AreEqual(1, fake.Count("400"));
        Assert.AreEqual(2, fake.Count("list"));
    }

    [TestMethod]
    public async Task 作業時間の記録がある版では作業項目ごとに取り込む()
    {
        var (f, fake, http) = Setup(new() { Items = 3, WorklogStatus = 200 });
        using var _ = http;
        var r = await f.FetchConnections([Conn], Oct);
        Assert.AreEqual(3, fake.Count("worklogs"));
        Assert.HasCount(9, r.Events);
    }

    [TestMethod]
    public async Task 時間内に取れた分だけ返し残りは裏で取り続けて次の生成で使う()
    {
        var (f, fake, http) = Setup(new() { Items = 20, DelayMs = 60 });
        using var _ = http;
        var partial = await f.FetchConnections([Conn], Oct, 100);

        Assert.IsNotNull(partial.Pending);
        Assert.AreEqual(20, partial.Pending.Total);
        Assert.IsLessThan(20, partial.Pending.Done);
        Assert.HasCount(partial.Pending.Done * 2, partial.Events);

        // 裏の取得が終わるのを待つ (4 本並びで 20 件 × 60ms ÷ 4 ≒ 300ms)
        await Task.Delay(800, TestContext.CancellationToken);
        fake.Counts.Clear();
        var full = await f.FetchConnections([Conn], Oct, 5_000);
        Assert.IsNull(full.Pending);
        Assert.HasCount(40, full.Events);
        Assert.AreEqual(0, fake.Count("activities"));
    }

    [TestMethod]
    public async Task 残りが0ならResetが窓より早いときはResetまで待って続ける()
    {
        var (f, fake, http) = Setup(new() { Items = 3, ResetInMs = 500 });
        using var _ = http;
        var sw = Stopwatch.StartNew();
        var r = await f.FetchConnections([Conn], Oct);
        Assert.IsNull(r.Pending);
        Assert.HasCount(6, r.Events);
        Assert.AreEqual(0, fake.Count("429"));
        // 窓 (60 秒) の終わりまでは待たない
        Assert.IsLessThan(5_000, sw.ElapsedMilliseconds);
    }

    static HttpResponseMessage Left(int n)
    {
        var res = new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent("{}") };
        res.Headers.TryAddWithoutValidation("x-ratelimit-remaining", n.ToString(CultureInfo.InvariantCulture));
        res.Headers.TryAddWithoutValidation("x-ratelimit-reset", (DateTimeOffset.UtcNow.ToUnixTimeSeconds() + 61).ToString(CultureInfo.InvariantCulture));
        return res;
    }

    [TestMethod]
    public async Task 枠を使い切ったら同時に待つ数本でも窓が空いた分しか送らない()
    {
        // 窓を 300ms にした Plane。毎回「残り 0」と答える
        const int window = 300;
        var limiter = new PlaneRateLimiter(window);
        var sent = new ConcurrentQueue<long>();
        async Task Call()
        {
            // 一覧 (priority) は残りの最後の 1 つまで使える。窓の数え方だけを見る
            await limiter.Acquire(true);
            sent.Enqueue(DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
            using var res = Left(0);
            limiter.Release(res, true);
        }

        await Call();
        await Task.WhenAll(Call(), Call(), Call(), Call());

        var times = sent.Order().ToList();
        Assert.HasCount(5, times);
        // どの 2 本も窓の長さ以上あく (窓の中に 1 本だけ)
        for (var i = 1; i < times.Count; i++) Assert.IsGreaterThanOrEqualTo(window - 5, times[i] - times[i - 1]);
    }

    [TestMethod]
    public async Task 裏の取得は最後の数回ぶんを残し一覧はそこを待たずに通る()
    {
        var limiter = new PlaneRateLimiter();
        // 裏の取得が窓を使い、残りが 3 になった
        await limiter.Acquire(false);
        using (var res = Left(3)) limiter.Release(res, false);

        // 裏の取得が同時の数 (4 本) をそろって握ったまま、枠を待って眠る
        var background = 0;
        var bg = Enumerable.Range(0, 4).Select(async _ =>
        {
            await limiter.Acquire(false);
            Interlocked.Increment(ref background);
        }).ToList();
        await Task.Delay(20, TestContext.CancellationToken);

        var sw = Stopwatch.StartNew();
        await limiter.Acquire(true);
        Assert.IsLessThan(100, sw.ElapsedMilliseconds);
        await Task.Delay(50, TestContext.CancellationToken);
        Assert.AreEqual(0, Volatile.Read(ref background));

        // 枠が戻ったら (応答のヘッダ)、裏の取得も続く
        using (var res = Left(10)) limiter.Release(res, true);
        await Task.WhenAll(bg);
        Assert.AreEqual(4, Volatile.Read(ref background));
    }
}
