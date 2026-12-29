"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { MessageSquare, RefreshCw } from "lucide-react";
import ThreadAttachmentsPanel, {
  MAX_CLIENT_ATTACHMENT_BYTES,
  type PortalAttachmentRef,
  type ThreadAttachmentSummaryItem,
  type ThreadMessageMetaView,
  type ThreadMessageView,
  type ThreadOrderContextView,
} from "@/components/client-portal/ThreadAttachmentsPanel";

export interface ClientOrderRefOption {
  id: string;
  requestNumber: string;
  statusLabelAr: string;
  unreadCount?: number;
}

export interface ClientOrderThreadsSectionProps {
  orders: ClientOrderRefOption[];
  initialOrderId?: string | null;
  onConsumedInitialOrderId?: () => void;
  resolveHeaders: () => Record<string, string>;
  apiUrl: (path: string) => string;
  onToast: (msg: string) => void;
  onUnreadSummaryChange?: (summary: {
    unreadTotal: number;
    unreadByRequestId: Record<string, number>;
  }) => void;
  onOrderUpdated?: () => Promise<void> | void;
  compactSingleOrderId?: string | null;
}

export function ClientOrderThreadsSection({
  orders,
  initialOrderId,
  onConsumedInitialOrderId,
  resolveHeaders,
  apiUrl,
  onToast,
  onUnreadSummaryChange,
  onOrderUpdated,
  compactSingleOrderId = null,
}: ClientOrderThreadsSectionProps) {
  const uid = useId();
  const [selectedKey, setSelectedKey] = useState<string>(() =>
    compactSingleOrderId
      ? `order:${compactSingleOrderId}`
      : initialOrderId
        ? `order:${initialOrderId}`
        : orders[0]?.id
          ? `order:${orders[0].id}`
          : ""
  );
  const [initialLoading, setInitialLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [sending, setSending] = useState(false);
  const [messages, setMessages] = useState<ThreadMessageView[]>([]);
  const [attachmentsSummary, setAttachmentsSummary] = useState<ThreadAttachmentSummaryItem[]>([]);
  const [threadContext, setThreadContext] = useState<ThreadOrderContextView | null>(null);
  const [messageDraft, setMessageDraft] = useState("");
  const [pendingAttachments, setPendingAttachments] = useState<PortalAttachmentRef[]>([]);

  const effectiveKey = compactSingleOrderId ? `order:${compactSingleOrderId}` : selectedKey;

  // Stabilize all parent callbacks via ref so effects never loop on parent re-renders
  const callbacksRef = useRef({
    resolveHeaders,
    apiUrl,
    onToast,
    onUnreadSummaryChange,
    onOrderUpdated,
    onConsumedInitialOrderId,
  });
  useEffect(() => {
    callbacksRef.current = {
      resolveHeaders,
      apiUrl,
      onToast,
      onUnreadSummaryChange,
      onOrderUpdated,
      onConsumedInitialOrderId,
    };
  });

  const loadedKeyRef = useRef<string | null>(null);
  const requestSeqRef = useRef(0);

  const refreshUnreadSummary = useCallback(async () => {
    const cb = callbacksRef.current;
    if (!cb.onUnreadSummaryChange) return;
    try {
      const res = await fetch(cb.apiUrl("/api/portal/threads?summary=1"), {
        headers: cb.resolveHeaders(),
        credentials: "include",
        cache: "no-store",
      });
      const data = (await res.json().catch(() => ({}))) as {
        success?: boolean;
        unreadTotal?: number;
        unreadByRequestId?: Record<string, number>;
      };
      if (res.ok && data.success) {
        callbacksRef.current.onUnreadSummaryChange?.({
          unreadTotal: data.unreadTotal ?? 0,
          unreadByRequestId: data.unreadByRequestId ?? {},
        });
      }
    } catch {
      // Non-fatal unread badge refresh
    }
  }, []);

  const loadThread = useCallback(
    async (threadKey: string, opts?: { silent?: boolean }) => {
      const cb = callbacksRef.current;
      const isAlreadyLoadedForKey = loadedKeyRef.current === threadKey;
      const useSilent = Boolean(opts?.silent || isAlreadyLoadedForKey);
      const seq = ++requestSeqRef.current;

      if (useSilent) {
        setRefreshing(true);
      } else {
        setInitialLoading(true);
      }

      try {
        const qs = new URLSearchParams();
        if (threadKey.startsWith("order:")) {
          qs.set("requestId", threadKey.slice("order:".length));
        }
        const query = qs.toString();
        const res = await fetch(cb.apiUrl(`/api/portal/threads${query ? `?${query}` : ""}`), {
          headers: cb.resolveHeaders(),
          credentials: "include",
          cache: "no-store",
        });
        if (seq !== requestSeqRef.current) return;

        const data = (await res.json().catch(() => ({}))) as {
          error?: string;
          messages?: ThreadMessageView[];
          attachmentsSummary?: ThreadAttachmentSummaryItem[];
          threadContext?: ThreadOrderContextView | null;
        };
        if (!res.ok) {
          if (!opts?.silent) {
            callbacksRef.current.onToast(data.error || "تعذر تحميل المحادثة");
          }
          loadedKeyRef.current = threadKey;
          setLoadedKey(threadKey);
          return;
        }
        setMessages(data.messages || []);
        setAttachmentsSummary(data.attachmentsSummary || []);
        setThreadContext(data.threadContext ?? null);
        loadedKeyRef.current = threadKey;
        setLoadedKey(threadKey);
        void refreshUnreadSummary();
      } catch {
        if (seq !== requestSeqRef.current) return;
        if (!opts?.silent) {
          callbacksRef.current.onToast("تعذر الاتصال بالخادم لتحميل المحادثة");
        }
        loadedKeyRef.current = threadKey;
        setLoadedKey(threadKey);
      } finally {
        if (seq === requestSeqRef.current) {
          setInitialLoading(false);
          setRefreshing(false);
        }
      }
    },
    [refreshUnreadSummary]
  );

  useEffect(() => {
    if (!initialOrderId || compactSingleOrderId) return;
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      setSelectedKey(`order:${initialOrderId}`);
      callbacksRef.current.onConsumedInitialOrderId?.();
    });
    return () => {
      active = false;
    };
  }, [compactSingleOrderId, initialOrderId]);

  // Initial load on thread switch + silent background polling (preserves focus & draft text)
  useEffect(() => {
    let active = true;
    void loadThread(effectiveKey, { silent: loadedKeyRef.current === effectiveKey });

    const intervalId = window.setInterval(() => {
      if (!active) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      void loadThread(effectiveKey, { silent: true });
    }, 12000);

    return () => {
      active = false;
      window.clearInterval(intervalId);
    };
  }, [effectiveKey, loadThread]);

  const handleUploadFiles = async (files: FileList | File[]) => {
    const arr = Array.from(files);
    if (arr.length === 0) return;
    setUploading(true);
    try {
      const uploaded: PortalAttachmentRef[] = [];
      for (const file of arr) {
        if (file.size > MAX_CLIENT_ATTACHMENT_BYTES) {
          callbacksRef.current.onToast(
            `الملف "${file.name}" يتجاوز الحد الأقصى المسموح به (10 MB).`
          );
          continue;
        }
        const fd = new FormData();
        fd.set("action", "UPLOAD");
        if (effectiveKey.startsWith("order:")) {
          fd.set("requestId", effectiveKey.slice("order:".length));
        }
        fd.set("file", file);

        const headers = { ...callbacksRef.current.resolveHeaders() };
        delete headers["Content-Type"];
        delete headers["content-type"];
        const res = await fetch(callbacksRef.current.apiUrl("/api/portal/threads"), {
          method: "POST",
          credentials: "include",
          headers,
          body: fd,
        });
        const data = (await res.json().catch(() => ({}))) as {
          error?: string;
          attachment?: PortalAttachmentRef;
          attachments?: PortalAttachmentRef[];
        };
        const items = Array.isArray(data.attachments)
          ? data.attachments
          : data.attachment
            ? [data.attachment]
            : [];
        if (!res.ok || items.length === 0) {
          callbacksRef.current.onToast(data.error || `تعذر رفع الملف ${file.name}`);
          continue;
        }
        uploaded.push(...items);
      }
      if (uploaded.length > 0) {
        setPendingAttachments((prev) => [...prev, ...uploaded]);
        callbacksRef.current.onToast(`تم تجهيز ${uploaded.length} مرفق للإرسال`);
      }
    } finally {
      setUploading(false);
    }
  };

  const handleSendMessage = async (meta?: ThreadMessageMetaView | null) => {
    const bodyText = messageDraft.trim();
    if (!bodyText && pendingAttachments.length === 0) return;
    const reqId = effectiveKey.startsWith("order:") ? effectiveKey.slice("order:".length) : null;
    setSending(true);
    try {
      const res = await fetch(callbacksRef.current.apiUrl("/api/portal/threads"), {
        method: "POST",
        credentials: "include",
        headers: {
          ...callbacksRef.current.resolveHeaders(),
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          ...(reqId ? { requestId: reqId } : {}),
          body: bodyText,
          attachments: pendingAttachments,
          meta: meta || undefined,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        callbacksRef.current.onToast(data.error || "تعذر إرسال الرسالة");
        return;
      }
      setMessageDraft("");
      setPendingAttachments([]);
      await loadThread(effectiveKey, { silent: true });
    } finally {
      setSending(false);
    }
  };

  const handleRespondOffer = async (messageId: string, decision: "ACCEPT" | "REJECT") => {
    const res = await fetch(callbacksRef.current.apiUrl("/api/portal/threads"), {
      method: "POST",
      credentials: "include",
      headers: {
        ...callbacksRef.current.resolveHeaders(),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ action: "RESPOND_OFFER", messageId, decision }),
    });
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) {
      callbacksRef.current.onToast(data.error || "تعذر الرد على العرض");
      return;
    }
    callbacksRef.current.onToast(
      decision === "ACCEPT" ? "✅ تم قبول العرض وتحديث الطلب" : "تم رفض العرض"
    );
    await Promise.all([
      loadThread(effectiveKey, { silent: true }),
      Promise.resolve(callbacksRef.current.onOrderUpdated?.()),
    ]);
  };

  const showInitialPlaceholder = initialLoading && loadedKey !== effectiveKey;

  return (
    <div className="space-y-4 text-xs" dir="rtl">
      {!compactSingleOrderId && (
        <div className="card-surface rounded-2xl p-4 border border-slate-200 dark:border-slate-700 flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <h3 className="text-sm font-black flex items-center gap-1.5 text-slate-900 dark:text-slate-100">
              <MessageSquare className="w-4 h-4 text-indigo-600" />
              <span>محادثات الطلبات والمرفقات مع إدارة المنشأة</span>
            </h3>
            <p className="text-[11px] text-slate-500">
              اختر طلباً لمراسلة الإدارة حول الأصناف والأسعار والتسليم، أو أرفق الصور ومستندات PDF وجداول Excel/CSV.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor={`${uid}-thread-select`} className="sr-only">
              اختر محادثة الطلب
            </label>
            <select
              id={`${uid}-thread-select`}
              name="clientPortalThreadSelector"
              value={selectedKey}
              onChange={(e) => {
                setSelectedKey(e.target.value);
                setPendingAttachments([]);
              }}
              className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-bold min-w-[230px]"
            >
              <option value="">المحادثة العامة مع المنشأة</option>
              {orders.map((ord) => (
                <option key={ord.id} value={`order:${ord.id}`}>
                  الطلب {ord.requestNumber} ({ord.statusLabelAr})
                  {(ord.unreadCount ?? 0) > 0 ? ` — ${ord.unreadCount} غير مقروء` : ""}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={initialLoading || refreshing}
              onClick={() => void loadThread(effectiveKey, { silent: loadedKey === effectiveKey })}
              className="inline-flex items-center gap-1 px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-bold hover:bg-slate-50 disabled:opacity-60"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${initialLoading || refreshing ? "animate-spin" : ""}`}
              />
              <span>تحديث</span>
            </button>
          </div>
        </div>
      )}

      <div
        className={
          compactSingleOrderId
            ? ""
            : "card-surface rounded-2xl p-4 border border-slate-200 dark:border-slate-700"
        }
      >
        {showInitialPlaceholder ? (
          <div className="py-10 text-center text-slate-500">جاري تحميل المحادثة والمرفقات...</div>
        ) : (
          <ThreadAttachmentsPanel
            messages={messages}
            attachmentsSummary={attachmentsSummary}
            threadContext={threadContext}
            viewerRole="CLIENT"
            uploading={uploading}
            sending={sending}
            messageDraft={messageDraft}
            onMessageDraftChange={setMessageDraft}
            pendingAttachments={pendingAttachments}
            onUploadFiles={handleUploadFiles}
            onRemovePendingAttachment={(idx) =>
              setPendingAttachments((prev) => prev.filter((_, i) => i !== idx))
            }
            onSendMessage={handleSendMessage}
            onAcceptOffer={(messageId) => handleRespondOffer(messageId, "ACCEPT")}
            onRejectOffer={(messageId) => handleRespondOffer(messageId, "REJECT")}
            onToast={onToast}
          />
        )}
      </div>
    </div>
  );
}
