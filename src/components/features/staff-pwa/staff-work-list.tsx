import Link from "next/link";
import type { StaffWorkResult } from "@/lib/staff-pwa/work-model";

export function StaffWorkList({ result, limit = 150 }: { result: StaffWorkResult; limit?: number }) {
  return <section className="space-y-3">
    {result.errors.map(error => <p key={error} role="alert" className="rounded-2xl border border-[#DFC2BD] bg-[#FAF0EE] p-3 text-sm text-[#A44B3F]">{error}</p>)}
    {!result.items.length && !result.errors.length ? <p className="rounded-[22px] border border-[#DEDFD5] bg-[#FFFDF8] p-4 text-sm text-[#6B766E]">No work requiring attention in this view.</p> : null}
    {result.items.slice(0, limit).map(item => <article key={`${item.source}:${item.id}`} className="rounded-[22px] border border-[#DEDFD5] bg-[#FFFDF8] p-4">
      <h2 className="font-semibold text-[#163A2B]">{item.title}</h2>
      <p className="mt-1 text-sm text-[#6B766E]">{item.detail}</p>
      {item.href ? <Link href={item.href} className="mt-2 inline-flex min-h-11 items-center font-semibold text-[#8F733D] underline underline-offset-4">{item.source === "attendance_exceptions" ? "Review attendance issue" : "Review booking"}</Link>
        : <p className="mt-2 text-xs text-[#6B766E]">Read-only update</p>}
    </article>)}
  </section>;
}
