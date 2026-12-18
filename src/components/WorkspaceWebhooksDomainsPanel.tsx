"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Edit3,
  Globe,
  KeyRound,
  Link2,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Unlink,
  Webhook,
  X,
} from "lucide-react";

interface WebhookItem {
  id: string;
  name: string;
  description: string;
  url: string;
  events: string[];
  maskedSecret: string;
  plainSecret?: string;
  isEnabled: boolean;
  lastStatusCode: number | null;
  lastLatencyMs: number | null;
  lastError: string;
}

interface DeliveryItem {
  id: string;
  deliveryId: string;
  webhookId: string;
  eventType: string;
  responseStatus: number | null;
  latencyMs: number | null;
  errorMessage: string;
  attemptCount: number;
  status: string;
  createdAt: string;
}

interface DomainItem {
  id: string;
  domain: string;
  verificationToken: string;
  status: string;
  sslStatus: string;
  lastError: string;
  dnsRecords: Array<{ type: string; host: string; value: string; ttl: string }>;
  nginxNote: string;
}

const QAT_EVENTS = [
  { id: "batch.created", en: "Batch Created", ar: "إنشاء دفعة" },
  { id: "sale.posted", en: "Sale Posted", ar: "ترحيل بيع" },
  { id: "claim.submitted", en: "Quality Claim", ar: "مطالبة جودة" },
  { id: "payment.received", en: "Payment Received", ar: "استلام دفعة" },
  { id: "client.registered", en: "Client Registered", ar: "تسجيل عميل" },
  { id: "domain.linked", en: "Domain Linked", ar: "ربط نطاق" },
  { id: "domain.verified", en: "Domain Verified", ar: "توثيق نطاق" },
  { id: "domain.unlinked", en: "Domain Unlinked", ar: "فك ربط نطاق" },
];

export function WorkspaceWebhooksDomainsPanel({
  lang,
  readOnly = false,
  onToast,
}: {
  lang: "ar" | "en";
  readOnly?: boolean;
  onToast: (msg: string) => void;
}) {
  const isAr = lang === "ar";
  const [tab, setTab] = useState<"webhooks" | "domains">("webhooks");
  const [loading, setLoading] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const [webhooks, setWebhooks] = useState<WebhookItem[]>([]);
  const [deliveries, setDeliveries] = useState<DeliveryItem[]>([]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [url, setUrl] = useState("");
  const [events, setEvents] = useState<string[]>(["batch.created", "sale.posted"]);
  const [isEnabled, setIsEnabled] = useState(true);
  const [savingWh, setSavingWh] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [oneTimeSecret, setOneTimeSecret] = useState<{ label: string; secret: string } | null>(null);
  const [rotateConfirm, setRotateConfirm] = useState<WebhookItem | null>(null);

  const [subdomain, setSubdomain] = useState("");
  const [domains, setDomains] = useState<DomainItem[]>([]);
  const [domainInput, setDomainInput] = useState("");
  const [linkingDom, setLinkingDom] = useState(false);
  const [verifyingDomId, setVerifyingDomId] = useState<string | null>(null);
  const [unlinkConfirm, setUnlinkConfirm] = useState<DomainItem | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [whRes, domRes] = await Promise.all([
        fetch("/api/workspace/webhooks", { cache: "no-store" }),
        fetch("/api/workspace/domains", { cache: "no-store" }),
      ]);
      if (whRes.status === 403 || domRes.status === 403) {
        setBlocked(true);
        return;
      }
      setBlocked(false);
      if (whRes.ok) {
        const wd = (await whRes.json()) as { webhooks?: WebhookItem[]; deliveries?: DeliveryItem[] };
        setWebhooks(Array.isArray(wd.webhooks) ? wd.webhooks : []);
        setDeliveries(Array.isArray(wd.deliveries) ? wd.deliveries : []);
      }
      if (domRes.ok) {
        const dd = (await domRes.json()) as { subdomain?: string; domains?: DomainItem[] };
        if (dd.subdomain) setSubdomain(dd.subdomain);
        setDomains(Array.isArray(dd.domains) ? dd.domains : []);
      }
    } catch {
      // non-fatal
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function init() {
      try {
        const [whRes, domRes] = await Promise.all([
          fetch("/api/workspace/webhooks", { cache: "no-store" }),
          fetch("/api/workspace/domains", { cache: "no-store" }),
        ]);
        if (cancelled) return;
        if (whRes.status === 403 || domRes.status === 403) {
          setBlocked(true);
          return;
        }
        setBlocked(false);
        if (whRes.ok) {
          const wd = (await whRes.json()) as { webhooks?: WebhookItem[]; deliveries?: DeliveryItem[] };
          if (!cancelled) {
            setWebhooks(Array.isArray(wd.webhooks) ? wd.webhooks : []);
            setDeliveries(Array.isArray(wd.deliveries) ? wd.deliveries : []);
          }
        }
        if (domRes.ok) {
          const dd = (await domRes.json()) as { subdomain?: string; domains?: DomainItem[] };
          if (!cancelled) {
            if (dd.subdomain) setSubdomain(dd.subdomain);
            setDomains(Array.isArray(dd.domains) ? dd.domains : []);
          }
        }
      } catch {
        // non-fatal
      }
    }
    void init();
    return () => {
      cancelled = true;
    };
  }, []);

  const copyText = (k: string, val: string) => {
    navigator.clipboard?.writeText(val).catch(() => {});
    setCopiedKey(k);
    setTimeout(() => setCopiedKey((p) => (p === k ? null : p)), 1800);
  };

  const resetForm = () => {
    setEditingId(null);
    setName("");
    setDescription("");
    setUrl("");
    setEvents(["batch.created", "sale.posted"]);
    setIsEnabled(true);
  };

  async function handleSaveWebhook(e: React.FormEvent) {
    e.preventDefault();
    if (!url.trim() || readOnly) return;
    setSavingWh(true);
    try {
      const endpoint = editingId ? `/api/workspace/webhooks/${encodeURIComponent(editingId)}` : "/api/workspace/webhooks";
      const res = await fetch(endpoint, {
        method: editingId ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: name.trim(), description: description.trim(), url: url.trim(), events, isEnabled }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string; webhook?: WebhookItem };
      if (!res.ok) {
        onToast(data.error || "Failed to save webhook");
        return;
      }
      if (!editingId && data.webhook?.plainSecret) {
        setOneTimeSecret({ label: data.webhook.name, secret: data.webhook.plainSecret });
      }
      onToast(editingId ? (isAr ? "✅ تم التحديث" : "✅ Webhook updated") : isAr ? "✅ تم الإنشاء مع مفتاح HMAC-SHA256" : "✅ Webhook created");
      resetForm();
      await loadAll();
    } finally {
      setSavingWh(false);
    }
  }

  async function handleRotate(wh: WebhookItem) {
    setRotateConfirm(null);
    const res = await fetch(`/api/workspace/webhooks/${encodeURIComponent(wh.id)}/rotate`, { method: "POST" });
    const data = (await res.json().catch(() => ({}))) as { webhook?: WebhookItem; error?: string };
    if (!res.ok) {
      onToast(data.error || "Rotate failed");
      return;
    }
    if (data.webhook?.plainSecret) setOneTimeSecret({ label: wh.name, secret: data.webhook.plainSecret });
    onToast(isAr ? "✅ تم تدوير المفتاح بنجاح" : "✅ Secret rotated");
    await loadAll();
  }

  async function handleTest(wh: WebhookItem) {
    setTestingId(wh.id);
    try {
      const res = await fetch(`/api/workspace/webhooks/${encodeURIComponent(wh.id)}/test`, { method: "POST" });
      const data = (await res.json().catch(() => ({}))) as { delivered?: boolean; delivery?: DeliveryItem };
      onToast(
        data.delivered
          ? isAr
            ? `✅ نجح الاختبار (HTTP ${data.delivery?.responseStatus} · ${data.delivery?.latencyMs}ms)`
            : `✅ Test delivered (HTTP ${data.delivery?.responseStatus} · ${data.delivery?.latencyMs}ms)`
          : isAr
          ? `⚠️ فشل الاختبار: ${data.delivery?.errorMessage || "خطأ"}`
          : `⚠️ Test failed: ${data.delivery?.errorMessage || "Error"}`
      );
      await loadAll();
    } finally {
      setTestingId(null);
    }
  }

  async function handleRetry(d: DeliveryItem) {
    setRetryingId(d.id);
    try {
      const res = await fetch(
        `/api/workspace/webhooks/${encodeURIComponent(d.webhookId)}/deliveries/${encodeURIComponent(d.deliveryId)}/retry`,
        { method: "POST" }
      );
      const data = (await res.json().catch(() => ({}))) as { delivered?: boolean; delivery?: DeliveryItem };
      onToast(
        data.delivered
          ? isAr
            ? `✅ نجحت إعادة المحاولة (HTTP ${data.delivery?.responseStatus})`
            : `✅ Retry delivered (HTTP ${data.delivery?.responseStatus})`
          : isAr
          ? `⚠️ فشلت إعادة المحاولة: ${data.delivery?.errorMessage || "خطأ"}`
          : `⚠️ Retry failed: ${data.delivery?.errorMessage || "Error"}`
      );
      await loadAll();
    } finally {
      setRetryingId(null);
    }
  }

  async function handleLinkDomain(e: React.FormEvent) {
    e.preventDefault();
    if (!domainInput.trim() || readOnly) return;
    setLinkingDom(true);
    try {
      const res = await fetch("/api/workspace/domains", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ domain: domainInput.trim() }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        onToast(data.error || "Failed to link domain");
        return;
      }
      setDomainInput("");
      onToast(isAr ? "✅ تم ربط النطاق المخصص. أضف سجلات DNS ثم اضغط تحقق." : "✅ Domain linked. Configure DNS records and click Verify.");
      await loadAll();
    } finally {
      setLinkingDom(false);
    }
  }

  async function handleVerifyDomain(dom: DomainItem) {
    setVerifyingDomId(dom.id);
    try {
      const res = await fetch(`/api/workspace/domains/${encodeURIComponent(dom.id)}/verify`, { method: "POST" });
      const data = (await res.json().catch(() => ({}))) as { note?: string; error?: string };
      onToast(data.note || data.error || "DNS checked");
      await loadAll();
    } finally {
      setVerifyingDomId(null);
    }
  }

  async function handleUnlinkDomain(dom: DomainItem) {
    setUnlinkConfirm(null);
    const res = await fetch(`/api/workspace/domains/${encodeURIComponent(dom.id)}`, { method: "DELETE" });
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) {
      onToast(data.error || "Failed to unlink domain");
      return;
    }
    onToast(isAr ? "✅ تم فك ربط النطاق المخصص بأمان" : "✅ Custom domain unlinked safely");
    await loadAll();
  }

  return (
    <div dir={isAr ? "rtl" : "ltr"} className="card-surface rounded-2xl p-5 space-y-4 text-xs mt-6">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-200 dark:border-slate-800">
        <div className="flex items-center gap-2">
          <Webhook className="w-4 h-4 text-emerald-600" />
          <div>
            <h4 className="font-black text-sm">
              {isAr ? "الويب هوك والنطاق المخصص لمساحة العمل" : "Workspace Webhooks & Custom Domain Link/Unlink"}
            </h4>
            <p className="text-[11px] text-slate-500">
              {isAr
                ? "معزول بالكامل لمساحة عملك مع توقيع HMAC-SHA256 وحماية SSRF والتحقق من DNS."
                : "Strictly scoped to this workspace with HMAC-SHA256 signing, SSRF guardrails, and DNS verification."}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setTab("webhooks")}
            className={`px-3 py-1.5 rounded-lg font-bold inline-flex items-center gap-1 ${tab === "webhooks" ? "bg-emerald-700 text-white" : "bg-slate-100 dark:bg-slate-800"}`}
          >
            <Webhook className="w-3.5 h-3.5" />
            <span>{isAr ? `الويب هوك (${webhooks.length})` : `Webhooks (${webhooks.length})`}</span>
          </button>
          <button
            type="button"
            onClick={() => setTab("domains")}
            className={`px-3 py-1.5 rounded-lg font-bold inline-flex items-center gap-1 ${tab === "domains" ? "bg-emerald-700 text-white" : "bg-slate-100 dark:bg-slate-800"}`}
          >
            <Globe className="w-3.5 h-3.5" />
            <span>{isAr ? `النطاق المخصص (${domains.length})` : `Custom Domain (${domains.length})`}</span>
          </button>
          <button type="button" onClick={() => void loadAll()} disabled={loading} className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700">
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
          </button>
        </div>
      </div>

      {blocked ? (
        <div className="rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50/80 dark:bg-amber-950/30 p-4 flex items-start gap-2.5 text-amber-900 dark:text-amber-200">
          <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
          <p dir="auto" style={{ unicodeBidi: "plaintext" }}>
            {isAr
              ? "عزل صارم مفعّل: نقاط الويب هوك والنطاقات المخصصة محجوبة عن المدير العام ونطاق المنصة الافتراضي، وتُدار حصرياً داخل مساحة العمل المعزولة."
              : "Strict isolation enforced: workspace webhooks, secrets, and custom domains are never accessible from Platform Super Admin or the default scope."}
          </p>
        </div>
      ) : (
        <>
          {oneTimeSecret && (
            <div className="rounded-xl border-2 border-emerald-400 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-950/40 p-3 space-y-2">
              <div className="flex items-center justify-between font-bold text-emerald-900 dark:text-emerald-200">
                <span>{isAr ? `مفتاح HMAC السري (مرة واحدة) — ${oneTimeSecret.label}` : `One-Time HMAC Secret — ${oneTimeSecret.label}`}</span>
                <button type="button" onClick={() => setOneTimeSecret(null)}><X className="w-3.5 h-3.5" /></button>
              </div>
              <div className="flex items-center gap-2">
                <code className="flex-1 px-2 py-1.5 rounded bg-white dark:bg-slate-900 font-mono text-[11px] break-all">{oneTimeSecret.secret}</code>
                <button type="button" onClick={() => copyText("sec", oneTimeSecret.secret)} className="px-2.5 py-1.5 rounded bg-emerald-700 text-white font-bold inline-flex items-center gap-1">
                  {copiedKey === "sec" ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedKey === "sec" ? (isAr ? "تم" : "Copied") : isAr ? "نسخ" : "Copy"}</span>
                </button>
              </div>
            </div>
          )}

          {tab === "webhooks" && (
            <div className="space-y-4">
              {!readOnly && (
                <form onSubmit={handleSaveWebhook} className="grid grid-cols-1 md:grid-cols-12 gap-3 p-3.5 rounded-xl bg-slate-50 dark:bg-slate-900/50 border border-slate-200 dark:border-slate-800">
                  <div className="md:col-span-4">
                    <label className="block font-bold mb-1">{isAr ? "الاسم" : "Name"}</label>
                    <input type="text" dir="auto" required value={name} onChange={(e) => setName(e.target.value)} className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
                  </div>
                  <div className="md:col-span-5">
                    <label className="block font-bold mb-1">{isAr ? "رابط الاستقبال (HTTPS)" : "Target URL (Public HTTPS)"}</label>
                    <input type="url" dir="ltr" required value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://hooks.example.com/qat" className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono" />
                  </div>
                  <div className="md:col-span-3">
                    <label className="block font-bold mb-1">{isAr ? "الوصف" : "Description"}</label>
                    <input type="text" dir="auto" value={description} onChange={(e) => setDescription(e.target.value)} className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
                  </div>
                  <div className="md:col-span-12 flex flex-wrap gap-1.5">
                    {QAT_EVENTS.map((ev) => {
                      const active = events.includes(ev.id);
                      return (
                        <button
                          key={ev.id}
                          type="button"
                          onClick={() => setEvents((p) => (p.includes(ev.id) ? p.filter((x) => x !== ev.id) : [...p, ev.id]))}
                          className={`px-2 py-1 rounded-lg border text-[11px] font-semibold ${active ? "border-emerald-600 bg-emerald-50 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-200" : "border-slate-200 dark:border-slate-700"}`}
                        >
                          {isAr ? ev.ar : ev.en}
                        </button>
                      );
                    })}
                  </div>
                  <div className="md:col-span-12 flex items-center justify-between">
                    <label className="inline-flex items-center gap-2"><input type="checkbox" checked={isEnabled} onChange={(e) => setIsEnabled(e.target.checked)} /><span>{isAr ? "مفعّل" : "Enabled"}</span></label>
                    <div className="flex gap-2">
                      {editingId && <button type="button" onClick={resetForm} className="px-3 py-1.5 rounded-lg border font-bold">{isAr ? "إلغاء" : "Cancel"}</button>}
                      <button type="submit" disabled={savingWh} className="px-4 py-1.5 rounded-lg bg-emerald-700 text-white font-bold inline-flex items-center gap-1">
                        {savingWh ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : editingId ? <ShieldCheck className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
                        <span>{editingId ? (isAr ? "حفظ" : "Update") : isAr ? "إضافة ويب هوك" : "Add Webhook"}</span>
                      </button>
                    </div>
                  </div>
                </form>
              )}

              <div className="space-y-2.5">
                {webhooks.map((wh) => (
                  <div key={wh.id} className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 space-y-2">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <div className="font-bold">{wh.name}</div>
                        <div className="font-mono text-[11px] text-slate-500 break-all">{wh.url}</div>
                      </div>
                      {!readOnly && (
                        <div className="flex flex-wrap gap-1">
                          <button type="button" disabled={testingId === wh.id} onClick={() => void handleTest(wh)} className="px-2 py-1 rounded bg-emerald-700 text-white font-bold inline-flex items-center gap-1">
                            <Send className="w-3 h-3" /><span>{isAr ? "اختبار" : "Test"}</span>
                          </button>
                          <button type="button" onClick={() => setRotateConfirm(wh)} className="px-2 py-1 rounded border font-bold inline-flex items-center gap-1"><KeyRound className="w-3 h-3" /><span>{isAr ? "تدوير" : "Rotate"}</span></button>
                          <button type="button" onClick={() => { setEditingId(wh.id); setName(wh.name); setDescription(wh.description); setUrl(wh.url); setEvents(wh.events); setIsEnabled(wh.isEnabled); }} className="p-1.5 rounded border"><Edit3 className="w-3 h-3" /></button>
                          <button type="button" onClick={async () => { await fetch(`/api/workspace/webhooks/${encodeURIComponent(wh.id)}`, { method: "DELETE" }); await loadAll(); }} className="p-1.5 rounded border border-rose-300 text-rose-600"><Trash2 className="w-3 h-3" /></button>
                        </div>
                      )}
                    </div>
                    <div className="text-[11px] text-slate-500">{isAr ? "المفتاح:" : "Secret:"} <code className="font-mono">{wh.maskedSecret}</code></div>
                  </div>
                ))}
              </div>

              {deliveries.length > 0 && (
                <div className="space-y-2">
                  <div className="font-bold flex items-center gap-1"><Clock className="w-3.5 h-3.5 text-emerald-600" /><span>{isAr ? "آخر التسليمات" : "Recent Deliveries"}</span></div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-[11px]">
                      <tbody>
                        {deliveries.slice(0, 8).map((d) => (
                          <tr key={d.id} className="border-t border-slate-100 dark:border-slate-800">
                            <td className="py-1.5 font-mono">{d.eventType}</td>
                            <td className="py-1.5">{d.responseStatus ? `HTTP ${d.responseStatus}` : d.status}</td>
                            <td className="py-1.5 font-mono">{d.latencyMs !== null ? `${d.latencyMs}ms` : "—"}</td>
                            <td className="py-1.5 text-rose-600 truncate max-w-[140px]">{d.errorMessage || "—"}</td>
                            <td className="py-1.5 text-end">
                              {!readOnly && (
                                <button type="button" disabled={retryingId === d.id} onClick={() => void handleRetry(d)} className="px-2 py-0.5 rounded border inline-flex items-center gap-1 font-bold">
                                  <RotateCcw className={`w-3 h-3 ${retryingId === d.id ? "animate-spin" : ""}`} /><span>{isAr ? "إعادة" : "Retry"}</span>
                                </button>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          )}

          {tab === "domains" && (
            <div className="space-y-4">
              {subdomain && (
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800">
                  <span className="text-slate-500">{isAr ? "النطاق الفرعي المحمي الافتراضي:" : "Protected Default Subdomain:"}</span>{" "}
                  <code className="font-mono font-bold text-emerald-700 dark:text-emerald-300">{subdomain}</code>
                </div>
              )}
              {!readOnly && (
                <form onSubmit={handleLinkDomain} className="flex flex-wrap gap-2">
                  <input
                    type="text"
                    dir="ltr"
                    value={domainInput}
                    onChange={(e) => setDomainInput(e.target.value)}
                    placeholder="agri.yourdomain.com"
                    className="flex-1 min-w-[220px] px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                  />
                  <button type="submit" disabled={linkingDom || !domainInput.trim()} className="px-4 py-2 rounded-xl bg-emerald-700 text-white font-bold inline-flex items-center gap-1.5 disabled:opacity-60">
                    {linkingDom ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Link2 className="w-3.5 h-3.5" />}
                    <span>{isAr ? "ربط النطاق المخصص" : "Link Custom Domain"}</span>
                  </button>
                </form>
              )}
              <div className="space-y-3">
                {domains.map((dom) => (
                  <div key={dom.id} className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <code className="font-mono font-bold text-sm">{dom.domain}</code>
                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${dom.status === "VERIFIED" ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300" : "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300"}`}>
                          {dom.status} · {dom.sslStatus}
                        </span>
                      </div>
                      {!readOnly && (
                        <div className="flex gap-1.5">
                          <button type="button" disabled={verifyingDomId === dom.id} onClick={() => void handleVerifyDomain(dom)} className="px-2.5 py-1 rounded-lg border border-emerald-600 text-emerald-700 dark:text-emerald-300 font-bold inline-flex items-center gap-1">
                            {verifyingDomId === dom.id ? <Loader2 className="w-3 h-3 animate-spin" /> : <CheckCircle2 className="w-3 h-3" />}
                            <span>{isAr ? "فحص DNS" : "Verify DNS"}</span>
                          </button>
                          <button type="button" onClick={() => setUnlinkConfirm(dom)} className="px-2.5 py-1 rounded-lg border border-rose-300 text-rose-600 font-bold inline-flex items-center gap-1">
                            <Unlink className="w-3 h-3" /><span>{isAr ? "فك الربط" : "Unlink"}</span>
                          </button>
                        </div>
                      )}
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-2" dir="ltr">
                      {dom.dnsRecords.map((rec) => (
                        <div key={`${dom.id}_${rec.type}`} className="p-2 rounded-lg bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="text-[10px] font-bold text-emerald-700">{rec.type} · {rec.host}</div>
                            <div className="font-mono text-[10px] truncate">{rec.value}</div>
                          </div>
                          <button type="button" onClick={() => copyText(`${dom.id}_${rec.type}`, rec.value)} className="p-1 rounded border shrink-0">
                            {copiedKey === `${dom.id}_${rec.type}` ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                          </button>
                        </div>
                      ))}
                    </div>
                    <p className="text-[11px] text-slate-500">{dom.nginxNote}</p>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}

      {rotateConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border p-5 space-y-4 shadow-2xl">
            <div className="flex items-center gap-2 font-bold text-sm"><AlertTriangle className="w-4 h-4 text-amber-500" /><span>{isAr ? "تأكيد تدوير المفتاح السري" : "Confirm Secret Rotation"}</span></div>
            <p className="text-xs text-slate-600 dark:text-slate-300">{isAr ? `سيتم إلغاء المفتاح السابق لنقطة "${rotateConfirm.name}" فوراً.` : `Rotating the secret for "${rotateConfirm.name}" invalidates the old secret immediately.`}</p>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setRotateConfirm(null)} className="px-3 py-1.5 rounded-lg border font-bold">{isAr ? "إلغاء" : "Cancel"}</button>
              <button type="button" onClick={() => void handleRotate(rotateConfirm)} className="px-3 py-1.5 rounded-lg bg-amber-600 text-white font-bold">{isAr ? "تدوير" : "Rotate"}</button>
            </div>
          </div>
        </div>
      )}

      {unlinkConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border p-5 space-y-4 shadow-2xl">
            <div className="flex items-center gap-2 font-bold text-sm"><Unlink className="w-4 h-4 text-rose-500" /><span>{isAr ? "تأكيد فك ربط النطاق المخصص" : "Confirm Domain Unlink"}</span></div>
            <p className="text-xs text-slate-600 dark:text-slate-300">{isAr ? `سيتم فك ربط "${unlinkConfirm.domain}" والعودة إلى النطاق الفرعي الافتراضي بأمان.` : `Safely detach "${unlinkConfirm.domain}" and fall back to your default subdomain.`}</p>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setUnlinkConfirm(null)} className="px-3 py-1.5 rounded-lg border font-bold">{isAr ? "إلغاء" : "Cancel"}</button>
              <button type="button" onClick={() => void handleUnlinkDomain(unlinkConfirm)} className="px-3 py-1.5 rounded-lg bg-rose-600 text-white font-bold">{isAr ? "فك الربط" : "Unlink"}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
