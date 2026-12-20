using System.Globalization;

namespace Worklog.Server;

/// <summary>API ごとのエラー (http.ts の SourceError)。Message はそのまま画面に出す前提で日本語にしておく</summary>
public class SourceError(string source, string message) : Exception(message)
{
    /// <summary>どのソースのエラーか (slack など)</summary>
    public string SourceName { get; } = source;
}

/// <summary>レート制限とみなす条件。ヘッダの流儀がサービスごとに違うので呼ぶ側が決める</summary>
public static class RateLimited
{
    /// <summary>429 のみ (Slack / OpenProject)</summary>
    public static bool Status429(HttpResponseMessage res) => (int)res.StatusCode == 429;

    /// <summary>429 か、残枠 0 の 403 (GitHub / Backlog)</summary>
    public static bool StatusOrRemaining(HttpResponseMessage res) =>
        (int)res.StatusCode == 429 || ((int)res.StatusCode == 403 && SourceHttp.Header(res, "x-ratelimit-remaining") == "0");
}

/// <summary>再試行の決まり (http.ts の RetryOptions)</summary>
public sealed record RetryOptions(string Source)
{
    /// <summary>レート制限で試す回数。既定は 5</summary>
    public int Attempts { get; init; } = 5;
    /// <summary>ヘッダから待つ秒数が取れなかったときの秒数</summary>
    public double FallbackWaitSec { get; init; } = 30;
    public Func<HttpResponseMessage, bool> IsRateLimited { get; init; } = RateLimited.Status429;
}

/// <summary>
/// 取得ソースの HTTP (旧 TS 版の lib/server/http.ts)。レート制限と一時的な接続失敗を待って試し直す。
/// 応答の解釈 (成否とエラーの文言) は呼ぶ側に残す
/// </summary>
public static class SourceHttp
{
    /// <summary>接続そのものに失敗する回数。レート制限とは別に数える</summary>
    const int NetworkAttempts = 3;

    /// <summary>待つ処理 (テストで差し替える)</summary>
    internal static Func<TimeSpan, CancellationToken, Task> Sleep = Task.Delay;

    public static string? Header(HttpResponseMessage res, string name) =>
        res.Headers.TryGetValues(name, out var v) || res.Content.Headers.TryGetValues(name, out v) ? string.Join(", ", v) : null;

    /// <summary>レート制限のヘッダから待つ秒数。Retry-After が先、無ければ reset までの差</summary>
    static double WaitSecondsFrom(HttpResponseMessage res, double fallback)
    {
        var retryAfter = Header(res, "retry-after");
        if (!string.IsNullOrEmpty(retryAfter))
        {
            var n = JsNumber.Parse(retryAfter);
            return Math.Max(1, double.IsNaN(n) || n == 0 ? fallback : n);
        }
        var reset = JsNumber.Parse(Header(res, "x-ratelimit-reset") ?? "0");
        if (!double.IsNaN(reset) && reset != 0) return Math.Max(1, reset - Math.Ceiling(DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() / 1000.0));
        return fallback;
    }

    /// <summary>
    /// レート制限と一時的な接続失敗を待って試し直す (fetchWithRetry)。
    /// 要求は送るたびに作り直すので、作る関数を渡す
    /// </summary>
    public static async Task<HttpResponseMessage> FetchWithRetry(HttpClient http, Func<HttpRequestMessage> request, RetryOptions opts, CancellationToken ct = default)
    {
        var networkFailures = 0;
        for (var i = 0; i < opts.Attempts; i++)
        {
            HttpResponseMessage res;
            try
            {
                using var req = request();
                res = await http.SendAsync(req, HttpCompletionOption.ResponseContentRead, ct);
            }
            catch (HttpRequestException)
            {
                // 繋がらない・切れた。数回だけ間を置いて試し直す (レート制限の回数は使わない)
                if (++networkFailures >= NetworkAttempts) throw;
                await Sleep(TimeSpan.FromMilliseconds(networkFailures * 500), ct);
                i--;
                continue;
            }
            if (!opts.IsRateLimited(res)) return res;
            var wait = WaitSecondsFrom(res, opts.FallbackWaitSec);
            res.Dispose();
            await Sleep(TimeSpan.FromSeconds(wait + 1), ct);
        }
        throw new SourceError(opts.Source, $"{opts.Source} のレート制限が続いたため中断しました。");
    }

    /// <summary>認証エラー・その他のエラーを SourceError にする (ensureOk)</summary>
    public static async Task EnsureOk(HttpResponseMessage res, string source, string label, string unauthorizedMessage, int[]? unauthorizedStatuses = null, CancellationToken ct = default)
    {
        if (res.IsSuccessStatusCode) return;
        var status = (int)res.StatusCode;
        if ((unauthorizedStatuses ?? [401]).Contains(status)) throw new SourceError(source, unauthorizedMessage);
        var text = await res.Content.ReadAsStringAsync(ct);
        throw new SourceError(source, $"{label} がエラーを返しました (HTTP {status.ToString(CultureInfo.InvariantCulture)}): {Js.Slice(text, 160)}");
    }
}
