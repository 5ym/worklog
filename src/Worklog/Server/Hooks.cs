using Worklog.Data;

namespace Worklog.Server;

/// <summary>
/// E2E 専用の故障注入 (旧 TS 版の lib/server/e2e.ts)。E2E のビルドで、E2E_LOGIN_SECRET と e2e_fail が一致したときだけ例外を返す
/// </summary>
public static class E2E
{
    public static Exception? InjectedFailure(HttpRequest req, Settings settings)
    {
        if (!Settings.Dev || settings.E2ELoginSecret is not { } secret) return null;
        return req.Query["e2e_fail"].ToString() == secret ? new InvalidOperationException("E2E: injected failure") : null;
    }
}

/// <summary>
/// hooks.server.ts の handle と handleServerError。要求ごとにログイン中の人を引き、
/// セッションの掃除 (1 時間おき) と到達率のダイジェストの判定 (10 分おき) を要求のついでに回す
/// </summary>
public sealed class Hooks(Auth auth, Account account, DigestSender digest, Notify notify, ILogger<Hooks> log)
{
    const long PurgeIntervalSec = 60 * 60;
    const long DigestCheckIntervalSec = 10 * 60;
    long _lastPurge;
    long _lastDigestCheck;

    /// <summary>前の間隔から intervalSec 経っていれば true にして時刻を進める (同時に来ても 1 回だけ)</summary>
    static bool Due(ref long last, long now, long intervalSec)
    {
        var prev = Interlocked.Read(ref last);
        return now - prev >= intervalSec && Interlocked.CompareExchange(ref last, now, prev) == prev;
    }

    void MaybePurge()
    {
        var now = Db.NowSec();
        if (!Due(ref _lastPurge, now, PurgeIntervalSec)) return;
        try { account.PurgeExpiredSessions(now); }
#pragma warning disable CA1031 // 掃除の失敗で要求を落とさない
        catch (Exception e)
        {
            log.LogError(e, "[session purge]");
            notify.Error("セッションの掃除に失敗", e);
        }
#pragma warning restore CA1031
    }

    void MaybeDigest()
    {
        var now = Db.NowSec();
        if (!Due(ref _lastDigestCheck, now, DigestCheckIntervalSec)) return;
        try { digest.MaybeSend(now); }
#pragma warning disable CA1031
        catch (Exception e)
        {
            log.LogError(e, "[digest]");
            notify.Error("到達率の通知に失敗", e);
        }
#pragma warning restore CA1031
    }

    public async Task Invoke(HttpContext http, RequestDelegate next)
    {
        // SvelteKit の CSRF の確かめ (フォームの形の書き込みは自分のオリジンからだけ)
        if (Kit.IsCrossSiteForm(http))
        {
            var message = $"Cross-site {http.Request.Method} form submissions are forbidden";
            if (http.Request.Headers.Accept.ToString() == "application/json") await Kit.WriteError(http, 403, message);
            else
            {
                http.Response.StatusCode = 403;
                http.Response.ContentType = "text/plain;charset=UTF-8";
                await http.Response.WriteAsync(message);
            }
            return;
        }

        try
        {
            // DB の障害もエラーの画面と通知に流す (handle の中で起きたのと同じ扱い)
            http.SetSessionUser(auth.ResolveSession(http.GetCookie(Auth.SessionCookie)));
            MaybePurge();
            MaybeDigest();
            await next(http);
        }
        catch (KitRedirect r) when (!http.Response.HasStarted)
        {
            ResetResponse(http);
            Kit.Redirect(http, r.Status, r.Location);
        }
        catch (KitError e) when (!http.Response.HasStarted)
        {
            // error(400, '…') の文言は利用者向けなので画面にそのまま出し、通知しない
            ResetResponse(http);
            await Kit.WriteError(http, e.Status, e.Message);
        }
        catch (BadHttpRequestException e) when (!http.Response.HasStarted)
        {
            // 本文が上限を超えた (413) などの要求の誤り。adapter-bun と同じく状態だけ返し、通知しない
            ResetResponse(http);
            http.Response.StatusCode = e.StatusCode;
        }
        catch (Exception e) when (!http.Response.HasStarted && e is not OperationCanceledException)
        {
            // 画面に返すのは定型文だけ (トークンなどが混ざりうる)。中身はログと通知へ
            // パスは %0A などで改行を含みうる。ログの行を偽らせないよう改行を消す
            log.LogError(e, "[error] {Method} {Path}", OneLine(http.Request.Method), OneLine(http.Request.Path.ToString()));
            notify.Error("サーバーエラー", e, $"{http.Request.Method} {http.Request.Path}");
            ResetResponse(http);
            await Kit.WriteError(http, 500, "処理中にエラーが発生しました。");
        }
    }

    /// <summary>ログに入れる要求の値から改行を消す (1 件が 1 行のまま)</summary>
    static string OneLine(string s) => s.Replace("\r", "").Replace("\n", "");

    /// <summary>投げる前に積んだヘッダを捨てる。Set-Cookie は SvelteKit と同じく残す</summary>
    static void ResetResponse(HttpContext http)
    {
        var cookies = http.Response.Headers.SetCookie;
        http.Response.Clear();
        if (cookies.Count > 0) http.Response.Headers.SetCookie = cookies;
    }
}
