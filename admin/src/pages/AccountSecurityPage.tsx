import { useEffect, useState, type FormEvent } from "react";
import { ShieldCheck, ShieldAlert } from "lucide-react";
import { api, saveSession } from "../api/client";
import { useAuth } from "../context/AuthContext";
import { PageHeader } from "../components/ui/PageHeader";
import { PageLoader } from "../components/ui/PageLoader";
import { Panel } from "../components/ui/Card";
import { Button } from "../components/ui/Button";
import { FormField, inputClasses } from "../components/ui/FormField";
import { errorText, formatStamp } from "../components/txn/types";

interface Status {
  enabled: boolean;
  recoveryCodesLeft: number;
  requiredForMyRole: boolean;
  requiredRoles: string[];
}

type Msg = { ok: boolean; text: string } | null;

const ROLES: [string, string][] = [
  ["ADMIN", "Admin"],
  ["MASTER_DISTRIBUTOR", "Master Distributor"],
  ["DISTRIBUTOR", "Distributor"],
  ["RETAILER", "Retailer"],
];

function Note({ msg }: { msg: Msg }) {
  if (!msg) return null;
  return <div className={`mb-3 rounded-sm border px-3 py-2 text-[13px] ${msg.ok ? "border-brand-200 bg-brand-50 text-brand-700" : "border-red-200 bg-red-50 text-red-700"}`}>{msg.text}</div>;
}

function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const text = `MoneyMint recovery codes (each works once)\n\n${codes.join("\n")}\n`;
  return (
    <div className="rounded-sm border border-[#f8ac59] bg-[#fff6ec] p-3 text-[13px]">
      <b>Save these recovery codes now — they are shown only once.</b> If you lose your phone, each code logs you in one time.
      <div className="my-3 grid grid-cols-2 gap-1 font-mono text-[14px] sm:grid-cols-5">
        {codes.map((c) => (
          <span key={c}>{c}</span>
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" onClick={() => navigator.clipboard?.writeText(text)}>
          Copy
        </Button>
        <a
          className="inline-flex items-center rounded-[3px] border border-ink-300 bg-white px-2.5 py-1 text-[12px] text-ink-700 hover:bg-ink-50"
          href={`data:text/plain;charset=utf-8,${encodeURIComponent(text)}`}
          download="moneymint-recovery-codes.txt"
        >
          Download
        </a>
        <Button size="sm" onClick={onDone}>
          I have saved them
        </Button>
      </div>
    </div>
  );
}

interface Session {
  id: string;
  source: string | null;
  deviceName: string | null;
  userAgent: string | null;
  ipAddress: string | null;
  loggedInAt: string;
  lastActiveAt: string;
  current: boolean;
}

/** Short device label from the user agent ("Chrome on Windows", "MoneyMint app"). */
function deviceLabel(s: Session) {
  if (s.deviceName) return s.deviceName;
  const ua = s.userAgent ?? "";
  const browser = /Edg\//.test(ua) ? "Edge" : /Chrome\//.test(ua) ? "Chrome" : /Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : /Dart|okhttp/i.test(ua) ? "App" : "Browser";
  const os = /Android/.test(ua) ? "Android" : /iPhone|iPad/.test(ua) ? "iPhone" : /Windows/.test(ua) ? "Windows" : /Mac OS/.test(ua) ? "Mac" : /Linux/.test(ua) ? "Linux" : "";
  return s.source === "APP" && browser === "Browser" ? "Mobile app" : `${browser}${os ? ` on ${os}` : ""}`;
}

function ActiveSessions() {
  const [sessions, setSessions] = useState<Session[] | null>(null);
  const [msg, setMsg] = useState<Msg>(null);
  const load = () => {
    api.get("/auth/sessions").then((r) => setSessions(r.data.sessions));
  };
  useEffect(load, []);
  async function signOut(s: Session) {
    if (!window.confirm(`Sign out ${deviceLabel(s)}? It will have to log in again.`)) return;
    try {
      await api.delete(`/auth/sessions/${s.id}`);
      setMsg({ ok: true, text: "Signed out." });
      load();
    } catch (err) {
      setMsg({ ok: false, text: errorText(err) });
    }
  }
  async function signOutAll() {
    if (!window.confirm("Log out of every device, including this one?")) return;
    await api.post("/auth/logout-all");
    window.location.assign("/login");
  }
  return (
    <Panel title="Active sessions">
      <p className="mb-3 text-[13px] text-ink-500">Devices logged in to your account. If you don't recognise one, sign it out and change your password.</p>
      <Note msg={msg} />
      {!sessions ? null : sessions.length === 0 ? (
        <p className="text-[13px] text-ink-500">No other sessions.</p>
      ) : (
        <div className="grid gap-2">
          {sessions.map((s) => (
            <div key={s.id} className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-ink-200 px-3 py-2 text-[13px]">
              <div>
                <b>{deviceLabel(s)}</b>
                {s.current && <span className="ml-2 rounded-sm bg-brand-50 px-1.5 py-0.5 text-[11px] font-semibold text-brand-700">This device</span>}
                <div className="text-[12px] text-ink-500">
                  {s.source === "APP" ? "App" : "Web panel"} · IP {s.ipAddress ?? "-"} · logged in {formatStamp(s.loggedInAt)} · last active {formatStamp(s.lastActiveAt)}
                </div>
              </div>
              {!s.current && (
                <Button size="sm" variant="secondary" onClick={() => signOut(s)}>
                  Sign out
                </Button>
              )}
            </div>
          ))}
        </div>
      )}
      <Button size="sm" variant="danger" className="mt-3" onClick={signOutAll}>
        Log out of all devices
      </Button>
    </Panel>
  );
}

export function AccountSecurityPage() {
  const { user, refreshUser } = useAuth();
  const [status, setStatus] = useState<Status | null>(null);
  const [setup, setSetup] = useState<{ secret: string; qrDataUrl: string } | null>(null);
  const [code, setCode] = useState("");
  const [codes, setCodes] = useState<string[] | null>(null);
  const [msg, setMsg] = useState<Msg>(null);
  const [busy, setBusy] = useState(false);
  const [disablePw, setDisablePw] = useState("");
  const [disableCode, setDisableCode] = useState("");
  const [renewCode, setRenewCode] = useState("");
  const [policy, setPolicy] = useState<string[]>([]);
  const [pw, setPw] = useState({ current: "", next: "", again: "" });

  const load = () => {
    api.get("/auth/2fa/status").then((r) => {
      setStatus(r.data);
      setPolicy(r.data.requiredRoles);
    });
  };
  useEffect(load, []);

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setMsg(null);
    try {
      await fn();
    } catch (err) {
      setMsg({ ok: false, text: errorText(err) });
    } finally {
      setBusy(false);
    }
  }

  const start = () =>
    run(async () => {
      const r = await api.post("/auth/2fa/setup");
      setSetup(r.data);
      setCode("");
    });

  const enable = (e: FormEvent) => {
    e.preventDefault();
    return run(async () => {
      const r = await api.post("/auth/2fa/enable", { code });
      setCodes(r.data.recoveryCodes);
      setSetup(null);
      setMsg({ ok: true, text: "Two-factor login is on. From now on you'll enter a code from the app after your password." });
      load();
      await refreshUser();
    });
  };

  const disable = (e: FormEvent) => {
    e.preventDefault();
    return run(async () => {
      await api.post("/auth/2fa/disable", { password: disablePw, code: disableCode });
      setDisablePw("");
      setDisableCode("");
      setMsg({ ok: true, text: "Two-factor login is off." });
      load();
      await refreshUser();
    });
  };

  const renew = (e: FormEvent) => {
    e.preventDefault();
    return run(async () => {
      const r = await api.post("/auth/2fa/recovery-codes", { code: renewCode });
      setRenewCode("");
      setCodes(r.data.recoveryCodes);
      load();
    });
  };

  const savePolicy = () =>
    run(async () => {
      await api.put("/auth/2fa/policy", { roles: policy });
      setMsg({ ok: true, text: policy.length ? `Two-factor login is now required for: ${policy.join(", ")}.` : "Two-factor login is optional for everyone." });
      load();
    });

  const changePassword = (e: FormEvent) => {
    e.preventDefault();
    if (pw.next !== pw.again) return setMsg({ ok: false, text: "The new passwords don't match" });
    return run(async () => {
      const r = await api.post("/auth/password/change", { currentPassword: pw.current, newPassword: pw.next });
      saveSession(r.data);
      setPw({ current: "", next: "", again: "" });
      setMsg({ ok: true, text: "Password changed. Other devices were logged out." });
    });
  };

  if (!status) return <PageLoader />;
  return (
    <div>
      <PageHeader title="Login Security" subtitle="Password and two-factor login with an authenticator app (Google Authenticator, Microsoft Authenticator, Authy)." />
      {user?.twoFactorSetupRequired && (
        <div className="mb-4 flex items-center gap-2 rounded-sm border border-[#f8ac59] bg-[#fff6ec] px-3 py-2 text-[13px] text-[#9a5b10]">
          <ShieldAlert size={16} /> Your administrator requires two-factor login for your account. Set it up below to continue using the panel.
        </div>
      )}
      <Note msg={msg} />
      {codes && <div className="mb-5"><RecoveryCodes codes={codes} onDone={() => setCodes(null)} /></div>}

      <Panel title="Two-factor login">
        <div className="mb-3 flex items-center gap-2 text-[14px]">
          {status.enabled ? <ShieldCheck className="text-brand-600" size={18} /> : <ShieldAlert className="text-[#f8ac59]" size={18} />}
          {status.enabled ? (
            <span>
              <b>On.</b> {status.recoveryCodesLeft} recovery code(s) left.
            </span>
          ) : (
            <span>
              <b>Off.</b> Anyone with your password can log in.
            </span>
          )}
        </div>

        {!status.enabled && !setup && (
          <Button onClick={start} loading={busy}>
            Set up two-factor login
          </Button>
        )}

        {setup && (
          <form onSubmit={enable} className="grid gap-4 md:grid-cols-[240px_1fr]">
            <img src={setup.qrDataUrl} alt="QR code for the authenticator app" className="h-[220px] w-[220px] border border-ink-200" />
            <div className="text-[13px]">
              <ol className="mb-3 list-decimal space-y-1 pl-5">
                <li>Install an authenticator app on your phone.</li>
                <li>In the app, add an account and scan this QR code.</li>
                <li>Enter the 6-digit code the app shows.</li>
              </ol>
              <div className="mb-3 text-ink-500">
                Can't scan? Enter this key: <code className="select-all break-all text-ink-800">{setup.secret}</code>
              </div>
              <div className="flex flex-wrap items-end gap-2">
                <FormField label="Code from the app">
                  <input value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))} className={`${inputClasses} w-36 tracking-widest`} required pattern="\d{6}" inputMode="numeric" autoComplete="one-time-code" />
                </FormField>
                <Button type="submit" loading={busy} disabled={code.length !== 6}>
                  Turn on
                </Button>
                <Button type="button" variant="ghost" onClick={() => setSetup(null)}>
                  Cancel
                </Button>
              </div>
            </div>
          </form>
        )}

        {status.enabled && (
          <div className="grid gap-6 md:grid-cols-2">
            <form onSubmit={renew} className="text-[13px]">
              <div className="mb-2 font-bold text-ink-700">New recovery codes</div>
              <p className="mb-2 text-ink-500">Replaces all old recovery codes.</p>
              <div className="flex items-end gap-2">
                <input value={renewCode} onChange={(e) => setRenewCode(e.target.value.replace(/\D/g, "").slice(0, 6))} placeholder="Code from the app" className={`${inputClasses} w-40`} required pattern="\d{6}" />
                <Button type="submit" variant="secondary" loading={busy}>
                  Create
                </Button>
              </div>
            </form>
            {!status.requiredForMyRole ? (
              <form onSubmit={disable} className="text-[13px]">
                <div className="mb-2 font-bold text-ink-700">Turn off</div>
                <div className="flex flex-wrap items-end gap-2">
                  <input type="password" value={disablePw} onChange={(e) => setDisablePw(e.target.value)} placeholder="Password" className={`${inputClasses} w-40`} required />
                  <input value={disableCode} onChange={(e) => setDisableCode(e.target.value.slice(0, 20))} placeholder="Code or recovery code" className={`${inputClasses} w-48`} required minLength={6} />
                  <Button type="submit" variant="danger" loading={busy}>
                    Turn off
                  </Button>
                </div>
              </form>
            ) : (
              <p className="text-[13px] text-ink-500">Required for your role — it can't be turned off. Lost your phone? Use a recovery code, or ask the admin to reset it.</p>
            )}
          </div>
        )}
      </Panel>

      <ActiveSessions />

      <Panel title="Change password">
        <form onSubmit={changePassword} className="flex flex-wrap items-end gap-2 text-[13px]">
          <input type="password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} placeholder="Current password" className={`${inputClasses} w-48`} required autoComplete="current-password" />
          <input type="password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} placeholder="New password (8+ characters)" className={`${inputClasses} w-56`} required minLength={8} autoComplete="new-password" />
          <input type="password" value={pw.again} onChange={(e) => setPw({ ...pw, again: e.target.value })} placeholder="New password again" className={`${inputClasses} w-48`} required minLength={8} autoComplete="new-password" />
          <Button type="submit" loading={busy}>
            Change password
          </Button>
        </form>
      </Panel>

      {user?.role === "ADMIN" && (
        <Panel title="Require two-factor login (all users of a role)">
          <p className="mb-3 text-[13px] text-ink-500">
            Users of these roles must set up two-factor login; until they do, they can only open this page. To require it for admins, your own account must have it on.
            The app's retailer login (OTP) also asks for the code once a retailer has it on.
          </p>
          <div className="mb-3 flex flex-wrap gap-4 text-[13px]">
            {ROLES.map(([r, label]) => (
              <label key={r} className="flex items-center gap-1.5">
                <input type="checkbox" checked={policy.includes(r)} onChange={(e) => setPolicy(e.target.checked ? [...policy, r] : policy.filter((x) => x !== r))} />
                {label}
              </label>
            ))}
          </div>
          <Button onClick={savePolicy} loading={busy}>
            Save
          </Button>
        </Panel>
      )}
    </div>
  );
}
