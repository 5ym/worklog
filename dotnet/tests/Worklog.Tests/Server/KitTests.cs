using Microsoft.AspNetCore.Http;
using Worklog.Logic;
using Worklog.Server;

namespace Worklog.Tests.Server;

[TestClass]
public sealed class KitTests
{
    static bool WantsJson(string accept)
    {
        var http = new DefaultHttpContext();
        http.Request.Headers.Accept = accept;
        return Kit.WantsJson(http.Request);
    }

    [TestMethod]
    public void AcceptはSvelteKitのnegotiateと同じ順で選ぶ()
    {
        Assert.IsFalse(WantsJson(""));
        Assert.IsFalse(WantsJson("text/html"));
        Assert.IsTrue(WantsJson("application/json"));
        Assert.IsTrue(WantsJson("*/*"));
        // 同じ q ならワイルドカードは具体的な型より後
        Assert.IsFalse(WantsJson("*/*, text/html"));
        Assert.IsTrue(WantsJson("text/html;q=0.5, application/json"));
    }

    [TestMethod]
    public void 対の無いサロゲートはUFFFDに替えて読む()
    {
        Assert.AreEqual("""{"message":"\uFFFD","x":"\ud83d\ude00"}""", ClientError.ReplaceLoneSurrogates("""{"message":"\ud800","x":"\ud83d\ude00"}"""));
        Assert.AreEqual("""["\uFFFD"]""", ClientError.ReplaceLoneSurrogates("""["\udc00"]"""));
    }

    [TestMethod]
    public void JSの空白で伏せる()
    {
        Assert.DoesNotContain("abcdef123", Redact.Apply("Authorization: Bearer\u00A0abcdef123"));
        Assert.AreEqual("x", JsText.Trim("\uFEFF x\u3000"));
    }
}
