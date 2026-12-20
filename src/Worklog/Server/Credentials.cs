using System.Text.Json;
using System.Text.Json.Nodes;
using Worklog.Data;

namespace Worklog.Server;

/// <summary>保存した接続 (復号済み)。集計にだけ使う</summary>
public sealed record StoredCredential(string Id, string ExternalKey, string Secret, JsonObject Meta, long CreatedAt, long UpdatedAt);

/// <summary>保存した接続のうち、復号せずに扱える範囲 (画面に出すのはこちら)</summary>
public sealed record CredentialMeta(string Id, string ExternalKey, JsonObject Meta, long CreatedAt, long UpdatedAt);

/// <summary>
/// 取得ソースの資格情報 (旧 TS 版の lib/server/credentials.ts)。1 ソースに複数の接続を持てる。
/// 同じ接続先かは externalKey (Slack の team_id など) で見る: 貼り直しなら更新、別の接続先なら追加
/// </summary>
public sealed class Credentials(Db db, Crypto crypto)
{
    sealed class Row
    {
        public string Id { get; set; } = "";
        public string ExternalKey { get; set; } = "";
        public string Secret { get; set; } = "";
        public string Meta { get; set; } = "{}";
        public long CreatedAt { get; set; }
        public long UpdatedAt { get; set; }
    }

    /// <summary>meta の書き方 (JSON.stringify と同じく日本語や記号をそのまま書く)</summary>
    public static readonly JsonSerializerOptions MetaJson = new() { Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping };

    List<Row> Rows(string userId, string kind)
    {
        using var c = db.Open();
        return c.Query<Row>("""
            SELECT id, external_key, secret, meta, created_at, updated_at
            FROM source_credentials WHERE user_id = @userId AND kind = @kind
            ORDER BY created_at
            """, Sql.Args(new { userId, kind }));
    }

    static JsonObject ParseMeta(string meta) => JsonNode.Parse(meta) as JsonObject ?? [];

    /// <summary>接続を保存する。同じ externalKey があれば更新、無ければ追加</summary>
    public void Save(string userId, string kind, string externalKey, string secret, JsonObject? meta = null)
    {
        var now = Db.NowSec();
        using var c = db.Open();
        c.Execute("""
            INSERT INTO source_credentials
              (id, user_id, kind, external_key, secret, meta, created_at, updated_at)
            VALUES (@id, @userId, @kind, @externalKey, @secret, @meta, @now, @now)
            ON CONFLICT (user_id, kind, external_key)
            DO UPDATE SET secret = excluded.secret,
                          meta = excluded.meta,
                          updated_at = excluded.updated_at
            """, new { id = Crypto.RandomId(), userId, kind, externalKey, secret = crypto.Encrypt(secret), meta = (meta ?? []).ToJsonString(MetaJson), now });
    }

    /// <summary>集計で使う。復号するので画面には使わない</summary>
    public List<StoredCredential> List(string userId, string kind) =>
        [.. Rows(userId, kind).Select(r => new StoredCredential(r.Id, r.ExternalKey, crypto.Decrypt(r.Secret), ParseMeta(r.Meta), r.CreatedAt, r.UpdatedAt))];

    /// <summary>復号せずに接続の状況だけ (画面用)</summary>
    public List<CredentialMeta> ListMeta(string userId, string kind) =>
        [.. Rows(userId, kind).Select(r => new CredentialMeta(r.Id, r.ExternalKey, ParseMeta(r.Meta), r.CreatedAt, r.UpdatedAt))];

    /// <summary>接続を 1 件だけ消す。本人の行であることを条件に入れる</summary>
    public bool DeleteById(string userId, string id)
    {
        using var c = db.Open();
        return c.Execute("DELETE FROM source_credentials WHERE user_id = @userId AND id = @id", new { userId, id }) > 0;
    }

    /// <summary>そのソースの接続を全部消す</summary>
    public void Delete(string userId, string kind)
    {
        using var c = db.Open();
        c.Execute("DELETE FROM source_credentials WHERE user_id = @userId AND kind = @kind", new { userId, kind });
    }

    /// <summary>
    /// そのソースの接続を順に処理する。並べないのは、同じ接続先へ同時に投げてレート制限を踏まないため。
    /// 1 接続で例外が出たら投げ直す (ソース単位の失敗として report が吸収する)
    /// </summary>
    public async Task<List<TResult>> ForEachConnection<TResult>(string userId, string kind, Func<StoredCredential, Task<TResult>> fn, IReadOnlySet<string>? allowed = null)
    {
        var results = new List<TResult>();
        foreach (var cred in List(userId, kind))
        {
            if (allowed is not null && !allowed.Contains(cred.Id)) continue;
            results.Add(await fn(cred));
        }
        return results;
    }
}
