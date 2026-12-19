using System.Text.RegularExpressions;
using Worklog.Logic;

namespace Worklog.Tests.Logic;

/// <summary>API キーの形とハッシュの性質 (api-key.test.ts)</summary>
[TestClass]
public sealed partial class ApiKeyTests
{
    [GeneratedRegex(@"^wl_[A-Za-z0-9_-]{43}\z")]
    private static partial Regex Shape();

    [GeneratedRegex(@"^[0-9a-f]{64}\z")]
    private static partial Regex Hex64();

    [TestMethod]
    public void 発行はwl_とbase64urlの43文字で毎回違う()
    {
        var keys = Enumerable.Range(0, 50).Select(_ => ApiKey.New()).ToList();
        foreach (var k in keys) Assert.MatchesRegex(Shape(), k);
        Assert.HasCount(keys.Count, keys.Distinct());
    }

    [TestMethod]
    public void ハッシュは決定的で平文とは別物()
    {
        var key = ApiKey.New();
        var h = ApiKey.Hash(key);
        Assert.MatchesRegex(Hex64(), h);
        Assert.AreEqual(h, ApiKey.Hash(key));
        Assert.DoesNotContain(key[3..20], h);
    }

    [TestMethod]
    public void 先頭はwl_を含む10文字() => Assert.AreEqual("wl_abcdefg", ApiKey.KeyPrefix("wl_abcdefghijklmnop"));

    [TestMethod]
    public void Bearerからキーを取り出す()
    {
        var key = ApiKey.New();
        Assert.AreEqual(key, ApiKey.Bearer($"Bearer {key}"));
        Assert.AreEqual(key, ApiKey.Bearer($"bearer   {key} "));
    }

    [TestMethod]
    public void 形が違うものはnull()
    {
        var key = ApiKey.New();
        Assert.IsNull(ApiKey.Bearer(null));
        Assert.IsNull(ApiKey.Bearer(""));
        Assert.IsNull(ApiKey.Bearer(key));
        Assert.IsNull(ApiKey.Bearer("Bearer "));
        Assert.IsNull(ApiKey.Bearer("Bearer wl_short"));
        Assert.IsNull(ApiKey.Bearer("Basic dXNlcjpwYXNz"));
        Assert.IsNull(ApiKey.Bearer($"Bearer {new string('a', 46)}"));
        Assert.IsTrue(ApiKey.LooksLikeApiKey(key));
    }
}
