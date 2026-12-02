import { type FormEvent, useEffect, useState } from "react";
import { UserPlus, Users as UsersIcon, Search } from "lucide-react";
import { useSearchParams } from "react-router-dom";
import { api } from "../api/client";
import { useAuth } from "../context/AuthContext";
import { PageHeader } from "../components/ui/PageHeader";
import { Card } from "../components/ui/Card";
import { Button } from "../components/ui/Button";
import { Badge } from "../components/ui/Badge";
import { EmptyState } from "../components/ui/EmptyState";
import { FormField, inputClasses } from "../components/ui/FormField";
import { Table, THead, Th, Td, Tr } from "../components/ui/Table";
import { Pagination } from "../components/ui/Pagination";

const ROLE_ORDER = ["ADMIN", "MASTER_DISTRIBUTOR", "DISTRIBUTOR", "RETAILER"];

interface DownlineUser {
  id: string;
  name: string;
  phone: string;
  email: string | null;
  role: string;
  status: string;
  walletBalance: string;
  commissionPackId: string | null;
  referralCode: string | null;
  createdAt: string;
  twoFactorEnabled?: boolean;
  kycStatus?: string;
  aepsOutletId?: string | null;
  parent?: { id: string; name: string; phone: string; role: string } | null;
  directUsers?: number;
  isDirect?: boolean;
}

interface Pack {
  id: string;
  name: string;
}

function rolesBelow(role: string) {
  const idx = ROLE_ORDER.indexOf(role);
  return ROLE_ORDER.slice(idx + 1);
}

export function UsersPage() {
  const { user: currentUser } = useAuth();
  const allowedRoles = rolesBelow(currentUser?.role || "");

  const [users, setUsers] = useState<DownlineUser[]>([]);
  const [packs, setPacks] = useState<Pack[]>([]);
  const [loading, setLoading] = useState(true);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState(allowedRoles[0] || "");
  const [referredByCode, setReferredByCode] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [searchParams] = useSearchParams();
  const urlSearch = searchParams.get("search") ?? "";
  const [searchInput, setSearchInput] = useState(urlSearch);
  const [search, setSearch] = useState(urlSearch);
  const [scope, setScope] = useState<"downline" | "direct">("downline");
  const [roleFilter, setRoleFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [parentFilter, setParentFilter] = useState<{ id: string; name: string } | null>(null);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);

  // The top bar's "Search User" navigates here with ?search=; follow it while mounted.
  useEffect(() => {
    setSearchInput(urlSearch);
    setSearch(urlSearch);
  }, [urlSearch]);

  useEffect(() => {
    const timer = setTimeout(() => setSearch(searchInput), 350);
    return () => clearTimeout(timer);
  }, [searchInput]);

  function loadUsers() {
    setLoading(true);
    Promise.all([
      api.get("/users", {
        params: { search, scope, role: roleFilter || undefined, status: statusFilter || undefined, parentId: parentFilter?.id, page, pageSize: 50 },
      }),
      api.get("/commission-slabs"),
    ]).then(([usersRes, packsRes]) => {
      setUsers(usersRes.data.users);
      setTotal(usersRes.data.total ?? usersRes.data.users.length);
      setPacks(packsRes.data.packs);
      setLoading(false);
    });
  }

  useEffect(loadUsers, [search, scope, roleFilter, statusFilter, parentFilter, page]);
  useEffect(() => setPage(1), [search, scope, roleFilter, statusFilter, parentFilter]);

  async function assignCommission(userId: string, commissionPackId: string) {
    await api.patch(`/users/${userId}/commission`, {
      commissionPackId: commissionPackId || null,
    });
    loadUsers();
  }

  async function changeStatus(userId: string, name: string, status: string) {
    if (status !== "ACTIVE" && !window.confirm(`${status === "SUSPENDED" ? "Suspend" : "Deactivate"} ${name}? They will be logged out and blocked immediately.`)) {
      return;
    }
    try {
      await api.patch(`/users/${userId}/status`, { status });
    } catch (err: any) {
      window.alert(err.response?.data?.error || "Could not change status.");
    }
    loadUsers();
  }

  async function setAepsOutlet(u: DownlineUser) {
    const v = window.prompt(`AEPS outlet id for ${u.name} (from the AEPS switch; empty to remove):`, u.aepsOutletId ?? "");
    if (v === null) return;
    try {
      await api.put(`/aeps/outlets/${u.id}`, { outletId: v.trim() || null });
    } catch (err: any) {
      window.alert(err.response?.data?.error || "Could not save.");
    }
    loadUsers();
  }

  async function resetTwoFactor(userId: string, name: string) {
    if (!window.confirm(`Turn off two-factor login for ${name}? Use this when they lost their phone. They will be logged out and can set it up again.`)) return;
    try {
      await api.post(`/auth/2fa/reset/${userId}`);
    } catch (err: any) {
      window.alert(err.response?.data?.error || "Could not reset two-factor login.");
    }
    loadUsers();
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError("");
    setSubmitting(true);
    try {
      await api.post("/users", { name, phone, password, role, referredByCode: referredByCode || undefined });
      setName("");
      setPhone("");
      setPassword("");
      setReferredByCode("");
      loadUsers();
    } catch (err: any) {
      setError(err.response?.data?.error || "Could not create user.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div>
      <PageHeader title="Users" subtitle="Manage the retailers and distributors in your downline." />

      <div className="grid gap-6 lg:grid-cols-[360px_1fr]">
        {allowedRoles.length > 0 && (
          <Card className="h-fit p-6">
            <div className="mb-5 flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-50 text-brand-600">
                <UserPlus size={18} />
              </div>
              <div>
                <div className="text-sm font-semibold text-ink-900">Add User</div>
                <div className="text-xs text-ink-500">Onboard someone below your role</div>
              </div>
            </div>

            <form className="flex flex-col gap-4" onSubmit={handleSubmit}>
              <FormField label="Name">
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className={inputClasses}
                  required
                />
              </FormField>
              <FormField label="Phone">
                <input
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  className={inputClasses}
                  required
                />
              </FormField>
              <FormField label="Password">
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className={inputClasses}
                  required
                />
              </FormField>
              <FormField label="Role">
                <select
                  value={role}
                  onChange={(e) => setRole(e.target.value)}
                  className={inputClasses}
                  required
                >
                  {allowedRoles.map((r) => (
                    <option key={r} value={r}>
                      {r.replace("_", " ")}
                    </option>
                  ))}
                </select>
              </FormField>
              <FormField label="Referred By Code" hint="Optional — the referrer's code">
                <input
                  value={referredByCode}
                  onChange={(e) => setReferredByCode(e.target.value.toUpperCase())}
                  className={inputClasses}
                />
              </FormField>

              {error && (
                <div className="rounded-lg bg-rose-50 px-3.5 py-2.5 text-sm text-rose-700">
                  {error}
                </div>
              )}

              <Button type="submit" loading={submitting} className="mt-1">
                {submitting ? "Creating..." : "Add User"}
              </Button>
            </form>
          </Card>
        )}

        <div>
          <div className="mb-3 flex items-center justify-between">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold uppercase tracking-wide text-ink-500">
                {currentUser?.role === "ADMIN" && scope === "downline" ? "All Users" : "Your Downline"} ({total})
              </h2>
              <select value={scope} onChange={(e) => setScope(e.target.value as "downline" | "direct")} className="rounded-[2px] border border-ink-200 bg-white px-2 py-1 text-[12px]" aria-label="Which users">
                <option value="downline">Everyone below me</option>
                <option value="direct">Only my direct users</option>
              </select>
              <select value={roleFilter} onChange={(e) => setRoleFilter(e.target.value)} className="rounded-[2px] border border-ink-200 bg-white px-2 py-1 text-[12px]" aria-label="Role">
                <option value="">All roles</option>
                {rolesBelow(currentUser?.role || "").map((r) => (
                  <option key={r} value={r}>
                    {r.replace("_", " ")}
                  </option>
                ))}
              </select>
              <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="rounded-[2px] border border-ink-200 bg-white px-2 py-1 text-[12px]" aria-label="Status">
                <option value="">All statuses</option>
                <option value="ACTIVE">Active</option>
                <option value="INACTIVE">Inactive</option>
                <option value="SUSPENDED">Suspended</option>
              </select>
              {parentFilter && (
                <button onClick={() => setParentFilter(null)} className="rounded-[2px] bg-ink-100 px-2 py-1 text-[12px] text-ink-700">
                  Under {parentFilter.name} ✕
                </button>
              )}
            </div>
            <div className="relative w-56">
              <Search
                size={14}
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-400"
              />
              <input
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Search name or phone"
                className={`${inputClasses} py-1.5 pl-8 text-sm`}
              />
            </div>
          </div>

          {loading ? null : users.length === 0 ? (
            <Card>
              <EmptyState
                icon={<UsersIcon size={22} />}
                message={search ? "No users match your search." : "No users in your downline yet."}
              />
            </Card>
          ) : (
            <Table>
              <THead>
                <Th>Name</Th>
                <Th>Phone</Th>
                <Th>Role</Th>
                <Th>Under</Th>
                <Th>Status</Th>
                <Th>Wallet Balance</Th>
                <Th>Commission Pack</Th>
                <Th>Referral Code</Th>
                <Th>Created</Th>
              </THead>
              <tbody>
                {users.map((u) => (
                  <Tr key={u.id}>
                    <Td className="font-medium text-ink-900">
                      {u.name}
                      {currentUser?.role === "ADMIN" && u.role === "RETAILER" && (
                        <button onClick={() => setAepsOutlet(u)} className="block text-[11px] font-normal text-ink-400 hover:text-brand-600" title="AEPS outlet id">
                          AEPS: {u.aepsOutletId ?? "not set"}
                        </button>
                      )}
                    </Td>
                    <Td>{u.phone}</Td>
                    <Td className="text-ink-500">
                      {u.role.replace("_", " ")}
                      {!!u.directUsers && (
                        <button onClick={() => setParentFilter({ id: u.id, name: u.name })} className="block text-[11px] text-brand-600 hover:underline">
                          {u.directUsers} user(s) under →
                        </button>
                      )}
                    </Td>
                    <Td className="text-[12px] text-ink-500">{u.parent ? `${u.parent.name} (${u.parent.phone})` : "-"}</Td>
                    <Td>
                      <div className="flex items-center gap-1.5">
                        <Badge>{u.status}</Badge>
                        <select
                          value=""
                          onChange={(e) => e.target.value && changeStatus(u.id, u.name, e.target.value)}
                          className="rounded-[2px] border border-ink-200 bg-white px-1 py-0.5 text-[11px] text-ink-600"
                          aria-label={`Change status of ${u.name}`}
                        >
                          <option value="">Change…</option>
                          {["ACTIVE", "INACTIVE", "SUSPENDED"]
                            .filter((st) => st !== u.status)
                            .map((st) => (
                              <option key={st} value={st}>
                                {st === "ACTIVE" ? "Activate" : st === "INACTIVE" ? "Deactivate" : "Suspend"}
                              </option>
                            ))}
                        </select>
                        {u.twoFactorEnabled && (
                          <span className="text-[11px] text-brand-700" title="Two-factor login is on">
                            2FA
                            {currentUser?.role === "ADMIN" && (
                              <button onClick={() => resetTwoFactor(u.id, u.name)} className="ml-1 text-[#ed5565] hover:underline">
                                reset
                              </button>
                            )}
                          </span>
                        )}
                      </div>
                    </Td>
                    <Td>₹{u.walletBalance}</Td>
                    <Td>
                      <select
                        className="rounded-lg border border-ink-200 bg-white px-2.5 py-1.5 text-xs text-ink-700 outline-none focus:border-brand-500 disabled:opacity-60"
                        value={u.commissionPackId ?? ""}
                        onChange={(e) => assignCommission(u.id, e.target.value)}
                        disabled={!u.isDirect && currentUser?.role !== "ADMIN"}
                        title={!u.isDirect && currentUser?.role !== "ADMIN" ? "Only their direct parent sets the pack" : undefined}
                      >
                        <option value="">No commission</option>
                        {packs.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </select>
                    </Td>
                    <Td className="font-mono text-xs text-ink-500">{u.referralCode ?? "-"}</Td>
                    <Td className="text-ink-500">
                      {new Date(u.createdAt).toLocaleDateString()}
                    </Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          )}
          {!loading && <Pagination page={page} pageSize={50} total={total} onPageChange={setPage} />}
        </div>
      </div>
    </div>
  );
}
