using System.Security.Cryptography;
using System.Text;

namespace Worklog;

/// <summary>
/// 資格情報の保存時の暗号化 (旧 TS 版の lib/server/crypto.ts)。AES-256-GCM。
/// 形式は今と同じ <c>v1.&lt;iv(base64)&gt;.&lt;authTag(base64)&gt;.&lt;ciphertext(base64)&gt;</c> で、今の DB の値をそのまま読める
/// </summary>
public sealed class Crypto(Settings settings)
{
    const string Version = "v1";
    const int TagSize = 16;

    public string Encrypt(string plaintext)
    {
        var iv = RandomNumberGenerator.GetBytes(12);
        var pt = Encoding.UTF8.GetBytes(plaintext);
        var ct = new byte[pt.Length];
        var tag = new byte[TagSize];
        using var aes = new AesGcm(settings.Key(), TagSize);
        aes.Encrypt(iv, pt, ct, tag);
        return string.Join('.', Version, Convert.ToBase64String(iv), Convert.ToBase64String(tag), Convert.ToBase64String(ct));
    }

    public string Decrypt(string stored)
    {
        var parts = stored.Split('.');
        if (parts[0] != Version) throw new CryptographicException($"未知の暗号化バージョン: {parts[0]}");
        var iv = Base64.DecodeLoose(parts[1]);
        var tag = Base64.DecodeLoose(parts[2]);
        var ct = Base64.DecodeLoose(parts[3]);
        var pt = new byte[ct.Length];
        using var aes = new AesGcm(settings.Key(), tag.Length);
        aes.Decrypt(iv, ct, tag, pt);
        return Encoding.UTF8.GetString(pt);
    }

    /// <summary>16 進の乱数の ID (randomId)。既定は 16 バイト = 32 文字</summary>
    public static string RandomId(int bytes = 16) => Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(bytes));
}
