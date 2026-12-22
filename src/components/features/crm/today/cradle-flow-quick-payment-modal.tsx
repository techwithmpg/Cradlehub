"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { AlertTriangle, CheckCircle2, Info, Minus, Plus, Printer, Search, ShoppingBag, TicketCheck, Trash2, X } from "lucide-react";
import { BOUTIQUE_PRODUCTS } from "@/lib/public/boutique-catalog";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import type { FinancialEntryContext } from "@/lib/cash-flow/financial-entry-context";
import type { MaskedAccountOption } from "@/lib/cash-flow/cash-flow-types";
import {
  FINANCIAL_PAYMENT_RAILS,
  isPaymentMethodCompatibleWithAccount,
  type FinancialPaymentMethod,
  type PostOrderPaymentResult,
} from "@/lib/cash-flow/financial-contract";
import {
  recordLegacyBookingPaymentAction,
  recordOrderPaymentAction,
  recordOrderPaymentWithBoutiqueAction,
  verifyPaymentTransactionAction,
} from "@/lib/cash-flow/cash-flow-actions";
import {
  loadBoutiqueCheckoutCatalogAction,
  lookupBoutiquePickupOrdersAction,
  type LookedUpBoutiquePickupOrder,
} from "@/lib/boutique/boutique-actions";
import { isQuickPaymentEligible } from "@/components/features/cash-flow/cash-flow-today-eligibility";
import {
  printThermalReceipt,
  RECEIPT_PRINTING_ENABLED,
  type PrintableReceiptData,
} from "@/lib/cash-flow/receipt-printer";
import {
  PAYMENT_DISCOUNTS,
  PAYMENT_DISCOUNT_KEYS,
  getSuggestedCustomerDiscount,
} from "@/lib/cash-flow/payment-discounts";
import { usePaymentDiscounts } from "./use-payment-discounts";
import { getCommittedDiscountReceiptAction } from "@/lib/cash-flow/discount-actions";
import { retargetDiscountTenders } from "@/lib/cash-flow/retarget-tenders";

export { isQuickPaymentEligible };

type FlexiblePaymentMovement = PostOrderPaymentResult["movements"][number] & {
  payment_method?: string;
  reference?: string | null;
};

type FlexiblePaymentResult = PostOrderPaymentResult & {
  transaction_id?: string;
  is_idempotent_replay?: boolean;
  total_payable?: number;
  remaining_balance?: number;
  net_allocated?: number;
  total_paid?: number;
  movements?: FlexiblePaymentMovement[];
};

type Tender = {
  id: string;
  method: FinancialPaymentMethod;
  amount: string;
  cashReceived?: string;
  accountId: string;
  reference: string;
};

type QueueTab = "ready" | "partial" | "all";

const methodLabels: Record<FinancialPaymentMethod, string> = {
  cash: "Cash",
  gcash: "GCash",
  maya: "Maya",
  card: "Card",
  bank_transfer: "Bank transfer",
};

const php = (amount: number) =>
  new Intl.NumberFormat("en-PH", { style: "currency", currency: "PHP" }).format(amount);

const cents = (amount: number) => Math.round(amount * 100);

export function CradleFlowQuickPaymentModal({
  data,
  loading,
  error,
  requestedOrderId,
  initialPaymentMethod,
  allowLegacyCheckout,
  onClose,
  onRetry,
  onSuccess,
  onLegacyCheckout,
}: {
  data: FinancialEntryContext | null;
  loading: boolean;
  error?: string | null;
  requestedOrderId?: string;
  initialPaymentMethod?: FinancialPaymentMethod;
  allowLegacyCheckout?: boolean;
  onClose: () => void;
  onRetry: () => void;
  onSuccess: () => void;
  onLegacyCheckout: () => void;
}) {
  const [tab, setTab] = useState<QueueTab>(requestedOrderId ? "all" : "ready");
  const [selectedId, setSelectedId] = useState(requestedOrderId ?? "");
  const [tenderDraft, setTenderDraft] = useState<{
    key: string;
    identity: string;
    balance: number;
    lines: Tender[];
  } | null>(null);
  const [notes, setNotes] = useState("");
  const [showNotes, setShowNotes] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reconciling, setReconciling] = useState(false);
  const [reconcileResult, setReconcileResult] = useState<string | null>(null);
  const [unresolvedAttemptKey, setUnresolvedAttemptKey] = useState<string | null>(null);
  const [paymentError, setPaymentError] = useState<string | null>(null);
  const [verificationWarning, setVerificationWarning] = useState<string | null>(null);
  const [printWarning, setPrintWarning] = useState<string | null>(null);
  const [confirmedReceipt, setConfirmedReceipt] = useState<PrintableReceiptData | null>(null);
  const [boutiqueOpen, setBoutiqueOpen] = useState(false);
  const [boutiqueCatalog, setBoutiqueCatalog] = useState<
    Array<{ sku: string; name: string; price: number; availableQty: number | null; isAvailable: boolean }>
  >(() =>
    BOUTIQUE_PRODUCTS.filter((p) => !p.isGiftCertificate).map((p) => ({
      sku: p.id,
      name: p.name,
      price: p.price,
      availableQty: null,
      isAvailable: true,
    }))
  );
  const [boutiqueSearch, setBoutiqueSearch] = useState("");
  const [boutiqueCart, setBoutiqueCart] = useState<Record<string, number>>({});
  const [onlineOrderQuery, setOnlineOrderQuery] = useState("");
  const [onlineOrderResults, setOnlineOrderResults] = useState<LookedUpBoutiquePickupOrder[]>([]);
  const [attachedOnlineOrder, setAttachedOnlineOrder] = useState<LookedUpBoutiquePickupOrder | null>(null);
  const [boutiqueStatusMsg, setBoutiqueStatusMsg] = useState<string | null>(null);
  const [boutiqueBusy, setBoutiqueBusy] = useState(false);

  const branchIdForCatalog = data?.branchId;
  useEffect(() => {
    if (!branchIdForCatalog) return;
    let active = true;
    (async () => {
      try {
        const res = await loadBoutiqueCheckoutCatalogAction(branchIdForCatalog);
        if (!active || !res.ok || res.items.length === 0) return;
        setBoutiqueCatalog(
          res.items.map((item) => ({
            sku: item.sku,
            name: item.name,
            price: item.retailPrice,
            availableQty: item.availableQty,
            isAvailable: item.isAvailable,
          }))
        );
      } catch {
        // Safe fallback when invoked outside a Next.js request context
      }
    })();
    return () => {
      active = false;
    };
  }, [branchIdForCatalog]);

  const filteredBoutiqueCatalog = useMemo(() => {
    const q = boutiqueSearch.trim().toLowerCase();
    return boutiqueCatalog.filter((item) => {
      if (!item.isAvailable) return false;
      if (!q) return true;
      return item.name.toLowerCase().includes(q) || item.sku.toLowerCase().includes(q);
    });
  }, [boutiqueCatalog, boutiqueSearch]);

  const boutiqueDirectSubtotal = useMemo(() => {
    return Object.entries(boutiqueCart).reduce((sum, [sku, qty]) => {
      const found = boutiqueCatalog.find((s) => s.sku === sku);
      return sum + (found ? found.price * qty : 0);
    }, 0);
  }, [boutiqueCart, boutiqueCatalog]);

  const attachedOrderSubtotal = attachedOnlineOrder ? attachedOnlineOrder.totalAmount : 0;
  const boutiqueAddonTotal = boutiqueDirectSubtotal + attachedOrderSubtotal;

  function updateBoutiqueQty(sku: string, delta: number) {
    const skuMeta = boutiqueCatalog.find((s) => s.sku === sku);
    const maxAllowed =
      skuMeta?.availableQty !== null && skuMeta?.availableQty !== undefined
        ? skuMeta.availableQty
        : 99;
    setBoutiqueCart((prev) => {
      const next = Math.min(maxAllowed, (prev[sku] ?? 0) + delta);
      const copy = { ...prev };
      if (next <= 0) {
        delete copy[sku];
      } else {
        copy[sku] = next;
      }
      return copy;
    });
  }

  async function handleSearchOnlineOrders() {
    if (!data?.branchId) return;
    setBoutiqueBusy(true);
    setBoutiqueStatusMsg(null);
    try {
      const res = await lookupBoutiquePickupOrdersAction({
        branchId: data.branchId,
        query: onlineOrderQuery.trim() || undefined,
      });
      if (!res.ok) {
        setBoutiqueStatusMsg(res.error);
        return;
      }
      setOnlineOrderResults(res.orders);
      if (res.orders.length === 0) {
        setBoutiqueStatusMsg("No matching online Boutique orders found at this branch.");
      }
    } catch {
      setBoutiqueStatusMsg("Unable to look up online orders right now.");
    } finally {
      setBoutiqueBusy(false);
    }
  }
  const submitting = useRef(false);
  const attempt = useRef<{
    signature: string;
    key: string;
    discounted: boolean;
    cashReceived: number | null;
    change: number | null;
  } | null>(null);
  const successfulPrintTxIdsRef = useRef<Set<string>>(new Set());
  const attemptedPrintTxIdsRef = useRef<Set<string>>(new Set());
  const autoCloseTimerRef = useRef<NodeJS.Timeout | null>(null);

  useEffect(() => {
    return () => {
      if (autoCloseTimerRef.current) {
        clearTimeout(autoCloseTimerRef.current);
        autoCloseTimerRef.current = null;
      }
    };
  }, []);

  const resetForNextPayment = () => {
    setConfirmedReceipt(null);
    setUnresolvedAttemptKey(null);
    setPaymentError(null);
    setVerificationWarning(null);
    setPrintWarning(null);
    setReconcileResult(null);
    setTenderDraft(null);
    setNotes("");
    setShowNotes(false);
    setBoutiqueCart({});
    setAttachedOnlineOrder(null);
    setOnlineOrderResults([]);
    setBoutiqueStatusMsg(null);
    attempt.current = null;
  };

  const handleClose = () => {
    if (autoCloseTimerRef.current) {
      clearTimeout(autoCloseTimerRef.current);
      autoCloseTimerRef.current = null;
    }
    if (!busy) onClose();
  };

  const dispatchAutomaticReceiptPrint = (receipt: PrintableReceiptData): boolean => {
    const txId = receipt.transactionId;
    if (successfulPrintTxIdsRef.current.has(txId)) {
      return true;
    }
    if (attemptedPrintTxIdsRef.current.has(txId)) {
      return false;
    }
    attemptedPrintTxIdsRef.current.add(txId);
    const printed = printThermalReceipt(receipt);
    if (printed) {
      successfulPrintTxIdsRef.current.add(txId);
    }
    return printed;
  };

  const scheduleAutomaticReceiptPrint = (receipt: PrintableReceiptData) => {
    if (!RECEIPT_PRINTING_ENABLED) {
      setPrintWarning(null);
      return;
    }
    // Let the confirmed ledger state paint before a browser print dialog can
    // block JavaScript. A print failure must never reclassify a committed
    // payment as an uncertain submission.
    setPrintWarning("Payment confirmed. Opening the receipt print dialog…");
    window.requestAnimationFrame(() => {
      window.setTimeout(() => {
        const printed = dispatchAutomaticReceiptPrint(receipt);
        setPrintWarning(printed
          ? "Payment confirmed. If printing was canceled, click 'Print Again' to reopen the receipt."
          : "Payment recorded, but the receipt print dialog could not be opened. Click 'Print Again' to retry printing.");
      }, 0);
    });
  };

  const notifyCommittedPayment = () => {
    try {
      onSuccess();
    } catch (error) {
      console.error("Committed payment refresh failed", error);
    }
  };

  const eligible = useMemo(
    () => (data?.payableOrders ?? []).filter(isQuickPaymentEligible),
    [data]
  );
  const ready = eligible.filter((order) => order.readyForCheckout && order.amountPaid === 0);
  const partial = eligible.filter((order) => order.amountPaid > 0);
  const visible = tab === "ready" ? ready : tab === "partial" ? partial : eligible;
  const requestedOrderEligible =
    !requestedOrderId || eligible.some((order) => order.id === requestedOrderId);
  const selected = requestedOrderEligible
    ? (visible.find((order) => order.id === selectedId) ?? (selectedId ? undefined : visible[0]))
    : undefined;
  const accounts = useMemo(() => data?.accounts ?? [], [data]);
  const accountChoices = (method: FinancialPaymentMethod): MaskedAccountOption[] =>
    accounts.filter(
      (account) =>
        isPaymentMethodCompatibleWithAccount(method, account.accountType) &&
        (account.branchId === null || account.branchId === data?.branchId)
    );
  const firstAccount = (method: FinancialPaymentMethod) => accountChoices(method)[0]?.id ?? "";

  const initialMethod =
    initialPaymentMethod && accountChoices(initialPaymentMethod).length > 0
      ? initialPaymentMethod
      : "cash";
  const discountKey = selected
    ? `${data?.branchId}:${selected.sourceKind}:${selected.id}:${selected.totalAmount}:${selected.amountPaid}`
    : "";
  const discounts = usePaymentDiscounts(selected, discountKey);
  const selectedDiscount = discounts.selectedDiscount;
  const suggestedDiscount = getSuggestedCustomerDiscount(selected?.customerLoyaltyTier);
  const discountBlocked = discounts.blocked;
  const existingRetailSubtotal = (selected?.payableItems ?? [])
    .filter((it) => it.itemType === "retail_product")
    .reduce((sum, it) => sum + it.amount, 0);
  const existingServicesSubtotal = Math.max(
    0,
    (selected?.totalAmount ?? 0) - existingRetailSubtotal
  );
  const servicePayableTotal = discounts.command
    ? discounts.quote!.totalPayable
    : (selected?.totalAmount ?? 0);
  const servicePayableRemaining = discounts.command
    ? discounts.quote!.remainingBalance
    : (selected?.remainingBalance ?? 0);
  const payableTotal = servicePayableTotal + boutiqueAddonTotal;
  const payableRemaining = servicePayableRemaining + boutiqueAddonTotal;

  // Derive the default payment line from the selected payable order.
  // Only user edits are stored as state, eliminating the reset effect.
  const tenderKey = selected
    ? `${data?.branchId ?? ""}:${data?.businessDate ?? ""}:${selected.sourceKind}:${selected.id}:${payableRemaining}:${initialMethod}`
    : "";
  const tenderIdentity = `${discountKey}:${boutiqueAddonTotal}:${data?.businessDate}:${initialMethod}`;

  const defaultTenders: Tender[] = selected
    ? [
        {
          id: `default-${selected.id}`,
          method: initialMethod,
          accountId: firstAccount(initialMethod),
          amount: payableRemaining.toFixed(2),
          cashReceived: "",
          reference: "",
        },
      ]
    : [];

  const tenders =
    tenderDraft?.key === tenderKey
      ? tenderDraft.lines
      : tenderDraft?.identity === tenderIdentity
        ? retargetDiscountTenders(tenderDraft.lines, tenderDraft.balance, payableRemaining)
        : defaultTenders;

  function setTenders(next: Tender[] | ((previous: Tender[]) => Tender[])) {
    setTenderDraft((previous) => {
      const current =
        previous?.key === tenderKey
          ? previous.lines
          : previous?.identity === tenderIdentity
            ? retargetDiscountTenders(previous.lines, previous.balance, payableRemaining)
            : defaultTenders;
      const lines = typeof next === "function" ? next(current) : next;
      return { key: tenderKey, identity: tenderIdentity, balance: payableRemaining, lines };
    });
  }

  const totalCents = tenders.reduce((sum, line) => sum + cents(Number(line.amount) || 0), 0);
  const remainingCents = selected ? cents(payableRemaining) : 0;
  const invalidTender =
    tenders.length === 0 ||
    tenders.some((line) => {
      const value = Number(line.amount);
      return (
        !Number.isFinite(value) ||
        cents(value) <= 0 ||
        cents(value) / 100 !== value ||
        !accountChoices(line.method).some((account) => account.id === line.accountId)
      );
    });

  // Cash Tender and Automatic Change Calculation
  const cashTenders = tenders.filter((line) => line.method === "cash");
  const hasCashTender = cashTenders.length > 0;
  const totalCashTenderCents = cashTenders.reduce(
    (sum, line) => sum + cents(Number(line.amount) || 0),
    0
  );

  const hasAnyCashReceivedEntered = cashTenders.some(
    (line) => line.cashReceived !== undefined && line.cashReceived.trim() !== ""
  );

  let cashReceivedError: string | null = null;
  let totalCashReceivedCents = 0;

  if (hasCashTender && hasAnyCashReceivedEntered) {
    for (const line of cashTenders) {
      const raw = line.cashReceived?.trim();
      if (raw) {
        const val = Number(raw);
        if (!Number.isFinite(val) || val < 0) {
          cashReceivedError = "Cash received must be a valid nonnegative amount.";
          break;
        }
        totalCashReceivedCents += cents(val);
      }
    }

    if (!cashReceivedError && totalCashReceivedCents < totalCashTenderCents) {
      cashReceivedError = `Insufficient cash received: physical cash (${php(totalCashReceivedCents / 100)}) is less than cash tender (${php(totalCashTenderCents / 100)}).`;
    }
  }

  const changeCents =
    hasCashTender && hasAnyCashReceivedEntered && !cashReceivedError
      ? Math.max(0, totalCashReceivedCents - totalCashTenderCents)
      : 0;

  const hasBoutiqueSelection =
    Object.values(boutiqueCart).some((q) => q > 0) || Boolean(attachedOnlineOrder);
  const legacyBoutiqueBlocked = Boolean(selected?.sourceKind === "legacy_booking" && hasBoutiqueSelection);

  const canSubmit = Boolean(
    data &&
    selected &&
    !error &&
    !loading &&
    !busy &&
    !reconciling &&
    !unresolvedAttemptKey &&
    !invalidTender &&
    !cashReceivedError &&
    !confirmedReceipt &&
    !discountBlocked &&
    !legacyBoutiqueBlocked &&
    totalCents > 0 &&
    totalCents <= remainingCents
  );

  function updateTender(id: string, change: Partial<Tender>) {
    setPaymentError(null);
    setTenders((current) =>
      current.map((line) => {
        if (line.id !== id) return line;
        const updated = { ...line, ...change };
        if (updated.method !== "cash") {
          delete updated.cashReceived;
        }
        return updated;
      })
    );
  }

  function addTender() {
    const next: FinancialPaymentMethod = tenders.some((line) => line.method === "cash")
      ? "gcash"
      : "cash";
    const amount = Math.max(0, remainingCents - totalCents) / 100;
    setTenders((current) => [
      ...current,
      {
        id: crypto.randomUUID(),
        method: next,
        accountId: firstAccount(next),
        amount: amount > 0 ? amount.toFixed(2) : "",
        cashReceived: "",
        reference: "",
      },
    ]);
    setPaymentError(null);
  }

  async function handleVerifyTransaction() {
    if (!unresolvedAttemptKey || !data || !selected || reconciling) return;
    setReconciling(true);
    setPaymentError(null);
    setReconcileResult(null);

    try {
      const res = await verifyPaymentTransactionAction({
        idempotencyKey: unresolvedAttemptKey,
        branchId: data.branchId,
        orderId: selected.id,
      });

      if (!res.ok) {
        setPaymentError(res.error || "Failed to verify transaction status.");
        return;
      }

      if (res.status === "committed" && res.transaction) {
        const tx = res.transaction;
        const submittedAttempt =
          attempt.current?.key === unresolvedAttemptKey ? attempt.current : null;
        const recovered = submittedAttempt?.discounted
          ? await getCommittedDiscountReceiptAction(unresolvedAttemptKey)
          : null;
        if (
          submittedAttempt?.discounted &&
          (!recovered ||
            recovered.transaction_id !== tx.id ||
            cents(recovered.discount_receipt.items.reduce((sum, item) => sum + item.amount, 0)) !==
              cents(recovered.total_payable))
        ) {
          setVerificationWarning(
            "Payment is on the ledger. Its committed discount receipt could not be verified; do not print a receipt or collect again. Review Cash Flow."
          );
          return;
        }
        const totalAmount = recovered?.total_payable ?? selected.totalAmount;
        const movementsTotal = tx.movements.reduce((sum, m) => sum + m.amount, 0);
        const amountPaid =
          recovered?.total_paid ?? (movementsTotal > 0 ? movementsTotal : totalCents / 100);
        const remaining =
          recovered?.remaining_balance ??
          Math.max(0, Math.round((totalAmount - (selected.amountPaid + amountPaid)) * 100) / 100);

        const receiptData: PrintableReceiptData = {
          companyName: "CRADLE WELLNESS LIVING INC.",
          branchName: selected.branchName || "Main Spa",
          transactionId: tx.id,
          orderNumber: selected.orderNumber,
          customerName: selected.customerName,
          customerPhone: selected.customerPhone,
          formattedDateTime: new Date(tx.occurredAt || Date.now()).toLocaleString("en-PH", {
            year: "numeric",
            month: "short",
            day: "numeric",
            hour: "2-digit",
            minute: "2-digit",
            hour12: true,
          }),
          serviceDescription: selected.serviceDescription,
          visitType: selected.visitType,
          items:
            recovered?.discount_receipt.items ??
            (selected.payableItems?.length
              ? selected.payableItems.map((item) => ({
                  description: item.description,
                  amount: item.amount,
                }))
              : [{ description: selected.serviceDescription, amount: totalAmount }]),
          totalPayable: totalAmount,
          alreadyPaid: recovered?.discount_receipt.alreadyPaid ?? selected.amountPaid,
          amountPaid,
          remainingBalance: remaining,
          payments:
            tx.movements.length > 0
              ? tx.movements.map((m) => ({
                  method: m.paymentMethod,
                  amount: m.amount,
                  reference: m.externalReference,
                }))
              : tenders.map((t) => ({
                  method: methodLabels[t.method] || t.method,
                  amount: Number(t.amount) || 0,
                  reference: t.reference.trim() || null,
                })),
          totalCashReceived: submittedAttempt?.cashReceived ?? null,
          changeGiven: submittedAttempt?.change ?? null,
          isIdempotentReplay: true,
        };

        setConfirmedReceipt(receiptData);
        setUnresolvedAttemptKey(null);

        notifyCommittedPayment();
        scheduleAutomaticReceiptPrint(receiptData);

        // Keep modal open so CRM staff can continue recording other transactions
      } else {
        setUnresolvedAttemptKey(null);
        setReconcileResult(
          "Transaction not found in ledger. The previous attempt was not committed. You may safely retry payment with the same parameters or cancel."
        );
      }
    } catch (err) {
      setPaymentError(err instanceof Error ? err.message : "Reconciliation query failed.");
    } finally {
      setReconciling(false);
    }
  }

  async function recordPayment() {
    // A selection cannot be converted to a smaller tender or free-text discount.
    // The server has no atomic discount command yet.
    if (discountBlocked) return;
    if (submitting.current || !canSubmit || !data || !selected) return;
    submitting.current = true;
    setBusy(true);
    setPaymentError(null);
    setVerificationWarning(null);
    setPrintWarning(null);

    const payments = tenders.map((line) => ({
      amount: Number(line.amount),
      paymentMethod: line.method,
      financialAccountId: line.accountId,
      externalReference: line.reference.trim() || null,
    }));

    const queuedBoutiqueItems = Object.entries(boutiqueCart)
      .filter(([, q]) => q > 0)
      .map(([sku, quantity]) => ({ sku, quantity }));
    const hasBoutiqueAddons = queuedBoutiqueItems.length > 0 || Boolean(attachedOnlineOrder);

    const signature = JSON.stringify({
      source: selected.sourceKind,
      id: selected.id,
      paid: selected.amountPaid,
      date: data.businessDate,
      payments,
      notes: notes.trim(),
      discount: discounts.command,
      retailItems: queuedBoutiqueItems,
      attachedBoutiqueOrderId: attachedOnlineOrder?.id ?? null,
    });

    const keyToUse =
      attempt.current?.signature === signature && attempt.current.key
        ? attempt.current.key
        : crypto.randomUUID();
    attempt.current = {
      signature,
      key: keyToUse,
      discounted: !!discounts.command,
      cashReceived:
        hasCashTender && hasAnyCashReceivedEntered ? totalCashReceivedCents / 100 : null,
      change: hasCashTender ? changeCents / 100 : null,
    };
    setUnresolvedAttemptKey(keyToUse);

    let committedTransactionId: string | null = null;
    try {
      const result =
        selected.sourceKind === "legacy_booking"
          ? await recordLegacyBookingPaymentAction({
              bookingId: selected.id,
              branchId: data.branchId,
              expectedAmountPaid: selected.amountPaid,
              idempotencyKey: attempt.current!.key,
              payments,
              businessDate: data.businessDate,
              notes: notes.trim() || null,
            })
          : hasBoutiqueAddons
            ? await recordOrderPaymentWithBoutiqueAction({
                orderId: selected.id,
                idempotencyKey: attempt.current!.key,
                payments,
                retailItems: queuedBoutiqueItems,
                attachedBoutiqueOrderId: attachedOnlineOrder?.id ?? null,
                businessDate: data.businessDate,
                notes: notes.trim() || null,
                ...(discounts.command ? { discount: discounts.command } : {}),
              })
            : await recordOrderPaymentAction({
                orderId: selected.id,
                idempotencyKey: attempt.current!.key,
                payments,
                businessDate: data.businessDate,
                notes: notes.trim() || null,
                ...(discounts.command ? { discount: discounts.command } : {}),
              });

      if (!result.ok) {
        setPaymentError(result.error || "Payment could not be recorded. Refresh before retrying.");
        return;
      }

      // Authoritative verification of server confirmation
      let confirmedTxnId: string | null = null;
      let confirmedAmountPaid = 0;
      let confirmedTotalPayable = selected.totalAmount;
      let confirmedAlreadyPaid = selected.amountPaid;
      let confirmedRemainingBalance = 0;
      let confirmedMovements: Array<{ method: string; amount: number; reference?: string | null }> =
        [];
      let isIdempotentReplay = false;
      let unverifiedReason: string | null = null;

      if (selected.sourceKind === "legacy_booking") {
        const legacyData =
          "data" in result && result.data && "paymentDelta" in result.data
            ? (result.data as {
                transactionId: string | null;
                paymentDelta: number;
                isIdempotentReplay: boolean;
                branchId: string;
              })
            : null;
        const rawId = legacyData?.transactionId;
        confirmedTxnId = typeof rawId === "string" && rawId.trim().length > 0 ? rawId.trim() : null;
        isIdempotentReplay = Boolean(legacyData?.isIdempotentReplay);

        if (!confirmedTxnId) {
          unverifiedReason = "Authoritative transaction ID is missing from server response.";
        } else if (
          !legacyData ||
          typeof legacyData.paymentDelta !== "number" ||
          !Number.isFinite(legacyData.paymentDelta)
        ) {
          unverifiedReason = "Invalid payment delta in server response.";
        } else {
          confirmedAmountPaid = legacyData.paymentDelta;
          if (Math.round(confirmedAmountPaid * 100) !== totalCents && !isIdempotentReplay) {
            unverifiedReason = `Posting amount mismatch: expected ${php(totalCents / 100)}, but server recorded ${php(confirmedAmountPaid)}.`;
          }
          confirmedAlreadyPaid = selected.amountPaid;
          confirmedTotalPayable = selected.totalAmount;
          confirmedRemainingBalance = Math.max(
            0,
            Math.round(
              (confirmedTotalPayable - (confirmedAlreadyPaid + confirmedAmountPaid)) * 100
            ) / 100
          );
          confirmedMovements = tenders.map((line) => ({
            method: methodLabels[line.method] || line.method,
            amount: Number(line.amount) || 0,
            reference: line.reference.trim() || null,
          }));
        }
      } else {
        // Canonical order payment
        const orderData = "data" in result ? (result.data as FlexiblePaymentResult) : null;
        if (!orderData) {
          unverifiedReason = "Empty payment data received from server.";
        } else if (orderData.success !== true) {
          unverifiedReason = "Server reported unconfirmed payment posting status.";
        } else {
          const rawId = orderData.transactionId || orderData.transaction_id;
          confirmedTxnId =
            typeof rawId === "string" && rawId.trim().length > 0 ? rawId.trim() : null;
          isIdempotentReplay = Boolean(
            orderData.isIdempotentReplay || orderData.is_idempotent_replay
          );

          if (!confirmedTxnId) {
            unverifiedReason = "Authoritative transaction ID is missing from server response.";
          } else {
            const totalPayableVal = Number.isFinite(orderData.totalPayable)
              ? orderData.totalPayable
              : Number(orderData.total_payable);
            confirmedTotalPayable = Number.isFinite(totalPayableVal)
              ? totalPayableVal
              : selected.totalAmount;

            const remBalVal = Number.isFinite(orderData.remainingBalance)
              ? orderData.remainingBalance
              : Number(orderData.remaining_balance);
            confirmedRemainingBalance = Number.isFinite(remBalVal) ? remBalVal : 0;

            if (Array.isArray(orderData.movements) && orderData.movements.length > 0) {
              confirmedAmountPaid = orderData.movements.reduce(
                (sum, m) => sum + (Number(m.amount) || 0),
                0
              );
              confirmedMovements = orderData.movements.map((m) => {
                const methodKey = (m.paymentMethod || "") as FinancialPaymentMethod;
                const displayMethod =
                  (methodKey in methodLabels ? methodLabels[methodKey] : methodKey) || "Payment";
                return {
                  method: displayMethod,
                  amount: Number(m.amount) || 0,
                  reference: m.externalReference ?? null,
                };
              });
            } else {
              const netAllocVal = Number.isFinite(orderData.netAllocated)
                ? orderData.netAllocated
                : Number(orderData.net_allocated);
              if (Number.isFinite(netAllocVal) && netAllocVal > 0) {
                confirmedAmountPaid = netAllocVal;
              } else {
                confirmedAmountPaid = totalCents / 100;
              }
              confirmedMovements = tenders.map((line) => ({
                method: methodLabels[line.method] || line.method,
                amount: Number(line.amount) || 0,
                reference: line.reference.trim() || null,
              }));
            }

            if (Math.round(confirmedAmountPaid * 100) !== totalCents && !isIdempotentReplay) {
              unverifiedReason = `Posting amount mismatch: expected ${php(totalCents / 100)}, but server recorded ${php(confirmedAmountPaid)}.`;
            }

            const netAllocVal = Number.isFinite(orderData.netAllocated)
              ? orderData.netAllocated
              : Number(orderData.net_allocated);
            if (Number.isFinite(netAllocVal) && netAllocVal > 0) {
              confirmedAlreadyPaid = Math.max(
                0,
                Math.round((netAllocVal - confirmedAmountPaid) * 100) / 100
              );
            } else {
              const totalPaidVal = Number.isFinite(orderData.totalPaid)
                ? orderData.totalPaid
                : Number(orderData.total_paid);
              if (Number.isFinite(totalPaidVal)) {
                confirmedAlreadyPaid = Math.max(
                  0,
                  Math.round((totalPaidVal - confirmedAmountPaid) * 100) / 100
                );
              } else {
                confirmedAlreadyPaid = selected.amountPaid;
              }
            }
          }
        }
      }

      const committedCombinedItems =
        selected.sourceKind === "booking_order"
          ? (result.data as { payableItems?: Array<{ description: string; amount: number }> })
              .payableItems
          : undefined;
      const committedDiscountReceipt =
        selected.sourceKind === "booking_order"
          ? (result.data as PostOrderPaymentResult).discountReceipt
          : undefined;
      if (
        discounts.command &&
        !committedCombinedItems &&
        (!committedDiscountReceipt ||
          cents(committedDiscountReceipt.items.reduce((sum, item) => sum + item.amount, 0)) !==
            cents(confirmedTotalPayable))
      ) {
        unverifiedReason = "Missing or inconsistent committed discount receipt";
      }
      if (unverifiedReason || !confirmedTxnId) {
        setUnresolvedAttemptKey(null);
        setVerificationWarning(
          `Payment was processed by server, but receipt confirmation is unverified (${unverifiedReason ?? "Missing confirmed transaction ID"}). Check the Cash Flow ledger to verify the transaction before printing a receipt.`
        );
        setConfirmedReceipt(null);
        notifyCommittedPayment();
        return;
      }
      committedTransactionId = confirmedTxnId;

      const receiptData: PrintableReceiptData = {
        companyName: "CRADLE WELLNESS LIVING INC.",
        branchName: selected.branchName || "Main Spa",
        transactionId: confirmedTxnId,
        orderNumber: selected.orderNumber,
        customerName: selected.customerName,
        customerPhone: selected.customerPhone,
        formattedDateTime: new Date().toLocaleString("en-PH", {
          year: "numeric",
          month: "short",
          day: "numeric",
          hour: "2-digit",
          minute: "2-digit",
          hour12: true,
        }),
        serviceDescription: selected.serviceDescription,
        visitType: selected.visitType,
        items:
          committedCombinedItems?.length
            ? committedCombinedItems.map((item) => ({
                description: item.description,
                amount: item.amount,
              }))
            : (committedDiscountReceipt?.items ??
              (selected.payableItems?.length
                ? selected.payableItems.map((item) => ({
                    description: item.description,
                    amount: item.amount,
                  }))
                : [{ description: selected.serviceDescription, amount: confirmedTotalPayable }])),
        totalPayable: confirmedTotalPayable,
        alreadyPaid: confirmedAlreadyPaid,
        amountPaid: confirmedAmountPaid,
        remainingBalance: confirmedRemainingBalance,
        payments: confirmedMovements.map((m) => {
          const isCash = m.method.toLowerCase().includes("cash");
          return {
            method: m.method,
            amount: m.amount,
            reference: m.reference ?? null,
            cashReceived: isCash && hasAnyCashReceivedEntered ? totalCashReceivedCents / 100 : null,
            change: isCash ? changeCents / 100 : null,
          };
        }),
        totalCashReceived:
          hasCashTender && hasAnyCashReceivedEntered ? totalCashReceivedCents / 100 : null,
        changeGiven: hasCashTender ? changeCents / 100 : null,
        isIdempotentReplay,
      };

      setBoutiqueCart({});
      setAttachedOnlineOrder(null);
      setOnlineOrderResults([]);
      setBoutiqueStatusMsg(null);
      setConfirmedReceipt(receiptData);
      setUnresolvedAttemptKey(null);

      notifyCommittedPayment();
      scheduleAutomaticReceiptPrint(receiptData);

      // Keep modal open so CRM staff can continue recording other transactions
    } catch (err) {
      if (committedTransactionId) {
        setUnresolvedAttemptKey(null);
        setPrintWarning("Payment was recorded, but receipt presentation was interrupted. Review the ledger and print the receipt again.");
        console.error("Confirmed payment presentation failed", { transactionId: committedTransactionId, error: err });
        return;
      }
      setPaymentError(
        err instanceof Error
          ? err.message
          : "Payment submission interrupted or timed out. Please verify transaction status."
      );
      setUnresolvedAttemptKey(attempt.current?.key || null);
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) handleClose();
      }}
    >
      <DialogContent
        showCloseButton={false}
        className="flex h-[min(88dvh,850px)] w-[min(1220px,calc(100vw-28px))] max-w-none flex-col gap-0 overflow-hidden rounded-2xl border border-[#e9e2d8] bg-[#faf8f5] p-0 text-[#1e1916] shadow-2xl sm:max-w-none"
      >
        <header className="flex shrink-0 items-start justify-between border-b border-[#e9e2d8] bg-white px-5 py-4">
          <div>
            <DialogTitle className="text-xl font-bold">Record Payment</DialogTitle>
            <p className="mt-1 text-xs text-[#786d61]">
              Quick checkout for outstanding spa services
            </p>
          </div>
          <button
            type="button"
            onClick={handleClose}
            disabled={busy}
            aria-label="Close payment"
            className="rounded-lg p-1 text-[#786d61] hover:bg-[#f5f0e9]"
          >
            <X size={18} />
          </button>
        </header>

        {unresolvedAttemptKey ? (
          <div
            role="alert"
            className="flex items-start justify-between gap-3 border-b border-amber-300 bg-amber-50 px-5 py-3 text-xs text-amber-950"
          >
            <div className="flex items-start gap-2">
              <AlertTriangle size={18} className="mt-0.5 shrink-0 text-amber-700" />
              <div>
                <span className="font-bold">Payment Status Unresolved: </span>
                <span>
                  The previous payment submission encountered an interruption or timeout. Do not
                  re-enter payment without verifying transaction status.
                </span>
                {reconcileResult ? (
                  <p className="mt-1 font-medium text-amber-800">{reconcileResult}</p>
                ) : null}
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handleVerifyTransaction()}
                disabled={reconciling}
                className="rounded-lg border border-amber-400 bg-white px-3 py-1 font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-50"
              >
                {reconciling ? "Verifying…" : "Verify Transaction Status"}
              </button>
            </div>
          </div>
        ) : null}

        {verificationWarning ? (
          <div
            role="alert"
            className="flex items-start justify-between gap-3 border-b border-amber-300 bg-amber-50 px-5 py-3 text-xs text-amber-950"
          >
            <div className="flex items-start gap-2">
              <AlertTriangle size={18} className="mt-0.5 shrink-0 text-amber-700" />
              <div>
                <span className="font-bold">Payment Verification Required: </span>
                <span>{verificationWarning}</span>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Link
                href="/crm/cash-flow?tab=ledger"
                className="rounded-lg border border-amber-400 bg-white px-3 py-1 font-semibold text-amber-900 hover:bg-amber-100"
              >
                View Ledger
              </Link>
              <button
                type="button"
                onClick={handleClose}
                className="rounded-lg bg-amber-800 px-3 py-1 font-bold text-white hover:bg-amber-900"
              >
                Close
              </button>
            </div>
          </div>
        ) : null}

        {confirmedReceipt ? (
          <div className="flex flex-col gap-1 border-b border-emerald-200 bg-[#eaf5ee] px-5 py-3 text-xs text-[#14543e]">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <CheckCircle2 size={18} className="shrink-0 text-[#14543e]" />
                <div>
                  <span className="font-bold">
                    Payment of {php(confirmedReceipt.amountPaid)} recorded successfully!
                  </span>
                  <span className="ml-2 text-[#4e6b5c]">
                    (Txn: <span className="font-mono">{confirmedReceipt.transactionId}</span>)
                    {confirmedReceipt.isIdempotentReplay ? " · Idempotent Replay" : ""}
                    {printWarning
                      ? ` · ${printWarning}`
                      : RECEIPT_PRINTING_ENABLED
                        ? " · Receipt print initiated"
                        : null}
                  </span>
                </div>
              </div>
              <div className="flex items-center gap-2">
                {RECEIPT_PRINTING_ENABLED ? (
                  <button
                    type="button"
                    onClick={() => {
                      const ok = printThermalReceipt({ ...confirmedReceipt, isReprint: true });
                      if (ok) {
                        successfulPrintTxIdsRef.current.add(confirmedReceipt.transactionId);
                        setPrintWarning(null);
                      } else {
                        setPrintWarning(
                          "Automatic printing could not be opened. Click 'Print Again' to retry, or check browser print permissions."
                        );
                      }
                    }}
                    className="rounded-lg border border-[#14543e] bg-white px-3 py-1 font-semibold text-[#14543e] hover:bg-[#edf6f0]"
                  >
                    Print Again
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={resetForNextPayment}
                  className="rounded-lg bg-[#14543e] px-3 py-1 font-bold text-white hover:bg-[#0f402f]"
                >
                  Record Another Payment
                </button>
                <button
                  type="button"
                  onClick={handleClose}
                  className="rounded-lg border border-[#14543e] bg-white px-3 py-1 font-semibold text-[#14543e] hover:bg-[#edf6f0]"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        ) : null}

        <div className="grid min-h-0 flex-1 auto-rows-max gap-3 overflow-y-auto p-3 lg:auto-rows-auto lg:grid-cols-[minmax(0,1.8fr)_minmax(270px,0.85fr)] lg:overflow-hidden">
          <div className="flex min-w-0 flex-col gap-3 lg:min-h-0">
            <div className="grid shrink-0 grid-cols-3 rounded-xl border border-[#e9e2d8] bg-white p-1 text-xs">
              {(
                [
                  ["ready", `Ready to Pay (${ready.length})`],
                  ["partial", `Partial (${partial.length})`],
                  ["all", `All Eligible (${eligible.length})`],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setTab(id)}
                  className={`rounded-lg px-2 py-2 font-semibold ${tab === id ? "bg-[#14543e] text-white" : "text-[#50483f] hover:bg-[#f5f0e9]"}`}
                >
                  {label}
                </button>
              ))}
            </div>
            <div
              aria-label="Eligible booking payments"
              className="min-h-[145px] flex-1 space-y-2 overflow-y-auto rounded-xl lg:min-h-0"
            >
              {loading ? (
                <p role="status" className="rounded-xl border bg-white p-5 text-sm">
                  Preparing current payable bookings and accounts…
                </p>
              ) : null}
              {error ? (
                <div
                  role="alert"
                  className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm"
                >
                  <p>{error}</p>
                  <button
                    type="button"
                    onClick={onRetry}
                    className="mt-2 rounded-lg border px-3 py-1.5"
                  >
                    Retry
                  </button>
                  {allowLegacyCheckout ? (
                    <button
                      type="button"
                      onClick={onLegacyCheckout}
                      className="ml-2 rounded-lg border px-3 py-1.5"
                    >
                      Booking checkout
                    </button>
                  ) : null}
                </div>
              ) : null}
              {!loading && !error && visible.length === 0 ? (
                <p className="rounded-xl border bg-white p-5 text-sm text-[#786d61]">
                  No eligible bookings in this category for the current business date.{" "}
                  {tab !== "all" ? "Try All Eligible." : ""}
                </p>
              ) : null}
              {visible.map((order) => (
                <button
                  key={order.id}
                  type="button"
                  onClick={() => {
                    resetForNextPayment();
                    setSelectedId(order.id);
                  }}
                  className={`flex w-full items-center gap-3 rounded-xl border p-3 text-left transition ${selected?.id === order.id ? "border-[#116044] bg-[#eff8f2]" : "border-[#e9e2d8] bg-white hover:border-[#116044]"}`}
                >
                  <span
                    aria-hidden="true"
                    className={`size-3 shrink-0 rounded-full border ${selected?.id === order.id ? "border-[#116044] bg-[#116044]" : "border-[#998c7b]"}`}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-bold">{order.customerName}</span>
                    <span className="block truncate text-xs text-[#786d61]">
                      {order.serviceDescription} · {order.serviceTime || order.bookingDate}
                    </span>
                    <span className="block truncate text-[11px] text-[#958779]">
                      {order.orderNumber}
                    </span>
                  </span>
                  <span className="shrink-0 text-right">
                    <span className="block text-[10px] text-[#786d61]">Balance</span>
                    <span className="text-sm font-bold text-[#12553f]">
                      {php(order.id === selected?.id ? payableRemaining : order.remainingBalance)}
                    </span>
                  </span>
                </button>
              ))}
            </div>
            <div className="shrink-0 rounded-xl border border-[#e9e2d8] bg-white p-3">
              <h3 className="mb-2 text-sm font-bold">Payment methods</h3>
              <div className="mb-3 flex flex-wrap items-start justify-between gap-2.5">
                <div className="flex flex-wrap gap-1.5">
                  {FINANCIAL_PAYMENT_RAILS.map((method) => (
                    <button
                      key={method}
                      type="button"
                      disabled={!selected || busy || tenders.length === 0}
                      onClick={() =>
                        updateTender(tenders[0]!.id, {
                          method,
                          accountId: firstAccount(method),
                        })
                      }
                      className={`rounded-lg border px-3 py-2 text-xs font-semibold ${tenders[0]?.method === method ? "border-[#116044] bg-[#eaf5ee] text-[#14543e]" : "border-[#e9e2d8]"}`}
                    >
                      {methodLabels[method]}
                    </button>
                  ))}
                  <button
                    type="button"
                    disabled={!selected || busy}
                    onClick={addTender}
                    className="rounded-lg border border-dashed border-[#116044] px-3 py-2 text-xs font-semibold text-[#14543e]"
                  >
                    Split +
                  </button>
                </div>
                <div role="group" aria-label="Payment discount" className="flex flex-wrap gap-1.5">
                  {PAYMENT_DISCOUNT_KEYS.map((type) => (
                    <button
                      key={type}
                      type="button"
                      aria-pressed={selectedDiscount === type}
                      disabled={
                        !selected ||
                        !discounts.catalogReady ||
                        busy ||
                        reconciling ||
                        !!unresolvedAttemptKey ||
                        !!confirmedReceipt
                      }
                      onClick={() => discounts.toggle(type)}
                      className={`min-h-9 rounded-lg border px-3 py-2 text-xs font-semibold ${selectedDiscount === type ? "border-[#116044] bg-[#14543e] text-white" : "border-[#e9e2d8] bg-[#faf8f5] text-[#14543e]"}`}
                    >
                      {PAYMENT_DISCOUNTS[type].label}
                    </button>
                  ))}
                </div>
              </div>
              {discounts.recipients.length > 1 && discounts.catalogReady ? (
                <label className="mb-2 flex flex-wrap items-center gap-2 text-xs font-semibold text-[#14543e]">
                  Discount recipient
                  <select
                    aria-label="Discount recipient"
                    value={discounts.recipientId ?? ""}
                    disabled={busy || !!unresolvedAttemptKey || !!confirmedReceipt}
                    onChange={(event) => discounts.selectRecipient(event.target.value)}
                    className="min-h-10 max-w-full rounded-lg border border-[#e9e2d8] bg-white px-2"
                  >
                    {discounts.recipients.map((recipient) => (
                      <option key={recipient.bookingId} value={recipient.bookingId}>
                        {recipient.recipientName} · {recipient.serviceName ?? "Service"}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
              {selected && !discounts.catalogReady ? (
                <p role="status" className="mb-2 text-xs text-amber-950">
                  {discounts.pending
                    ? "Loading service recipients…"
                    : (discounts.error ??
                      "Service recipients could not be verified for discounts.")}
                </p>
              ) : null}
              {discounts.catalogReady && discounts.recipients.length === 1 ? (
                <p className="mb-2 text-xs text-[#14543e]">
                  Service recipient: {discounts.recipients[0]!.recipientName} ·{" "}
                  {discounts.recipients[0]!.serviceName ?? "Service"}
                </p>
              ) : null}
              {suggestedDiscount ? (
                <p className="mb-2 text-xs text-[#14543e]">
                  VIP loyalty status on file. Verify the service recipient before applying a
                  discount.
                </p>
              ) : null}
              {discountBlocked ? (
                <p
                  role="status"
                  className="mb-3 rounded-lg border border-amber-200 bg-amber-50 p-2 text-xs text-amber-950"
                >
                  {discounts.pending
                    ? "Calculating discount… No discount has been applied yet."
                    : (discounts.error ??
                      "Discount preview only. No discount has been applied.")}{" "}
                  Remove the selection to record payment at the current balance.
                </p>
              ) : null}
              {discounts.hasSelection && discounts.quote && !discountBlocked ? (
                <p
                  role="status"
                  className="mb-3 rounded-lg bg-emerald-50 p-2 text-xs text-emerald-950"
                >
                  Subtotal {php(discounts.quote.subtotal)} · Discount −
                  {php(discounts.quote.discountAmount)} · Payable{" "}
                  {php(discounts.quote.totalPayable)}. Eligibility confirmed by staff selection.
                </p>
              ) : null}

              {/* Tender row header matching approved UI reference */}
              <div className="mb-1 hidden grid-cols-[110px_minmax(0,1fr)_minmax(0,1fr)_28px] items-center gap-2 px-1 text-[11px] font-semibold text-[#786d61] sm:grid">
                <span>Tender #{tenders.length > 1 ? "1+" : "1"}</span>
                <span>Amount</span>
                <span>{hasCashTender ? "Cash received" : "Reference"}</span>
                <span />
              </div>

              <div className="max-h-[180px] space-y-2 overflow-y-auto">
                {tenders.map((line, index) => (
                  <div
                    key={line.id}
                    className="grid grid-cols-[minmax(0,1fr)_100px_28px] items-center gap-2 sm:grid-cols-[110px_minmax(0,1fr)_minmax(0,1fr)_28px]"
                  >
                    <div className="min-w-0 space-y-1">
                      <select
                        aria-label={`Tender ${index + 1} method`}
                        value={line.method}
                        disabled={busy}
                        onChange={(e) => {
                          const method = e.target.value as FinancialPaymentMethod;
                          updateTender(line.id, { method, accountId: firstAccount(method) });
                        }}
                        className="h-9 w-full rounded-lg border border-[#e9e2d8] bg-[#faf8f5] px-2 text-xs"
                      >
                        {FINANCIAL_PAYMENT_RAILS.map((method) => (
                          <option key={method} value={method}>
                            {methodLabels[method]}
                          </option>
                        ))}
                      </select>
                      {accountChoices(line.method).length > 1 ? (
                        <select
                          aria-label={`Tender ${index + 1} receiving account`}
                          value={line.accountId}
                          disabled={busy}
                          onChange={(e) => updateTender(line.id, { accountId: e.target.value })}
                          className="h-7 w-full rounded border px-1 text-[11px]"
                        >
                          {accountChoices(line.method).map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.name}
                            </option>
                          ))}
                        </select>
                      ) : null}
                      {!accountChoices(line.method).length ? (
                        <span role="alert" className="text-[10px] text-red-700">
                          No compatible account
                        </span>
                      ) : null}
                    </div>

                    <div className="relative min-w-0">
                      <span className="pointer-events-none absolute left-2 top-2 text-xs text-[#786d61]">
                        ₱
                      </span>
                      <input
                        aria-label={`Tender ${index + 1} amount`}
                        type="number"
                        min="0.01"
                        step="0.01"
                        inputMode="decimal"
                        disabled={busy}
                        value={line.amount}
                        onChange={(e) => updateTender(line.id, { amount: e.target.value })}
                        className="h-9 w-full min-w-0 rounded-lg border border-[#e9e2d8] pl-6 pr-2 text-right text-xs"
                      />
                    </div>

                    {line.method === "cash" ? (
                      <div className="relative col-span-2 min-w-0 sm:col-span-1">
                        <span className="pointer-events-none absolute left-2 top-2 text-xs text-[#786d61]">
                          ₱
                        </span>
                        <input
                          aria-label={`Tender ${index + 1} cash received`}
                          type="number"
                          min="0"
                          step="0.01"
                          inputMode="decimal"
                          placeholder={line.amount ? Number(line.amount).toFixed(2) : "0.00"}
                          disabled={busy}
                          value={line.cashReceived ?? ""}
                          onChange={(e) => updateTender(line.id, { cashReceived: e.target.value })}
                          className="h-9 w-full min-w-0 rounded-lg border border-[#e9e2d8] pl-6 pr-2 text-right text-xs focus:border-[#14543e] focus:outline-none"
                        />
                      </div>
                    ) : (
                      <input
                        aria-label={`Tender ${index + 1} reference`}
                        value={line.reference}
                        disabled={busy}
                        onChange={(e) => updateTender(line.id, { reference: e.target.value })}
                        placeholder="Transaction reference (optional)"
                        className="col-span-2 h-9 w-full min-w-0 rounded-lg border border-[#e9e2d8] px-2 text-xs sm:col-span-1"
                      />
                    )}

                    <button
                      type="button"
                      aria-label={`Remove tender ${index + 1}`}
                      disabled={busy || tenders.length === 1}
                      onClick={() =>
                        setTenders((current) => current.filter((t) => t.id !== line.id))
                      }
                      className="grid size-7 place-items-center text-[#806f60] hover:text-red-700 disabled:opacity-30"
                    >
                      <X size={15} />
                    </button>
                  </div>
                ))}
              </div>

              <button
                type="button"
                disabled={!selected || busy}
                onClick={addTender}
                className="mt-2 flex w-full items-center justify-center gap-1 rounded-lg border border-dashed border-[#a0cab3] py-2 text-xs font-semibold text-[#14543e]"
              >
                <Plus size={14} /> Add another payment method
              </button>

              <button
                type="button"
                onClick={() => setShowNotes(!showNotes)}
                className="mt-2 text-xs text-[#14543e]"
              >
                {showNotes ? "Hide" : "Add"} payment note (optional)
              </button>

              {showNotes ? (
                <input
                  aria-label="Payment notes"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  maxLength={1000}
                  className="mt-1 h-9 w-full rounded-lg border px-2 text-xs"
                />
              ) : null}

              {cashReceivedError ? (
                <p role="alert" className="mt-2 rounded-lg bg-red-50 p-2 text-xs text-red-700">
                  {cashReceivedError}
                </p>
              ) : null}

              {RECEIPT_PRINTING_ENABLED ? (
                <div className="mt-3 flex items-center gap-2 rounded-lg bg-[#eaf5ee] p-2.5 text-xs text-[#14543e]">
                  <Info size={16} className="shrink-0 text-[#14543e]" />
                  <span>After you click Record Payment, the receipt will print automatically.</span>
                </div>
              ) : null}

              {/* Boutique Products & Online Pickup Attachment Section */}
              <div className="mt-3 rounded-xl border border-[#d8e6de] bg-[#f6fbf8] p-2.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 font-bold text-[#14543e]">
                    <ShoppingBag size={15} />
                    <span>Boutique Products</span>
                    {boutiqueAddonTotal > 0 ? (
                      <span className="rounded bg-[#14543e] px-1.5 py-0.5 text-[10px] text-white">
                        +{php(boutiqueAddonTotal)}
                      </span>
                    ) : null}
                    {attachedOnlineOrder ? (
                      <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] text-amber-900">
                        {attachedOnlineOrder.orderNumber}
                      </span>
                    ) : null}
                  </div>
                  <button
                    type="button"
                    onClick={() => setBoutiqueOpen((prev) => !prev)}
                    className="font-semibold text-[#14543e] underline"
                  >
                    {boutiqueOpen ? "Hide Boutique" : "+ Add Products / Online Order"}
                  </button>
                </div>

                {boutiqueStatusMsg ? (
                  <p className="mt-1.5 rounded bg-white px-2 py-1 text-[11px] font-medium text-[#14543e]">
                    {boutiqueStatusMsg}
                  </p>
                ) : null}

                {legacyBoutiqueBlocked ? (
                  <p className="mt-1.5 rounded border border-amber-300 bg-amber-50 px-2 py-1 text-[11px] font-semibold text-amber-900">
                    Legacy bookings without an Order ID must settle retail products separately in CRM Boutique Orders.
                  </p>
                ) : null}

                {boutiqueOpen ? (
                  <div className="mt-2.5 space-y-2.5 border-t border-[#d8e6de] pt-2.5">
                    <div className="flex items-center gap-1.5">
                      <Search size={14} className="shrink-0 text-[#14543e]" />
                      <input
                        type="text"
                        value={boutiqueSearch}
                        onChange={(e) => setBoutiqueSearch(e.target.value)}
                        placeholder="Search products (oil, spray, duo)..."
                        className="h-8 flex-1 rounded-lg border border-[#e9e2d8] bg-white px-2.5 text-xs"
                      />
                    </div>

                    <div className="grid max-h-36 grid-cols-1 gap-1.5 overflow-y-auto sm:grid-cols-2">
                      {filteredBoutiqueCatalog.map((item) => {
                        const qty = boutiqueCart[item.sku] ?? 0;
                        const maxQty =
                          item.availableQty !== null && item.availableQty !== undefined
                            ? item.availableQty
                            : 99;
                        const outOfStock = item.availableQty !== null && item.availableQty <= 0;
                        return (
                          <div
                            key={item.sku}
                            className={`flex items-center justify-between rounded-lg border px-2.5 py-1.5 ${
                              qty > 0 ? "border-[#14543e] bg-[#eaf5ee]" : "border-[#e9e2d8] bg-white"
                            }`}
                          >
                            <div className="min-w-0 pr-2">
                              <p className="truncate font-semibold text-[#1e1916]">{item.name}</p>
                              <p className="text-[11px] font-bold text-[#14543e]">
                                {php(item.price)}
                                {item.availableQty !== null ? (
                                  <span className="ml-1 font-normal text-[#786d61]">
                                    ({outOfStock ? "0 in stock" : `${item.availableQty} avail`})
                                  </span>
                                ) : null}
                              </p>
                            </div>
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                aria-label={`Decrease ${item.name} quantity`}
                                onClick={() => updateBoutiqueQty(item.sku, -1)}
                                className="grid size-6 place-items-center rounded border bg-white"
                              >
                                <Minus size={12} />
                              </button>
                              <span className="w-5 text-center font-bold">{qty}</span>
                              <button
                                type="button"
                                aria-label={`Increase ${item.name} quantity`}
                                disabled={qty >= maxQty}
                                onClick={() => updateBoutiqueQty(item.sku, 1)}
                                className="grid size-6 place-items-center rounded border bg-white disabled:opacity-40"
                              >
                                <Plus size={12} />
                              </button>
                              {qty > 0 ? (
                                <button
                                  type="button"
                                  aria-label={`Remove ${item.name}`}
                                  onClick={() => updateBoutiqueQty(item.sku, -qty)}
                                  className="grid size-6 place-items-center rounded border border-red-200 bg-white text-red-600"
                                >
                                  <Trash2 size={11} />
                                </button>
                              ) : null}
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    <div className="space-y-1.5 border-t border-[#d8e6de] pt-2">
                      <div className="flex items-center gap-1.5">
                        <TicketCheck size={15} className="shrink-0 text-[#14543e]" />
                        <input
                          type="text"
                          value={onlineOrderQuery}
                          onChange={(e) => setOnlineOrderQuery(e.target.value)}
                          placeholder="Online order ref (CRD-BTQ-...), guest name, or phone..."
                          className="h-8 flex-1 rounded-lg border border-[#e9e2d8] bg-white px-2.5 text-xs"
                        />
                        <button
                          type="button"
                          disabled={boutiqueBusy}
                          onClick={() => void handleSearchOnlineOrders()}
                          className="h-8 rounded-lg border border-[#14543e] bg-white px-2.5 text-xs font-bold text-[#14543e] hover:bg-[#eaf5ee] disabled:opacity-50"
                        >
                          {boutiqueBusy ? "Finding..." : "Find Order"}
                        </button>
                      </div>

                      {attachedOnlineOrder ? (
                        <div className="flex items-center justify-between rounded-lg border border-[#14543e] bg-[#eaf5ee] px-2.5 py-1.5">
                          <div className="min-w-0">
                            <span className="font-mono font-bold text-[#14543e]">
                              Attached: {attachedOnlineOrder.orderNumber}
                            </span>{" "}
                            <span className="text-[#2c3e35]">
                              ({attachedOnlineOrder.customerName} · {php(attachedOnlineOrder.totalAmount)})
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => setAttachedOnlineOrder(null)}
                            className="text-[11px] font-semibold text-red-700 underline"
                          >
                            Detach
                          </button>
                        </div>
                      ) : null}

                      {onlineOrderResults.length > 0 ? (
                        <div className="max-h-28 space-y-1 overflow-y-auto">
                          {onlineOrderResults.map((ord) => {
                            const isPaid = ord.paymentStatus === "paid";
                            const isEligible =
                              !isPaid &&
                              (ord.status === "pending_pickup" || ord.status === "ready_for_pickup");
                            const isAttached = attachedOnlineOrder?.id === ord.id;
                            return (
                              <div
                                key={ord.id}
                                className="flex items-center justify-between gap-2 rounded border border-[#e9e2d8] bg-white px-2 py-1"
                              >
                                <div className="min-w-0 truncate">
                                  <span className="font-mono font-semibold">{ord.orderNumber}</span> ·{" "}
                                  <span>{ord.customerName}</span> ·{" "}
                                  <strong>{php(ord.totalAmount)}</strong>{" "}
                                  <span
                                    className={`ml-1 rounded px-1 py-0.5 text-[10px] font-bold ${
                                      isPaid
                                        ? "bg-emerald-100 text-emerald-800"
                                        : "bg-amber-100 text-amber-800"
                                    }`}
                                  >
                                    {ord.paymentStatus.toUpperCase()}
                                  </span>
                                </div>
                                <button
                                  type="button"
                                  disabled={!isEligible || isAttached}
                                  onClick={() => setAttachedOnlineOrder(ord)}
                                  className="shrink-0 rounded border border-[#14543e] px-2 py-0.5 text-[11px] font-semibold text-[#14543e] disabled:opacity-40"
                                >
                                  {isPaid ? "Already Paid" : isAttached ? "Attached" : "Attach"}
                                </button>
                              </div>
                            );
                          })}
                        </div>
                      ) : null}
                    </div>
                  </div>
                ) : null}
              </div>
            </div>
          </div>
          <aside className="min-w-0 space-y-3 overflow-y-auto rounded-xl border border-[#e9e2d8] bg-white p-4">
            <h3 className="flex items-center gap-2 text-base font-bold">
              <CheckCircle2 size={18} className="text-[#116044]" />{" "}
              {confirmedReceipt ? "Payment Confirmed" : "Selected Payment"}
            </h3>
            {confirmedReceipt ? (
              <div className="space-y-3">
                <div className="rounded-lg bg-[#edf6ef] p-3 text-xs">
                  <div className="flex items-center justify-between font-bold text-[#14543e]">
                    <span>Transaction Recorded</span>
                    {confirmedReceipt.isIdempotentReplay ? (
                      <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] text-amber-800">
                        REPLAY
                      </span>
                    ) : null}
                  </div>
                  <p className="mt-1 font-mono text-[11px] text-[#2c3e35]">
                    Ref: {confirmedReceipt.transactionId}
                  </p>
                </div>
                <div className="border-b pb-3 text-xs">
                  <p className="text-[11px] text-[#786d61]">Customer</p>
                  <p className="font-bold">{confirmedReceipt.customerName}</p>
                  <p className="text-xs text-[#786d61]">{confirmedReceipt.orderNumber}</p>
                  <p className="mt-1 text-[11px] text-[#786d61]">
                    Branch: {confirmedReceipt.branchName}
                  </p>
                </div>
                <div className="space-y-2 text-xs">
                  <div className="flex justify-between">
                    <span>Total payable</span>
                    <strong>{php(confirmedReceipt.totalPayable)}</strong>
                  </div>
                  <div className="flex justify-between">
                    <span>Total paid</span>
                    <strong>{php(confirmedReceipt.alreadyPaid)}</strong>
                  </div>
                  <div className="flex justify-between rounded-lg bg-[#edf6ef] p-2 font-bold text-[#14543e]">
                    <span>Remaining balance</span>
                    <span>{php(confirmedReceipt.remainingBalance)}</span>
                  </div>
                </div>
                <div className="rounded-xl bg-[#eff8f2] p-3">
                  <p className="mb-2 text-xs font-bold">Confirmed tender breakdown</p>
                  {(confirmedReceipt.payments || []).map((line, idx) => (
                    <div key={idx} className="flex justify-between text-xs">
                      <span>{line.method}</span>
                      <span>{php(line.amount)}</span>
                    </div>
                  ))}
                  <div className="mt-2 flex justify-between border-t pt-2 text-sm font-bold">
                    <span>Amount recorded</span>
                    <span>{php(confirmedReceipt.amountPaid)}</span>
                  </div>
                  {confirmedReceipt.totalCashReceived != null ? (
                    <div className="mt-2 space-y-1 border-t pt-2 text-xs text-[#786d61]">
                      <div className="flex justify-between">
                        <span>Cash tendered</span>
                        <span>{php(confirmedReceipt.totalCashReceived)}</span>
                      </div>
                      <div className="flex justify-between font-semibold text-[#14543e]">
                        <span>Change given</span>
                        <span>{php(confirmedReceipt.changeGiven ?? 0)}</span>
                      </div>
                    </div>
                  ) : null}
                </div>
                
              </div>
            ) : selected ? (
              <>
                <div className="border-b pb-3">
                  <p className="text-[11px] text-[#786d61]">Customer</p>
                  <p className="font-bold">{selected.customerName}</p>
                  <p className="text-xs text-[#786d61]">{selected.orderNumber}</p>
                  <p className="mt-3 text-[11px] text-[#786d61]">Services</p>
                  <p className="text-sm font-semibold">{selected.serviceDescription}</p>
                  {selected.payableItems?.length ? (
                    <div className="mt-2 space-y-1">
                      {selected.payableItems.map((item, itemIdx) => (
                        <div
                          key={item.id || `payable-${itemIdx}`}
                          className="flex justify-between gap-2 text-[11px]"
                        >
                          <span className="min-w-0 truncate">{item.description}</span>
                          <span>{php(item.amount)}</span>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
                <div className="space-y-2 text-xs">
                  <div className="flex justify-between text-[#786d61]">
                    <span>Services subtotal</span>
                    <strong>{php(existingServicesSubtotal)}</strong>
                  </div>
                  {existingRetailSubtotal + boutiqueAddonTotal > 0 ? (
                    <div className="flex justify-between text-[#14543e]">
                      <span>Boutique products</span>
                      <strong>{php(existingRetailSubtotal + boutiqueAddonTotal)}</strong>
                    </div>
                  ) : null}
                  {discounts.command && discounts.quote ? (
                    <div className="flex justify-between text-emerald-800">
                      <span>Discount</span>
                      <strong>−{php(discounts.quote.discountAmount)}</strong>
                    </div>
                  ) : null}
                  <div className="flex justify-between">
                    <span>Total payable</span>
                    <strong>{php(payableTotal)}</strong>
                  </div>
                  <div className="flex justify-between">
                    <span>Already paid</span>
                    <strong>{php(selected.amountPaid)}</strong>
                  </div>
                  <div className="flex justify-between rounded-lg bg-[#edf6ef] p-2 font-bold text-[#14543e]">
                    <span>Remaining balance</span>
                    <span>{php(payableRemaining)}</span>
                  </div>
                </div>
                <div className="rounded-xl bg-[#eff8f2] p-3">
                  <p className="mb-2 text-xs font-bold">Tender breakdown</p>
                  {tenders.map((line, index) => (
                    <div key={line.id} className="flex justify-between text-xs">
                      <span>
                        {methodLabels[line.method]} #{index + 1}
                      </span>
                      <span>{php(Number(line.amount) || 0)}</span>
                    </div>
                  ))}
                  <div className="mt-2 flex justify-between border-t pt-2 text-sm font-bold">
                    <span>To record</span>
                    <span>{php(totalCents / 100)}</span>
                  </div>
                  <p className="mt-1 text-xs text-[#786d61]">
                    After payment: {php(Math.max(0, remainingCents - totalCents) / 100)}
                  </p>
                </div>
              </>
            ) : (
              <p className="text-sm text-[#786d61]">
                Select an eligible booking to see its payment details.
              </p>
            )}
            <p className="rounded-lg bg-[#f7f1e9] p-3 text-xs text-[#705e4d]">
              Amounts come from the current Cash Flow payable-order context. The server validates
              financial writes.
            </p>
          </aside>
        </div>
        {paymentError ? (
          <p
            role="alert"
            className="shrink-0 border-t border-red-200 bg-red-50 px-5 py-2 text-xs text-red-800"
          >
            {paymentError}
          </p>
        ) : null}
        <footer className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-[#e9e2d8] bg-white px-4 py-3 sm:px-5">
          {confirmedReceipt ? (
            <>
              <div className="flex items-center gap-4">
                <div>
                  <p className="text-[11px] text-[#786d61]">Amount recorded</p>
                  <p className="text-lg font-bold text-[#14543e]">
                    {php(confirmedReceipt.amountPaid)}
                  </p>
                </div>
                {confirmedReceipt.totalCashReceived != null ? (
                  <>
                    <div className="h-8 w-px bg-[#e9e2d8]" aria-hidden="true" />
                    <div>
                      <p className="text-[11px] text-[#786d61]">Change</p>
                      <p className="text-lg font-bold text-[#14543e]">
                        {php(confirmedReceipt.changeGiven ?? 0)}
                      </p>
                    </div>
                  </>
                ) : null}
              </div>
              <div className="flex w-full justify-end gap-2 sm:w-auto">
                {RECEIPT_PRINTING_ENABLED ? (
                  <button
                    type="button"
                    onClick={() => {
                      if (!confirmedReceipt) return;
                      const printed = printThermalReceipt({ ...confirmedReceipt, isReprint: true });
                      if (!printed) {
                        setPrintWarning(
                          "Receipt print dialog could not be opened. Check browser print permissions and retry."
                        );
                      } else {
                        successfulPrintTxIdsRef.current.add(confirmedReceipt.transactionId);
                        setPrintWarning(null);
                      }
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#e9e2d8] bg-white px-4 py-2 text-xs font-semibold hover:bg-[#FAF8F5]"
                  >
                    <Printer size={14} />
                    Print Receipt
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={resetForNextPayment}
                  className="rounded-lg bg-[#14543e] px-5 py-2 text-xs font-bold text-white hover:bg-[#0f402f]"
                >
                  Next Transaction
                </button>
                <button
                  type="button"
                  onClick={handleClose}
                  className="rounded-lg border border-[#e9e2d8] bg-white px-4 py-2 text-xs font-semibold hover:bg-[#FAF8F5]"
                >
                  Close Modal
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="flex items-center gap-4">
                <div>
                  <p className="text-[11px] text-[#786d61]">Total to record</p>
                  <p className="text-lg font-bold">{php(totalCents / 100)}</p>
                </div>
                {hasCashTender ? (
                  <>
                    <div className="h-8 w-px bg-[#e9e2d8]" aria-hidden="true" />
                    <div>
                      <p className="text-[11px] text-[#786d61]">Change</p>
                      <p className="text-lg font-bold text-[#14543e]">{php(changeCents / 100)}</p>
                    </div>
                  </>
                ) : null}
              </div>
              <div className="flex w-full justify-end gap-2 sm:w-auto">
                <button
                  type="button"
                  onClick={handleClose}
                  disabled={busy}
                  className="rounded-lg border border-[#e9e2d8] px-4 py-2 text-xs font-semibold hover:bg-[#FAF8F5]"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={!canSubmit}
                  onClick={() => void recordPayment()}
                  className="rounded-lg bg-[#14543e] px-5 py-2 text-xs font-bold text-white hover:bg-[#0f402f] disabled:opacity-40"
                >
                  {unresolvedAttemptKey
                    ? "Payment Unresolved"
                    : busy
                      ? "Recording…"
                      : "Record Payment"}
                </button>
              </div>
            </>
          )}
        </footer>
      </DialogContent>
    </Dialog>
  );
}

