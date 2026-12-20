using System.Net;
using Worklog.Server;

namespace Worklog.Tests.Server;

/// <summary>接続失敗とレート制限の試し直し (http.test.ts)</summary>
[TestClass]
public sealed class SourceHttpTests
{
    sealed class Stub(Func<int, HttpResponseMessage> respond) : HttpMessageHandler
    {
        public int Calls;

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken) =>
            Task.FromResult(respond(Interlocked.Increment(ref Calls)));
    }

    static HttpResponseMessage Status(int code, string? retryAfter = null)
    {
        var res = new HttpResponseMessage((HttpStatusCode)code) { Content = new StringContent("") };
        if (retryAfter is not null) res.Headers.TryAddWithoutValidation("retry-after", retryAfter);
        return res;
    }

    static Func<HttpRequestMessage> Get => () => new(HttpMethod.Get, "https://example.test/");

    public TestContext TestContext { get; set; } = null!;

    [TestMethod]
    public async Task 一度きりの接続失敗ならやり直して成功を返す()
    {
        var stub = new Stub(n => n == 1 ? throw new HttpRequestException("Unable to connect") : Status(200));
        using var http = new HttpClient(stub);
        using var res = await SourceHttp.FetchWithRetry(http, Get, new("openproject"), TestContext.CancellationToken);
        Assert.AreEqual(HttpStatusCode.OK, res.StatusCode);
        Assert.AreEqual(2, stub.Calls);
    }

    [TestMethod]
    public async Task 接続失敗が続けば元の例外を3回で投げる()
    {
        var stub = new Stub(_ => throw new HttpRequestException("Unable to connect"));
        using var http = new HttpClient(stub);
        var e = await Assert.ThrowsAsync<HttpRequestException>(() => SourceHttp.FetchWithRetry(http, Get, new("openproject"), TestContext.CancellationToken));
        Assert.AreEqual("Unable to connect", e.Message);
        Assert.AreEqual(3, stub.Calls);
    }

    [TestMethod]
    public async Task レート制限は待って再試行する()
    {
        var stub = new Stub(n => n == 1 ? Status(429, "1") : Status(200));
        using var http = new HttpClient(stub);
        using var res = await SourceHttp.FetchWithRetry(http, Get, new("slack"), TestContext.CancellationToken);
        Assert.AreEqual(HttpStatusCode.OK, res.StatusCode);
        Assert.AreEqual(2, stub.Calls);
    }

    [TestMethod]
    public async Task レート制限が続けばSourceErrorにする()
    {
        using var http = new HttpClient(new Stub(_ => Status(429, "1")));
        var e = await Assert.ThrowsAsync<SourceError>(() => SourceHttp.FetchWithRetry(http, Get, new("slack") { Attempts = 2 }, TestContext.CancellationToken));
        Assert.AreEqual("slack", e.SourceName);
    }

    [TestMethod]
    public async Task 接続失敗でレート制限の回数を使い切らない()
    {
        var stub = new Stub(n => n switch
        {
            1 => throw new HttpRequestException("Unable to connect"),
            2 => Status(429, "1"),
            _ => Status(200),
        });
        using var http = new HttpClient(stub);
        using var res = await SourceHttp.FetchWithRetry(http, Get, new("slack") { Attempts = 2 }, TestContext.CancellationToken);
        Assert.AreEqual(HttpStatusCode.OK, res.StatusCode);
        Assert.AreEqual(3, stub.Calls);
    }
}
