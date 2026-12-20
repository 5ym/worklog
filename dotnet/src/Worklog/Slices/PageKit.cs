using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using Worklog.Server;

namespace Worklog.Slices;

/// <summary>
/// フォームアクションの返り値 (SvelteKit の <c>return {...}</c> と <c>fail(status, {...})</c>)。
/// 値は文字列・真偽・null だけ (画面がそれ以上を要らない)
/// </summary>
public sealed class ActionData(int status, params (string Key, object? Value)[] fields)
{
    public int Status { get; } = status;
    public IReadOnlyList<(string Key, object? Value)> Fields { get; } = fields;

    public static ActionData Ok(params (string Key, object? Value)[] fields) => new(200, fields);
    public static ActionData Fail(int status, params (string Key, object? Value)[] fields) => new(status, fields);

    object? Get(string key) => Fields.FirstOrDefault(f => f.Key == key).Value;
    public string? Str(string key) => Get(key) as string;
    public bool Flag(string key) => Get(key) is true;

    /// <summary>devalue.stringify と同じ形 (平らな object だけ。同じ値は 1 つにまとめる)</summary>
    public string Devalue()
    {
        List<string> values = [];
        Dictionary<string, int> seen = [];
        int Index(object? v)
        {
            var json = v switch
            {
                null => "null",
                bool b => b ? "true" : "false",
                string s => PageKit.Quote(s),
                _ => throw new InvalidOperationException("フォームの値は文字列・真偽・null だけ"),
            };
            if (seen.TryGetValue(json, out var i)) return i;
            values.Add(json);
            return seen[json] = values.Count; // 0 番は object 自身
        }
        var props = Fields.Select(f => $"{PageKit.Quote(f.Key)}:{Index(f.Value)}").ToList();
        return $"[{{{string.Join(',', props)}}}{string.Concat(values.Select(v => "," + v))}]";
    }
}

[JsonSerializable(typeof(string))]
internal sealed partial class PageJson : JsonSerializerContext
{
    /// <summary>JSON.stringify と同じく日本語をそのまま書く</summary>
    public static readonly PageJson Relaxed = new(new JsonSerializerOptions { Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping });
}

/// <summary>画面の道 (+page.server.ts の load と actions) を SvelteKit と同じ振る舞いで張る</summary>
public static class PageKit
{
    /// <summary>画面を描く。form はフォームアクションの結果 (GET では null)</summary>
    public delegate Task<IResult> Render(HttpContext http, ActionData? form);

    /// <summary>描くのに待ちが要らない画面</summary>
    public delegate IResult SyncRender(HttpContext http, ActionData? form);

    public delegate Task<ActionData> PageAction(HttpContext http);

    static readonly string[] GetHead = ["GET", "HEAD"];
    static readonly string[] Options = ["OPTIONS"];
    static readonly string[] Others = ["PUT", "PATCH", "DELETE"];

    /// <summary>
    /// 画面の道を張る。GET・HEAD で描き、POST は <c>?/name</c> のアクションを動かしてから描き直す。
    /// エラーは PageRoute の目印で +error.svelte と同じ画面になる
    /// </summary>
    public static void MapPage(this WebApplication app, string path, SyncRender render, IReadOnlyDictionary<string, PageAction>? actions = null) =>
        app.MapPage(path, (http, form) => Task.FromResult(render(http, form)), actions);

    public static void MapPage(this WebApplication app, string path, Render render, IReadOnlyDictionary<string, PageAction>? actions = null)
    {
        app.MapMethods(path, GetHead, Task<IResult> (HttpContext http) => render(http, null)).WithMetadata(PageRoute.Instance);
        app.MapPost(path, Task<IResult> (HttpContext http) => Post(http, render, actions)).WithMetadata(PageRoute.Instance);
        // SvelteKit と同じく OPTIONS は 204、決めていないメソッドは 405
        app.MapMethods(path, Options, (HttpContext http) =>
        {
            http.Response.Headers.Allow = "GET, HEAD, OPTIONS";
            return Results.StatusCode(204);
        });
        var allow = actions is null ? "GET, OPTIONS, HEAD" : "GET, POST, OPTIONS, HEAD";
        app.MapMethods(path, Others, (HttpContext http) =>
        {
            http.Response.StatusCode = 405;
            http.Response.Headers.Allow = allow;
            return http.Response.WriteAsync($"{http.Request.Method} method not allowed");
        });
    }

    /// <summary>
    /// SvelteKit の is_action_json_request: Accept で JSON を選ぶ要求 (use:enhance の fetch) には結果を JSON で返す。
    /// Accept が無いときは */* として扱う (JSON)
    /// </summary>
    static bool WantsActionJson(HttpRequest req) => req.Headers.Accept.Count == 0 || Kit.WantsJson(req);

    static async Task<IResult> Post(HttpContext http, Render render, IReadOnlyDictionary<string, PageAction>? actions)
    {
        var json = WantsActionJson(http.Request);
        var location = ActionLocation(http.Request);
        if (actions is null)
        {
            http.Response.Headers.Allow = "GET";
            if (json) return ActionJson(405, ErrorBody(location, 405, "Method Not Allowed"));
            throw new KitError(405, "Method Not Allowed");
        }
        if (!actions.TryGetValue(Ui.ActionName(http.Request), out var action))
        {
            if (json) return ActionJson(404, ErrorBody(location, 404, "Not Found"));
            throw new KitError(404, "Not Found");
        }
        if (!json)
        {
            // JS の無いフォーム送信: 結果を form にして描き直す (fail の状態はそのまま返す)
            var data = await action(http);
            return Ui.Page(await render(http, data), data.Status);
        }
        try
        {
            var data = await action(http);
            // SvelteKit 3 の action_result_json: HTTP の状態は結果の status (fail なら 4xx)、location はアクション名を除いた道
            var type = data.Status is >= 200 and < 300 ? "success" : "failure";
            return ActionJson(data.Status, $$"""{"type":"{{type}}","status":{{data.Status}},"location":{{Quote(location)}},"data":{{Quote(data.Devalue())}}}""");
        }
        catch (KitRedirect r)
        {
            return ActionJson(200, $$"""{"type":"redirect","status":{{r.Status}},"location":{{Quote(r.Location)}}}""");
        }
        catch (KitError e)
        {
            return ActionJson(e.Status, ErrorBody(location, e.Status, e.Message));
        }
    }

    /// <summary>SvelteKit の get_action_location: 道 + クエリ。最初の <c>/名前</c> のキーは (同じ名前ごと) 除く</summary>
    internal static string ActionLocation(HttpRequest req)
    {
        var pathname = (req.PathBase + req.Path).ToUriComponent();
        if (pathname.StartsWith("//", StringComparison.Ordinal)) pathname = "/." + pathname;
        var raw = req.QueryString.Value ?? "";
        var pairs = Js.FormDecode(raw);
        var action = pairs.FirstOrDefault(p => p.Key.StartsWith('/')).Key;
        if (action is null) return pathname + (raw == "?" ? "" : raw);
        var rest = Js.FormEncode(pairs.Where(p => p.Key != action));
        return rest.Length == 0 ? pathname : $"{pathname}?{rest}";
    }

    static string ErrorBody(string path, int status, string message) =>
        $$$"""{"type":"error","location":{{{Quote(path)}}},"error":{"status":{{{status}}},"message":{{{Quote(message)}}}}}""";

    internal static string Quote(string s) => JsonSerializer.Serialize(s, PageJson.Relaxed.String);

    static IResult ActionJson(int status, string body) => Results.Text(body, "application/json;charset=utf-8", Encoding.UTF8, status);

    /// <summary>フォームの値 (String(form.get(name) ?? ''))</summary>
    public static async Task<string> Field(HttpContext http, string name)
    {
        if (!http.Request.HasFormContentType) return "";
        var form = await http.Request.ReadFormAsync();
        return form.TryGetValue(name, out var v) && v.Count > 0 ? v[0] ?? "" : "";
    }
}
