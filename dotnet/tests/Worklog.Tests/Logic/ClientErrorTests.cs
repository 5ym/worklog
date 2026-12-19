using System.Text.Json;
using Worklog.Logic;

namespace Worklog.Tests.Logic;

/// <summary>ブラウザのエラーの受け取り方 (client-error.test.ts)</summary>
[TestClass]
public sealed class ClientErrorTests
{
    static ClientErrorReport? Sanitize(string json)
    {
        using var doc = JsonDocument.Parse(json);
        return ClientError.Sanitize(doc.RootElement);
    }

    static ClientErrorReport Must(string json)
    {
        var r = Sanitize(json);
        Assert.IsNotNull(r);
        return r;
    }

    static string Base(string extra = "") => $$"""{"message":"TypeError: x is not a function","path":"/connect","kind":"render"{{extra}}}""";

    [TestMethod]
    public void 必要な項目が揃っていれば受ける() =>
        Assert.AreEqual(new ClientErrorReport("TypeError: x is not a function", "/connect", "render", "at foo", "Mozilla/5.0"), Sanitize(Base(""","stack":"at foo","ua":"Mozilla/5.0" """)));

    [TestMethod]
    public void 不正なものは受けない()
    {
        Assert.IsNull(Sanitize("null"));
        Assert.IsNull(Sanitize("\"boom\""));
        Assert.IsNull(Sanitize("""{"message":"   ","path":"/","kind":"render"}"""));
        Assert.IsNull(Sanitize("""{"message":"x","path":"/","kind":"whatever"}"""));
    }

    [TestMethod]
    public void パスはクエリとフラグメントを捨て_外は斜線に倒す()
    {
        Assert.AreEqual("/connect", Must("""{"message":"x","kind":"render","path":"/connect?apiKey=secret"}""").Path);
        Assert.AreEqual("/nippou", Must("""{"message":"x","kind":"render","path":"/nippou#x"}""").Path);
        Assert.AreEqual("/", Must("""{"message":"x","kind":"render","path":"https://evil.example/x"}""").Path);
        Assert.AreEqual("/", Must("""{"message":"x","kind":"render","path":""}""").Path);
    }

    [TestMethod]
    public void 長すぎる文言とスタックは切る()
    {
        var r = Must($$"""{"message":"{{new string('a', 5000)}}","stack":"{{new string('b', 9000)}}","path":"/","kind":"error"}""");
        Assert.AreEqual(ClientError.MaxMessage, r.Message.Length);
        Assert.IsNotNull(r.Stack);
        Assert.AreEqual(ClientError.MaxStack, r.Stack.Length);
    }

    [TestMethod]
    public void ノイズを落とす()
    {
        Assert.IsTrue(ClientError.IsNoise("Script error."));
        Assert.IsTrue(ClientError.IsNoise("ResizeObserver loop completed with undelivered notifications."));
        Assert.IsTrue(ClientError.IsNoise("Failed to fetch"));
        Assert.IsTrue(ClientError.IsNoise("AbortError: The user aborted a request."));
        Assert.IsTrue(ClientError.IsNoise("TypeError: undefined", "at chrome-extension://abc/x.js:1:1"));
        const string adsBot = "Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.8010.36 Mobile Safari/537.36 (compatible; AdsBot-Google-Mobile; +http://www.google.com/mobile/adsbot.html)";
        Assert.IsTrue(ClientError.IsNoise("TypeError: Failed to fetch dynamically imported module: https://worklog.example.com/_app/immutable/nodes/4.x.js", null, adsBot));
        Assert.IsTrue(ClientError.IsNoise("TypeError: x", null, "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)"));
    }

    [TestMethod]
    public void 人のブラウザと自分のコードのエラーは残す()
    {
        Assert.IsFalse(ClientError.IsNoise("TypeError: Failed to fetch dynamically imported module: https://worklog.example.com/_app/immutable/nodes/4.x.js", null,
            "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.6.1 Mobile/15E148 Safari/604.1"));
        Assert.IsFalse(ClientError.IsNoise("TypeError: x is not a function", "at /_app/x.js"));
    }

    [TestMethod]
    public void まとまりの鍵にスタックを含めない()
    {
        var a = Sanitize(Base(""","stack":"at /_app/immutable/aaa.js" """))!;
        var b = Sanitize(Base(""","stack":"at /_app/immutable/bbb.js" """))!;
        Assert.AreEqual(ClientError.GroupKey(a), ClientError.GroupKey(b));
        var other = Sanitize("""{"message":"TypeError: x is not a function","path":"/nippou","kind":"render"}""")!;
        Assert.AreNotEqual(ClientError.GroupKey(a), ClientError.GroupKey(other));
    }
}
