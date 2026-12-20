using Worklog.Server;
using Worklog.Server.Pages;

namespace Worklog.Slices;

/// <summary>ログイン後の道具の画面 (連携・稼働表・日報)。データは Server/Pages の load とアクションが作る</summary>
public static class ToolRoutes
{
    /// <summary>連携の画面とフォームアクション (?/slack など・?/sourceRequest・?/disconnect)</summary>
    public static void MapConnect(this WebApplication app)
    {
        var actions = new Dictionary<string, PageKit.PageAction>
        {
            ["sourceRequest"] = async http => ToData(await PageRoutes.Service<ConnectPage>(http).SourceRequest(http)),
            ["disconnect"] = async http => ToData(await PageRoutes.Service<ConnectPage>(http).Disconnect(http)),
        };
        foreach (var kind in ConnectPage.FormKinds)
            actions[kind] = async http => ToData(await PageRoutes.Service<ConnectPage>(http).Connect(http, kind));

        app.MapPage("/connect", (http, form) =>
        {
            var data = PageRoutes.Service<ConnectPage>(http).Load(http);
            // 失敗したら秘密でない入力を戻す (旧画面は use:enhance で入力が残った。トークンは戻さない)
            var posted = form is { Status: >= 400 } && http.Request.HasFormContentType ? http.Request.Form : null;
            // 接続のアクションの結果か (旧画面は use:enhance で、URL も見た記録もそのままだった)
            var afterConnect = form is not null && ConnectPage.FormKinds.Contains(Ui.ActionName(http.Request));
            return Pages.Connect.Create(new ConnectView(Chrome.For(http), data, FromData(form), http.Request.Query, posted, afterConnect));
        }, actions);
    }

    /// <summary>稼働表と日報。集計は後から流す (Layout の tail で待つ)</summary>
    public static void MapReport(this WebApplication app)
    {
        app.MapPage("/reports/{month}", async (http, _) =>
        {
            var month = http.GetRouteValue("month") as string ?? "";
            var data = await PageRoutes.Service<ReportPage>(http).Load(http, month);
            return Pages.Report.Create(new PageModel<ReportPageModel>(Chrome.For(http), data));
        });
        app.MapPage("/nippou", async (http, _) =>
        {
            var data = await PageRoutes.Service<NippouPage>(http).Load(http);
            return Pages.Nippou.Create(new PageModel<NippouModel>(Chrome.For(http), data));
        });
    }

    /// <summary>SvelteKit の return / fail と同じく、値のある鍵だけを form に入れる (成功は ok・kind の順)</summary>
    static ActionData ToData(ActionResult<ConnectForm> r)
    {
        var f = r.Data;
        List<(string, object?)> fields = [];
        if (f.Ok is { } ok) fields.Add(("ok", ok));
        if (f.Kind is { } kind) fields.Add(("kind", kind));
        if (f.Error is { } error) fields.Add(("error", error));
        if (f.Disconnected is { } disconnected) fields.Add(("disconnected", disconnected));
        if (f.Requested is { } requested) fields.Add(("requested", requested));
        if (f.RequestError is { } requestError) fields.Add(("requestError", requestError));
        return new ActionData(r.Status, [.. fields]);
    }

    static ConnectForm? FromData(ActionData? d) => d is null ? null : new(
        d.Str("kind"),
        d.Str("error"),
        d.Flag("ok") ? true : null,
        d.Flag("disconnected") ? true : null,
        d.Flag("requested") ? true : null,
        d.Str("requestError"));
}
