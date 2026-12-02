import { createContext, useContext, useState, type ReactNode } from "react";
import { api } from "../api/client";

interface User {
  id: string;
  name: string;
  phone: string;
  role: string;
  apiEnabled?: boolean; // API user (B2B partner) — shows the API token / document menus
  twoFactorEnabled?: boolean;
  twoFactorSetupRequired?: boolean; // admin made 2FA mandatory for this role — only setup works
}

/** null = logged in; otherwise the second step (authenticator code) is needed. */
export type LoginResult = null | { challengeId: string };

interface AuthContextValue {
  user: User | null;
  login: (phone: string, password: string) => Promise<LoginResult>;
  verifyTwoFactor: (challengeId: string, code: string) => Promise<{ recoveryCodesLeft?: number }>;
  refreshUser: () => Promise<void>;
  logout: () => void;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(() => {
    const stored = localStorage.getItem("user");
    return stored ? JSON.parse(stored) : null;
  });

  function store(token: string, u: User) {
    localStorage.setItem("token", token);
    localStorage.setItem("user", JSON.stringify(u));
    setUser(u);
  }

  async function login(phone: string, password: string): Promise<LoginResult> {
    const res = await api.post("/auth/login", { phone, password });
    if (res.data.twoFactorRequired) return { challengeId: res.data.challengeId };
    store(res.data.token, res.data.user);
    return null;
  }

  async function verifyTwoFactor(challengeId: string, code: string) {
    const res = await api.post("/auth/login/2fa", { challengeId, code });
    store(res.data.token, res.data.user);
    return { recoveryCodesLeft: res.data.recoveryCodesLeft as number | undefined };
  }

  async function refreshUser() {
    const res = await api.get("/auth/me");
    const u: User = {
      id: res.data.id,
      name: res.data.name,
      phone: res.data.phone,
      role: res.data.role,
      apiEnabled: res.data.apiEnabled,
      twoFactorEnabled: res.data.twoFactorEnabled,
      twoFactorSetupRequired: res.data.twoFactorSetupRequired,
    };
    localStorage.setItem("user", JSON.stringify(u));
    setUser(u);
  }

  function logout() {
    localStorage.removeItem("token");
    localStorage.removeItem("user");
    setUser(null);
  }

  return (
    <AuthContext.Provider value={{ user, login, verifyTwoFactor, refreshUser, logout }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}
