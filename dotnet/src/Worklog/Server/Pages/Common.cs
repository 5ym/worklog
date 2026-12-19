namespace Worklog.Server.Pages;

/// <summary>何が設定済みか (env.ts の configStatus)。未設定でもトップは開き、何を設定すべきかを画面に出す</summary>
/// <param name="Github">ログインの GitHub OAuth App</param>
/// <param name="GithubApp">取得ソースの GitHub App</param>
/// <param name="EncryptionKey">資格情報の暗号化キー (開発ビルドは固定キーで true)</param>
/// <param name="EnforcePlanLimits">プラン制限を適用しているか</param>
public sealed record ConfigStatus(bool Github, bool GithubApp, bool EncryptionKey, bool EnforcePlanLimits)
{
    public static ConfigStatus From(Settings settings) =>
        new(settings.GithubConfigured, settings.GithubAppConfigured, settings.EncryptionKeyConfigured, settings.EnforcePlanLimits);
}

/// <summary>
/// フォームのアクションの結果 (SvelteKit の actions)。Status が 400 以上なら fail(status, data)、
/// それ以外は成功で Data がそのまま form に入る
/// </summary>
public sealed record ActionResult<T>(int Status, T Data)
{
    /// <summary>fail(...) か</summary>
    public bool IsFailure => Status >= 400;

    public static ActionResult<T> Ok(T data) => new(200, data);

    public static ActionResult<T> Fail(int status, T data) => new(status, data);
}

/// <summary>時間切れで途中までのソース (日報の画面用)</summary>
public sealed record PendingSource(string Label, int Done, int Total);

/// <summary>取得に失敗したソース</summary>
public sealed record SourceFailure(string Kind, string? Error);
