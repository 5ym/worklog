using Worklog.Data;

namespace Worklog;

/// <summary>
/// ユーザーのプランを直接書き換える運用コマンド (旧 TS 版の lib/server/set-plan.ts)。HTTP の口は作らない。
///   docker exec worklog worklog set-plan                      一覧
///   docker exec worklog worklog set-plan &lt;email&gt; pro|free     変更
/// プランが効くのは ENFORCE_PLAN_LIMITS=true のときだけ
/// </summary>
public static class SetPlan
{
    sealed class Row
    {
        public string? Email { get; set; }
        public string Plan { get; set; } = "";
    }

    public static int Run(Settings settings, IReadOnlyList<string> args, TextWriter stdout, TextWriter stderr)
    {
        var path = settings.DatabasePath;
        using var c = new Db(path).Open();
        var email = args.Count > 0 ? args[0] : null;
        var plan = args.Count > 1 ? args[1] : null;

        if (string.IsNullOrEmpty(email))
        {
            var rows = c.Query<Row>("SELECT i.email, u.plan FROM users u LEFT JOIN identities i ON i.user_id = u.id ORDER BY i.email");
            if (rows.Count == 0) stdout.WriteLine("ユーザーがいません。");
            else
            {
                stdout.WriteLine($"{path}\n");
                foreach (var u in rows) stdout.WriteLine($"  {(u.Email ?? "(メールなし)").PadRight(32)} {u.Plan}");
            }
            stdout.WriteLine("\n変更: set-plan <email> pro|free");
            return 0;
        }

        if (plan is not ("pro" or "free"))
        {
            stderr.WriteLine($"プランは pro か free を指定してください: {plan ?? "(未指定)"}");
            return 1;
        }

        var userId = c.ExecuteScalar<string?>("SELECT user_id FROM identities WHERE email = @email LIMIT 1", Sql.Args(new { email }));
        if (userId is null)
        {
            stderr.WriteLine($"該当するユーザーがいません: {email}");
            stderr.WriteLine("一覧: set-plan");
            return 1;
        }

        c.Execute("UPDATE users SET plan = @plan, plan_updated_at = @now WHERE id = @userId", new { plan, now = Db.NowSec(), userId });
        stdout.WriteLine($"{email} を {plan} にしました。");
        return 0;
    }
}
