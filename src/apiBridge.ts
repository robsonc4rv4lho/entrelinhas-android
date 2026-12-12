import superjson from "superjson";

const API_BASE = "https://qwzbzwxzczckkwgqyhzi.supabase.co/functions/v1/entrelinhas-api";
const API_KEY = "sb_publishable_N-UiRiiAu0wDNw5FgbPfzw_K-niO7lA";
const AUTH_KEY = "entrelinhas.auth.v1";
const RECOVERY_KEY = "entrelinhas.auth.recovery.v1";
const nativeFetch = window.fetch.bind(window);

type AuthTokens = { access_token: string; refresh_token: string; expires_at?: number };

function readTokens(): AuthTokens | null {
  try {
    const value = localStorage.getItem(AUTH_KEY);
    return value ? JSON.parse(value) as AuthTokens : null;
  } catch {
    return null;
  }
}

function saveTokens(tokens: AuthTokens) {
  localStorage.setItem(AUTH_KEY, JSON.stringify(tokens));
}

function consumeRecoveryLink() {
  const params = new URLSearchParams(window.location.hash.replace(/^#/, ""));
  const accessToken = params.get("access_token");
  const refreshToken = params.get("refresh_token");
  if (params.get("type") !== "recovery" || !accessToken || !refreshToken) return;

  const expiresIn = Number(params.get("expires_in") || 3600);
  const expiresAt = Number(params.get("expires_at")) || Math.floor(Date.now() / 1000) + expiresIn;
  saveTokens({ access_token: accessToken, refresh_token: refreshToken, expires_at: expiresAt });
  localStorage.setItem(RECOVERY_KEY, "1");
  window.history.replaceState({}, document.title, window.location.pathname + window.location.search);
}

consumeRecoveryLink();

export function hasPasswordRecoverySession(): boolean {
  return localStorage.getItem(RECOVERY_KEY) === "1" && !!readTokens()?.access_token;
}

export function clearPasswordRecoverySession() {
  localStorage.removeItem(RECOVERY_KEY);
  localStorage.removeItem(AUTH_KEY);
}

export function storeEntrelinhasAuth(tokens: AuthTokens) {
  saveTokens(tokens);
}

export function clearEntrelinhasAuth() {
  localStorage.removeItem(AUTH_KEY);
  localStorage.removeItem(RECOVERY_KEY);
}


type DeviceUser = { id: number; email: string; displayName: string; avatarUrl: string | null; role: "user" | "admin"; isAnonymous?: boolean };
let deviceSessionPromise: Promise<DeviceUser | null> | null = null;

export function ensureDeviceSession(): Promise<DeviceUser | null> {
  if (deviceSessionPromise) return deviceSessionPromise;
  deviceSessionPromise = createDeviceSession().finally(() => { deviceSessionPromise = null; });
  return deviceSessionPromise;
}

async function createDeviceSession(): Promise<DeviceUser | null> {
  const current = readTokens();
  const headers = new Headers({ apikey: API_KEY, "Content-Type": "application/json" });
  if (current?.access_token) {
    const readSession = async () => {
      const tokens = readTokens();
      if (!tokens?.access_token) return null;
      const response = await nativeFetch(`${API_BASE}/auth/session`, { headers: { ...Object.fromEntries(headers), Authorization: `Bearer ${tokens.access_token}` }, signal: AbortSignal.timeout(8000) });
      if (!response.ok) return response.status === 401 ? "expired" as const : null;
      const body = superjson.parse<{ user: DeviceUser }>(await response.text());
      return body.user;
    };
    try {
      const user = await readSession();
      if (user && user !== "expired") return user;
      if (user !== "expired") return null;
      const refreshed = await refreshTokens();
      if (!refreshed) {
        if (readTokens()) return null;
      } else {
        const refreshedUser = await readSession();
        if (refreshedUser && refreshedUser !== "expired") return refreshedUser;
        if (refreshedUser !== "expired") return null;
      }
    } catch {
      return null;
    }
    clearEntrelinhasAuth();
  }

  try {
    const response = await nativeFetch(`${API_BASE}/auth/anonymous`, { method: "POST", headers, signal: AbortSignal.timeout(8000) });
    if (!response.ok) return null;
    const body = superjson.parse<{ user: { id: number; email: string; displayName: string; avatarUrl: string | null; role: "user" | "admin"; isAnonymous?: boolean }; access_token: string; refresh_token: string; expires_at?: number }>(await response.text());
    if (!body.access_token || !body.refresh_token || !body.user) return null;
    saveTokens({ access_token: body.access_token, refresh_token: body.refresh_token, expires_at: body.expires_at });
    return body.user;
  } catch {
    return null;
  }
}

let refreshPromise: Promise<boolean> | null = null;

function refreshTokens(): Promise<boolean> {
  if (refreshPromise) return refreshPromise;
  refreshPromise = performRefresh().finally(() => { refreshPromise = null; });
  return refreshPromise;
}

async function performRefresh(): Promise<boolean> {
  const current = readTokens();
  if (!current?.refresh_token) return false;

  try {
    const response = await nativeFetch(`${API_BASE}/auth/refresh`, {
      method: "POST",
      headers: { apikey: API_KEY, "Content-Type": "application/json" },
      body: superjson.stringify({ refreshToken: current.refresh_token }),
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) {
      clearEntrelinhasAuth();
      return false;
    }
    const next = superjson.parse<AuthTokens>(await response.text());
    if (!next.access_token || !next.refresh_token) {
      clearEntrelinhasAuth();
      return false;
    }
    saveTokens(next);
    return true;
  } catch {
    return false;
  }
}

window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const source = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (!source.startsWith("/_api/")) return nativeFetch(input, init);

  const route = source.slice("/_api/".length);
  const target = `${API_BASE}/${route}`;
  const send = () => {
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    headers.set("apikey", API_KEY);
    const tokens = readTokens();
    if (tokens?.access_token) headers.set("Authorization", `Bearer ${tokens.access_token}`);
    return nativeFetch(target, { ...init, headers, credentials: "omit" });
  };

  let response = await send();
  const publicAuthRoute = route.startsWith("auth/anonymous") || route.startsWith("auth/login_with_password") ||
    route.startsWith("auth/register_with_password") ||
    route.startsWith("auth/request_password_reset") ||
    route.startsWith("auth/refresh");
  if (response.status === 401 && !publicAuthRoute && await refreshTokens()) {
    response = await send();
  }
  return response;
}) as typeof window.fetch;
