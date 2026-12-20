using System.Security.Cryptography;
using Microsoft.Extensions.FileProviders;
using Microsoft.Net.Http.Headers;

namespace Worklog.Slices;

/// <summary>
/// 画面のファイル (wwwroot)。実行ファイルに埋め込んで配る (配信用のイメージは実行ファイル 1 つ)。
/// CSS と JS は中身のハッシュを ?v= に付けて書き、その URL だけ長くキャッシュさせる (中身が変われば URL が変わる)
/// </summary>
public static class Assets
{
    static readonly EmbeddedFileProvider Files = new(typeof(Assets).Assembly, "wwwroot");
    static readonly Dictionary<string, string> Versions = [];

    /// <summary>?v= を付けた URL (/app.css?v=1a2b3c4d)</summary>
    public static string Url(string path)
    {
        lock (Versions)
        {
            if (!Versions.TryGetValue(path, out var v))
            {
                using var stream = Files.GetFileInfo(path).CreateReadStream();
                Versions[path] = v = Convert.ToHexStringLower(SHA256.HashData(stream))[..8];
            }
            return $"{path}?v={v}";
        }
    }

    public static void UseAssets(this WebApplication app) => app.UseStaticFiles(new StaticFileOptions
    {
        FileProvider = Files,
        OnPrepareResponse = ctx =>
        {
            var req = ctx.Context.Request;
            if (req.Query.TryGetValue("v", out var v) && Url(req.Path.Value ?? "") == $"{req.Path.Value}?v={v}")
                ctx.Context.Response.Headers[HeaderNames.CacheControl] = "public, max-age=31536000, immutable";
        },
    });
}
