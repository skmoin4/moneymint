import { useEffect, useState } from "react";
import { api } from "../api/client";
import { PageHeader } from "../components/ui/PageHeader";
import { PageLoader } from "../components/ui/PageLoader";
import { Panel } from "../components/ui/Card";
import { Button } from "../components/ui/Button";
import { Badge } from "../components/ui/Badge";
import { Table, THead, Th, Td, Tr } from "../components/ui/Table";
import { errorText, formatStamp } from "../components/txn/types";

interface Health {
  checks: { key: string; label: string; detail: string; problem: { level: "critical" | "warning"; message: string } | null }[];
  alerts: { id: string; key: string; level: string; message: string; delivered: boolean; createdAt: string }[];
  jobs: { name: string; owner: string; expiresAt: string; healthy: boolean }[];
  channels: { telegram: boolean; webhook: boolean };
  server: { mode: string; version: string | null; instance: string; uptimeSeconds: number; node: string };
}

const uptime = (s: number) => (s > 86400 ? `${Math.floor(s / 86400)} d ${Math.floor((s % 86400) / 3600)} h` : `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`);
const LEVEL = { critical: "danger", warning: "warning", resolved: "success", test: "info" } as const;

export function SystemHealthPage() {
  const [h, setH] = useState<Health | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = () => {
    api.get("/admin/system-health").then((r) => setH(r.data));
  };
  useEffect(() => {
    load();
    const t = setInterval(load, 60_000);
    return () => clearInterval(t);
  }, []);

  async function testAlert() {
    setBusy(true);
    setMsg(null);
    try {
      const r = await api.post("/admin/system-health/test-alert");
      setMsg(r.data.delivered ? { ok: true, text: "Test alert sent — check Telegram / your chat." } : { ok: false, text: "Could not deliver the test alert — check the alert settings on the server." });
      load();
    } catch (err) {
      setMsg({ ok: false, text: errorText(err) });
    } finally {
      setBusy(false);
    }
  }

  if (!h) return <PageLoader />;
  const bad = h.checks.filter((c) => c.problem);
  return (
    <div>
      <PageHeader title="System Health" subtitle="Live checks run every 5 minutes; problems are sent as alerts." action={<Button variant="secondary" onClick={load}>Refresh</Button>} />
      <div className={`mb-5 rounded-sm border px-4 py-3 text-[14px] ${bad.length ? "border-[#f8ac59] bg-[#fff6ec] text-[#9a5b10]" : "border-brand-300 bg-brand-50 text-brand-700"}`}>
        {bad.length ? `${bad.length} check(s) need attention.` : "All checks are fine."}
      </div>

      <Panel title="Checks" bodyClassName="">
        <Table className="border-0">
          <THead>
            <Th>Check</Th>
            <Th>Status</Th>
            <Th>Details</Th>
          </THead>
          <tbody>
            {h.checks.map((c) => (
              <Tr key={c.key}>
                <Td className="font-bold">{c.label}</Td>
                <Td>{c.problem ? <Badge variant={LEVEL[c.problem.level]}>{c.problem.level.toUpperCase()}</Badge> : <Badge variant="success">OK</Badge>}</Td>
                <Td>{c.problem ? c.problem.message : c.detail}</Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      </Panel>

      <div className="grid gap-5 lg:grid-cols-2">
        <Panel title="Alerts">
          <div className="mb-3 text-[13px]">
            Telegram: <b>{h.channels.telegram ? "on" : "off"}</b> · Webhook (Slack/Discord): <b>{h.channels.webhook ? "on" : "off"}</b>
          </div>
          {!h.channels.telegram && !h.channels.webhook && (
            <p className="mb-3 text-[12.5px] text-ink-500">
              No alert channel yet. Set <code>ALERT_TELEGRAM_BOT_TOKEN</code> + <code>ALERT_TELEGRAM_CHAT_ID</code> (or <code>ALERT_WEBHOOK_URL</code>) in the server's
              deploy/.env and restart — see DEPLOYMENT.md.
            </p>
          )}
          {msg && <div className={`mb-3 text-[13px] ${msg.ok ? "text-brand-700" : "text-[#ed5565]"}`}>{msg.text}</div>}
          <Button size="sm" onClick={testAlert} loading={busy}>
            Send test alert
          </Button>
        </Panel>
        <Panel title="Server">
          <dl className="grid grid-cols-[140px_1fr] gap-y-1 text-[13px]">
            <dt className="font-bold text-ink-600">Mode</dt>
            <dd>{h.server.mode}</dd>
            <dt className="font-bold text-ink-600">Version</dt>
            <dd>{h.server.version ?? "-"}</dd>
            <dt className="font-bold text-ink-600">Up for</dt>
            <dd>{uptime(h.server.uptimeSeconds)}</dd>
            <dt className="font-bold text-ink-600">Background jobs</dt>
            <dd>
              {h.jobs.length === 0
                ? "starting…"
                : h.jobs.map((j) => (
                    <span key={j.name} className={`mr-2 ${j.healthy ? "text-brand-700" : "text-[#ed5565]"}`}>
                      {j.name} {j.healthy ? "✓" : "✗"}
                    </span>
                  ))}
            </dd>
          </dl>
        </Panel>
      </div>

      <Panel title="Recent alerts" bodyClassName="">
        <Table className="border-0">
          <THead>
            <Th>Time</Th>
            <Th>Level</Th>
            <Th>Message</Th>
            <Th>Delivered</Th>
          </THead>
          <tbody>
            {h.alerts.length === 0 && (
              <Tr>
                <Td colSpan={4} className="py-6 text-center text-ink-400">
                  No alerts yet.
                </Td>
              </Tr>
            )}
            {h.alerts.map((a) => (
              <Tr key={a.id}>
                <Td className="whitespace-nowrap">{formatStamp(a.createdAt)}</Td>
                <Td>
                  <Badge variant={LEVEL[a.level as keyof typeof LEVEL] ?? "neutral"}>{a.level.toUpperCase()}</Badge>
                </Td>
                <Td>{a.message}</Td>
                <Td>{a.delivered ? "yes" : "no"}</Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      </Panel>
    </div>
  );
}
