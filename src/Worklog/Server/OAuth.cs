using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using Worklog.Logic;

namespace Worklog.Server;

// 外の API の応答。名前は向こうの snake_case のまま読む
public sealed record OAuthTokenResponse(string? AccessToken, string? RefreshToken, string? Error, string? ErrorDescription, string? Token);
public sealed record GithubUser(long Id, string? Login, string? Name, string? Email, string? AvatarUrl);
public sealed record GithubEmail(string? Email, bool Primary, bool Verified);
public sealed record GoogleUserinfo(string? Sub, string? Email, bool? EmailVerified, string? Name, string? Picture);
public sealed record JiraResource(string? Id, string? Url, string? Name);
public sealed record SlackAuthedUser(string? AccessToken);
public sealed record SlackOAuthResponse(bool? Ok, string? Error, SlackAuthedUser? AuthedUser);

[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.SnakeCaseLower, NumberHandling = JsonNumberHandling.AllowReadingFromString)]
[JsonSerializable(typeof(OAuthTokenResponse))]
[JsonSerializable(typeof(GithubUser))]
[JsonSerializable(typeof(List<GithubEmail>))]
[JsonSerializable(typeof(GoogleUserinfo))]
[JsonSerializable(typeof(List<JiraResource>))]
[JsonSerializable(typeof(SlackOAuthResponse))]
[JsonSerializable(typeof(Dictionary<string, string>))]
public sealed partial class OAuthJson : JsonSerializerContext;

/// <summary>OAuth の往復で共通の小さな道具</summary>
static class OAuthHttp
{
    /// <summary>JSON.stringify と同じく日本語や記号をそのまま書く</summary>
    public static readonly OAuthJson Json = new(new JsonSerializerOptions
    {
        PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower,
        NumberHandling = JsonNumberHandling.AllowReadingFromString,
        Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
    });

    public static StringContent Form(params (string Key, string Value)[] pairs) =>
        new(Js.FormEncode(pairs.Select(p => KeyValuePair.Create(p.Key, p.Value))), Encoding.UTF8, "application/x-www-form-urlencoded");

    public static StringContent JsonBody(Dictionary<string, string> body) =>
        new(JsonSerializer.Serialize(body, Json.DictionaryStringString), Encoding.UTF8, "application/json");

    public static string Query(params (string Key, string Value)[] pairs) => Js.FormEncode(pairs.Select(p => KeyValuePair.Create(p.Key, p.Value)));

    /// <summary>res.json() の .catch(() => ({})) と同じ。読めなければ null</summary>
    public static async Task<OAuthTokenResponse?> TryToken(HttpResponseMessage res)
    {
        try { return JsonSerializer.Deserialize(await res.Content.ReadAsStringAsync(), Json.OAuthTokenResponse); }
        catch (JsonException) { return null; }
    }

    public static void GithubHeaders(HttpRequestMessage req, string token)
    {
        req.Headers.Authorization = new("Bearer", token);
        req.Headers.Accept.Add(new("application/vnd.github+json"));
        req.Headers.UserAgent.Add(new("worklog", null));
        req.Headers.Add("X-GitHub-Api-Version", "2022-11-28");
    }
}

/// <summary>
/// GitHub OAuth はログイン専用 (旧 TS 版の lib/server/github-oauth.ts)。スコープは read:user と user:email だけ。
/// アクセストークンは ID を取ったら捨て、保存しない
/// </summary>
public sealed class GithubOAuth(Settings settings, HttpClient http)
{
    public const string Scopes = "read:user user:email";
    /// <summary>CSRF の state を一時的に置く Cookie</summary>
    public const string StateCookie = "worklog_oauth_state";

    public string AuthorizeUrl(string redirectUri, string state)
    {
        var (clientId, _) = settings.GithubOAuth();
        return "https://github.com/login/oauth/authorize?" + OAuthHttp.Query(("client_id", clientId), ("redirect_uri", redirectUri), ("scope", Scopes), ("state", state), ("allow_signup", "true"));
    }

    async Task<string> ExchangeCodeForToken(string code, string redirectUri)
    {
        var (clientId, clientSecret) = settings.GithubOAuth();
        using var req = new HttpRequestMessage(HttpMethod.Post, "https://github.com/login/oauth/access_token")
        {
            Content = OAuthHttp.JsonBody(new() { ["client_id"] = clientId, ["client_secret"] = clientSecret, ["code"] = code, ["redirect_uri"] = redirectUri }),
        };
        req.Headers.Accept.Add(new("application/json"));
        using var res = await http.SendAsync(req);
        if (!res.IsSuccessStatusCode) throw new InvalidOperationException($"GitHub トークン交換に失敗しました (HTTP {(int)res.StatusCode})");
        var json = JsonSerializer.Deserialize(await res.Content.ReadAsStringAsync(), OAuthHttp.Json.OAuthTokenResponse);
        if (string.IsNullOrEmpty(json?.AccessToken)) throw new InvalidOperationException($"GitHub トークン交換に失敗しました: {json?.ErrorDescription ?? "不明なエラー"}");
        return json.AccessToken;
    }

    async Task<string> GithubGet(string path, string token)
    {
        using var req = new HttpRequestMessage(HttpMethod.Get, $"https://api.github.com{path}");
        OAuthHttp.GithubHeaders(req, token);
        using var res = await http.SendAsync(req);
        if (!res.IsSuccessStatusCode) throw new InvalidOperationException($"GitHub API {path} が失敗しました (HTTP {(int)res.StatusCode})");
        return await res.Content.ReadAsStringAsync();
    }

    /// <summary>認可コードからログイン用の ID を取る。トークンはここで使い切って捨てる</summary>
    public async Task<ExternalIdentity> FetchIdentity(string code, string redirectUri)
    {
        var token = await ExchangeCodeForToken(code, redirectUri);
        var user = JsonSerializer.Deserialize(await GithubGet("/user", token), OAuthHttp.Json.GithubUser) ?? throw new InvalidOperationException("GitHub API /user が空でした");

        var email = user.Email;
        // 公開プロフィールのメールは GitHub 側で確認済みのものしか設定できない
        var verified = !string.IsNullOrEmpty(email);
        if (string.IsNullOrEmpty(email))
        {
            var emails = JsonSerializer.Deserialize(await GithubGet("/user/emails", token), OAuthHttp.Json.ListGithubEmail) ?? [];
            var primary = emails.FirstOrDefault(e => e.Primary && e.Verified);
            var fallback = emails.FirstOrDefault();
            email = primary?.Email ?? fallback?.Email;
            // 確認済みかどうかを持ち回る。ここが紐づけの可否を決める
            verified = primary is not null || fallback?.Verified == true;
        }

        return new("github", user.Id.ToString(System.Globalization.CultureInfo.InvariantCulture), user.Login, email, verified, user.Name ?? user.Login, user.AvatarUrl);
    }
}

/// <summary>
/// Google ログイン (旧 TS 版の lib/server/google-login.ts)。ドライブ連携とは別の資格情報 (別の Cloud プロジェクト) を使う。
/// アクセストークンは ID を取ったら捨てる
/// </summary>
public sealed class GoogleLogin(Settings settings, HttpClient http)
{
    public const string Scopes = "openid email profile";
    public const string StateCookie = "worklog_google_login_state";

    public bool IsConfigured => settings.GoogleLoginClientId is not null && settings.GoogleLoginSecret is not null;

    (string ClientId, string ClientSecret) Config()
    {
        var id = settings.GoogleLoginClientId?.Trim();
        var secret = settings.GoogleLoginSecret?.Trim();
        if (string.IsNullOrEmpty(id) || string.IsNullOrEmpty(secret)) throw new InvalidOperationException("GOOGLE_LOGIN_CLIENT_ID / GOOGLE_LOGIN_SECRET が未設定です。");
        return (id, secret);
    }

    public string AuthorizeUrl(string redirectUri, string state) =>
        $"{settings.GoogleLoginAuthBase}/o/oauth2/v2/auth?" + OAuthHttp.Query(("client_id", Config().ClientId), ("redirect_uri", redirectUri), ("response_type", "code"), ("scope", Scopes), ("state", state), ("prompt", "select_account"));

    async Task<string> ExchangeCodeForToken(string code, string redirectUri)
    {
        var (clientId, clientSecret) = Config();
        using var res = await http.PostAsync($"{settings.GoogleLoginTokenBase}/token",
            OAuthHttp.Form(("client_id", clientId), ("client_secret", clientSecret), ("code", code), ("redirect_uri", redirectUri), ("grant_type", "authorization_code")));
        var json = await OAuthHttp.TryToken(res);
        if (!res.IsSuccessStatusCode || string.IsNullOrEmpty(json?.AccessToken))
            throw new InvalidOperationException($"Google トークン交換に失敗しました: {json?.ErrorDescription ?? json?.Error ?? $"HTTP {(int)res.StatusCode}"}");
        return json.AccessToken;
    }

    public async Task<ExternalIdentity> FetchIdentity(string code, string redirectUri)
    {
        var token = await ExchangeCodeForToken(code, redirectUri);
        using var req = new HttpRequestMessage(HttpMethod.Get, $"{settings.GoogleLoginUserinfoBase}/v1/userinfo");
        req.Headers.Authorization = new("Bearer", token);
        using var res = await http.SendAsync(req);
        if (!res.IsSuccessStatusCode) throw new InvalidOperationException($"Google のユーザー情報を取得できませんでした (HTTP {(int)res.StatusCode})");
        var me = JsonSerializer.Deserialize(await res.Content.ReadAsStringAsync(), OAuthHttp.Json.GoogleUserinfo);
        if (string.IsNullOrEmpty(me?.Sub)) throw new InvalidOperationException("Google のユーザー情報を取得できませんでした。");
        // 確認済みでない限り紐づけに使わない。login は GitHub だけにある
        return new("google", me.Sub, null, me.Email, me.EmailVerified == true, me.Name ?? me.Email, me.Picture);
    }
}

/// <summary>Google ドライブ連携の OAuth のトークン</summary>
/// <param name="RefreshToken">認可のときだけ返る</param>
public sealed record GoogleTokens(string AccessToken, string? RefreshToken);

public sealed record GoogleAccount(string Sub, string Email);

/// <summary>リフレッシュトークンが失効している (テストモードでは 7 日で必ず来る)</summary>
public sealed class GoogleReauthRequired() : SourceError("google", "Google の連携の期限が切れています（審査前のため7日で失効します）。連携画面から繋ぎ直してください。");

/// <summary>
/// Google の OAuth 2.0 (旧 TS 版の lib/server/google-oauth.ts)。ドライブの活動時刻を取るために使う。
/// スコープはどちらも読み取りだけで、ファイルの中身は読めない
/// </summary>
public sealed class GoogleOAuth(Settings settings, HttpClient http)
{
    public static readonly string Scopes = string.Join(' ',
        "https://www.googleapis.com/auth/drive.metadata.readonly",
        "https://www.googleapis.com/auth/drive.activity.readonly",
        "openid",
        "email");

    public const string StateCookie = "worklog_google_state";

    public bool IsConfigured => settings.GoogleClientId is not null && settings.GoogleClientSecret is not null;
    public string UserinfoBase => settings.GoogleUserinfoBase;
    public string DriveApiBase => settings.GoogleDriveApiBase;
    public string DriveActivityApiBase => settings.GoogleDriveActivityApiBase;

    (string ClientId, string ClientSecret) Config()
    {
        var id = settings.GoogleClientId?.Trim();
        var secret = settings.GoogleClientSecret?.Trim();
        if (string.IsNullOrEmpty(id) || string.IsNullOrEmpty(secret)) throw new SourceError("google", "Google の OAuth が未設定です（GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET）。");
        return (id, secret);
    }

    public string AuthorizeUrl(string redirectUri, string state) =>
        $"{settings.GoogleAuthBase}/o/oauth2/v2/auth?" + OAuthHttp.Query(("client_id", Config().ClientId), ("redirect_uri", redirectUri), ("response_type", "code"), ("scope", Scopes), ("state", state),
            // offline + consent の両方が要る。無いとリフレッシュトークンが返らない
            ("access_type", "offline"), ("prompt", "consent"), ("include_granted_scopes", "true"));

    async Task<OAuthTokenResponse> Token(params (string Key, string Value)[] body)
    {
        var (clientId, clientSecret) = Config();
        using var res = await http.PostAsync($"{settings.GoogleTokenBase}/token", OAuthHttp.Form([("client_id", clientId), ("client_secret", clientSecret), .. body]));
        var json = await OAuthHttp.TryToken(res);
        if (!res.IsSuccessStatusCode)
        {
            // 失効・取り消しはここに来る。利用者が自分で直せる案内に変える
            if (json?.Error == "invalid_grant") throw new GoogleReauthRequired();
            throw new SourceError("google", $"Google の認可に失敗しました (HTTP {(int)res.StatusCode}): {json?.ErrorDescription ?? json?.Error ?? ""}");
        }
        return json ?? new(null, null, null, null, null);
    }

    public async Task<GoogleTokens> ExchangeCode(string code, string redirectUri)
    {
        var json = await Token(("grant_type", "authorization_code"), ("code", code), ("redirect_uri", redirectUri));
        if (string.IsNullOrEmpty(json.AccessToken) || string.IsNullOrEmpty(json.RefreshToken))
            throw new SourceError("google", "Google のリフレッシュトークンを取得できませんでした。連携し直してください。");
        return new(json.AccessToken, json.RefreshToken);
    }

    /// <summary>アクセストークンを取り直す。Google のリフレッシュトークンはローテーションしない</summary>
    public async Task<string> RefreshAccessToken(string refreshToken)
    {
        var json = await Token(("grant_type", "refresh_token"), ("refresh_token", refreshToken));
        if (string.IsNullOrEmpty(json.AccessToken)) throw new GoogleReauthRequired();
        return json.AccessToken;
    }

    public async Task<GoogleAccount> FetchAccount(string accessToken)
    {
        using var req = new HttpRequestMessage(HttpMethod.Get, $"{settings.GoogleUserinfoBase}/v1/userinfo");
        req.Headers.Authorization = new("Bearer", accessToken);
        using var res = await http.SendAsync(req);
        if (!res.IsSuccessStatusCode) throw new SourceError("google", $"Google のアカウント情報を取得できませんでした (HTTP {(int)res.StatusCode})。");
        var json = JsonSerializer.Deserialize(await res.Content.ReadAsStringAsync(), OAuthHttp.Json.GoogleUserinfo);
        if (string.IsNullOrEmpty(json?.Sub)) throw new SourceError("google", "Google のアカウント情報を取得できませんでした。");
        return new(json.Sub, json.Email ?? "");
    }
}

public sealed record JiraTokens(string AccessToken, string RefreshToken);

public sealed record JiraSite(string Id, string Url, string Name);

/// <summary>
/// Jira の OAuth 2.0 (3LO) (旧 TS 版の lib/server/jira-oauth.ts)。Jira Cloud 限定。
/// リフレッシュトークンはローテーションするので、発行のたびに保存し直す
/// </summary>
public sealed class JiraOAuth(Settings settings, HttpClient http)
{
    public const string Scopes = "read:jira-work read:jira-user offline_access";
    public const string StateCookie = "worklog_jira_state";

    public bool IsConfigured => settings.JiraClientId is not null && settings.JiraClientSecret is not null;
    public string CloudApiBase => settings.JiraCloudApiBase;

    (string ClientId, string ClientSecret) Config()
    {
        var id = settings.JiraClientId?.Trim();
        var secret = settings.JiraClientSecret?.Trim();
        if (string.IsNullOrEmpty(id) || string.IsNullOrEmpty(secret)) throw new SourceError("jira", "Jira の OAuth が未設定です（JIRA_CLIENT_ID / JIRA_CLIENT_SECRET）。");
        return (id, secret);
    }

    public string AuthorizeUrl(string redirectUri, string state) =>
        $"{settings.JiraAuthBase}/authorize?" + OAuthHttp.Query(("audience", "api.atlassian.com"), ("client_id", Config().ClientId), ("scope", Scopes), ("redirect_uri", redirectUri), ("state", state), ("response_type", "code"),
            // リフレッシュトークンを確実に受け取るため、毎回同意画面を出す
            ("prompt", "consent"));

    async Task<JiraTokens> Token(params (string Key, string Value)[] body)
    {
        var (clientId, clientSecret) = Config();
        var dict = new Dictionary<string, string> { ["client_id"] = clientId, ["client_secret"] = clientSecret };
        foreach (var (k, v) in body) dict[k] = v;
        using var res = await http.PostAsync($"{settings.JiraAuthBase}/oauth/token", OAuthHttp.JsonBody(dict));
        if (!res.IsSuccessStatusCode)
        {
            var text = await res.Content.ReadAsStringAsync();
            throw new SourceError("jira", $"Jira の認可に失敗しました (HTTP {(int)res.StatusCode}): {Js.Slice(text, 160)}");
        }
        var json = JsonSerializer.Deserialize(await res.Content.ReadAsStringAsync(), OAuthHttp.Json.OAuthTokenResponse);
        // offline_access が無いとリフレッシュトークンが返らない
        if (string.IsNullOrEmpty(json?.AccessToken) || string.IsNullOrEmpty(json.RefreshToken))
            throw new SourceError("jira", "Jira のトークンを取得できませんでした。連携し直してください。");
        return new(json.AccessToken, json.RefreshToken);
    }

    public Task<JiraTokens> ExchangeCode(string code, string redirectUri) =>
        Token(("grant_type", "authorization_code"), ("code", code), ("redirect_uri", redirectUri));

    /// <summary>戻りの RefreshToken は必ず保存する (古いほうは無効になる)</summary>
    public Task<JiraTokens> RefreshTokens(string refreshToken) =>
        Token(("grant_type", "refresh_token"), ("refresh_token", refreshToken));

    /// <summary>認可されたサイトの一覧</summary>
    public async Task<List<JiraSite>> AccessibleSites(string accessToken)
    {
        using var req = new HttpRequestMessage(HttpMethod.Get, $"{settings.JiraCloudApiBase}/oauth/token/accessible-resources");
        req.Headers.Authorization = new("Bearer", accessToken);
        req.Headers.Accept.Add(new("application/json"));
        using var res = await http.SendAsync(req);
        if (!res.IsSuccessStatusCode) throw new SourceError("jira", $"Jira のサイト一覧を取得できませんでした (HTTP {(int)res.StatusCode})。");
        var list = JsonSerializer.Deserialize(await res.Content.ReadAsStringAsync(), OAuthHttp.Json.ListJiraResource) ?? [];
        return [.. list.Where(s => !string.IsNullOrEmpty(s.Id)).Select(s => new JiraSite(s.Id!, s.Url ?? "", s.Name ?? s.Url ?? s.Id!))];
    }
}

/// <summary>
/// Slack の OAuth 配布 (旧 TS 版の lib/server/slack-oauth.ts)。手動トークン方式も残す。
/// user_scope に search:read を入れるのが要点 (scope だと bot 用になり search.messages が使えない)
/// </summary>
public sealed class SlackOAuth(Settings settings, HttpClient http)
{
    public const string StateCookie = "worklog_slack_state";

    public bool IsConfigured => settings.SlackClientId is not null && settings.SlackClientSecret is not null;

    public string AuthorizeUrl(string redirectUri, string state) =>
        "https://slack.com/oauth/v2/authorize?" + OAuthHttp.Query(("client_id", settings.SlackClientId ?? ""), ("user_scope", "search:read"), ("redirect_uri", redirectUri), ("state", state));

    /// <summary>認可コードをユーザートークン (xoxp-) に換える</summary>
    public async Task<string> ExchangeCode(string code, string redirectUri)
    {
        using var res = await SourceHttp.FetchWithRetry(http, () =>
        {
            var content = new StringContent(Js.FormEncode([
                KeyValuePair.Create("client_id", settings.SlackClientId ?? ""),
                KeyValuePair.Create("client_secret", settings.SlackClientSecret ?? ""),
                KeyValuePair.Create("code", code),
                KeyValuePair.Create("redirect_uri", redirectUri),
            ]), Encoding.UTF8);
            content.Headers.ContentType = MediaTypeHeaderValue.Parse("application/x-www-form-urlencoded; charset=utf-8");
            return new HttpRequestMessage(HttpMethod.Post, $"{settings.SlackApiBase}oauth.v2.access") { Content = content };
        }, new RetryOptions("slack") { FallbackWaitSec = 5 });

        // Slack は HTTP 200 で ok:false を返すので、本文で判定する
        var json = JsonSerializer.Deserialize(await res.Content.ReadAsStringAsync(), OAuthHttp.Json.SlackOAuthResponse);
        if (json?.Ok != true) throw new SourceError("slack", $"Slack の認可に失敗しました: {json?.Error ?? "unknown_error"}");
        var token = json.AuthedUser?.AccessToken;
        if (string.IsNullOrEmpty(token))
            throw new SourceError("slack", "Slack からユーザートークンが返りませんでした。アプリの User Token Scopes に search:read が設定されているか確認してください。");
        return token;
    }
}

/// <summary>
/// 取得ソースとしての GitHub 連携に使う GitHub App (旧 TS 版の lib/server/github-app.ts)。ログインの OAuth App とは別物。
/// App を名乗る JWT (RS256) は自前で署名する
/// </summary>
public sealed class GithubApp(Settings settings, HttpClient http)
{
    /// <summary>インストール往復の CSRF の state を置く Cookie</summary>
    public const string InstallStateCookie = "worklog_gh_install_state";

    public bool IsConfigured => settings.GithubAppConfigured;

    (string AppId, string Slug, string PrivateKey) Config()
    {
        var appId = settings.GithubAppId?.Trim();
        var slug = settings.GithubAppSlug?.Trim();
        var key = settings.GithubAppPrivateKey?.Trim();
        if (string.IsNullOrEmpty(appId) || string.IsNullOrEmpty(slug) || string.IsNullOrEmpty(key))
            throw new SourceError("github", "GitHub App が未設定です（GITHUB_APP_ID / GITHUB_APP_SLUG / GITHUB_APP_PRIVATE_KEY）。");
        // 1 行にするために \n と書いた鍵も読む
        return (appId, slug, key.Replace("\\n", "\n", StringComparison.Ordinal));
    }

    public string InstallUrl(string state) => $"https://github.com/apps/{Config().Slug}/installations/new?state={Js.EncodeURIComponent(state)}";

    /// <summary>App を名乗る JWT (RS256)。有効期限は短く (GitHub の上限は 10 分)</summary>
    internal string AppJwt()
    {
        var (appId, _, privateKey) = Config();
        var now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        var header = ApiKey.Base64Url("""{"alg":"RS256","typ":"JWT"}"""u8);
        var payload = ApiKey.Base64Url(Encoding.UTF8.GetBytes($"{{\"iat\":{now - 60},\"exp\":{now + 540},\"iss\":{JsonEncode(appId)}}}"));
        using var rsa = RSA.Create();
        rsa.ImportFromPem(privateKey);
        var signature = rsa.SignData(Encoding.ASCII.GetBytes($"{header}.{payload}"), HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1);
        return $"{header}.{payload}.{ApiKey.Base64Url(signature)}";
    }

    static string JsonEncode(string s)
    {
        using var ms = new MemoryStream();
        using (var w = new Utf8JsonWriter(ms, new() { Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping })) w.WriteStringValue(s);
        return Encoding.UTF8.GetString(ms.ToArray());
    }

    /// <summary>インストールに紐づく短命のトークン (約 1 時間)。保存せず都度出す</summary>
    public async Task<string> InstallationToken(string apiBase, string installationId)
    {
        using var req = new HttpRequestMessage(HttpMethod.Post, $"{apiBase}/app/installations/{installationId}/access_tokens");
        OAuthHttp.GithubHeaders(req, AppJwt());
        using var res = await http.SendAsync(req);
        if ((int)res.StatusCode == 404)
            throw new SourceError("github", "GitHub App のインストールが見つかりません。連携し直してください（アンインストールされた可能性があります）。");
        if (!res.IsSuccessStatusCode) throw new SourceError("github", $"GitHub App のトークンを取得できませんでした (HTTP {(int)res.StatusCode})。");
        var json = JsonSerializer.Deserialize(await res.Content.ReadAsStringAsync(), OAuthHttp.Json.OAuthTokenResponse);
        if (string.IsNullOrEmpty(json?.Token)) throw new SourceError("github", "GitHub App のトークンが空でした。");
        return json.Token;
    }
}
