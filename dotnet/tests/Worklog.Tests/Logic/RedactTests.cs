using Worklog.Logic;

namespace Worklog.Tests.Logic;

/// <summary>通知に資格情報が混ざるのは、通知が無いことより悪い (redact.test.ts)。作り物の値も接頭辞と本体を分けて組む</summary>
[TestClass]
public sealed class RedactTests
{
    public static IEnumerable<object[]> Cases =>
    [
        ["abc123" + "XYZ", "https://example.backlog.com/api/v2/users/1/activities?apiKey={0}&count=100"],
        ["ghs_" + "secretvalue123", "failed with Authorization: Bearer {0}"],
        ["bWU6" + "dG9rZW4=", "Authorization: Basic {0}"],
        ["xoxp-" + "123-456-abcdef", "invalid token {0}"],
        ["ghp_" + "AAAABBBBCCCC1111", "bad credentials {0}"],
        ["glpat-" + "xY_z-123456", "PRIVATE-TOKEN {0}"],
        ["sk_" + "live_" + "51ABCdefGHI", "no such customer {0}"],
        ["whsec_" + "ABCdef123456", "signature {0}"],
        ["ATATT" + "3xFfGF0abc.def-ghi", "unauthorized {0}"],
    ];

    [TestMethod]
    [DynamicData(nameof(Cases))]
    public void 秘密を伏せる(string secret, string context)
    {
        var output = Redact.Apply(string.Format(System.Globalization.CultureInfo.InvariantCulture, context, secret));
        Assert.DoesNotContain(secret, output);
        Assert.Contains("***", output);
    }

    [TestMethod]
    public void GitHubAppの秘密鍵は丸ごと落とす()
    {
        var body = "MIIE" + "owIBAAKCAQEA1234";
        var output = Redact.Apply($"error while signing\n-----BEGIN RSA {"PRIVATE"} KEY-----\n{body}\nabcd\n-----END RSA {"PRIVATE"} KEY-----");
        Assert.DoesNotContain(body, output);
        Assert.Contains("***", output);
    }

    [TestMethod]
    public void 秘密が無ければ何も変えない()
    {
        const string msg = "Jira API がエラーを返しました (HTTP 500): internal error";
        Assert.AreEqual(msg, Redact.Apply(msg));
    }

    [TestMethod]
    public void 長い本文は切る()
    {
        Assert.AreEqual(901, Redact.Shorten(new string('あ', 1000)).Length);
        Assert.AreEqual("短い", Redact.Shorten("短い"));
    }

    [TestMethod]
    public void メールはローカル部を伏せドメインを残す()
    {
        Assert.AreEqual("ta***@example.com", Redact.MaskEmail("taro.yamada@example.com"));
        Assert.AreEqual("a***@example.com", Redact.MaskEmail("a@example.com"));
        Assert.AreEqual("(なし)", Redact.MaskEmail(null));
        Assert.AreEqual("(なし)", Redact.MaskEmail(""));
        Assert.AreEqual("***", Redact.MaskEmail("not-an-email"));
    }
}
