import { shell } from "electron";
import { createServer } from "node:http";
import { randomBytes, createHash, timingSafeEqual } from "node:crypto";
import { jsonRequest, postForm } from "./platform-http.mjs";

const scopes = ["openid", "profile", "https://www.googleapis.com/auth/youtube.readonly"];
const tokenURL = "https://oauth2.googleapis.com/token";
const callbackPage = "<!doctype html><html><head><meta charset=utf-8><meta name=viewport content='width=device-width'><title>Roundhouse</title></head><body><h1>Return to Roundhouse</h1><p>You can close this browser tab.</p></body></html>";
export function validOAuthState(value, expected) {
  if (typeof value !== "string" || typeof expected !== "string") return false;
  const actual = Buffer.from(value), wanted = Buffer.from(expected);
  return actual.length === wanted.length && timingSafeEqual(actual, wanted);
}

export class YouTubeAccount {
  user = null;
  credentials = null;
  error = null;
  constructor({ vault, notify, clientId = process.env.ROUNDHOUSE_YOUTUBE_CLIENT_ID || "", clientSecret = process.env.ROUNDHOUSE_YOUTUBE_CLIENT_SECRET || "" }) {
    Object.assign(this, { vault, notify, clientId, clientSecret });
  }
  get configured() { return !!this.clientId && !this.clientId.includes("your-"); }
  snapshot() {
    return { platform: "youtube", label: "YouTube", configured: this.configured, connected: !!this.user,
      status: this.loginPromise ? "connecting" : !this.configured ? "unconfigured" : this.user ? "connected" : this.error ? "error" : "disconnected",
      user: this.user, scopes: this.credentials?.scope?.split(" ") || [], error: this.error,
      setup: this.configured ? "Stream and chat support will follow." : "This build needs a registered Roundhouse Google Desktop app before browser sign-in is available." };
  }
  async initialize() {
    if (!this.configured) return this.snapshot();
    try {
      const saved = await this.vault.get("youtube");
      if (saved?.clientId === this.clientId) this.credentials = saved;
      if (this.credentials) await this.profile();
    } catch (error) { this.error = error.message; this.user = null; }
    return this.snapshot();
  }
  async save(body) {
    if (!body.access_token || !Number.isFinite(body.expires_in) || body.expires_in <= 0)
      throw new Error("Google returned an invalid sign-in response.");
    const credentials = { ...this.credentials, ...body, clientId: this.clientId, expiresAt: Date.now() + body.expires_in * 1000 };
    await this.vault.set("youtube", credentials);
    this.credentials = credentials;
  }
  async token() {
    if (!this.credentials) throw new Error("Connect your YouTube account first.");
    if (this.credentials.expiresAt > Date.now() + 60000) return this.credentials.access_token;
    if (this.refreshPromise) return this.refreshPromise;
    this.refreshPromise = (async () => {
      const body = await postForm(tokenURL, { grant_type: "refresh_token", refresh_token: this.credentials.refresh_token,
        client_id: this.clientId, client_secret: this.clientSecret }, "Google");
      await this.save(body);
      return this.credentials.access_token;
    })();
    try { return await this.refreshPromise; } finally { this.refreshPromise = null; }
  }
  async profile() {
    const data = await jsonRequest("https://openidconnect.googleapis.com/v1/userinfo", { headers: { Authorization: `Bearer ${await this.token()}` } }, "Google");
    if (!data.sub) throw new Error("Google did not return your account identity.");
    this.user = { id: data.sub, username: data.name || "YouTube", displayName: data.name || "YouTube", avatar: data.picture || null };
    this.error = null;
    this.notify();
    return this.snapshot();
  }
  login(parent) {
    if (this.loginPromise) return this.loginPromise;
    if (!this.configured) throw new Error("This build needs a registered Roundhouse Google Desktop app before sign-in is available.");
    if (!this.vault.available()) throw new Error("Secure account storage is unavailable on this computer.");
    this.error = null;
    const state = randomBytes(32).toString("base64url"), verifier = randomBytes(48).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    this.loginPromise = (async () => {
      let server, timer, cancelled = false;
      try {
        const response = new Promise((resolve, reject) => {
          server = createServer((request, result) => {
            let url;
            try { url = new URL(request.url, "http://127.0.0.1"); }
            catch { result.writeHead(400); result.end("Invalid sign-in request."); return; }
            if (request.method !== "GET" || url.pathname !== "/oauth/callback") { result.writeHead(404); result.end(); return; }
            if (!validOAuthState(url.searchParams.get("state"), state)) { result.writeHead(400); result.end("Invalid sign-in response."); return; }
            result.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store",
              "Content-Security-Policy": "default-src 'none'; base-uri 'none'; frame-ancestors 'none'" });
            result.end(callbackPage);
            if (url.searchParams.has("error")) reject(new Error("Google sign-in was declined."));
            else if (!url.searchParams.get("code")) reject(new Error("Google did not return a sign-in code."));
            else resolve(url.searchParams.get("code"));
          });
          server.headersTimeout = 10000;
          server.requestTimeout = 10000;
          server.on("error", () => reject(new Error("Could not open the local sign-in callback.")));
          this.cancelLogin = () => { cancelled = true; reject(new Error("Sign-in cancelled.")); };
          timer = setTimeout(() => reject(new Error("Google sign-in timed out. Try connecting again.")), 180000);
        });
        // Attach an error handler before binding so cancellation cannot be unhandled.
        response.catch(() => {});
        await new Promise((resolve, reject) => {
          server.once("error", reject);
          server.listen(0, "127.0.0.1", resolve);
        });
        const redirect = `http://127.0.0.1:${server.address().port}/oauth/callback`;
        const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
        for (const [key, value] of Object.entries({ client_id: this.clientId, redirect_uri: redirect, response_type: "code",
          scope: scopes.join(" "), state, code_challenge: challenge, code_challenge_method: "S256", access_type: "offline", prompt: "consent" }))
          url.searchParams.set(key, value);
        await shell.openExternal(url.href);
        const code = await response;
        const body = await postForm(tokenURL, { client_id: this.clientId, client_secret: this.clientSecret, code,
          code_verifier: verifier, grant_type: "authorization_code", redirect_uri: redirect }, "Google");
        if (cancelled) throw new Error("Sign-in cancelled.");
        await this.save(body);
        await this.profile();
        if (cancelled) throw new Error("Sign-in cancelled.");
        if (parent && !parent.isDestroyed?.()) parent.focus();
        return this.snapshot();
      } catch (error) { this.error = error.message; throw error; }
      finally {
        clearTimeout(timer); server?.close(); server?.closeAllConnections();
        this.loginPromise = null; this.cancelLogin = null; this.notify();
      }
    })();
    this.notify();
    return this.loginPromise;
  }
  closeLogin() { this.cancelLogin?.(); }
  async disconnect() {
    this.closeLogin();
    if (this.loginPromise) await this.loginPromise.catch(() => {});
    if (this.refreshPromise) await this.refreshPromise.catch(() => {});
    const token = this.credentials?.refresh_token || this.credentials?.access_token;
    this.credentials = null; this.user = null; this.error = null;
    await this.vault.set("youtube", null);
    this.notify();
    if (token) void postForm("https://oauth2.googleapis.com/revoke", { token }, "Google").catch(() => {});
    return this.snapshot();
  }
}
