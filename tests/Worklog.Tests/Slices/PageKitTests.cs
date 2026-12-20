using Microsoft.AspNetCore.Http;
using Worklog.Slices;

namespace Worklog.Tests.Slices;

[TestClass]
public sealed class PageKitTests
{
    // 期待値は Node の new URL + URLSearchParams (SvelteKit の get_action_location) で出したもの
    [TestMethod]
    [DataRow("?/slack", "/connect")]
    [DataRow("?/slack&x=a+b", "/connect?x=a+b")]
    [DataRow("?x=%7E&/disconnect", "/connect?x=%7E")]
    [DataRow("?x=1", "/connect?x=1")]
    [DataRow("?/a&/a=1&y", "/connect?y=")]
    [DataRow("", "/connect")]
    [DataRow("?%2Fa=1&b=%E3%81%82", "/connect?b=%E3%81%82")]
    public void アクションのlocationはSvelteKitと同じ(string query, string expected)
    {
        var http = new DefaultHttpContext();
        http.Request.Path = "/connect";
        http.Request.QueryString = new QueryString(query);
        Assert.AreEqual(expected, PageKit.ActionLocation(http.Request));
    }
}
