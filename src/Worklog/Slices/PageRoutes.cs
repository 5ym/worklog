using Worklog.Logic;
using Worklog.Server;
using Worklog.Server.Pages;

namespace Worklog.Slices;

/// <summary>画面の道 (トップ・ログイン・稼働表の LP・規約・アカウント・管理) とエラー画面</summary>
public static class PageRoutes
{
    public static void MapPages(this WebApplication app)
    {
        Kit.RenderPageError = RenderError;

        app.MapPage("/", (http, _) => Slices.Pages.Home.Create(new PageModel<HomeModel>(Chrome.For(http), Service<HomePage>(http).Load(http))));
        app.MapPage("/login", (http, _) =>
        {
            if (http.SessionUser() is not null) throw new KitRedirect(303, "/");
            return Slices.Pages.Login.Create(new LoginModel(Chrome.For(http)));
        });
        app.MapPage("/kadouhyou", (http, _) => Slices.Pages.Kadouhyou.Create(new PageModel<KadouhyouModel>(Chrome.For(http), Service<KadouhyouPage>(http).Load(http))));
        app.MapConnect();
        app.MapReport();
        app.MapPage("/terms", (http, _) => Slices.Pages.Terms.Create(new DocModel(Chrome.For(http))));
        app.MapPage("/privacy", (http, _) => Slices.Pages.Privacy.Create(new DocModel(Chrome.For(http))));
        app.MapPage("/account", Account, new Dictionary<string, PageKit.PageAction>
        {
            // ここだけフォームアクションなのは、発行したキーを一度だけ画面に出すため (URL に載せると履歴やログに残る)
            ["apiKeyCreate"] = http =>
            {
                var user = http.RequireUser();
                return Task.FromResult(ActionData.Ok(("apiKey", http.RequestServices.GetRequiredService<ApiKeys>().Issue(user.Id))));
            },
            ["apiKeyRevoke"] = http =>
            {
                var user = http.RequireUser();
                http.RequestServices.GetRequiredService<ApiKeys>().Revoke(user.Id);
                return Task.FromResult(ActionData.Ok(("apiKeyRevoked", true)));
            },
        });
        app.MapPage("/admin", Admin, new Dictionary<string, PageKit.PageAction>
        {
            // 呼び出し元が管理者であることを毎回確かめる
            ["role"] = async http =>
            {
                var (admin, user) = RequireAdmin(http);
                var target = await PageKit.Field(http, "userId");
                var grant = await PageKit.Field(http, "grant") == "1";
                var error = admin.SetAdminFlag(user, target, grant);
                return error is not null ? ActionData.Fail(400, ("roleError", error)) : ActionData.Ok(("roleChanged", true), ("granted", grant));
            },
            // 対応が済んだ要望を消す。残っている＝未対応、という状態にする
            ["deleteRequest"] = async http =>
            {
                var (admin, _) = RequireAdmin(http);
                var id = await PageKit.Field(http, "id");
                return admin.DeleteSourceRequest(id) ? ActionData.Ok(("requestDeleted", true)) : ActionData.Fail(400, ("requestError", "見つかりませんでした。"));
            },
        });

        // どの道にも当たらないものは +error.svelte の 404 (SvelteKit と同じく Accept によらず画面)
        app.MapFallback((HttpContext http) => RenderError(http, 404, "Not Found")).WithMetadata(PageRoute.Instance);
    }

    internal static T Service<T>(HttpContext http) where T : notnull => http.RequestServices.GetRequiredService<T>();

    static Task RenderError(HttpContext http, int status, string message)
    {
        return Ui.Page(Slices.Pages.Error.Create(new ErrorModel(Chrome.For(http), status, message)), status).ExecuteAsync(http);
    }

    static IResult Account(HttpContext http, ActionData? form)
    {
        var user = http.RequireUser();
        var s = http.RequestServices;
        var kinds = s.GetRequiredService<Worklog.Sources.Connections>().Summary(user.Id).ConnectedKinds;
        return Slices.Pages.Account.Create(new AccountModel(
            Chrome.For(http),
            s.GetRequiredService<Entitlements>().GetPlan(user.Id),
            kinds,
            Entitlements.FreeMonthFloor(),
            http.Request.Query.ContainsKey("confirm_error"),
            s.GetRequiredService<ApiKeys>().GetInfo(user.Id),
            http.Origin(),
            form));
    }

    /// <summary>管理者でなければ 404 (存在自体を伏せる)</summary>
    static (Admin Admin, SessionUser User) RequireAdmin(HttpContext http)
    {
        var admin = http.RequestServices.GetRequiredService<Admin>();
        var user = http.SessionUser();
        if (user is null || !admin.IsAdmin(user)) throw new KitError(404, "Not found");
        return (admin, user);
    }

    static IResult Admin(HttpContext http, ActionData? form)
    {
        var (admin, user) = RequireAdmin(http);
        var settings = http.RequestServices.GetRequiredService<Settings>();
        return Slices.Pages.Admin.Create(new AdminModel(
            Chrome.For(http),
            settings.EnforcePlanLimits,
            admin.Overview(),
            admin.SourceRequests(),
            admin.PaywallByMonth(),
            admin.SettingsDistribution(),
            admin.RecentUsers(),
            [.. settings.AdminIdentifiers],
            user.Id,
            form));
    }
}
