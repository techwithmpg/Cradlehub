"use client";
import Link from "@/components/features/staff-pwa/camera-boundary-link";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { markStaffNoticeRead, respondToStaffAttendanceNotice } from "@/lib/staff-pwa/notice-actions";
import { formatStaffNoticeTimestamp } from "@/lib/staff-pwa/notice-formatting";
import type { StaffNotice } from "@/lib/staff-pwa/notices-runtime";

export function StaffNoticesList({ items }: { items: StaffNotice[] }) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();
  function markRead(id: string) {
    startTransition(async () => {
      setError(null);
      try {
        const result = await markStaffNoticeRead(id);
        if (!result.ok) { setError(result.error ?? "Notice update unavailable."); return; }
        router.refresh();
      } catch { setError("Notice update could not be confirmed."); }
    });
  }
  function respond(id: string, form: HTMLFormElement) {
    const response = String(new FormData(form).get("response") ?? "");
    startTransition(async () => {
      setError(null);
      try {
        const result = await respondToStaffAttendanceNotice(id, response);
        if (!result.ok) { setError(result.error ?? "Response unavailable."); return; }
        form.reset(); router.refresh();
      } catch { setError("Response could not be confirmed."); }
    });
  }
  return <section className="space-y-3">
    {error ? <p role="alert" className="rounded-2xl border border-[#DFC2BD] bg-[#FAF0EE] p-3 text-sm text-[#A44B3F]">{error}</p> : null}
    {items.map(item => {
      const isUnread = item.status === "unread";
      return <article key={item.id} className={`rounded-[22px] border p-4 transition-colors ${isUnread ? "border-[#C8A96B] bg-[#FFFDF8]" : "border-[#DEDFD5] bg-[#FFFDF8]/85"}`}>
        <div className="flex items-start justify-between gap-2.5">
          <div className="min-w-0 flex-1">
            <h2 className="font-semibold leading-snug text-[#163A2B]">{item.title}</h2>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {item.isExpiredHistorical ? (
              <span className="rounded-full bg-[#EDF0E7] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.06em] text-[#6B766E]">
                Past shift
              </span>
            ) : null}
            {isUnread ? <span className="mt-1 size-2 shrink-0 rounded-full bg-[#C8A96B]" aria-label="Unread" /> : null}
          </div>
        </div>
        {item.body ? <p className="mt-1 text-sm leading-relaxed text-[#4A554E]">{item.body}</p> : null}
        <p className="mt-1.5 text-[11px] font-medium text-[#6B766E]">{formatStaffNoticeTimestamp(item.createdAt)}</p>
        {item.responseRequired ? <form className="mt-3 space-y-2" onSubmit={event => { event.preventDefault(); respond(item.id, event.currentTarget); }}>
          <label className="block text-xs font-semibold uppercase tracking-[0.12em] text-[#8F733D]" htmlFor={`response-${item.id}`}>Your response</label>
          <textarea id={`response-${item.id}`} name="response" required maxLength={1000} className="w-full rounded-2xl border border-[#DEDFD5] bg-[#F7F3EB]/60 p-3 text-sm text-[#163A2B]" />
          <button type="submit" disabled={pending} className="min-h-11 rounded-full bg-[#163A2B] px-5 text-sm font-semibold text-[#FFFDF8] disabled:opacity-50">Send response</button>
        </form> : null}
        <div className="mt-3 flex items-center gap-4 border-t border-[#DEDFD5]/60 pt-2.5">
          <Link href={item.href} className="inline-flex min-h-10 items-center text-sm font-semibold text-[#163A2B] underline underline-offset-4">
            {item.isExpiredHistorical ? "View history" : "Review"}
          </Link>
          {isUnread ? <button type="button" disabled={pending} onClick={() => markRead(item.id)} className="min-h-10 text-xs font-semibold text-[#8F733D] underline disabled:opacity-50">Mark read</button> : <span className="py-2 text-xs text-[#6B766E]">Read</span>}
        </div>
      </article>;
    })}
  </section>;
}
