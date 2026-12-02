import axios, { type AxiosError, type InternalAxiosRequestConfig } from "axios";

export const api = axios.create({
  baseURL: import.meta.env.VITE_API_URL,
  // Tags transactions started from this panel as "WEB" in Transaction History's Source column.
  headers: { "X-Client-Source": "WEB" },
});

// ---- Session storage: short-lived access token + rotating refresh token ----

export function saveSession(data: { token: string; refreshToken?: string }) {
  localStorage.setItem("token", data.token);
  if (data.refreshToken) localStorage.setItem("refreshToken", data.refreshToken);
}

export function clearSession() {
  localStorage.removeItem("token");
  localStorage.removeItem("refreshToken");
  localStorage.removeItem("user");
}

/** The session can't be renewed (logged out elsewhere, expired, revoked): back to login. */
function sessionEnded() {
  clearSession();
  window.dispatchEvent(new Event("mm:session-ended"));
  if (window.location.pathname !== "/login") window.location.assign("/login?expired=1");
}

api.interceptors.request.use((config) => {
  const token = localStorage.getItem("token");
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

// One refresh at a time for all requests in this tab. Another tab may rotate the refresh token
// at the same moment: the server then answers 409 and the token that tab stored is used.
let refreshing: Promise<boolean> | null = null;
async function refreshAccessToken(): Promise<boolean> {
  const presented = localStorage.getItem("refreshToken");
  if (!presented) return false;
  try {
    const r = await axios.post(`${import.meta.env.VITE_API_URL}/auth/refresh`, { refreshToken: presented }, { headers: { "X-Client-Source": "WEB" } });
    saveSession(r.data);
    return true;
  } catch (e) {
    if ((e as AxiosError).response?.status === 409) {
      for (let i = 0; i < 10; i++) {
        await new Promise((res) => setTimeout(res, 200));
        if (localStorage.getItem("refreshToken") !== presented) return true;
      }
    }
    return false;
  }
}

api.interceptors.response.use(undefined, async (error: AxiosError<{ code?: string }>) => {
  const status = error?.response?.status;
  const code = error?.response?.data?.code;
  const config = error.config as (InternalAxiosRequestConfig & { _retried?: boolean }) | undefined;

  // Access token expired: renew it silently and repeat the request once.
  if (status === 401 && code === "TOKEN_EXPIRED" && config && !config._retried) {
    refreshing ??= refreshAccessToken().finally(() => {
      refreshing = null;
    });
    if (await refreshing) {
      config._retried = true;
      config.headers.Authorization = `Bearer ${localStorage.getItem("token")}`;
      return api(config);
    }
    sessionEnded();
    return new Promise(() => {}); // the page is leaving for /login: don't surface errors meanwhile
  } else if (status === 401 && (code === "SESSION_EXPIRED" || code === "INVALID_TOKEN" || code === "TOKEN_EXPIRED")) {
    sessionEnded();
    return new Promise(() => {});
  }

  // The admin made two-factor login mandatory for this account: go to the setup page.
  if (status === 403 && code === "TWO_FACTOR_SETUP_REQUIRED" && window.location.pathname !== "/account-security") {
    const stored = localStorage.getItem("user");
    if (stored) localStorage.setItem("user", JSON.stringify({ ...JSON.parse(stored), twoFactorSetupRequired: true }));
    window.location.assign("/account-security");
  }
  return Promise.reject(error);
});
