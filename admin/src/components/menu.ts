import {
  LayoutDashboard,
  Globe,
  SlidersHorizontal,
  Plug,
  Users,
  IndianRupee,
  BarChart3,
  Smartphone,
  UserCog,
  ShieldCheck,
  KeyRound,
  type LucideIcon,
} from "lucide-react";

// Sidebar menu and the roles allowed on each page. Layout renders it; RoleGuard uses the same
// list so a page a role can't see in the menu also can't be opened by typing its URL.
export type Role = "ADMIN" | "MASTER_DISTRIBUTOR" | "DISTRIBUTOR" | "RETAILER";
const ALL: Role[] = ["ADMIN", "MASTER_DISTRIBUTOR", "DISTRIBUTOR", "RETAILER"];
const MANAGERS: Role[] = ["ADMIN", "MASTER_DISTRIBUTOR", "DISTRIBUTOR"];
const ADMIN: Role[] = ["ADMIN"];
const NON_ADMIN: Role[] = ["MASTER_DISTRIBUTOR", "DISTRIBUTOR", "RETAILER"];

export interface SubItem {
  to: string;
  label: string;
  roles: Role[];
  apiUsersOnly?: boolean; // shown only to users with API access enabled
}

export interface MenuItem {
  label: string;
  icon: LucideIcon;
  roles: Role[];
  to?: string; // a direct link…
  children?: SubItem[]; // …or a collapsible group
}

// Sidebar menu, grouped the way operators of recharge portals expect to find things.
export const MENU: MenuItem[] = [
  { label: "Dashboard", icon: LayoutDashboard, to: "/", roles: ALL },
  { label: "My KYC", icon: ShieldCheck, to: "/my-kyc", roles: NON_ADMIN },
  { label: "Login Security", icon: KeyRound, to: "/account-security", roles: ALL },
  { label: "Insights", icon: Globe, to: "/reports", roles: MANAGERS },
  {
    label: "Commission",
    icon: SlidersHorizontal,
    roles: ALL,
    children: [
      { to: "/my-commission", label: "My Commission", roles: ALL },
      { to: "/commission", label: "Commission Packs", roles: ADMIN },
      { to: "/commission-report", label: "Commission Distribution", roles: MANAGERS },
      { to: "/cashback-offers", label: "Cashback Offers", roles: ADMIN },
    ],
  },
  {
    label: "API",
    icon: Plug,
    roles: ALL,
    children: [
      { to: "/api-settings", label: "API Token & Callback", roles: ALL, apiUsersOnly: true },
      { to: "/api-document", label: "API Document", roles: ALL, apiUsersOnly: true },
      { to: "/api-users", label: "API Users", roles: ADMIN },
      { to: "/providers", label: "Add API / APIs", roles: ADMIN },
      { to: "/api-routing", label: "API Routing", roles: ADMIN },
      { to: "/provider-api-setting", label: "Provider API Setting", roles: ADMIN },
      { to: "/api-parsing-setting", label: "API Parsing Setting", roles: ADMIN },
      { to: "/operators", label: "Operators", roles: ADMIN },
      { to: "/operator-prefixes", label: "Operator Series", roles: ADMIN },
      { to: "/recharge-plans", label: "Recharge Plans", roles: ADMIN },
      { to: "/circles", label: "Circles", roles: ADMIN },
    ],
  },
  {
    label: "Users",
    icon: Users,
    roles: MANAGERS,
    children: [
      { to: "/users", label: "Users List", roles: MANAGERS },
      { to: "/kyc", label: "KYC Requests", roles: MANAGERS },
    ],
  },
  {
    label: "Balance",
    icon: IndianRupee,
    roles: ALL,
    children: [
      { to: "/add-money", label: "Add Money", roles: ALL },
      { to: "/transfer", label: "Transfer Balance", roles: MANAGERS },
      { to: "/balance-requests", label: "Balance Requests", roles: ALL },
      { to: "/withdraw", label: "Withdraw to Bank", roles: NON_ADMIN },
      { to: "/payouts", label: "Payouts", roles: MANAGERS },
      { to: "/payment-summary", label: "Main Payment Summary", roles: ADMIN },
      { to: "/ledger", label: "Account Ledger", roles: ALL },
      { to: "/bank-details", label: "Bank Details", roles: MANAGERS },
      { to: "/payment-modes", label: "Payment Modes", roles: ADMIN },
    ],
  },
  {
    label: "Reports",
    icon: BarChart3,
    roles: ALL,
    children: [
      { to: "/pending", label: "Pendings", roles: MANAGERS },
      { to: "/transactions", label: "Transaction History", roles: ALL },
      { to: "/transactions?status=REFUNDED", label: "Refunds", roles: MANAGERS },
      { to: "/manual-txn", label: "Manual Transaction", roles: ADMIN },
      { to: "/q-recharge", label: "Q Recharge", roles: MANAGERS },
      { to: "/complaints", label: "Complaints", roles: ALL },
    ],
  },
  {
    label: "Services",
    icon: Smartphone,
    roles: ALL,
    children: [
      { to: "/recharge", label: "Recharge", roles: ALL },
      { to: "/bill-payment", label: "Bill Payment", roles: ALL },
      { to: "/dmt", label: "Money Transfer", roles: ALL },
      { to: "/aeps", label: "AEPS", roles: ALL },
    ],
  },
  {
    label: "Admin",
    icon: UserCog,
    roles: MANAGERS,
    children: [
      { to: "/broadcast", label: "Broadcast / News", roles: MANAGERS },
      { to: "/system-health", label: "System Health", roles: ADMIN },
      { to: "/integrations", label: "Integrations", roles: ADMIN },
      { to: "/messaging", label: "SMS & Push", roles: ADMIN },
      { to: "/security", label: "Security & IP Whitelist", roles: ADMIN },
      { to: "/settings", label: "Settings", roles: ADMIN },
    ],
  },
];

/** Roles allowed on a path: the longest matching menu link wins (a page listed in several
 * places allows the union of their roles); paths not in the menu are open to every logged-in user. */
export function accessFor(pathname: string): { roles: Role[]; apiUsersOnly: boolean } | null {
  const links: { path: string; roles: Role[]; apiUsersOnly: boolean }[] = [];
  for (const m of MENU) {
    if (m.to) links.push({ path: m.to, roles: m.roles, apiUsersOnly: false });
    for (const c of m.children ?? []) links.push({ path: c.to.split("?")[0], roles: c.roles, apiUsersOnly: Boolean(c.apiUsersOnly) });
  }
  const matching = links.filter((l) => l.path !== "/" && (pathname === l.path || pathname.startsWith(`${l.path}/`)));
  if (!matching.length) return null;
  const longest = Math.max(...matching.map((l) => l.path.length));
  const best = matching.filter((l) => l.path.length === longest);
  return { roles: [...new Set(best.flatMap((l) => l.roles))], apiUsersOnly: best.every((l) => l.apiUsersOnly) };
}
