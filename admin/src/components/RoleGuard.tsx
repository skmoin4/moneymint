import { Navigate, Outlet, useLocation } from "react-router-dom";
import { ShieldOff } from "lucide-react";
import { useAuth } from "../context/AuthContext";
import { accessFor, type Role } from "./menu";

// Page-level role check (the backend enforces roles too; this keeps users out of pages that
// would only show errors). Also sends users who must set up two-factor login to that page.
export function RoleGuard() {
  const { user } = useAuth();
  const { pathname } = useLocation();
  if (!user) return null;
  if (user.twoFactorSetupRequired && pathname !== "/account-security") return <Navigate to="/account-security" replace />;
  const access = accessFor(pathname);
  const allowed = !access || (access.roles.includes(user.role as Role) && (!access.apiUsersOnly || user.apiEnabled));
  if (allowed) return <Outlet />;
  return (
    <div className="flex flex-col items-center justify-center gap-3 py-24 text-center">
      <ShieldOff size={36} className="text-ink-300" />
      <div className="text-[18px] text-ink-700">You don't have access to this page</div>
      <a href="/" className="text-[13px] text-brand-600 hover:underline">
        Go to dashboard
      </a>
    </div>
  );
}
