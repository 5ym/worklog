using Microsoft.Data.Sqlite;
using Worklog.Data;

namespace Worklog.Tests;

/// <summary>マイグレータ (旧 TS 版の lib/server/migrations.test.ts を写したもの)。実物のマイグレーションを直接呼ぶ</summary>
[TestClass]
public sealed class MigrationsTests
{
    sealed class TempDb : IDisposable
    {
        readonly string _dir = Directory.CreateTempSubdirectory("worklog-mig-").FullName;
        public string Path => System.IO.Path.Combine(_dir, "test.db");

        public SqliteConnection Open()
        {
            var c = new SqliteConnection(new SqliteConnectionStringBuilder { DataSource = Path, ForeignKeys = true, Pooling = false }.ToString());
            c.Open();
            c.Execute("PRAGMA journal_mode = WAL");
            c.Execute("PRAGMA busy_timeout = 15000");
            return c;
        }

        public void Dispose() => Directory.Delete(_dir, true);
    }

    sealed class KeyRow
    {
        public string Id { get; set; } = "";
        public string ExternalKey { get; set; } = "";
    }

    sealed class NameRow
    {
        public string Name { get; set; } = "";
    }

    static long Version(SqliteConnection c) => c.ExecuteScalar<long>("PRAGMA user_version");

    static List<string> Tables(SqliteConnection c) => [.. c.Query<NameRow>("SELECT name FROM sqlite_master WHERE type = 'table'").Select(r => r.Name)];

    [TestMethod]
    public void まっさらなDBを最新まで上げる()
    {
        using var t = new TempDb();
        using var c = t.Open();
        Db.Migrate(c);
        Assert.AreEqual(Migrations.All.Length, Version(c));
        foreach (var name in new[] { "users", "identities", "sessions", "source_credentials", "user_settings" })
            Assert.Contains(name, Tables(c));
    }

    [TestMethod]
    public void 二重に呼んでも何も起きない()
    {
        using var t = new TempDb();
        using var c = t.Open();
        Db.Migrate(c);
        var before = Tables(c).Order().ToList();
        Db.Migrate(c);
        Assert.AreEqual(Migrations.All.Length, Version(c));
        Assert.AreSequenceEqual(before, Tables(c).Order().ToList());
    }

    [TestMethod]
    public void 別の接続から続けて呼んでも二重適用にならない()
    {
        using var t = new TempDb();
        using var a = t.Open();
        using var b = t.Open();
        Db.Migrate(a);
        Db.Migrate(b);
        Assert.AreEqual(Migrations.All.Length, Version(a));
        Assert.AreEqual(Migrations.All.Length, Version(b));
        Assert.HasCount(1, Tables(a).Where(n => n == "users"));
    }

    [TestMethod]
    public async Task 別の接続から同時に呼んでも二重適用にならない()
    {
        // ローリング更新の想定。BEGIN IMMEDIATE でロックを取らない実装だと、両方が同じ user_version を読んで片方が落ちる
        using var t = new TempDb();
        var tasks = Enumerable.Range(0, 4).Select(_ => Task.Run(() =>
        {
            using var c = t.Open();
            Db.Migrate(c);
        }, TestContext.CancellationToken)).ToArray();
        await Task.WhenAll(tasks);
        using var check = t.Open();
        Assert.AreEqual(Migrations.All.Length, Version(check));
    }

    public TestContext TestContext { get; set; } = null!;

    [TestMethod]
    public void 途中のバージョンから続きだけを適用する()
    {
        using var t = new TempDb();
        using var c = t.Open();
        Db.Migrate(c, Migrations.All[..2]);
        Assert.AreEqual(2, Version(c));
        Db.Migrate(c);
        Assert.AreEqual(Migrations.All.Length, Version(c));
        Assert.Contains("user_settings", Tables(c));
    }

    [TestMethod]
    public void 壊れたマイグレーションはロールバックしバージョンを進めない()
    {
        using var t = new TempDb();
        using var c = t.Open();
        string[] broken = [.. Migrations.All, "THIS IS NOT SQL;"];
        var e = Assert.Throws<InvalidOperationException>(() => Db.Migrate(c, broken));
        Assert.Contains("マイグレーションの適用に失敗", e.Message);
        Assert.AreEqual(Migrations.All.Length, Version(c));
    }

    [TestMethod]
    public void 移行9は既存の接続のexternal_keyをmetaから埋める()
    {
        using var t = new TempDb();
        using var c = t.Open();
        Db.Migrate(c, Migrations.All[..8]);
        c.Execute("INSERT INTO users (id, created_at) VALUES ('u1', 0)");
        void Insert(string id, string kind, string meta) =>
            c.Execute("INSERT INTO source_credentials (id, user_id, kind, secret, meta, created_at, updated_at) VALUES (@id, 'u1', @kind, 'enc', @meta, 0, 0)", new { id, kind, meta });
        Insert("c1", "slack", """{"teamId":"T123","teamName":"A社"}""");
        Insert("c2", "github", """{"installationId":"999"}""");
        Insert("c3", "backlog", """{"space":"example.backlog.com"}""");
        Insert("c4", "redmine", """{"baseUrl":"https://rm.example"}""");

        Db.Migrate(c);

        var keys = c.Query<KeyRow>("SELECT id, external_key FROM source_credentials ORDER BY id").Select(r => (r.Id, r.ExternalKey)).ToList();
        Assert.AreSequenceEqual(new[] { ("c1", "T123"), ("c2", "999"), ("c3", "example.backlog.com"), ("c4", "https://rm.example") }, keys);

        void InsertV2(string id, string kind, string key) =>
            c.Execute("INSERT INTO source_credentials (id, user_id, kind, external_key, secret, meta, created_at, updated_at) VALUES (@id, 'u1', @kind, @key, 'enc', '{}', 0, 0)", new { id, kind, key });
        // 同じ接続先はもう増やせない (貼り直しは更新になる)
        Assert.Throws<SqliteException>(() => InsertV2("c9", "slack", "T123"));
        // 別のワークスペースなら足せる
        InsertV2("c9", "slack", "T456");
        Assert.AreEqual(2L, c.ExecuteScalar<long>("SELECT COUNT(*) AS n FROM source_credentials WHERE kind = 'slack'"));
    }
}
