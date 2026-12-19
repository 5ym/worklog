using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Worklog.Logic;
using Worklog.Server;

namespace Worklog.Sources;

/// <summary>取得に要るぶんだけの Plane の接続 (保存形式に依存させない)</summary>
/// <param name="BaseUrl">インスタンスのオリジン (API は {BaseUrl}/api/v1/)</param>
/// <param name="Workspace">ワークスペースの slug</param>
/// <param name="Projects">プロジェクト識別子 (WEB など) での絞り込み (任意)</param>
public sealed record PlaneConn(string Id, string Secret, string BaseUrl, string Workspace, IReadOnlyList<string> Projects);

/// <summary>時間切れで途中までのとき、見終えた数と全体</summary>
public sealed record SourcePending(int Done, int Total);

/// <summary>Plane の取得の結果。全部取れたら Pending は null</summary>
public sealed record PlaneFetch(List<SourceEvent> Events, SourcePending? Pending);

/// <summary>
/// API キーごとのレート制限と同時実行数 (plane-fetch.ts の RateLimiter)。Plane は直近 60 秒の呼び出し数で数えるので、
/// 自分が送った時刻を覚えておき、一番古いものが窓を出た時点で次を送る。一覧 (priority) と裏の取得で同時の数を分ける
/// </summary>
public sealed class PlaneRateLimiter(int windowMs = PlaneRateLimiter.WindowMs)
{
    /// <summary>同時に投げる数 (API キーごと)。枠を超える分は増やしても速くならない</summary>
    public const int Concurrency = 4;
    /// <summary>裏の取得が残しておく枠。一覧がすぐ通るぶん (本番 2026-11-21 に一覧まで 80 秒待った)</summary>
    const int Headroom = 3;
    /// <summary>レート制限の窓</summary>
    public const int WindowMs = 60_000;
    /// <summary>窓から出たと見なすまでの余裕 (サーバーは届いた時刻で数える)</summary>
    const int WindowMarginMs = 1_000;

    sealed class Lane
    {
        public int Active;
        public readonly Queue<TaskCompletionSource> Waiters = new();
    }

    readonly object gate = new();
    double remaining = double.PositiveInfinity;
    double resetAt;
    /// <summary>Reset を過ぎて 1 回だけ試した、その Reset の時刻</summary>
    double probedReset;
    /// <summary>自分が送った時刻 (古い順)。窓の中のものだけ</summary>
    readonly Queue<double> sent = new();
    int inflight;
    readonly Lane background = new();
    readonly Lane priorityLane = new();
    /// <summary>枠を待って眠っているもの。応答で枠が戻ったら起こす</summary>
    readonly HashSet<Action> sleepers = [];
    /// <summary>枠を待っている一覧の数。これが残っている間、裏の取得は枠を取らない</summary>
    int priorityWaiting;
    long waitedMs;

    /// <summary>枠が空くのを待った合計 (ms)。生成の内訳に出す</summary>
    public long WaitedMs => Interlocked.Read(ref waitedMs);

    static double Now() => JsDate.Now();

    public async Task Acquire(bool priority)
    {
        var lane = priority ? priorityLane : background;
        Task? wait = null;
        lock (gate)
        {
            if (lane.Active < Concurrency) lane.Active++;
            else
            {
                // 空いた枠は Release から直接手渡しされる
                var tcs = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
                lane.Waiters.Enqueue(tcs);
                wait = tcs.Task;
            }
        }
        if (wait is not null) await wait;
        if (!priority)
        {
            await Reserve(false);
            return;
        }
        lock (gate) priorityWaiting++;
        try
        {
            await Reserve(true);
        }
        finally
        {
            lock (gate)
            {
                priorityWaiting--;
                // 一覧が通ったら、譲って待っていた裏の取得を起こす
                if (priorityWaiting == 0) WakeAll();
            }
        }
    }

    void WakeAll()
    {
        foreach (var wake in sleepers.ToArray()) wake();
    }

    /// <summary>Acquire と同じ priority で呼ぶ</summary>
    public void Release(HttpResponseMessage? res, bool priority)
    {
        TaskCompletionSource? next;
        lock (gate)
        {
            inflight--;
            if (res is not null) Observe(res);
            var lane = priority ? priorityLane : background;
            if (!lane.Waiters.TryDequeue(out next)) lane.Active--;
        }
        next?.TrySetResult();
    }

    /// <summary>ms だけ眠る。その間に応答で枠が戻ったら早めに起きる (gate の中で呼ぶ)</summary>
    Task Nap(double ms)
    {
        var tcs = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        Timer? timer = null;
        Action? wake = null;
        wake = () =>
        {
            lock (gate) sleepers.Remove(wake!);
            timer?.Dispose();
            tcs.TrySetResult();
        };
        sleepers.Add(wake);
        timer = new Timer(_ => wake(), null, (long)Math.Max(0, ms), Timeout.Infinite);
        return tcs.Task;
    }

    void TrimSent(double now)
    {
        while (sent.TryPeek(out var first) && first + windowMs <= now) sent.Dequeue();
    }

    /// <summary>枠を 1 つ取って送った時刻を覚える (gate の中で呼ぶ)</summary>
    void Take()
    {
        remaining--;
        inflight++;
        var t = Now();
        TrimSent(t);
        sent.Enqueue(t);
    }

    /// <summary>一覧は残りが 1 つでもあれば通る。裏の取得は Headroom を残し、一覧が待っている間は譲る</summary>
    async Task Reserve(bool priority)
    {
        var floor = priority ? 0 : Headroom;
        bool Blocked() => remaining <= floor || (!priority && priorityWaiting > 0);
        var first = true;
        for (; ; )
        {
            Task nap;
            double now;
            lock (gate)
            {
                if (!first)
                {
                    // 窓から出た分だけ枠が戻る。窓が空いていないのに足さない (何本も同時に起きても送りすぎない)
                    var after = Now();
                    while (sent.TryPeek(out var head) && head + windowMs <= after)
                    {
                        sent.Dequeue();
                        remaining++;
                    }
                    // Reset を過ぎたらサーバーは数え直している。1 本だけ試し、応答で合わせる
                    if (remaining <= floor && resetAt != 0 && resetAt <= after && probedReset != resetAt)
                    {
                        probedReset = resetAt;
                        remaining = floor + 1;
                    }
                }
                first = false;
                if (!Blocked())
                {
                    Take();
                    return;
                }
                now = Now();
                // 窓の終わりと Reset の早いほうまで待つ (ふつうは窓のほうが早い)
                var windowEnd = sent.TryPeek(out var oldest) ? oldest + windowMs + WindowMarginMs : double.PositiveInfinity;
                var resetEnd = resetAt > now ? resetAt : double.PositiveInfinity;
                // 残りはあって一覧に譲っているだけなら、一覧が通ったところで起こされる (念のため 1 秒で見直す)
                var until = remaining > floor ? now + 1_000 : Math.Min(windowEnd, resetEnd);
                // どちらも分からない (誰かが試している最中) なら、その応答を待つ
                nap = Nap(double.IsFinite(until) ? Math.Max(0, until - now) : 1_000);
            }
            await nap;
            Interlocked.Add(ref waitedMs, (long)(Now() - now));
            lock (gate)
            {
                if (!Blocked())
                {
                    Take();
                    return;
                }
            }
        }
    }

    /// <summary>応答のヘッダで残りを合わせる。まだ応答を待っている自分の分は差し引く (gate の中で呼ぶ)</summary>
    void Observe(HttpResponseMessage res)
    {
        var remainingHeader = SourceHttp.Header(res, "x-ratelimit-remaining");
        var r = JsNumber.Parse(remainingHeader);
        if (remainingHeader is not null && double.IsFinite(r))
        {
            remaining = r - inflight;
            // サーバーの数はすでに窓を出たものを除いている。手元でも除き、あとで二重に戻さない
            TrimSent(Now());
        }
        // Plane はリセットの時刻を UTC の epoch 秒で返す
        var reset = JsNumber.Parse(SourceHttp.Header(res, "x-ratelimit-reset"));
        if (double.IsFinite(reset) && reset > 0) resetAt = reset * 1000;
        if (remaining > 0) WakeAll();
    }
}

/// <summary>1 回の生成で呼んだ回数 (種類ごと) と 429 で待った回数</summary>
public sealed partial class PlaneTally
{
    readonly object gate = new();
    readonly OrderedDictionary<string, int> byKind = [];
    int throttled;

    public IReadOnlyDictionary<string, int> ByKind
    {
        get { lock (gate) return new Dictionary<string, int>(byKind); }
    }

    public int Throttled => Volatile.Read(ref throttled);

    public int Calls
    {
        get { lock (gate) return byKind.Values.Sum(); }
    }

    public void Throttle() => Interlocked.Increment(ref throttled);

    public void Count(string path)
    {
        var m = KindOf().Match(path);
        var kind = m.Success ? m.Groups[1].Value : ItemsList().IsMatch(path) ? "items" : path.StartsWith("/users/", StringComparison.Ordinal) ? "me" : "projects";
        lock (gate) byKind[kind] = byKind.GetValueOrDefault(kind) + 1;
    }

    static readonly Dictionary<string, string> Names = new()
    {
        ["me"] = "本人",
        ["projects"] = "プロジェクト",
        ["items"] = "一覧",
        ["activities"] = "活動",
        ["comments"] = "コメント",
        ["worklogs"] = "作業時間",
    };

    public override string ToString()
    {
        List<string> parts;
        lock (gate) parts = [.. byKind.Select(kv => $"{Names.GetValueOrDefault(kv.Key) ?? kv.Key} {kv.Value}")];
        return $"{Calls} 回（{string.Join('・', parts)}）" + (Throttled > 0 ? $" 429 {Throttled} 回" : "");
    }

    [GeneratedRegex("/(activities|comments|worklogs)/")]
    private static partial Regex KindOf();

    [GeneratedRegex(@"/(work-items|issues)/\?")]
    private static partial Regex ItemsList();
}

/// <summary>Plane の応答。optional に入っている状態は例外にせず Missing に入れる</summary>
public readonly record struct PlaneResponse(JsonNode? Body, int? Missing);

/// <summary>一覧を読んだ結果。Complete なら最後のページまで読めた</summary>
public sealed record PlaneCollected(List<JsonNode?> Items, bool Complete, int? Missing)
{
    /// <summary>取れなかったら空として扱う</summary>
    public List<JsonNode?> ItemsOrEmpty => Missing is null ? Items : [];
}

/// <summary>1 つの作業項目について覚えておくもの。本文も件名も持たず、自分の操作の時刻だけ</summary>
/// <param name="UpdatedMs">取ったときの作業項目の updated_at</param>
/// <param name="FromMs">この時刻より新しい操作は全部取れている。最後のページまで読めたら -∞</param>
/// <param name="FetchedMs">取りに行った時刻。これより前の操作は全部取れている</param>
/// <param name="Mine">自分の操作の時刻 (ms)</param>
public sealed record PlaneCached(double UpdatedMs, double FromMs, double FetchedMs, IReadOnlyList<double> Mine);

/// <summary>見に行く作業項目</summary>
public sealed record PlaneTarget(string ProjectId, string ItemId, double UpdatedMs, string? Label, string? Group);

/// <summary>期間ごとの作業項目の一覧。読んでいる最中の生成が並んでも引くのは 1 回</summary>
public sealed class PlaneListCache
{
    public required Task<List<PlaneTarget>> Targets { get; init; }
    /// <summary>取得を終えた時刻 (それまでは ∞)</summary>
    public double At { get; set; } = double.PositiveInfinity;
    /// <summary>この一覧で始めた取得が続いているか</summary>
    public bool Running { get; set; } = true;
    /// <summary>一覧を読み始めた時刻 (取得が固まっても古い一覧を使い続けない)</summary>
    public double StartedAt { get; init; }
}

/// <summary>
/// 1 接続ぶんの API 呼び出しと、その接続で覚えておくもの (plane-fetch.ts の PlaneClient)。
/// プロセスの中だけに持つ。DB に入れると「記録は保存しない」の線に近づく
/// </summary>
public sealed class PlaneClient(HttpClient http, string baseUrl, string apiKey, PlaneRateLimiter limiter)
{
    const int MaxPages = 10;
    /// <summary>1 ページの件数。今の Plane は 1000 まで受ける。古い版が 400 を返したら 100 に落とす</summary>
    const int BigPage = 1000;
    const int SmallPage = 100;
    /// <summary>今を含む期間で、更新日時が変わっていなければ使い回す時間 (コメントは updated_at を変えない)</summary>
    const double FreshMs = 10 * 60_000;
    /// <summary>時計のずれの余裕。取った時刻より少し前に終わる期間だけを「過去」と見なす</summary>
    const double ClockMarginMs = 5 * 60_000;
    /// <summary>本人の ID を使い回す時間 (保存はしない)</summary>
    const double MeTtlMs = 60 * 60_000;
    /// <summary>作業時間の記録が「無い」と分かったあと、もう一度確かめるまでの時間</summary>
    const double WorklogRecheckMs = 24 * 60 * 60_000;
    /// <summary>1 接続で覚えておく作業項目の数</summary>
    const int MaxCachedItems = 5_000;
    /// <summary>作業時間の記録が無いことを表す応答 (Community 版には API 自体が無い)</summary>
    static readonly int[] WorklogUnavailable = [400, 402, 403, 404];

    /// <summary>この接続の状態を触るときの鍵</summary>
    public object Gate { get; } = new();
    public PlaneRateLimiter Limiter => limiter;

    /// <summary>作業項目の一覧のパス。古い版には /work-items/ が無く /issues/ だけがある</summary>
    public string ItemsPath
    {
        get { lock (Gate) return itemsPath; }
        set { lock (Gate) itemsPath = value; }
    }

    string itemsPath = "work-items";
    int perPage = BigPage;
    (string State, double At) worklogs = ("unknown", 0);
    Task? probing;
    (string Id, double At)? myId;
    readonly OrderedDictionary<string, PlaneCached> cache = [];
    readonly Dictionary<string, (double FromMs, Task<PlaneCached> Job)> pending = [];
    int calls;

    /// <summary>期間ごとの作業項目の一覧。Gate の中で触る</summary>
    public Dictionary<string, PlaneListCache> Lists { get; } = [];

    /// <summary>呼んだ回数 (試験用。生成ごとの内訳は PlaneTally)</summary>
    public int Calls => Volatile.Read(ref calls);

    static double Now() => JsDate.Now();

    /// <summary>ms(iso)。無ければ NaN</summary>
    internal static double Ms(JsonNode? iso) => J.Truthy(iso) ? JsDate.Parse(iso) : double.NaN;

    /// <summary>optional に入っている状態は例外にせず Missing を返す</summary>
    public async Task<PlaneResponse> Get(string path, int[]? optional = null, bool priority = false, PlaneTally? tally = null)
    {
        await limiter.Acquire(priority);
        HttpResponseMessage? res = null;
        try
        {
            Interlocked.Increment(ref calls);
            tally?.Count(path);
            res = await SourceHttp.FetchWithRetry(http, () => Req.Get($"{baseUrl}/api/v1{path}", ("X-API-Key", apiKey), ("Accept", "application/json")),
                new RetryOptions(SourceKind.Plane)
                {
                    FallbackWaitSec = 60,
                    IsRateLimited = r =>
                    {
                        var limited = RateLimited.Status429(r);
                        if (limited) tally?.Throttle();
                        return limited;
                    },
                });
        }
        finally
        {
            limiter.Release(res, priority);
        }

        using (res)
        {
            var status = (int)res.StatusCode;
            if (optional is not null && optional.Contains(status)) return new(null, status);
            await SourceHttp.EnsureOk(res, SourceKind.Plane, "Plane API", "Plane の API キーが無効です。URL・ワークスペース・API キーを確認してください。", [401, 403]);
            return new(await J.Read(res), null);
        }
    }

    /// <summary>
    /// カーソル方式の一覧を読み進める。stop が true を返したらそのページで打ち切る
    /// (新しい順に並べて、期間より古くなったら止める)
    /// </summary>
    public async Task<PlaneCollected> Collect(string path, Func<IList<JsonNode?>, bool>? stop = null, int[]? optional = null, bool priority = false, PlaneTally? tally = null)
    {
        optional ??= [];
        var output = new List<JsonNode?>();
        var complete = false;
        string? cursor = null;
        var sep = path.Contains('?', StringComparison.Ordinal) ? '&' : '?';

        for (var i = 0; i < MaxPages; i++)
        {
            int size;
            lock (Gate) size = perPage;
            // 古い版は 100 を超える per_page を 400 で断る。最初のページで分かるので、そこで落として読み直す
            var probe = size > SmallPage && cursor is null && !optional.Contains(400);
            var url = $"{path}{sep}per_page={size}" + (cursor is null ? "" : $"&cursor={Js.EncodeURIComponent(cursor)}");
            var r = await Get(url, probe ? [.. optional, 400] : optional, priority, tally);
            if (r.Missing is { } missing)
            {
                if (probe && missing == 400)
                {
                    lock (Gate) perPage = SmallPage;
                    i--;
                    continue;
                }
                return new([], false, missing);
            }
            if (r.Body is JsonArray arr)
            {
                output.AddRange(arr);
                complete = true;
                break;
            }
            var page = J.Arr(J.Get(r.Body, "results"));
            output.AddRange(page);
            var next = J.Get(r.Body, "next_cursor");
            if (page.Count == 0 || !J.Truthy(J.Get(r.Body, "next_page_results")) || !J.Truthy(next) || J.ToStr(next) == cursor)
            {
                complete = true;
                break;
            }
            if (stop?.Invoke(page) == true) break;
            cursor = J.ToStr(next);
        }
        return new(output, complete, null);
    }

    /// <summary>本人の ID。保存はせず、プロセスの中でだけ 1 時間使い回す</summary>
    public async Task<string> Me(PlaneTally? tally = null)
    {
        lock (Gate)
        {
            if (myId is { } m && Now() - m.At < MeTtlMs) return m.Id;
        }
        var r = await Get("/users/me/", [], true, tally);
        var id = J.Get(r.Body, "id");
        if (!J.Truthy(id)) throw new SourceError(SourceKind.Plane, "Plane のユーザー情報を取得できませんでした。");
        var s = J.ToStr(id);
        lock (Gate) myId = (s, Now());
        return s;
    }

    static IList<JsonNode?> AsStamps(PlaneResponse r) =>
        r.Missing is not null ? [] : r.Body is JsonArray a ? a : J.Arr(J.Get(r.Body, "results"));

    /// <summary>
    /// 作業時間の記録 (有償版だけ)。使えるかは接続ごとに 1 回だけ確かめ、残りはその結果を待つ。
    /// 無いと分かったら 24 時間呼ばない
    /// </summary>
    async Task<IList<JsonNode?>> WorklogsOf(string b, PlaneTally? tally)
    {
        for (; ; )
        {
            string state;
            Task? wait = null;
            TaskCompletionSource? mine = null;
            lock (Gate)
            {
                state = worklogs.State;
                if (state == "no" && Now() - worklogs.At < WorklogRecheckMs) return [];
                if (state != "yes")
                {
                    if (probing is not null) wait = probing;
                    else
                    {
                        mine = new(TaskCreationOptions.RunContinuationsAsynchronously);
                        probing = mine.Task;
                    }
                }
            }
            if (state == "yes")
                // 一度取れた接続で 1 件だけ 404 / 403 になっても (消えた・権限が違う)、他の項目は見続ける
                return AsStamps(await Get($"{b}/worklogs/", WorklogUnavailable, false, tally));
            if (wait is not null)
            {
                await wait;
                continue;
            }
            try
            {
                var r = await Get($"{b}/worklogs/", WorklogUnavailable, false, tally);
                lock (Gate) worklogs = (r.Missing is not null ? "no" : "yes", Now());
                return AsStamps(r);
            }
            finally
            {
                lock (Gate) probing = null;
                mine!.TrySetResult();
            }
        }
    }

    /// <summary>覚えている分で、この期間を欠けなく出せるか</summary>
    public PlaneCached? Reusable(PlaneTarget t, double afterMs, double beforeMs)
    {
        lock (Gate)
        {
            if (!cache.TryGetValue(t.ItemId, out var c) || c.FromMs > afterMs) return null;
            // 取ったときより前に終わる期間は、あとから操作が増えても期間の中には入らない (時刻はサーバーが付ける)
            if (beforeMs <= c.FetchedMs - ClockMarginMs) return c;
            // 今を含む期間は、更新が無く、取ってから間もないときだけ
            if (c.UpdatedMs == t.UpdatedMs && Now() - c.FetchedMs < FreshMs) return c;
            return null;
        }
    }

    /// <summary>
    /// 作業項目の活動・コメント・作業時間から自分の操作の時刻を取って覚える。同じ作業項目を取りに行っている最中ならそれを待つ。
    /// 1 ページで始めから全部が返れば期間の外の操作も覚え (FromMs = -∞)、別の月でも使い回す
    /// </summary>
    public async Task<PlaneCached> Load(string ws, PlaneTarget t, double afterMs, double beforeMs, string myId, PlaneTally? tally = null)
    {
        Task<PlaneCached>? running = null;
        double runningFrom = 0;
        TaskCompletionSource<PlaneCached>? mine = null;
        lock (Gate)
        {
            // 並んだ生成が Reusable を見たあとに取り終えていれば、それを使う (JS と違い本当に並んで走るので)
            if (!pending.ContainsKey(t.ItemId) && Reusable(t, afterMs, beforeMs) is { } cached) return cached;
            if (pending.TryGetValue(t.ItemId, out var p)) (running, runningFrom) = (p.Job, p.FromMs);
            else
            {
                mine = new(TaskCreationOptions.RunContinuationsAsynchronously);
                pending[t.ItemId] = (afterMs, mine.Task);
            }
        }
        if (running is not null)
        {
            if (runningFrom <= afterMs) return await running;
            // 短い期間で取りに行っている最中でも、終わってみれば始めから全部が取れていることが多い
            PlaneCached? done = null;
            try { done = await running; }
#pragma warning disable CA1031 // 失敗したら自分で取り直す
            catch (Exception) { }
#pragma warning restore CA1031
            if (done is not null && done.FromMs <= afterMs) return done;
            lock (Gate)
            {
                if (pending.TryGetValue(t.ItemId, out var again) && again.FromMs <= afterMs) running = again.Job;
                else
                {
                    running = null;
                    mine = new(TaskCreationOptions.RunContinuationsAsynchronously);
                    pending[t.ItemId] = (afterMs, mine.Task);
                }
            }
            if (running is not null) return await running;
        }

        try
        {
            var entry = await Fetch(ws, t, afterMs, myId, tally);
            mine!.TrySetResult(entry);
            return entry;
        }
        catch (Exception e)
        {
            mine!.TrySetException(e);
            // 誰も待っていなくても未観測の例外にしない
            _ = mine.Task.Exception;
            throw;
        }
        finally
        {
            lock (Gate)
            {
                if (pending.TryGetValue(t.ItemId, out var p) && p.Job == mine!.Task) pending.Remove(t.ItemId);
            }
        }
    }

    async Task<PlaneCached> Fetch(string ws, PlaneTarget t, double afterMs, string myId, PlaneTally? tally)
    {
        var fetchedMs = Now();
        var b = $"{ws}/projects/{t.ProjectId}/{ItemsPath}/{t.ItemId}";
        bool Older(IList<JsonNode?> page) => Ms(page.Count > 0 ? J.Get(page[^1], "created_at") : null) < afterMs;

        // 状態の変化・項目の編集・作成。本文に当たる値 (old_value / new_value) は頼まない
        var activitiesTask = Collect($"{b}/activities/?order_by=-created_at&fields=actor,created_at", Older, tally: tally);
        // コメント。本文は頼まない。並びが変わっても欠けないよう新しい順を明示する
        var commentsTask = Collect($"{b}/comments/?order_by=-created_at&fields=actor,created_by,created_at", Older, tally: tally);
        var logsTask = WorklogsOf(b, tally);
        await Task.WhenAll(activitiesTask, commentsTask, logsTask);
        var (activities, comments, logs) = (await activitiesTask, await commentsTask, await logsTask);

        var complete = activities.Missing is null && activities.Complete && comments.Missing is null && comments.Complete;
        var fromMs = complete ? double.NegativeInfinity : afterMs;
        var mineAt = new List<double>();
        foreach (var s in activities.ItemsOrEmpty.Concat(comments.ItemsOrEmpty).Concat(logs))
        {
            var who = J.Get(s, "logged_by") ?? J.Get(s, "actor") ?? J.Get(s, "created_by");
            if (who is null || J.ToStr(who) != myId) continue;
            var at = Ms(J.Get(s, "created_at"));
            if (double.IsFinite(at) && at >= fromMs) mineAt.Add(at);
        }
        var entry = new PlaneCached(t.UpdatedMs, fromMs, fetchedMs, mineAt);
        lock (Gate)
        {
            cache.Remove(t.ItemId);
            cache[t.ItemId] = entry;
            // 古く覚えたものから捨てる
            while (cache.Count > MaxCachedItems) cache.RemoveAt(0);
        }
        return entry;
    }
}

/// <summary>
/// Plane の取得の中身 (plane-fetch.ts)。Plane は API キーごとに毎分 60 回までで、作業項目 1 件ごとに活動とコメントを
/// 別々に引くしかない。使い回し・作業時間の記録の打ち切り・大きいページ・時間切れで呼ぶ回数と待ちを減らす (docs/decisions/0016・0017)
/// </summary>
public sealed class PlaneFetcher(HttpClient http, ILogger<PlaneFetcher> log)
{
    /// <summary>同時に投げる数 (API キーごと)</summary>
    const int Concurrency = PlaneRateLimiter.Concurrency;
    /// <summary>作業項目の一覧を使い回す時間 (その一覧で始めた取得が続いている間はずっと使う)</summary>
    const double ListTtlMs = 60_000;
    /// <summary>取得が続いていても、これより古い一覧は使わない</summary>
    const double ListRunningMaxMs = 10 * 60_000;
    /// <summary>1 回の生成で見る作業項目の上限。1 件 2 回呼ぶので 100 件で枠いっぱい 3 分ちょっと</summary>
    public const int MaxItems = 100;
    /// <summary>1 回の生成で Plane を待つ時間。過ぎたら取れた分で出す (残りは裏で続ける)</summary>
    public const int DeadlineMs = 12_000;

    readonly object gate = new();
    readonly Dictionary<string, PlaneClient> clients = [];
    readonly Dictionary<string, PlaneRateLimiter> limiters = [];

    static double Now() => JsDate.Now();

    static bool ListFresh(PlaneListCache l) =>
        l.Running ? Now() - l.StartedAt < ListRunningMaxMs : Now() - l.At <= ListTtlMs;

    /// <summary>単独の PlaneClient (接続の確かめ用。覚えたものは持ち越さない)</summary>
    public PlaneClient NewClient(string baseUrl, string apiKey) => new(http, baseUrl, apiKey, new PlaneRateLimiter());

    /// <summary>接続ごとの PlaneClient。キーや URL が変わったら作り直す (覚えたものも捨てる)</summary>
    public PlaneClient ClientFor(PlaneConn conn)
    {
        var keyHash = Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(conn.Secret)));
        var limiterKey = $"{conn.BaseUrl}\n{keyHash}";
        var id = $"{conn.Id}\n{limiterKey}";
        lock (gate)
        {
            if (clients.TryGetValue(id, out var c)) return c;
            if (!limiters.TryGetValue(limiterKey, out var limiter))
            {
                limiter = new PlaneRateLimiter();
                limiters[limiterKey] = limiter;
            }
            foreach (var k in clients.Keys.Where(k => k.StartsWith($"{conn.Id}\n", StringComparison.Ordinal)).ToList()) clients.Remove(k);
            c = new PlaneClient(http, conn.BaseUrl, conn.Secret, limiter);
            clients[id] = c;
            return c;
        }
    }

    public static string WorkspacePath(string workspace) => $"/workspaces/{Js.EncodeURIComponent(workspace)}";

    /// <summary>1 接続の進み具合。時間切れのときは途中のまま読む</summary>
    sealed class Progress
    {
        public int? Total;
        public int Done;
        public readonly List<SourceEvent> Events = [];
    }

    /// <summary>
    /// 自分が作成者 / 担当者の作業項目を集める。更新が新しい順に読み、期間より前に更新が止まったら打ち切る
    /// (公開 API には updated_at や担当者の絞り込みが無い)。プロジェクトごとの一覧は並べて投げる
    /// </summary>
    static async Task<List<PlaneTarget>> ListTargets(PlaneClient client, string ws, IReadOnlyList<string> scope, string myId, double afterMs, double beforeMs, PlaneTally tally)
    {
        var wanted = scope.Select(p => p.ToUpperInvariant()).ToHashSet();
        var projects = (await client.Collect($"{ws}/projects/?fields=id,identifier,name,archived_at,is_member", priority: true, tally: tally)).ItemsOrEmpty
            .Where(p => J.Truthy(J.Get(p, "id"))
                && !J.Truthy(J.Get(p, "archived_at"))
                // 参加していない公開プロジェクトの作業項目は 403 になるだけなので呼ばない
                && !J.IsFalse(J.Get(p, "is_member"))
                && (wanted.Count == 0 || wanted.Contains((J.Str(J.Get(p, "identifier")) ?? "").ToUpperInvariant())))
            .ToList();

        const string itemFields = "id,name,sequence_id,created_at,updated_at,created_by,assignees";
        var lists = await Task.WhenAll(projects.Select(async p =>
        {
            var projectId = J.ToStr(J.Get(p, "id"));
            // 参加していても権限の変わり目などで 403 になることはある。そこは飛ばす
            Task<PlaneCollected> List() => client.Collect($"{ws}/projects/{projectId}/{client.ItemsPath}/?order_by=-updated_at&fields={itemFields}",
                page => PlaneClient.Ms(page.Count > 0 ? J.Get(page[^1], "updated_at") : null) < afterMs, [403, 404], true, tally);
            var items = await List();
            if (items.Missing == 404 && client.ItemsPath == "work-items")
            {
                client.ItemsPath = "issues";
                items = await List();
            }
            return (P: p, ProjectId: projectId, Items: items.ItemsOrEmpty);
        }));

        var targets = new List<PlaneTarget>();
        foreach (var (p, projectId, items) in lists)
        {
            foreach (var it in items)
            {
                if (!J.Truthy(J.Get(it, "id"))) continue;
                var updated = PlaneClient.Ms(J.Get(it, "updated_at"));
                // 期間のあとに作られたものに期間内の活動は無い
                if (!(updated >= afterMs) || PlaneClient.Ms(J.Get(it, "created_at")) > beforeMs) continue;
                var assignees = J.Arr(J.Get(it, "assignees")).Select(a => J.Str(a) ?? J.Str(J.Get(a, "id")));
                if (J.Str(J.Get(it, "created_by")) != myId && !assignees.Contains(myId)) continue;

                var identifier = J.Get(p, "identifier");
                var seq = J.Get(it, "sequence_id");
                var key = J.Truthy(identifier) && seq is not null ? $"{J.ToStr(identifier)}-{J.ToStr(seq)}" : "";
                var name = Ev.CleanLabel(J.Get(it, "name"));
                var label = Ev.JoinTruthy(": ", key, name);
                // 作業項目が作業の単位。プロジェクト名は粗すぎる
                targets.Add(new(projectId, J.ToStr(J.Get(it, "id")), updated, label.Length > 0 ? label : null, name ?? Ev.CleanLabel(J.Get(p, "name"))));
            }
        }
        return targets;
    }

    async Task FetchConnection(PlaneConn conn, DateRange range, Progress progress)
    {
        var t0 = Now();
        var client = ClientFor(conn);
        var tally = new PlaneTally();
        var waited0 = client.Limiter.WaitedMs;
        var ws = WorkspacePath(conn.Workspace);

        var afterMs = JsDate.Parse($"{Dates.AddDays(range.Start, -2)}T00:00:00Z");
        var beforeMs = JsDate.Parse($"{Dates.AddDays(range.End, 2)}T23:59:59Z");

        // 作業項目の一覧は本人の ID で絞るので、ここで待つ
        var myId = await client.Me(tally);

        // 同じ期間の一覧を読み終えたばかりか、その一覧で始めた取得がまだ続いていれば、それを使う
        var listKey = $"{J.NumStr(afterMs)}\n{J.NumStr(beforeMs)}\n{myId}\n{string.Join(',', conn.Projects)}";
        PlaneListCache list;
        TaskCompletionSource<List<PlaneTarget>>? listing = null;
        var reusedList = true;
        lock (client.Gate)
        {
            if (!client.Lists.TryGetValue(listKey, out var l) || !ListFresh(l))
            {
                reusedList = false;
                listing = new(TaskCreationOptions.RunContinuationsAsynchronously);
                l = new PlaneListCache { Targets = listing.Task, StartedAt = Now() };
                foreach (var k in client.Lists.Where(kv => !ListFresh(kv.Value)).Select(kv => kv.Key).ToList()) client.Lists.Remove(k);
                client.Lists[listKey] = l;
            }
            list = l;
        }
        if (listing is not null)
        {
            try
            {
                var found = await ListTargets(client, ws, conn.Projects, myId, afterMs, beforeMs, tally);
                lock (client.Gate) list.At = Now();
                listing.TrySetResult(found);
            }
#pragma warning disable CA1031 // 例外は待っている側 (list.Targets) に渡す
            catch (Exception e)
#pragma warning restore CA1031
            {
                lock (client.Gate)
                {
                    if (client.Lists.TryGetValue(listKey, out var cur) && cur == list) client.Lists.Remove(listKey);
                }
                listing.TrySetException(e);
            }
        }

        try
        {
            var targets = (await list.Targets).ToList();
            var listedMs = Now() - t0;

            // 上限を超えたら、期間に近い (更新が古い) ものから見る。新しい順だと過去の月で最近のものだけが埋まる
            var picked = targets.OrderBy(t => t.UpdatedMs).Take(MaxItems).ToList();
            // 黙って欠けると過小な集計の原因を追えない。URL や件名は出さず件数だけ
            if (targets.Count > MaxItems) log.LogWarning("[plane] 作業項目 {Count} 件のうち {Max} 件だけを見た", targets.Count, MaxItems);
            lock (progress) progress.Total = picked.Count;

            void Emit(PlaneTarget t, PlaneCached c)
            {
                lock (progress)
                {
                    foreach (var at in c.Mine)
                    {
                        if (at < afterMs || at > beforeMs) continue;
                        progress.Events.Add(new(JsDate.Sec(at), t.Label, t.Group));
                    }
                    progress.Done++;
                }
            }

            // 覚えている分を先に出し、残りだけを取りに行く
            var rest = new List<PlaneTarget>();
            foreach (var t in picked)
            {
                if (client.Reusable(t, afterMs, beforeMs) is { } c) Emit(t, c);
                else rest.Add(t);
            }
            var reused = picked.Count - rest.Count;
            await Pool.MapLimit(rest, Concurrency, async (t, _) =>
            {
                Emit(t, await client.Load(ws, t, afterMs, beforeMs, myId, tally));
                return 0;
            });

            log.LogInformation("[plane] {Start}..{End} 作業項目 {Picked} 件（使い回し {Reused} 件{ListReused}） 呼び出し {Tally} 上限待ち {Waited}s 一覧まで {Listed}s 全体 {Total}s",
                range.Start, range.End, picked.Count, reused, reusedList ? "・一覧も" : "", tally,
                Seconds(client.Limiter.WaitedMs - waited0), Seconds(listedMs), Seconds(Now() - t0));
        }
        finally
        {
            // 途中で失敗しても、この一覧を「取得が続いている」ままにしない (TTL で切れるようにする)
            if (!reusedList)
            {
                lock (client.Gate)
                {
                    list.Running = false;
                    list.At = Now();
                }
            }
        }
    }

    static string Seconds(double ms) => (ms / 1000).ToString("F1", CultureInfo.InvariantCulture);

    /// <summary>
    /// 接続ごとに取る。deadlineMs を過ぎたら、そこまでに取れた分を返す。
    /// 時間切れでも取得は止めない (裏で続けて覚えておき、次に開いたときに使う)
    /// </summary>
    public async Task<PlaneFetch> FetchConnections(IReadOnlyList<PlaneConn> conns, DateRange range, int deadlineMs = DeadlineMs)
    {
        var runs = conns.Select(conn =>
        {
            var progress = new Progress();
            return (Progress: progress, Job: Task.Run(() => FetchConnection(conn, range, progress)));
        }).ToList();

        // Promise.all と同じく、どれか 1 つが失敗した時点で失敗にする
        var all = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var left = runs.Count;
        if (left == 0) all.TrySetResult();
        foreach (var (_, job) in runs)
        {
            _ = job.ContinueWith(t =>
            {
                if (t.IsFaulted) all.TrySetException(t.Exception!.InnerExceptions);
                else if (Interlocked.Decrement(ref left) == 0) all.TrySetResult();
            }, CancellationToken.None, TaskContinuationOptions.ExecuteSynchronously, TaskScheduler.Default);
        }

        using var timer = new CancellationTokenSource();
        var first = await Task.WhenAny(all.Task, Task.Delay(deadlineMs, timer.Token));
        await timer.CancelAsync();
        var timedOut = first != all.Task;
        if (!timedOut) await all.Task;

        // 裏の取得は続いているので、件数と出来事は接続ごとに同じ瞬間で読む
        int done = 0, total = 0;
        var collected = new List<SourceEvent>();
        foreach (var (p, _) in runs)
        {
            lock (p)
            {
                done += p.Done;
                total += p.Total ?? 0;
                collected.AddRange(p.Events);
            }
        }
        var events = Ev.SortByTs(collected);
        if (!timedOut) return new(events, null);

        log.LogInformation("[plane] 時間切れ: 作業項目 {Total} 件中 {Done} 件で返した（残りは裏で取得を続ける）", total, done);
        _ = all.Task.ContinueWith(t =>
        {
            if (t.IsFaulted) log.LogWarning("[plane] 裏の取得が失敗した: {Message}", t.Exception!.InnerException?.Message);
            else log.LogInformation("[plane] 裏の取得が終わった");
        }, CancellationToken.None, TaskContinuationOptions.None, TaskScheduler.Default);
        return new(events, new(done, total));
    }
}
