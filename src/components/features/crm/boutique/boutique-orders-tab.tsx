"use client";

import { useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  CheckCircle2,
  ClipboardList,
  CreditCard,
  ExternalLink,
  Minus,
  Plus,
  Printer,
  RefreshCw,
  RotateCcw,
  Search,
  TicketCheck,
  XCircle,
} from "lucide-react";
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
  ToolbarSearch,
  ToolbarShell,
  WorkspaceSection,
} from "@/components/features/crm/shared/crm-workspace-primitives";
import { formatPhp } from "@/lib/public/boutique-catalog";
import type {
  BoutiqueCatalogItemView,
  BoutiqueFinancialAccountOption,
  BoutiqueLiveOrderRow,
  BoutiqueStockMatrixRow,
  CrmBoutiqueBranchRecord,
} from "@/lib/boutique/crm-boutique-model";
import {
  cancelBoutiqueOrderAction,
  lookupBoutiquePickupOrdersAction,
  lookupGiftVoucherAction,
  markBoutiqueOrderReadyAction,
  postStandaloneRetailSaleAction,
  refundBoutiqueOrderAction,
} from "@/lib/boutique/boutique-actions";
import {
  isPaymentMethodCompatibleWithAccount,
  type FinancialPaymentMethod,
} from "@/lib/cash-flow/financial-contract";
import {
  printThermalReceipt,
  RECEIPT_PRINTING_ENABLED,
} from "@/lib/cash-flow/receipt-printer";
import {
  clearPinnedIdempotencyKey,
  resolvePinnedIdempotencyKey,
  type PinnedAttemptState,
} from "@/lib/idempotency/pinned-attempt";

export function BoutiqueOrdersTab({
  branches,
  currentBranchId,
  catalog = [],
  stockMatrix = [],
  initialOrders = [],
  financialAccounts = [],
  conciergeStorageKey,
  onOrdersChanged,
}: {
  branches: readonly CrmBoutiqueBranchRecord[];
  currentBranchId?: string;
  catalog?: readonly BoutiqueCatalogItemView[];
  stockMatrix?: readonly BoutiqueStockMatrixRow[];
  initialOrders?: readonly BoutiqueLiveOrderRow[];
  financialAccounts?: readonly BoutiqueFinancialAccountOption[];
  conciergeStorageKey: string;
  onOrdersChanged?: () => void;
}) {
  const [orders, setOrders] = useState<BoutiqueLiveOrderRow[]>([...initialOrders]);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchingServer, setSearchingServer] = useState(false);

  const [posOpen, setPosOpen] = useState(false);
  const [settleOrder, setSettleOrder] = useState<BoutiqueLiveOrderRow | null>(null);
  const [pendingRefundOrder, setPendingRefundOrder] = useState<BoutiqueLiveOrderRow | null>(null);

  const defaultBranchId = currentBranchId || branches[0]?.id || "";
  const [selectedBranchId, setSelectedBranchId] = useState(defaultBranchId);
  const [customerName, setCustomerName] = useState("Walk-in Guest");
  const [customerPhone, setCustomerPhone] = useState("");
  const [cart, setCart] = useState<Record<string, number>>({});
  const [voucherCode, setVoucherCode] = useState("");
  const [appliedVoucher, setAppliedVoucher] = useState<{
    code: string;
    remainingBalance: number;
  } | null>(null);

  const [paymentMethod, setPaymentMethod] = useState<FinancialPaymentMethod>("cash");
  const [accountId, setAccountId] = useState("");
  const [paymentRef, setPaymentRef] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [lastReceipt, setLastReceipt] = useState<Parameters<typeof printThermalReceipt>[0] | null>(
    null
  );
  const posIdempotencyRef = useRef<PinnedAttemptState | null>(null);
  const refundIdempotencyRef = useRef<PinnedAttemptState | null>(null);

  const physicalCatalog = useMemo(
    () => catalog.filter((c) => !c.product.isGiftCertificate),
    [catalog]
  );

  const branchAccounts = useMemo(() => {
    const branch = settleOrder?.branchId || selectedBranchId;
    return financialAccounts.filter(
      (a) =>
        isPaymentMethodCompatibleWithAccount(paymentMethod, a.accountType as never) &&
        (a.branchId === null || a.branchId === branch)
    );
  }, [financialAccounts, paymentMethod, selectedBranchId, settleOrder?.branchId]);

  const effectiveAccountId =
    branchAccounts.find((a) => a.id === accountId)?.id ?? branchAccounts[0]?.id ?? "";

  const availableQtyForSku = (sku: string, branchId: string) => {
    const row = stockMatrix.find((r) => r.productId === sku);
    const cell = row?.branchAssignments.find((b) => b.branchId === branchId);
    return cell?.isAvailable === false ? 0 : (cell?.available ?? 0);
  };

  const posSubtotal = useMemo(() => {
    return Object.entries(cart).reduce((sum, [sku, qty]) => {
      const item = physicalCatalog.find((c) => c.product.id === sku);
      return sum + (item ? item.product.price * qty : 0);
    }, 0);
  }, [cart, physicalCatalog]);

  const activeTotal = settleOrder ? settleOrder.totalAmount : posSubtotal;
  const voucherApplied = appliedVoucher
    ? Math.min(activeTotal, appliedVoucher.remainingBalance)
    : 0;
  const netDue = Math.max(0, activeTotal - voucherApplied);

  const filteredOrders = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return orders;
    return orders.filter(
      (o) =>
        o.orderNumber.toLowerCase().includes(q) ||
        o.customerName.toLowerCase().includes(q) ||
        (o.customerPhone ?? "").toLowerCase().includes(q)
    );
  }, [orders, searchQuery]);

  const handleServerLookup = async () => {
    if (!defaultBranchId) return;
    setSearchingServer(true);
    setErrorMsg(null);
    const res = await lookupBoutiquePickupOrdersAction({
      branchId: selectedBranchId || defaultBranchId,
      query: searchQuery,
    });
    setSearchingServer(false);
    if (!res.ok) {
      setErrorMsg(res.error);
      return;
    }
    setOrders(
      res.orders.map((o) => ({
        ...o,
        subtotalAmount: o.totalAmount,
        voucherDiscountAmount: 0,
        bookingOrderId: null,
        financialTransactionId: null,
        items: o.items.map((it) => ({
          ...it,
          skuType: (it.skuType as "retail" | "kit" | "voucher") || "retail",
          optionKey: null,
        })),
      }))
    );
  };

  const handleVerifyVoucher = async () => {
    if (!voucherCode.trim()) return;
    setBusy(true);
    setErrorMsg(null);
    const res = await lookupGiftVoucherAction(voucherCode);
    setBusy(false);
    if (!res.ok) {
      setErrorMsg(res.error);
      return;
    }
    if (
      !["active", "partially_redeemed"].includes(res.voucher.status) ||
      res.voucher.remainingBalance <= 0
    ) {
      setErrorMsg("Gift voucher is already redeemed or inactive.");
      return;
    }
    setAppliedVoucher({
      code: res.voucher.voucherCode,
      remainingBalance: res.voucher.remainingBalance,
    });
  };

  const handleCompleteSale = async () => {
    const branchId = settleOrder?.branchId || selectedBranchId;
    if (netDue > 0 && !effectiveAccountId) {
      setErrorMsg(`No active ${paymentMethod} account found for this branch.`);
      return;
    }

    const itemsPayload = settleOrder
      ? []
      : Object.entries(cart)
          .filter(([, q]) => q > 0)
          .map(([sku, quantity]) => ({ sku, quantity }));

    if (!settleOrder && itemsPayload.length === 0) {
      setErrorMsg("Add at least one Boutique product.");
      return;
    }

    setBusy(true);
    setErrorMsg(null);
    const idempotencyKey = resolvePinnedIdempotencyKey(
      posIdempotencyRef,
      `pos_${settleOrder?.id ?? "walkin"}`,
      {
        branchId,
        boutiqueOrderId: settleOrder?.id ?? null,
        itemsPayload,
        voucherCode: appliedVoucher?.code ?? null,
        netDue,
        paymentMethod,
        effectiveAccountId,
        paymentRef: paymentRef.trim() || null,
      }
    );
    const res = await postStandaloneRetailSaleAction({
      branchId,
      idempotencyKey,
      boutiqueOrderId: settleOrder?.id ?? null,
      items: itemsPayload,
      customerName: settleOrder ? settleOrder.customerName : customerName.trim() || "Walk-in Guest",
      customerPhone: settleOrder ? settleOrder.customerPhone : customerPhone.trim() || null,
      voucherCode: appliedVoucher?.code ?? null,
      externalReference: paymentRef.trim() || null,
      payments:
        netDue > 0
          ? [
              {
                amount: netDue,
                paymentMethod,
                financialAccountId: effectiveAccountId,
                externalReference: paymentRef.trim() || null,
              },
            ]
          : [],
    });
    setBusy(false);

    if (!res.ok) {
      setErrorMsg(res.error);
      return;
    }

    clearPinnedIdempotencyKey(posIdempotencyRef);
    if (res.sale.transactionId && res.sale.totalAmount > 0 && res.sale.movements.length > 0) {
      setLastReceipt({
        transactionId: res.sale.transactionId,
        orderNumber: res.sale.orderNumber,
        branchName: res.sale.branchName,
        customerName: res.sale.customerName,
        customerPhone: res.sale.customerPhone,
        cashierName: res.sale.cashierName,
        serviceDescription: "Boutique Retail Purchase",
        formattedDateTime: new Date().toLocaleString("en-PH"),
        totalPayable: res.sale.subtotalAmount,
        alreadyPaid: res.sale.voucherDiscountAmount,
        amountPaid: res.sale.totalAmount,
        remainingBalance: 0,
        items: res.sale.items.map((it) => ({
          description: `${it.product_name} × ${it.quantity}`,
          amount: it.line_total,
        })),
        payments: res.sale.movements.map((m) => ({
          method: m.payment_method,
          amount: m.amount,
          reference: m.external_reference ?? null,
        })),
      });
    }

    setMessage(
      res.sale.totalAmount === 0 && res.sale.voucherDiscountAmount > 0
        ? `Settled ${res.sale.orderNumber} cleanly via Gift Voucher (${formatPhp(res.sale.voucherDiscountAmount)}). Stock & Cash Flow updated.`
        : `Settled ${res.sale.orderNumber} (${formatPhp(res.sale.totalAmount)}). Stock & Cash Flow updated.`
    );
    setCart({});
    setAppliedVoucher(null);
    setVoucherCode("");
    setPaymentRef("");
    setPosOpen(false);
    setSettleOrder(null);
    onOrdersChanged?.();
  };

  return (
    <div className="space-y-4">
      <WorkspaceSection
        title="Boutique Orders & Reception Retail POS"
        description={`Online pickup reservations (stored from /products & ${conciergeStorageKey}) and standalone reception retail sales.`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {RECEIPT_PRINTING_ENABLED && lastReceipt ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  const ok = printThermalReceipt(lastReceipt);
                  if (!ok) {
                    setErrorMsg(
                      "Receipt print dialog could not be opened. Check browser print permissions and retry."
                    );
                  }
                }}
              >
                <Printer className="size-3.5" aria-hidden="true" />
                <span>Print Last Receipt</span>
              </Button>
            ) : null}
            <Button
              type="button"
              size="sm"
              onClick={() => {
                setSettleOrder(null);
                setErrorMsg(null);
                setPosOpen(true);
              }}
            >
              <Plus className="size-3.5" aria-hidden="true" />
              <span>Create Boutique Order</span>
            </Button>
          </div>
        }
      >
        <div className="space-y-4 p-4">
          <ToolbarShell
            fieldsClassName="md:grid-cols-[minmax(240px,1.5fr)]"
            actions={
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={searchingServer}
                onClick={handleServerLookup}
              >
                <RefreshCw className="size-3.5" aria-hidden="true" />
                <span>{searchingServer ? "Searching..." : "Retrieve Online Orders"}</span>
              </Button>
            }
          >
            <ToolbarSearch
              label="Lookup Order Reference, Name or Phone"
              value={searchQuery}
              onChange={setSearchQuery}
              placeholder="Search CRD-BTQ-..., customer name, or phone..."
            />
          </ToolbarShell>

          {message ? (
            <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-900">
              {message}
            </p>
          ) : null}
          {errorMsg ? (
            <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
              {errorMsg}
            </p>
          ) : null}

          {filteredOrders.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[var(--cs-border)] bg-[var(--cs-surface-warm)]/60 px-6 py-10 text-center">
              <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-full bg-[var(--cs-surface)] text-[#1F4E33] shadow-[var(--cs-shadow-xs)]">
                <ClipboardList className="size-5" aria-hidden="true" />
              </div>
              <h3 className="mt-3 text-sm font-semibold text-[var(--cs-text)]">
                0 persisted boutique orders matching filter
              </h3>
              <p className="mx-auto mt-1 max-w-xl text-xs leading-relaxed text-[var(--cs-text-muted)]">
                Online pickup reservations from the storefront appear here for reception settlement,
                or create a standalone walk-in retail order above.
              </p>
              <div className="mt-4 flex flex-wrap justify-center gap-2">
                <Link
                  href="/products"
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--cs-border)] bg-[var(--cs-surface)] px-3 text-xs font-medium text-[var(--cs-text)] hover:bg-[var(--cs-surface-warm)]"
                >
                  <ExternalLink className="size-3.5" aria-hidden="true" />
                  <span>Open Guest Storefront</span>
                </Link>
              </div>
            </div>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-[var(--cs-border-soft)]">
              <table className="w-full min-w-[760px] border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-[var(--cs-border-soft)] bg-[var(--cs-surface-warm)] text-[11px] font-semibold uppercase tracking-wider text-[var(--cs-text-muted)]">
                    <th className="px-4 py-3">Order # / Source</th>
                    <th className="px-3 py-3">Customer</th>
                    <th className="px-3 py-3">Items</th>
                    <th className="px-3 py-3">Total</th>
                    <th className="px-3 py-3">Payment</th>
                    <th className="px-3 py-3">Fulfillment</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--cs-border-soft)] bg-[var(--cs-surface)]">
                  {filteredOrders.map((ord) => {
                    const isUnpaidOpen =
                      ord.paymentStatus === "unpaid" &&
                      (ord.status === "pending_pickup" || ord.status === "ready_for_pickup");
                    return (
                      <tr key={ord.id}>
                        <td className="px-4 py-3">
                          <div className="font-mono font-semibold text-[var(--cs-text)]">
                            {ord.orderNumber}
                          </div>
                          <div className="text-[11px] text-[var(--cs-text-muted)]">
                            {ord.source}
                          </div>
                        </td>
                        <td className="px-3 py-3">
                          <div className="font-medium text-[var(--cs-text)]">
                            {ord.customerName}
                          </div>
                          {ord.customerPhone ? (
                            <div className="text-[11px] text-[var(--cs-text-muted)]">
                              {ord.customerPhone}
                            </div>
                          ) : null}
                        </td>
                        <td className="px-3 py-3 text-[11px] text-[var(--cs-text-secondary)]">
                          {ord.items.map((it) => `${it.productName} ×${it.quantity}`).join(", ") ||
                            "—"}
                        </td>
                        <td className="px-3 py-3 font-semibold text-[#1F4E33]">
                          {formatPhp(ord.totalAmount)}
                        </td>
                        <td className="px-3 py-3">
                          <CrmStatusBadge
                            variant={
                              ord.paymentStatus === "paid"
                                ? "active"
                                : ord.paymentStatus === "refunded"
                                  ? "neutral"
                                  : "warning"
                            }
                            label={ord.paymentStatus}
                            size="sm"
                          />
                        </td>
                        <td className="px-3 py-3">
                          <CrmStatusBadge
                            variant={
                              ord.status === "completed"
                                ? "active"
                                : ord.status === "cancelled" || ord.status === "expired"
                                  ? "neutral"
                                  : "info"
                            }
                            label={ord.status}
                            size="sm"
                          />
                        </td>
                        <td className="px-4 py-3 text-right">
                          <div className="flex flex-wrap justify-end gap-1.5">
                            {isUnpaidOpen && ord.status === "pending_pickup" ? (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={async () => {
                                  const res = await markBoutiqueOrderReadyAction(ord.id);
                                  if (!res.ok) setErrorMsg(res.error);
                                  else onOrdersChanged?.();
                                }}
                              >
                                <CheckCircle2 className="size-3.5" aria-hidden="true" />
                                <span>Ready</span>
                              </Button>
                            ) : null}
                            {isUnpaidOpen ? (
                              <>
                                <Button
                                  type="button"
                                  size="sm"
                                  onClick={() => {
                                    setSettleOrder(ord);
                                    setErrorMsg(null);
                                    setPosOpen(true);
                                  }}
                                >
                                  <CreditCard className="size-3.5" aria-hidden="true" />
                                  <span>Settle</span>
                                </Button>
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  onClick={async () => {
                                    const res = await cancelBoutiqueOrderAction(
                                      ord.id,
                                      "Cancelled at reception"
                                    );
                                    if (!res.ok) setErrorMsg(res.error);
                                    else onOrdersChanged?.();
                                  }}
                                >
                                  <XCircle className="size-3.5" aria-hidden="true" />
                                  <span>Cancel</span>
                                </Button>
                              </>
                            ) : ord.paymentStatus === "paid" && !ord.bookingOrderId ? (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() => setPendingRefundOrder(ord)}
                              >
                                <RotateCcw className="size-3.5" aria-hidden="true" />
                                <span>Refund</span>
                              </Button>
                            ) : (
                              <span className="text-[11px] text-[var(--cs-text-muted)]">
                                {ord.bookingOrderId ? "Combined Order" : ord.paymentStatus}
                              </span>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </WorkspaceSection>

      <Dialog open={posOpen} onOpenChange={setPosOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {settleOrder
                ? `Settle Pickup Order ${settleOrder.orderNumber}`
                : "New Standalone Retail Sale (POS)"}
            </DialogTitle>
            <DialogDescription>
              Posts atomically to <code>public.financial_transactions</code> and deducts branch
              inventory.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 text-xs">
            {!settleOrder ? (
              <>
                <div>
                  <label className="block font-semibold">Branch</label>
                  <select
                    value={selectedBranchId}
                    onChange={(e) => {
                      setSelectedBranchId(e.target.value);
                      setCart({});
                    }}
                    className="mt-1 w-full rounded-lg border border-[var(--cs-border)] bg-[var(--cs-surface)] px-3 py-2 text-sm"
                  >
                    {branches.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="max-h-44 space-y-1.5 overflow-y-auto rounded-lg border border-[var(--cs-border-soft)] p-2">
                  {physicalCatalog.map((item) => {
                    const qty = cart[item.product.id] ?? 0;
                    const avail = availableQtyForSku(item.product.id, selectedBranchId);
                    return (
                      <div
                        key={item.product.id}
                        className="flex items-center justify-between gap-2 rounded-md border border-[var(--cs-border-soft)] px-2.5 py-1.5"
                      >
                        <div className="min-w-0">
                          <div className="font-semibold text-[var(--cs-text)]">
                            {item.product.name} · {formatPhp(item.product.price)}
                          </div>
                          <div className="text-[11px] text-[var(--cs-text-muted)]">
                            Available at branch: {avail}
                          </div>
                        </div>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() =>
                              setCart((prev) => ({
                                ...prev,
                                [item.product.id]: Math.max(0, (prev[item.product.id] ?? 0) - 1),
                              }))
                            }
                            className="grid size-6 place-items-center rounded border bg-white"
                          >
                            <Minus size={12} />
                          </button>
                          <span className="w-5 text-center font-bold">{qty}</span>
                          <button
                            type="button"
                            disabled={qty >= avail}
                            onClick={() =>
                              setCart((prev) => ({
                                ...prev,
                                [item.product.id]: Math.min(
                                  avail,
                                  (prev[item.product.id] ?? 0) + 1
                                ),
                              }))
                            }
                            className="grid size-6 place-items-center rounded border bg-white disabled:opacity-40"
                          >
                            <Plus size={12} />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block font-semibold">Guest Name</label>
                    <input
                      type="text"
                      value={customerName}
                      onChange={(e) => setCustomerName(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-[var(--cs-border)] bg-[var(--cs-surface)] px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold">Phone (Optional)</label>
                    <input
                      type="text"
                      value={customerPhone}
                      onChange={(e) => setCustomerPhone(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-[var(--cs-border)] bg-[var(--cs-surface)] px-3 py-2 text-sm"
                    />
                  </div>
                </div>
              </>
            ) : (
              <div className="rounded-lg border border-[var(--cs-border-soft)] bg-[var(--cs-surface-warm)]/60 p-3">
                <div className="font-semibold">
                  {settleOrder.customerName}{" "}
                  {settleOrder.customerPhone ? `· ${settleOrder.customerPhone}` : ""}
                </div>
                <div className="mt-1 text-[var(--cs-text-secondary)]">
                  {settleOrder.items
                    .map((it) => `${it.productName} ×${it.quantity} (${formatPhp(it.lineTotal)})`)
                    .join(" · ")}
                </div>
              </div>
            )}

            <div className="flex items-center gap-2">
              <TicketCheck className="size-4 shrink-0 text-[#1F4E33]" />
              <input
                type="text"
                value={voucherCode}
                onChange={(e) => setVoucherCode(e.target.value.toUpperCase())}
                placeholder="Optional Gift Voucher Code (CWL-GC-...)"
                className="h-8 flex-1 rounded-lg border border-[var(--cs-border)] px-2.5 font-mono text-xs uppercase"
              />
              <Button type="button" variant="outline" size="sm" onClick={handleVerifyVoucher}>
                <Search className="size-3.5" />
                <span>Verify</span>
              </Button>
            </div>

            {appliedVoucher ? (
              <p className="rounded bg-emerald-50 px-2.5 py-1.5 text-[11px] font-semibold text-emerald-900">
                Voucher {appliedVoucher.code} applied: −{formatPhp(voucherApplied)}
              </p>
            ) : null}

            <div className="rounded-lg border border-[var(--cs-border-soft)] bg-[var(--cs-surface-warm)] p-3">
              <div className="flex justify-between font-medium">
                <span>Retail Subtotal</span>
                <span>{formatPhp(activeTotal)}</span>
              </div>
              {voucherApplied > 0 ? (
                <div className="flex justify-between text-emerald-700">
                  <span>Gift Voucher Credit</span>
                  <span>−{formatPhp(voucherApplied)}</span>
                </div>
              ) : null}
              <div className="mt-1 flex justify-between border-t pt-1 text-sm font-bold text-[#1F4E33]">
                <span>Balance Due Now</span>
                <span>{formatPhp(netDue)}</span>
              </div>
            </div>

            {netDue > 0 ? (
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
                      <option value="">No compatible active account</option>
                    ) : (
                      branchAccounts.map((acc) => (
                        <option key={acc.id} value={acc.id}>
                          {acc.name}
                          {acc.accountType === "cash_drawer"
                            ? acc.hasOpenSession
                              ? " (Open)"
                              : " (Closed)"
                            : ""}
                        </option>
                      ))
                    )}
                  </select>
                </div>
              </div>
            ) : null}

            {netDue > 0 && paymentMethod !== "cash" ? (
              <div>
                <label className="block font-semibold">Reference Number (Optional)</label>
                <input
                  type="text"
                  value={paymentRef}
                  onChange={(e) => setPaymentRef(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-[var(--cs-border)] bg-[var(--cs-surface)] px-3 py-2 text-sm"
                />
              </div>
            ) : null}

            {errorMsg ? <p className="font-semibold text-red-600">{errorMsg}</p> : null}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" size="sm" onClick={() => setPosOpen(false)}>
              Cancel
            </Button>
            <Button type="button" size="sm" disabled={busy} onClick={handleCompleteSale}>
              {busy ? "Settling..." : `Complete Sale (${formatPhp(netDue)})`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={Boolean(pendingRefundOrder)}
        onOpenChange={(open) => {
          if (!open && !busy) setPendingRefundOrder(null);
        }}
      >
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Refund {pendingRefundOrder?.orderNumber}?</DialogTitle>
            <DialogDescription>
              This will refund order {pendingRefundOrder?.orderNumber} and restore deducted branch
              boutique stock.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => setPendingRefundOrder(null)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={busy}
              onClick={async () => {
                if (!pendingRefundOrder || busy) return;
                setBusy(true);
                try {
                  const res = await refundBoutiqueOrderAction({
                    orderId: pendingRefundOrder.id,
                    idempotencyKey: resolvePinnedIdempotencyKey(
                      refundIdempotencyRef,
                      `ref_${pendingRefundOrder.id}`,
                      { orderId: pendingRefundOrder.id, reason: "Customer retail refund" }
                    ),
                    reason: "Customer retail refund",
                  });
                  if (!res.ok) {
                    setErrorMsg(res.error);
                  } else {
                    clearPinnedIdempotencyKey(refundIdempotencyRef);
                    setMessage(`Refunded ${pendingRefundOrder.orderNumber} and restored stock.`);
                    setPendingRefundOrder(null);
                    onOrdersChanged?.();
                  }
                } finally {
                  setBusy(false);
                }
              }}
            >
              {busy ? "Refunding..." : "Confirm Refund"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
