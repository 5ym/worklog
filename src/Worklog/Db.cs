using Microsoft.Data.Sqlite;

namespace Worklog.Data;

/// <summary>
/// SQLite (旧 TS 版の lib/server/db.ts)。今の DB ファイルをそのまま読む: スキーマは <see cref="Migrations"/>、WAL、外部キーは ON。
///
/// bun:sqlite は 1 本の接続を使い回していたが、ここは使うたびに開く (Microsoft.Data.Sqlite がプールする)。
/// マイグレーションは最初に開いたとき (= 起動後の最初の /healthz など) に走る。終わるまで開けない
/// </summary>
public sealed class Db
{
    readonly string _connectionString;
    readonly Lock _migrateLock = new();
    volatile bool _migrated;

    public Db(Settings settings) : this(settings.DatabasePath) { }

    public Db(string path)
    {
        if (path != ":memory:" && Path.GetDirectoryName(Path.GetFullPath(path)) is { } dir) Directory.CreateDirectory(dir);
        _connectionString = new SqliteConnectionStringBuilder
        {
            DataSource = path,
            Mode = SqliteOpenMode.ReadWriteCreate,
            ForeignKeys = true,
            // マイグレーションは他のプロセスのロックを待つことがあるので長めに取る (busy_timeout = 15000 と同じ)
            DefaultTimeout = 15,
        }.ToString();
    }

    public SqliteConnection Open()
    {
        var c = OpenRaw();
        if (!_migrated)
        {
            lock (_migrateLock)
            {
                if (!_migrated)
                {
                    try
                    {
                        Migrate(c);
                    }
                    catch
                    {
                        c.Dispose();
                        throw;
                    }
                    _migrated = true;
                }
            }
        }
        return c;
    }

    SqliteConnection OpenRaw()
    {
        var c = new SqliteConnection(_connectionString);
        c.Open();
        c.Execute("PRAGMA journal_mode = WAL");
        c.Execute("PRAGMA busy_timeout = 15000");
        return c;
    }

    /// <summary>今の Unix 時刻 (秒)</summary>
    public static long NowSec() => DateTimeOffset.UtcNow.ToUnixTimeSeconds();

    /// <summary>
    /// 1 件ずつ、書き込みロックを取ってから version を読んで適用する (migrations.ts の migrate と同じ)。
    /// BEGIN IMMEDIATE を先に打つので、2 つ同時に起動しても後のほうはロックを待ち、user_version を読み直して何もしない
    /// </summary>
    internal static void Migrate(SqliteConnection c, IReadOnlyList<string>? migrations = null)
    {
        migrations ??= Migrations.All;
        for (; ; )
        {
            c.Execute("BEGIN IMMEDIATE");
            try
            {
                var version = (int)c.ExecuteScalar<long>("PRAGMA user_version");
                if (version >= migrations.Count)
                {
                    c.Execute("COMMIT");
                    return;
                }
                c.Execute(migrations[version]);
                // user_version は引数で渡せないので直接埋める (整数なので安全)
                c.Execute($"PRAGMA user_version = {version + 1}");
                c.Execute("COMMIT");
            }
            catch (Exception e)
            {
                c.Execute("ROLLBACK");
                throw new InvalidOperationException($"マイグレーションの適用に失敗しました: {e.Message}", e);
            }
        }
    }
}
