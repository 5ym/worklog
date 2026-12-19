using Worklog.Server;

namespace Worklog.Tests.Server;

/// <summary>戻り先をサイトの中の道に限る (local-path.test.ts)</summary>
[TestClass]
public sealed class LocalPathTests
{
    [TestMethod]
    public void サイト内の道はそのまま返す()
    {
        Assert.AreEqual("/", LocalPath.Of("/"));
        Assert.AreEqual("/account?upgraded=1#plan", LocalPath.Of("/account?upgraded=1#plan"));
        Assert.AreEqual("/settings", LocalPath.Of("/settings"));
        // 空のクエリとフラグメントは URL と同じく落とす
        Assert.AreEqual("/x", LocalPath.Of("/x?"));
        Assert.AreEqual("/x", LocalPath.Of("/x#"));
    }

    [TestMethod]
    [DataRow("//evil.example")]
    [DataRow("//evil.example/path")]
    [DataRow("/\\evil.example")]
    [DataRow("/\\\\evil.example")]
    [DataRow("https://evil.example")]
    [DataRow("javascript:alert(1)")]
    [DataRow("evil.example")]
    [DataRow("")]
    [DataRow(null)]
    [DataRow("/\t/evil.example")]
    [DataRow("/\n/evil.example")]
    public void 外を指すものはnull(string? next) => Assert.IsNull(LocalPath.Of(next));

    [TestMethod]
    public void URLと同じく畳んで逃がす()
    {
        Assert.AreEqual("/b", LocalPath.Of("/a/../b"));
        Assert.AreEqual("/a%20b?x=1%202", LocalPath.Of("/a b?x=1 2"));
        Assert.AreEqual("/%E6%97%A5%E5%A0%B1", LocalPath.Of("/日報"));
    }
}
