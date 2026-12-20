using System.Globalization;
using Worklog.Server;

namespace Worklog.Slices;

/// <summary>
/// どの画面でも枠 (Layout.cshtml) に要るもの (+layout.server.ts の load と同じ)。
/// </summary>
/// <param name="Limited">プラン制限を適用しているか。適用していない制限を画面が告知しないよう全画面に配る</param>
/// <param name="GoogleLoginReady">Google ログインを設定してあるか (用意できていない手段を画面に出さない)</param>
/// <param name="Path">いまの道 (ヘッダの aria-current)</param>
public sealed record Chrome(SessionUser? User, bool IsAdmin, bool Limited, bool GoogleLoginReady, string Path)
{
    public static Chrome For(HttpContext http)
    {
        var s = http.RequestServices;
        var user = http.SessionUser();
        return new(
            user,
            s.GetRequiredService<Admin>().IsAdmin(user),
            s.GetRequiredService<Settings>().EnforcePlanLimits,
            s.GetRequiredService<GoogleLogin>().IsConfigured,
            http.Request.Path.Value ?? "/");
    }

    /// <summary>aria-current の値 (いまの道なら "page")</summary>
    public string? Here(string path) => Path == path ? "page" : null;
}

/// <summary>枠に渡すもの。head の meta は画面ごと</summary>
/// <param name="Title">&lt;title&gt; (末尾まで画面が書く)</param>
public sealed record LayoutModel(Chrome Chrome, string Title)
{
    public string? Description { get; init; }
    public string? OgTitle { get; init; }
    public string? OgDescription { get; init; }
    /// <summary>検索に出さない (管理・エラー)</summary>
    public bool NoIndex { get; init; }
    /// <summary>流して返す画面の後半。本体を先に flush し、待ってから末尾の template に描く (app.js が data-slot へ移す)</summary>
    public RazorSlices.RazorSlice? Tail { get; init; }
}

/// <summary>画面の道で使う小物</summary>
public static class Ui
{
    /// <summary>
    /// フォームアクションの名前 (SvelteKit の <c>?/name</c>)。無ければ "default"
    /// </summary>
    public static string ActionName(HttpRequest req)
    {
        foreach (var key in req.Query.Keys)
            if (key.StartsWith('/')) return key[1..];
        return "default";
    }

    /// <summary>ja-JP の toLocaleDateString (2026/12/19)。サーバーの時刻帯で書き、ブラウザでは app.js が手元の時刻帯で書き直す</summary>
    public static string JaDate(long sec) => Local(sec).ToString("yyyy/M/d", CultureInfo.InvariantCulture);

    /// <summary>ja-JP の toLocaleString (2026/12/19 5:03:07)</summary>
    public static string JaDateTime(long sec) => Local(sec).ToString("yyyy/M/d H:mm:ss", CultureInfo.InvariantCulture);

    static DateTimeOffset Local(long sec) => TimeZoneInfo.ConvertTime(DateTimeOffset.FromUnixTimeSeconds(sec), TimeZoneInfo.Local);

    /// <summary>日報の日付の URL。日付だけ変えて、粒度の指定は引き継ぐ</summary>
    public static string NippouHref(string date, string? notes = null) =>
        notes is null ? $"/nippou?date={date}" : $"/nippou?date={date}&notes={notes}";

    /// <summary>画面を返す。状態を変えたいとき (fail(400)・エラー画面) は status を渡す (書き出すときに RazorSlices が状態を書き直すので、ここで渡す)</summary>
    public static IResult Page(IResult slice, int? status = null)
    {
        if (status is { } s && slice is RazorSlices.RazorSlice r) r.StatusCode = s;
        return slice;
    }
}
