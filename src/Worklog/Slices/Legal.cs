namespace Worklog.Slices;

/// <summary>
/// 運営者の情報 (旧 TS 版の lib/legal.ts)。利用規約・プライバシーポリシー (どちらも雛形) に差し込む。
/// 自分のサーバーを人に使わせるなら、ここと両ページ (Pages/Terms.cshtml・Pages/Privacy.cshtml) の本文を自分の運用に合わせて書き換える。
/// 空のままだと両ページに「未記入」の警告が出る
/// </summary>
public static class Legal
{
    /// <summary>運営者名 (個人名・屋号・法人名)</summary>
    public const string Name = "";
    /// <summary>問い合わせ先メールアドレス</summary>
    public const string Email = "";
    public const string ServiceName = "worklog";
    /// <summary>規約・ポリシーの最終改定日 (YYYY-MM-DD)</summary>
    public const string UpdatedAt = "";

    /// <summary>未記入の必須項目</summary>
    public static IReadOnlyList<string> Missing()
    {
        List<string> missing = [];
#pragma warning disable CA1508, CS0162 // 書き換えて使う定数なので、空かどうかは実行時の判定のまま置く
        if (Name.Length == 0) missing.Add("運営者名");
        if (Email.Length == 0) missing.Add("問い合わせ先メールアドレス");
#pragma warning restore CA1508, CS0162
        return missing;
    }

    /// <summary>未記入なら分かる形で出す (空欄で公開されるより目立つほうがよい)</summary>
    public static string Field(string value) => value.Length > 0 ? value : "（未記入）";
}
