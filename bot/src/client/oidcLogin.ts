/**
 * Headless OpenID Connect login for the bot.
 *
 * WorkAdventure's front logs a real user in by performing the OIDC
 * authorization-code + PKCE flow against the identity provider, then handing
 * the resulting code to the pusher's `/openid-callback`, which mints a
 * WorkAdventure `authToken` (a JWT the pusher itself signs). The browser then
 * passes that WA token to the pusher over the WebSocket *subprotocol* — that is
 * how the pusher knows which authenticated user is connecting.
 *
 * This module reproduces that exact flow without a browser so the bot becomes a
 * genuine, authenticated WA user (real identity, real Woka, shows in roster and
 * proximity) instead of an anonymous/scripted client.
 *
 * Flow:
 *   1. GET  pusher  /login-screen?playUri=...  -> 302 to mock /connect/authorize
 *        (pusher sets cookies: code_verifier, oidc_state, playUri)
 *   2. GET  mock    /connect/authorize         -> 302 to /Account/Login
 *   3. POST mock    /Account/Login (Username/Password/ReturnUrl/__RequestVerificationToken)
 *        -> 302 to /connect/authorize/callback?...code=... -> 302 to pusher /openid-callback
 *   4. GET  pusher  /openid-callback?code=...&state=...  (with the cookies from step 1)
 *        -> 302 to playUri?token=<WA authToken>
 *   5. Parse the `token` query param out of the final redirect.
 */

import axios from "axios";
import { CookieJar } from "tough-cookie";

export interface OidcLoginOptions {
    /** Pusher base URL, e.g. "http://play.workadventure.localhost". */
    pusherUrl: string;
    /** OIDC provider base URL, e.g. "http://oidc.workadventure.localhost". */
    oidcUrl: string;
    /** Full room URL the user is joining. */
    roomUrl: string;
    /** IdP username (e.g. "Zackary"). */
    username: string;
    /** IdP password. */
    password: string;
    /** Optional host -> IP overrides for the host's /etc/hosts (curl-style). */
    resolve?: Record<string, string>;
}

export interface OidcLoginResult {
    /** WorkAdventure auth token (JWT signed by the pusher). Pass as WS subprotocol. */
    authToken: string;
    /** The room URL with the token already appended (for reference). */
    signedRoomUrl: string;
    /** Matrix bare user id from the login response (e.g. "zackary_workadventure.localhost"). */
    matrixUserId?: string;
    /** Matrix server URL from the login response (e.g. "http://matrix.workadventure.localhost"). */
    matrixServerUrl?: string;
}

function baseHost(url: string): string {
    return new URL(url).host;
}

/**
 * Perform the headless OIDC login and return a WorkAdventure auth token.
 * Throws on any unexpected response so the caller can surface a clear error.
 */
export async function oidcLogin(opts: OidcLoginOptions): Promise<OidcLoginResult> {
    const jar = new CookieJar();
    // tough-cookie + axios: attach a cookie jar to every request.
    const http = axios.create({
        // We resolve the dev hostnames ourselves (they are not in public DNS).
        // Docker DNS inside the bot container handles them; on the host we rely
        // on /etc/hosts. Either way the container's resolver is authoritative.
        withCredentials: true,
        maxRedirects: 0,
        validateStatus: (s) => s >= 200 && s < 400,
        jar: jar as never,
    }) as unknown as typeof axios & { defaults: { jar?: unknown } };
    // axios does not natively support a jar; wire tough-cookie via interceptor.
    installCookieInterceptor(http, jar);

    const pusherHost = baseHost(opts.pusherUrl);
    const oidcHost = baseHost(opts.oidcUrl);
    const resolveHeaders: Record<string, string> = {};
    if (opts.resolve) {
        for (const [host, ip] of Object.entries(opts.resolve)) {
            resolveHeaders["x-resolve-" + host] = ip;
        }
    }

    const req = (method: "get" | "post", url: string, data?: Record<string, string>) =>
        http.request({
            method,
            url,
            data: data
                ? new URLSearchParams(data).toString()
                : undefined,
            headers: {
                "Content-Type": "application/x-www-form-urlencoded",
                Host: new URL(url).host,
                ...resolveHeaders,
            },
        });

    // Step 1: pusher /login-screen -> 302 to mock /connect/authorize
    const step1 = await req("get", `${opts.pusherUrl}/login-screen?playUri=${encodeURIComponent(opts.roomUrl)}`);
    const authorizeUrl = step1.headers["location"];
    if (!authorizeUrl) {
        throw new Error("OIDC step 1: pusher did not redirect to the authorize endpoint");
    }

    // Step 2: mock /connect/authorize -> 302 to /Account/Login (sets antiforgery cookie)
    const step2 = await req("get", authorizeUrl);
    const loginUrl = step2.headers["location"];
    if (!loginUrl || !loginUrl.includes("/Account/Login")) {
        throw new Error(`OIDC step 2: expected redirect to /Account/Login, got: ${loginUrl}`);
    }

    // Step 3: POST credentials to /Account/Login
    // Re-fetch the login page to extract the antiforgery token + ReturnUrl.
    const loginPage = await req("get", loginUrl.startsWith("http") ? loginUrl : `${opts.oidcUrl}${loginUrl}`);
    const html = typeof loginPage.data === "string" ? loginPage.data : "";
    const anticsrf = match(html, /name="__RequestVerificationToken"[^>]*value="([^"]+)"/);
    const returnUrl = match(html, /name="Input\.ReturnUrl"[^>]*value="([^"]+)"/);
    if (!anticsrf || !returnUrl) {
        throw new Error("OIDC step 3: could not extract login form fields (anticsrf/ReturnUrl)");
    }

    const step3 = await req("post", `${opts.oidcUrl}/Account/Login`, {
        "Input.Username": opts.username,
        "Input.Password": opts.password,
        "Input.ReturnUrl": returnUrl,
        "Input.Button": "login",
        __RequestVerificationToken: anticsrf,
    });
    let callbackUrl = step3.headers["location"];
    if (!callbackUrl) {
        throw new Error("OIDC step 3: login POST did not redirect");
    }
    if (!callbackUrl.startsWith("http")) {
        callbackUrl = `${opts.oidcUrl}${callbackUrl}`;
    }

    // The mock redirects (302) to the pusher /openid-callback?code=...&state=...
    // Follow it.
    const step4 = await req("get", callbackUrl);
    let openidCallback = step4.headers["location"];
    if (!openidCallback) {
        throw new Error("OIDC step 4: mock did not redirect to the pusher openid-callback");
    }
    if (!openidCallback.startsWith("http")) {
        openidCallback = `${opts.pusherUrl}${openidCallback.startsWith("/") ? "" : "/"}${openidCallback}`;
    }

    // Step 4 (final): pusher /openid-callback.
    //   - If Matrix is NOT configured, the pusher 302-redirects to
    //     playUri?token=<WA authToken>.
    //   - If Matrix IS configured, the pusher renders an HTML page that embeds
    //     the WA authToken in `window.localStorage.setItem("authToken", "...")`
    //     (the browser then lets Matrix SSO complete). We extract it directly.
    // The cookies from step 1 (code_verifier, oidc_state, playUri) must be sent.
    const step5 = await req("get", openidCallback);
    const finalUrl = step5.headers["location"];
    let token: string | undefined;
    let signedRoomUrl = finalUrl ?? openidCallback;
    if (finalUrl) {
        token = new URL(finalUrl).searchParams.get("token") ?? undefined;
    }
    if (!token) {
        // Matrix-configured path: parse the embedded token from the HTML body.
        const body = typeof step5.data === "string" ? step5.data : "";
        const m = body.match(/localStorage\.setItem\(\s*["']authToken["']\s*,\s*["']([^"']+)["']\s*\)/);
        if (m) {
            token = m[1];
        }
    }
    if (!token) {
        throw new Error("OIDC step 5: pusher did not return a WorkAdventure authToken");
    }
    // The Matrix-configured login response carries matrixUserId / matrixServerUrl
    // (needed to build the bot's chatID for the roster). Fetch them from /me.
    let matrixUserId: string | undefined;
    let matrixServerUrl: string | undefined;
    try {
        const meResp = await http.get(`${opts.pusherUrl}/me`, {
            params: { token, playUri: opts.roomUrl },
            validateStatus: () => true,
        });
        const meData = meResp.data;
        if (meData && typeof meData === "object") {
            matrixUserId = meData.matrixUserId ?? undefined;
            matrixServerUrl = meData.matrixServerUrl ?? undefined;
        }
    } catch {
        // Non-fatal: a missing chatID only affects the roster chat row, not join.
    }
    return { authToken: token, signedRoomUrl, matrixUserId, matrixServerUrl };
}

function match(haystack: string, re: RegExp): string | undefined {
    const m = haystack.match(re);
    return m?.[1];
}

/**
 * Wire tough-cookie into an axios instance via request/response interceptors
 * (axios has no native cookie jar). This keeps the IdP session cookies across
 * the multi-hop redirect flow.
 */
function installCookieInterceptor(instance: typeof axios, jar: CookieJar): void {
    instance.interceptors.request.use(async (config) => {
        const target = config.url ?? "";
        const cookie = await jar.getCookieString(target);
        if (cookie) {
            config.headers = config.headers ?? {};
            (config.headers as Record<string, string>)["Cookie"] = cookie;
        }
        return config;
    });
    instance.interceptors.response.use(async (response) => {
        const setCookie = response.headers["set-cookie"];
        const url = response.config.url ?? "";
        if (setCookie) {
            for (const c of setCookie) {
                try {
                    await jar.setCookie(c, url);
                } catch {
                    // ignore malformed cookie lines
                }
            }
        }
        return response;
    });
}
