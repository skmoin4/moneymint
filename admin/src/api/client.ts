import axios from "axios";

export const api = axios.create({
  baseURL: import.meta.env.VITE_API_URL,
  // Tags transactions started from this panel as "WEB" in Transaction History's Source column.
  headers: { "X-Client-Source": "WEB" },
});

api.interceptors.request.use((config) => {
  const token = localStorage.getItem("token");
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

// The admin made two-factor login mandatory for this account: go to the setup page.
api.interceptors.response.use(undefined, (error) => {
  if (error?.response?.status === 403 && error.response.data?.code === "TWO_FACTOR_SETUP_REQUIRED" && window.location.pathname !== "/account-security") {
    const stored = localStorage.getItem("user");
    if (stored) localStorage.setItem("user", JSON.stringify({ ...JSON.parse(stored), twoFactorSetupRequired: true }));
    window.location.assign("/account-security");
  }
  return Promise.reject(error);
});
