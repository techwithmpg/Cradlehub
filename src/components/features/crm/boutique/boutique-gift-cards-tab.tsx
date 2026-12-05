"use client";

import { useMemo, useRef, useState } from "react";
import Image from "next/image";
import { CheckCircle2, Copy, Gift, Plus, TicketCheck, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { CrmStatusBadge } from "@/components/features/crm/premium/crm-status-badge";
import {
  WorkspaceNotice,
  WorkspaceSection,
} from "@/components/features/crm/shared/crm-workspace-primitives";
import { formatPhp } from "@/lib/public/boutique-catalog";
import type {
  BoutiqueFinancialAccountOption,
  BoutiqueGiftCardOverview,
  BoutiqueLiveOrderRow,
  BoutiqueLiveVoucherRow,
  CrmBoutiqueBranchRecord,
} from "@/lib/boutique/crm-boutique-model";
import {
  cancelBoutiqueOrderAction,
  issueGiftVoucherAction,
  lookupGiftVoucherAction,
} from "@/lib/boutique/boutique-actions";
import { isPaymentMethodCompatibleWithAccount, type FinancialPaymentMethod } from "@/lib/cash-flow/financial-contract";
import {
  clearPinnedIdempotencyKey,
  resolvePinnedIdempotencyKey,
  type PinnedAttemptState,
} from "@/lib/idempotency/pinned-attempt";

function parseRecipientFromNotes(notes?: string | null): string {
  if (!notes) return "";
  const match = notes.match(/Recipient:\s*([^|]+)/i);
  return match?.[1]?.trim() ?? "";
}

export function BoutiqueGiftCardsTab({
  overview,
  branches = [],
  currentBranchId,
  initialVouchers = [],
  initialGiftRequests = [],
  financialAccounts = [],
  onMutated,
}: {
  overview: BoutiqueGiftCardOverview;
  branches?: readonly CrmBoutiqueBranchRecord[];
  currentBranchId?: string;
  initialVouchers?: readonly BoutiqueLiveVoucherRow[];
  initialGiftRequests?: readonly BoutiqueLiveOrderRow[];
  financialAccounts?: readonly BoutiqueFinancialAccountOption[];
  onMutated?: () => void;
}) {
  const [issueOpen, setIssueOpen] = useState(false);
  const [lookupOpen, setLookupOpen] = useState(false);

  const [selectedRequestId, setSelectedRequestId] = useState<string | null>(null);
  const [selectedRequestNumber, setSelectedRequestNumber] = useState<string | null>(null);
  const [selectedOptionKey, setSelectedOptionKey] = useState(
    overview.options[0]?.id ?? "gc-500-virtual"
  );
  const [selectedBranchId, setSelectedBranchId] = useState(
    currentBranchId || branches[0]?.id || ""
  );
  const [recipientName, setRecipientName] = useState("");
  const [purchaserName, setPurchaserName] = useState("");
  const [paymentMethod, setPaymentMethod] = useState<FinancialPaymentMethod>("cash");
  const [accountId, setAccountId] = useState("");
  const [paymentRef, setPaymentRef] = useState("");

  const [lookupCode, setLookupCode] = useState("");
  const [lookupResult, setLookupResult] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [issuedShareCard, setIssuedShareCard] = useState<{
    voucherCode: string;
    initialAmount: number;
    deliveryFormat: string;
    purchaserName: string;
    recipientName: string;
  } | null>(null);
  const [copiedGuide, setCopiedGuide] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const issueIdempotencyRef = useRef<PinnedAttemptState | null>(null);

  const branchNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const b of branches) map.set(b.id, b.name);
    return map;
  }, [branches]);

  const sortedGiftRequests = useMemo(
    () =>
      [...initialGiftRequests].sort((a, b) => {
        if (a.status === "pending_issuance" && b.status !== "pending_issuance") return -1;
        if (a.status !== "pending_issuance" && b.status === "pending_issuance") return 1;
        return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
      }),
    [initialGiftRequests]
  );

  const openWalkInIssue = (optionKey?: string) => {
    setSelectedRequestId(null);
    setSelectedRequestNumber(null);
    if (optionKey) setSelectedOptionKey(optionKey);
    setSelectedBranchId(currentBranchId || branches[0]?.id || "");
    setRecipientName("");
    setPurchaserName("");
    setPaymentRef("");
    setErrorMsg(null);
    setIssueOpen(true);
  };

  const openFulfillRequest = (req: BoutiqueLiveOrderRow) => {
    const itemOption = req.items.find((it) => it.optionKey)?.optionKey ?? overview.options[0]?.id ?? "gc-500-virtual";
    setSelectedRequestId(req.id);
    setSelectedRequestNumber(req.orderNumber);
    setSelectedBranchId(req.branchId);
    setSelectedOptionKey(itemOption);
    setPurchaserName(req.customerName === "Walk-in Guest" ? "" : req.customerName);
    setRecipientName(parseRecipientFromNotes(req.customerNotes));
    setPaymentRef("");
    setErrorMsg(null);
    setIssueOpen(true);
  };

  const handleCancelRequest = async (req: BoutiqueLiveOrderRow) => {
    setBusy(true);
    setErrorMsg(null);
    const res = await cancelBoutiqueOrderAction(req.id, "Gift Certificate request cancelled in CRM");
    setBusy(false);
    if (!res.ok) {
      setErrorMsg(res.error);
      return;
    }
    setStatusMessage(`Cancelled Gift Certificate request ${req.orderNumber}.`);
    onMutated?.();
  };

  const branchAccounts = useMemo(
    () =>
      financialAccounts.filter(
        (a) =>
          isPaymentMethodCompatibleWithAccount(paymentMethod, a.accountType as never) &&
          (a.branchId === null || a.branchId === selectedBranchId)
      ),
    [financialAccounts, paymentMethod, selectedBranchId]
  );

  const effectiveAccountId =
    branchAccounts.find((a) => a.id === accountId)?.id ?? branchAccounts[0]?.id ?? "";

  const handleIssueVoucher = async () => {
    const opt = overview.options.find((o) => o.id === selectedOptionKey);
    if (!opt || !effectiveAccountId) {
      setErrorMsg("Select a valid financial account before issuing a voucher.");
      return;
    }

    setBusy(true);
    setErrorMsg(null);
    const idempotencyKey = resolvePinnedIdempotencyKey(issueIdempotencyRef, `gc_${selectedBranchId}`, {
      branchId: selectedBranchId,
      optionKey: selectedOptionKey,
      recipientName: recipientName.trim() || null,
      purchaserName: purchaserName.trim() || null,
      requestOrderId: selectedRequestId,
      amount: opt.amount,
      paymentMethod,
      financialAccountId: effectiveAccountId,
      paymentRef: paymentRef.trim() || null,
    });
    const res = await issueGiftVoucherAction({
      branchId: selectedBranchId,
      optionKey: selectedOptionKey,
      recipientName: recipientName.trim() || null,
      purchaserName: purchaserName.trim() || null,
      requestOrderId: selectedRequestId,
      idempotencyKey,
      payments: [
        {
          amount: opt.amount,
          paymentMethod,
          financialAccountId: effectiveAccountId,
          externalReference: paymentRef.trim() || null,
        },
      ],
    });
    setBusy(false);

    if (!res.ok) {
      setErrorMsg(res.error);
      return;
    }

    clearPinnedIdempotencyKey(issueIdempotencyRef);

    setStatusMessage(`Issued Gift Certificate ${res.voucherCode} (${formatPhp(res.initialAmount)}).`);
    setIssuedShareCard({
      voucherCode: res.voucherCode,
      initialAmount: res.initialAmount,
      deliveryFormat: res.deliveryFormat || opt.format,
      purchaserName: purchaserName.trim() || "Valued Guest",
      recipientName: recipientName.trim(),
    });
    setCopiedGuide(false);
    setSelectedRequestId(null);
    setSelectedRequestNumber(null);
    setRecipientName("");
    setPurchaserName("");
    setPaymentRef("");
    setIssueOpen(false);
    onMutated?.();
  };

  const handleLookup = async () => {
    if (!lookupCode.trim()) return;
    setBusy(true);
    setLookupResult(null);
    const res = await lookupGiftVoucherAction(lookupCode);
    setBusy(false);
    if (!res.ok) {
      setLookupResult(res.error);
      return;
    }
    setLookupResult(
      `${res.voucher.voucherCode} · Status: ${res.voucher.status} · Remaining Balance: ${formatPhp(res.voucher.remainingBalance)}`
    );
  };

  return (
    <div className="space-y-4">
      <WorkspaceNotice
        tone="info"
        title="Serialized Gift Certificate Accounting (Non-Stock)"
      >
        <p className="m-0 text-xs">
          Gift Certificates post as <code>voucher_sale</code> into Cash Flow upon issuance and do not
          deduct physical product stock. Vouchers are redeemed during Boutique POS or pickup checkout.
        </p>
      </WorkspaceNotice>

      <WorkspaceSection
        title="Published Gift Certificate Catalogue"
        description={`Approved public denominations from ${overview.minAmountLabel} to ${overview.maxAmountLabel} (virtual digital voucher or printed linen envelope).`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              disabled={!overview.issuanceEnabled}
              onClick={() => openWalkInIssue()}
            >
              <Plus className="size-3.5" aria-hidden="true" />
              <span>Issue Voucher</span>
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setLookupResult(null);
                setLookupOpen(true);
              }}
            >
              <TicketCheck className="size-3.5" aria-hidden="true" />
              <span>Check Balance</span>
            </Button>
          </div>
        }
      >
        <div className="space-y-4 p-4">
          {statusMessage ? (
            <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-900">
              {statusMessage}
            </p>
          ) : null}

          {issuedShareCard ? (
            <div className="rounded-xl border border-emerald-300 bg-emerald-50/70 p-4 text-xs text-emerald-950">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 font-semibold">
                  <CheckCircle2 className="size-4 text-emerald-700" aria-hidden="true" />
                  <span>
                    Voucher Ready to Share: <span className="font-mono">{issuedShareCard.voucherCode}</span>
                  </span>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    const buyerMessage = `Hi ${issuedShareCard.purchaserName}, your Cradle Wellness Living Gift Certificate is ready! Code: ${issuedShareCard.voucherCode} (${formatPhp(issuedShareCard.initialAmount)} · ${issuedShareCard.deliveryFormat}${issuedShareCard.recipientName ? ` · For: ${issuedShareCard.recipientName}` : ""}). Present this code at Cradle Wellness Living Bacolod (Main Spa Lacson or SM City Bacolod) reception to redeem toward treatments or Boutique products.`;
                    if (typeof navigator !== "undefined" && navigator.clipboard) {
                      void navigator.clipboard.writeText(buyerMessage);
                    }
                    setCopiedGuide(true);
                  }}
                >
                  <Copy className="size-3.5" aria-hidden="true" />
                  <span>{copiedGuide ? "Copied Instructions" : "Copy Buyer Instructions"}</span>
                </Button>
              </div>
              <p className="mt-1.5 text-[11px] text-emerald-900">
                Share this code with the buyer so the recipient can present{" "}
                <strong className="font-mono">{issuedShareCard.voucherCode}</strong> at reception
                (supports partial balances until depleted).
              </p>
            </div>
          ) : null}

          {sortedGiftRequests.length > 0 ? (
            <div className="space-y-2 rounded-xl border border-[var(--cs-border-soft)] bg-[var(--cs-surface-warm)]/45 p-3.5">
              <div className="flex items-center justify-between gap-2">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-[var(--cs-text)]">
                  Online Gift Certificate Requests ({sortedGiftRequests.length})
                </h4>
                <span className="text-[11px] text-[var(--cs-text-muted)]">
                  Direct from /products · Issue voucher after payment verification
                </span>
              </div>
              <div className="overflow-x-auto rounded-lg border border-[var(--cs-border-soft)] bg-[var(--cs-surface)]">
                <table className="w-full min-w-[680px] border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-[var(--cs-border-soft)] bg-[var(--cs-surface-warm)] text-[11px] font-semibold uppercase tracking-wider text-[var(--cs-text-muted)]">
                      <th className="px-3 py-2">Request</th>
                      <th className="px-3 py-2">Buyer / Contact</th>
                      <th className="px-3 py-2">Tier & Notes</th>
                      <th className="px-3 py-2">Branch</th>
                      <th className="px-3 py-2">Status</th>
                      <th className="px-3 py-2 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--cs-border-soft)]">
                    {sortedGiftRequests.map((req) => {
                      const reqItem = req.items[0];
                      const isPending = req.status === "pending_issuance" && req.paymentStatus !== "paid";
                      return (
                        <tr key={req.id}>
                          <td className="px-3 py-2 font-mono font-semibold text-[var(--cs-text)]">
                            {req.orderNumber}
                          </td>
                          <td className="px-3 py-2">
                            <div className="font-semibold text-[var(--cs-text)]">{req.customerName}</div>
                            {req.customerPhone ? (
                              <div className="text-[11px] text-[var(--cs-text-muted)]">{req.customerPhone}</div>
                            ) : null}
                          </td>
                          <td className="px-3 py-2">
                            <div className="font-semibold text-[#1F4E33]">
                              {formatPhp(req.totalAmount)} · {reqItem?.optionKey ?? "Gift Card"}
                            </div>
                            {req.customerNotes ? (
                              <div className="text-[11px] text-[var(--cs-text-secondary)]">
                                {req.customerNotes}
                              </div>
                            ) : null}
                          </td>
                          <td className="px-3 py-2">{branchNameById.get(req.branchId) ?? req.branchId}</td>
                          <td className="px-3 py-2">
                            <CrmStatusBadge
                              variant={isPending ? "warning" : req.paymentStatus === "paid" ? "active" : "neutral"}
                              label={req.paymentReference ? `Issued (${req.paymentReference})` : req.status}
                              size="sm"
                            />
                          </td>
                          <td className="px-3 py-2 text-right">
                            {isPending ? (
                              <div className="flex justify-end gap-1.5">
                                <Button
                                  type="button"
                                  size="sm"
                                  disabled={busy}
                                  onClick={() => openFulfillRequest(req)}
                                >
                                  Confirm &amp; Issue
                                </Button>
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  disabled={busy}
                                  onClick={() => handleCancelRequest(req)}
                                >
                                  <XCircle className="size-3.5" aria-hidden="true" />
                                </Button>
                              </div>
                            ) : (
                              <span className="font-mono text-[11px] text-[var(--cs-text-muted)]">
                                {req.paymentReference || req.status}
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}

          {overview.parentProduct ? (
            <div className="flex flex-col gap-4 rounded-xl border border-[var(--cs-border-soft)] bg-[var(--cs-surface-warm)]/60 p-4 sm:flex-row sm:items-center">
              <div className="relative h-20 w-28 shrink-0 overflow-hidden rounded-lg border border-[var(--cs-border-soft)] bg-white">
                <Image
                  src={overview.parentProduct.image}
                  alt={overview.parentProduct.imageAlt}
                  fill
                  sizes="112px"
                  className="object-cover"
                />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Gift className="size-4 text-[var(--cs-sand-dark)]" aria-hidden="true" />
                  <h3 className="text-sm font-semibold text-[var(--cs-text)]">
                    {overview.parentProduct.name}
                  </h3>
                  <CrmStatusBadge variant="active" label="Live Serialized Ledger" size="sm" />
                </div>
                <p className="mt-1 text-xs text-[var(--cs-text-secondary)]">
                  {overview.parentProduct.description}
                </p>
              </div>
            </div>
          ) : null}

          <div className="overflow-x-auto rounded-xl border border-[var(--cs-border-soft)]">
            <table className="w-full min-w-[600px] border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-[var(--cs-border-soft)] bg-[var(--cs-surface-warm)] text-[11px] font-semibold uppercase tracking-wider text-[var(--cs-text-muted)]">
                  <th className="px-4 py-3">Option Key</th>
                  <th className="px-3 py-3">Published Label</th>
                  <th className="px-3 py-3">Denomination</th>
                  <th className="px-3 py-3">Delivery Format</th>
                  <th className="px-4 py-3 text-right">System Issuance</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--cs-border-soft)] bg-[var(--cs-surface)]">
                {overview.options.map((option) => (
                  <tr key={option.id}>
                    <td className="px-4 py-3 font-mono text-xs text-[var(--cs-text-muted)]">
                      {option.id}
                    </td>
                    <td className="px-3 py-3 font-semibold text-[var(--cs-text)]">
                      {option.label}
                    </td>
                    <td className="px-3 py-3 font-semibold text-[#1F4E33]">
                      {formatPhp(option.amount)}
                    </td>
                    <td className="px-3 py-3 text-xs text-[var(--cs-text-secondary)]">
                      {option.format}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={!overview.issuanceEnabled}
                        onClick={() => openWalkInIssue(option.id)}
                      >
                        Issue {formatPhp(option.amount)}
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {initialVouchers.length > 0 ? (
            <div className="overflow-x-auto rounded-xl border border-[var(--cs-border-soft)]">
              <table className="w-full min-w-[640px] border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-[var(--cs-border-soft)] bg-[var(--cs-surface-warm)] text-[11px] font-semibold uppercase tracking-wider text-[var(--cs-text-muted)]">
                    <th className="px-4 py-2.5">Voucher Code</th>
                    <th className="px-3 py-2.5">Recipient / Purchaser</th>
                    <th className="px-3 py-2.5">Issued Value</th>
                    <th className="px-3 py-2.5">Remaining</th>
                    <th className="px-3 py-2.5">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--cs-border-soft)] bg-[var(--cs-surface)]">
                  {initialVouchers.map((v) => (
                    <tr key={v.id}>
                      <td className="px-4 py-2.5 font-mono font-semibold">{v.voucherCode}</td>
                      <td className="px-3 py-2.5">
                        {v.recipientName || "Walk-in Recipient"}
                        {v.purchaserName ? ` (From: ${v.purchaserName})` : ""}
                      </td>
                      <td className="px-3 py-2.5">{formatPhp(v.initialAmount)}</td>
                      <td className="px-3 py-2.5 font-semibold text-[#1F4E33]">
                        {formatPhp(v.remainingBalance)}
                      </td>
                      <td className="px-3 py-2.5">
                        <CrmStatusBadge
                          variant={v.status === "active" || v.status === "partially_redeemed" ? "active" : "neutral"}
                          label={v.status}
                          size="sm"
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </div>
      </WorkspaceSection>

      <Dialog open={issueOpen} onOpenChange={setIssueOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              {selectedRequestNumber
                ? `Issue Voucher for ${selectedRequestNumber}`
                : "Issue Serialized Gift Certificate"}
            </DialogTitle>
            <DialogDescription>
              Posts a canonical <code>voucher_sale</code> transaction to Cash Flow and mints a{" "}
              <code>CWL-GC-...</code> code.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 text-xs">
            <div>
              <label className="block font-semibold">Issuing Branch</label>
              <select
                value={selectedBranchId}
                onChange={(e) => setSelectedBranchId(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[var(--cs-border)] bg-[var(--cs-surface)] px-3 py-2 text-sm"
              >
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block font-semibold">Denomination Tier</label>
              <select
                value={selectedOptionKey}
                onChange={(e) => setSelectedOptionKey(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[var(--cs-border)] bg-[var(--cs-surface)] px-3 py-2 text-sm"
              >
                {overview.options.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label} ({formatPhp(opt.amount)} · {opt.format})
                  </option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block font-semibold">Recipient Name</label>
                <input
                  type="text"
                  value={recipientName}
                  onChange={(e) => setRecipientName(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-[var(--cs-border)] bg-[var(--cs-surface)] px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block font-semibold">Purchaser Name</label>
                <input
                  type="text"
                  value={purchaserName}
                  onChange={(e) => setPurchaserName(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-[var(--cs-border)] bg-[var(--cs-surface)] px-3 py-2 text-sm"
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block font-semibold">Payment Method</label>
                <select
                  value={paymentMethod}
                  onChange={(e) => setPaymentMethod(e.target.value as FinancialPaymentMethod)}
                  className="mt-1 w-full rounded-lg border border-[var(--cs-border)] bg-[var(--cs-surface)] px-3 py-2 text-sm"
                >
                  <option value="cash">Cash (Drawer Required)</option>
                  <option value="gcash">GCash</option>
                  <option value="maya">Maya</option>
                  <option value="card">Card</option>
                  <option value="bank_transfer">Bank Transfer</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold">Financial Account</label>
                <select
                  value={effectiveAccountId}
                  onChange={(e) => setAccountId(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-[var(--cs-border)] bg-[var(--cs-surface)] px-3 py-2 text-sm"
                >
                  {branchAccounts.length === 0 ? (
                    <option value="">No active account</option>
                  ) : (
                    branchAccounts.map((acc) => (
                      <option key={acc.id} value={acc.id}>
                        {acc.name}
                      </option>
                    ))
                  )}
                </select>
              </div>
            </div>
            {errorMsg ? <p className="font-semibold text-red-600">{errorMsg}</p> : null}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" size="sm" onClick={() => setIssueOpen(false)}>
              Cancel
            </Button>
            <Button type="button" size="sm" disabled={busy} onClick={handleIssueVoucher}>
              {busy ? "Issuing..." : "Issue & Post to Cash Flow"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={lookupOpen} onOpenChange={setLookupOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Check Gift Voucher Balance</DialogTitle>
            <DialogDescription>
              Vouchers are redeemed directly during POS or pickup settlement in Orders or Checkout.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 text-xs">
            <input
              type="text"
              value={lookupCode}
              onChange={(e) => setLookupCode(e.target.value.toUpperCase())}
              placeholder="CWL-GC-..."
              className="w-full rounded-lg border border-[var(--cs-border)] bg-[var(--cs-surface)] px-3 py-2 font-mono text-sm uppercase"
            />
            {lookupResult ? (
              <p className="rounded bg-[var(--cs-surface-warm)] px-3 py-2 font-medium">
                {lookupResult}
              </p>
            ) : null}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" size="sm" onClick={() => setLookupOpen(false)}>
              Close
            </Button>
            <Button type="button" size="sm" disabled={busy} onClick={handleLookup}>
              {busy ? "Checking..." : "Lookup Code"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
