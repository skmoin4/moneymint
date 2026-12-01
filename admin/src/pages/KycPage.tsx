import { useEffect, useState } from "react";
import { useAuth } from "../context/AuthContext";
import { PageHeader } from "../components/ui/PageHeader";
import { api } from "../api/client";
import { KycReview } from "../components/kyc/KycReview";
import { EkycSettings } from "../components/kyc/EkycSettings";

type Tab = "KYC Requests" | "eKYC Settings";

// Staff view of KYC: the admin reviews (and configures eKYC); MD/Distributor see their network read-only.
export function KycPage() {
  const { user } = useAuth();
  const isAdmin = user?.role === "ADMIN";
  const [tab, setTab] = useState<Tab>("KYC Requests");
  const [ekycOn, setEkycOn] = useState(false);

  const loadMode = () => {
    if (isAdmin) api.get("/kyc/settings").then((r) => setEkycOn(r.data.ekyc.mode !== "OFF"));
  };
  useEffect(loadMode, [isAdmin]);

  const tabs: Tab[] = isAdmin ? ["KYC Requests", "eKYC Settings"] : ["KYC Requests"];
  return (
    <div>
      <PageHeader title="KYC Requests" subtitle={isAdmin ? "Review identity documents and approve accounts." : "KYC status of your network."} />
      {tabs.length > 1 && (
        <div className="mb-5 flex flex-wrap gap-2 border-b border-ink-200">
          {tabs.map((t) => (
            <button
              key={t}
              onClick={() => setTab(t)}
              className={`border-b-2 px-3 py-2 text-sm font-semibold transition-colors ${tab === t ? "border-brand-600 text-brand-600" : "border-transparent text-ink-500 hover:text-ink-800"}`}
            >
              {t}
            </button>
          ))}
        </div>
      )}
      {tab === "KYC Requests" && <KycReview isAdmin={isAdmin} ekycOn={ekycOn} />}
      {tab === "eKYC Settings" && isAdmin && <EkycSettings onSaved={loadMode} />}
    </div>
  );
}
