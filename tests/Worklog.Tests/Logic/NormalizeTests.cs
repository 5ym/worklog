using Worklog.Logic;

namespace Worklog.Tests.Logic;

/// <summary>normalize.test.ts を写したもの</summary>
[TestClass]
public sealed class NormalizeTests
{
    [TestMethod]
    public void スペース名だけならbacklog_comを補う() => Assert.AreEqual("example.backlog.com", Normalize.BacklogSpace("example"));

    [TestMethod]
    public void ホスト名が入っていればそのまま使う()
    {
        Assert.AreEqual("example.backlog.com", Normalize.BacklogSpace("example.backlog.com"));
        Assert.AreEqual("example.backlog.jp", Normalize.BacklogSpace("example.backlog.jp"));
        Assert.AreEqual("example.backlogtool.com", Normalize.BacklogSpace("example.backlogtool.com"));
    }

    [TestMethod]
    public void スキームと末尾スラッシュを落とす()
    {
        Assert.AreEqual("example.backlog.com", Normalize.BacklogSpace("https://example.backlog.com/"));
        Assert.AreEqual("example.backlog.com", Normalize.BacklogSpace("http://example.backlog.com"));
        Assert.AreEqual("example.backlog.com", Normalize.BacklogSpace("  example.backlog.com//  "));
    }

    [TestMethod]
    public void Backlogの空入力は空を返す()
    {
        Assert.AreEqual("", Normalize.BacklogSpace(""));
        Assert.AreEqual("", Normalize.BacklogSpace("   "));
    }

    [TestMethod]
    public void スキームを省略したらhttpsを補う() => Assert.AreEqual("https://example.openproject.com", Normalize.BaseUrl("example.openproject.com"));

    [TestMethod]
    public void 明示されたスキームは変えない()
    {
        Assert.AreEqual("http://op.internal:8080", Normalize.BaseUrl("http://op.internal:8080"));
        Assert.AreEqual("https://example.openproject.com", Normalize.BaseUrl("https://example.openproject.com"));
    }

    [TestMethod]
    public void 末尾スラッシュを落とす() => Assert.AreEqual("https://example.openproject.com", Normalize.BaseUrl("https://example.openproject.com///"));

    [TestMethod]
    public void BaseUrlの空入力は空を返す()
    {
        Assert.AreEqual("", Normalize.BaseUrl(""));
        Assert.AreEqual("", Normalize.BaseUrl("  "));
    }

    [TestMethod]
    public void カンマ区切りを分けて空要素を落とす()
    {
        Assert.AreSequenceEqual(new[] { "a@b.c", "d@e.f" }, Normalize.SplitList("a@b.c, d@e.f"));
        Assert.AreSequenceEqual(new[] { "a", "b" }, Normalize.SplitList(" a , , b ,"));
        Assert.IsEmpty(Normalize.SplitList(""));
        Assert.IsEmpty(Normalize.SplitList(",,,"));
    }

    [TestMethod]
    public void 自ホストのURLとslugをそのまま使う() =>
        Assert.AreEqual(("https://plane.example.com", "my-team"), Normalize.PlaneInput("https://plane.example.com", "my-team"));

    [TestMethod]
    public void スキームを補い末尾スラッシュとapi_v1を落とす()
    {
        Assert.AreEqual("https://plane.example.com", Normalize.PlaneInput("plane.example.com/", "my-team").BaseUrl);
        Assert.AreEqual(("https://plane.example.com", "my-team"), Normalize.PlaneInput("https://plane.example.com/api/v1/", "my-team"));
    }

    [TestMethod]
    public void 画面のURLならslugが空のときだけパスの先頭から拾う()
    {
        Assert.AreEqual(("https://plane.example.com", "my-team"), Normalize.PlaneInput("https://plane.example.com/My-Team/projects/abc/issues", ""));
        Assert.AreEqual("mine", Normalize.PlaneInput("https://plane.example.com/other/projects", "mine").Workspace);
        Assert.AreEqual("%zz", Normalize.PlaneInput("https://plane.example.com/%zz/projects", "").Workspace);
        Assert.AreEqual("", Normalize.PlaneInput("https://plane.example.com/god-mode/", "").Workspace);
    }

    [TestMethod]
    public void PlaneCloudは画面のホストをAPIのホストに付け替える() =>
        Assert.AreEqual(("https://api.plane.so", "my-team"), Normalize.PlaneInput("https://app.plane.so/my-team/", ""));

    [TestMethod]
    public void httpのままでも受け付ける() => Assert.AreEqual("http://192.168.1.10:8080", Normalize.PlaneInput("http://192.168.1.10:8080", "ws").BaseUrl);

    [TestMethod]
    public void 空や壊れた入力は空を返す()
    {
        Assert.AreEqual(("", "ws"), Normalize.PlaneInput("", "ws"));
        Assert.AreEqual("", Normalize.PlaneInput("https://exa mple.com", "ws").BaseUrl);
    }
}
