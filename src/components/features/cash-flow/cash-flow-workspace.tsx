"use client";

import React, { useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { RefreshCw, Banknote, ArrowLeftRight, Plus, FileText, CheckCircle2 } from "lucide-react";
import { notifyStationAssignmentChanged } from "@/lib/station/client-storage";
import { CrmModuleTabs } from "@/components/features/crm/shared/crm-module-tabs";
import { CrmPageHeader } from "@/components/features/crm/shared/crm-page-header";
import type { CashFlowWorkspaceData, CashSessionSummary } from "@/lib/cash-flow/cash-flow-types";
import { TodayTab } from "./today-tab";
import { CashFlowTodayOperations } from "./cash-flow-today-operations";
import type { FinancialPaymentMethod } from "@/lib/cash-flow/financial-contract";
import { LedgerTab } from "./ledger-tab";
import { DayCloseTab } from "./day-close-tab";
import { HistoryTab } from "./history-tab";
import { OpenCashDrawerModal } from "./open-cash-drawer-modal";
import { HandoverDrawerModal } from "./handover-drawer-modal";
import { CloseDrawerModal } from "./close-drawer-modal";
import { RecordFinancialEntryModal, type FinancialEntryMode } from "./record-financial-entry-modal";
import { CradleFlowQuickPaymentModal } from "@/components/features/crm/today/cradle-flow-quick-payment-modal";

export type CashFlowTab = "today" | "ledger" | "day-close" | "history";

interface CashFlowWorkspaceProps {
  initialData: CashFlowWorkspaceData;
  handoverSessionId?: string | null;
  incomingStaffId?: string | null;
  initialTab?: CashFlowTab;
  initialEntryMode?: FinancialEntryMode | null;
  reconciliationHref?: string | null;
  onRefresh?: () => void | Promise<unknown>;
  onConfirmedMutation?: () => void;
  externallyRefreshing?: boolean;
  syncCrmRouteState?: boolean;
}

export function CashFlowWorkspace({
  initialData,
  handoverSessionId = null,
  incomingStaffId = null,
  initialTab = "today",
  initialEntryMode = null,
  reconciliationHref = "/crm/reconciliation",
  onRefresh,
  onConfirmedMutation,
  externallyRefreshing,
  syncCrmRouteState = false,
}: CashFlowWorkspaceProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const routeTabValue = syncCrmRouteState
    ? searchParams.get("tab")
    : null;
  const routeTab: CashFlowTab | null =
    routeTabValue === "today" ||
      routeTabValue === "ledger" ||
      routeTabValue === "day-close" ||
      routeTabValue === "history"
      ? routeTabValue
      : null;

  const [activeTab, setActiveTab] = useState<CashFlowTab>(
    () => routeTab ?? initialTab
  );
  const [prevRouteTab, setPrevRouteTab] = useState<CashFlowTab | null>(routeTab);
  if (routeTab !== prevRouteTab) {
    setPrevRouteTab(routeTab);
    if (routeTab) {
      setActiveTab(routeTab);
    }
  }

  const [localRefreshing, setLocalRefreshing] = useState(false);
  const isRefreshing = externallyRefreshing ?? localRefreshing;
  const [isRecordPaymentOpen, setIsRecordPaymentOpen] = useState(
    () => (syncCrmRouteState ? false : Boolean(initialEntryMode))
  );
  const [isOpenDrawerModalOpen, setIsOpenDrawerModalOpen] = useState(false);
  const [isHandoverModalOpen, setIsHandoverModalOpen] = useState(false);
  const [isCloseDrawerModalOpen, setIsCloseDrawerModalOpen] = useState(false);
  const [selectedSession, setSelectedSession] = useState<CashSessionSummary | null>(null);
  const [targetOrderId, setTargetOrderId] = useState<string | undefined>(undefined);
  const [targetPaymentMethod, setTargetPaymentMethod] = useState<FinancialPaymentMethod | undefined>(undefined);
  const [entryModalMode, setEntryModalMode] = useState<FinancialEntryMode>(
    initialEntryMode ?? "customer_payment"
  );

  const activeSession = initialData.cashSessions?.activeSessions?.[0] ?? null;
  const reviewSession = handoverSessionId
    ? (initialData.cashSessions?.activeSessions?.find(
      (session) =>
        session.id === handoverSessionId &&
        session.branchId === initialData.branchId &&
        (session.currentCustodianId || session.openedBy) !== incomingStaffId
    ) ?? null)
    : null;
  const incomingStaff = initialData.staffOptions?.find((member) => member.id === incomingStaffId);

  const formatPeso = (val: number) =>
    `₱${val.toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

  const handleTabChange = (newTab: CashFlowTab) => {
    setActiveTab(newTab);
    if (syncCrmRouteState && typeof window !== "undefined") {
      const url = new URL(window.location.href);
      url.searchParams.set("tab", newTab);
      window.history.pushState(null, "", url.toString());
    }
  };

  const handleRefresh = async () => {
    if (onRefresh) {
      try {
        await onRefresh();
      } catch {
        // The retained CRM wrapper preserves the last validated financial
        // snapshot and exposes retry feedback.
      }
      return;
    }

    setLocalRefreshing(true);
    router.refresh();
    setTimeout(() => {
      setLocalRefreshing(false);
    }, 600);
  };

  const handleConfirmedMutation = () => {
    if (onConfirmedMutation) {
      onConfirmedMutation();
      return;
    }
    router.refresh();
  };

  useEffect(() => {
    const onStationChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ source?: string }>).detail;
      if (detail?.source === "cash-flow") return;
      if (onRefresh) {
        void Promise.resolve(onRefresh()).catch(() => {});
      } else {
        router.refresh();
      }
    };
    window.addEventListener("cradlehub:station-assignment-changed", onStationChanged);
    return () => {
      window.removeEventListener("cradlehub:station-assignment-changed", onStationChanged);
    };
  }, [onRefresh, router]);

  const [dismissedRouteEntry, setDismissedRouteEntry] = useState<string | null>(null);

  const rawRouteEntryValue = syncCrmRouteState
    ? searchParams.get("entry")
    : null;

  if (rawRouteEntryValue === null && dismissedRouteEntry !== null) {
    setDismissedRouteEntry(null);
  }

  const routeEntryValue =
    rawRouteEntryValue && rawRouteEntryValue !== dismissedRouteEntry
      ? rawRouteEntryValue
      : null;
  const routeEntryMode: FinancialEntryMode | null =
    routeEntryValue === "payment"
      ? "customer_payment"
      : routeEntryValue === "expense"
        ? "expense"
        : routeEntryValue === "cash-operations"
          ? "other_entry"
          : null;
  const effectiveRecordPaymentOpen =
    isRecordPaymentOpen || routeEntryMode !== null;
  const effectiveEntryMode = routeEntryMode ?? entryModalMode;

  const handleRecordPaymentOpenChange = (open: boolean) => {
    setIsRecordPaymentOpen(open);
    if (!open) {
      if (rawRouteEntryValue) {
        setDismissedRouteEntry(rawRouteEntryValue);
      }
      if (
        syncCrmRouteState &&
        rawRouteEntryValue !== null &&
        typeof window !== "undefined"
      ) {
        const url = new URL(window.location.href);
        url.searchParams.delete("entry");
        window.history.replaceState(null, "", url.toString());
      }
    } else {
      setDismissedRouteEntry(null);
    }
  };

  const openRecordPayment = (orderId?: string, method?: FinancialPaymentMethod) => {
    setDismissedRouteEntry(null);
    setEntryModalMode("customer_payment");
    setTargetOrderId(orderId);
    setTargetPaymentMethod(method);
    setIsRecordPaymentOpen(true);
  };

  const openRecordExpense = () => {
    setDismissedRouteEntry(null);
    setEntryModalMode("expense");
    setTargetOrderId(undefined);
    setIsRecordPaymentOpen(true);
  };

  const openCashOperations = () => {
    setDismissedRouteEntry(null);
    setEntryModalMode("other_entry");
    setTargetOrderId(undefined);
    setIsRecordPaymentOpen(true);
  };

  const tabs: { key: CashFlowTab; label: string }[] = [
    { key: "today", label: "Today" },
    { key: "ledger", label: "Ledger" },
    { key: "day-close", label: "Day Close" },
    { key: "history", label: "History" },
  ];

  return (
    <div className="min-h-full bg-[#F5F2EE] p-4 sm:p-6 lg:p-7 space-y-5">
      <CrmPageHeader
        eyebrow={`${initialData.branchName} · ${initialData.businessDate}`}
        title="Cash Flow"
        description="Financial activity and daily reconciliation"
        actions={
          <div className="flex items-center gap-2 flex-wrap">
            {!(syncCrmRouteState && activeTab === "today") && (
              <>
                {activeSession ? (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedSession(activeSession);
                        setIsHandoverModalOpen(true);
                      }}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-blue-300 bg-blue-50 px-3 py-1.5 text-xs font-semibold text-blue-900 shadow-2xs transition hover:bg-blue-100"
                      title="Hand over drawer custody to next CSR"
                    >
                      <ArrowLeftRight className="h-3.5 w-3.5" />
                      <span>Hand Over</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedSession(activeSession);
                        setIsCloseDrawerModalOpen(true);
                      }}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#1F4E33] bg-[#1F4E33] px-3.5 py-1.5 text-xs font-semibold text-white shadow-2xs transition hover:bg-[#163B26]"
                      title="Reconcile and close cash drawer session"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      <span>Day Close</span>
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => setIsOpenDrawerModalOpen(true)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3.5 py-1.5 text-xs font-semibold text-amber-900 shadow-2xs transition hover:bg-amber-100"
                  >
                    <Banknote className="h-3.5 w-3.5" />
                    <span>Open Cash Drawer</span>
                  </button>
                )}
              </>
            )}
            {!(syncCrmRouteState && activeTab === "today" && activeSession) && (
              <button
                type="button"
                onClick={openCashOperations}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#D8CDBF] bg-white px-3.5 py-1.5 text-xs font-semibold text-[#493F37] shadow-2xs transition hover:border-[#BFAF9E] hover:bg-[#FAF8F5]"
                title="Record cash corrections or transfers between configured financial accounts"
              >
                <ArrowLeftRight className="h-3.5 w-3.5 text-[#6B5D52]" />
                <span>Cash Operations</span>
              </button>
            )}
            <button
              onClick={() => openRecordPayment()}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 border border-[#CFE5D6] bg-[#EEF7F1] hover:bg-[#E1F1E6] text-xs font-semibold text-[#1F4E33] rounded-lg shadow-2xs transition"
            >
              <Plus className="w-3.5 h-3.5 text-[#1F4E33]" />
              <span>Record Payment</span>
            </button>

            <button
              onClick={() => openRecordExpense()}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 border border-amber-300 bg-amber-50 hover:bg-amber-100 text-xs font-semibold text-amber-900 rounded-lg shadow-2xs transition"
            >
              <FileText className="w-3.5 h-3.5 text-amber-800" />
              <span>Record Expense</span>
            </button>

            <button
              onClick={handleRefresh}
              disabled={isRefreshing}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-[#1F4E33] hover:bg-[#163B26] text-white text-xs font-semibold rounded-lg shadow-2xs transition disabled:opacity-75"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? "animate-spin" : ""}`} />
              <span>Refresh</span>
            </button>
          </div>
        }
      />

      {/* ── Cash Drawer Operational Status Banner ──────────────────── */}
      {activeSession ? (
        <div className="rounded-xl border border-emerald-200 bg-white p-4 shadow-2xs">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700">
                <Banknote className="h-5 w-5" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-sm font-bold text-[#1E1916]">
                    {activeSession.cashDrawerName}
                  </span>
                  <span className="inline-flex items-center gap-1 rounded-full border border-emerald-300 bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-800 uppercase">
                    <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                    Open
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 mt-1 text-xs text-[#6B5D52]">
                  <span>
                    Opening Float:{" "}
                    <strong className="text-[#1E1916]">
                      {formatPeso(activeSession.openingFloat)}
                    </strong>
                  </span>
                  <span>
                    Expected Cash:{" "}
                    <strong className="text-[#163E32]">
                      {formatPeso(activeSession.expectedCash)}
                    </strong>
                  </span>
                  <span>
                    Current Custodian:{" "}
                    <strong className="text-[#1E1916]">
                      {activeSession.currentCustodianName || activeSession.openedByName || "Staff"}
                    </strong>
                  </span>
                </div>
              </div>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={openCashOperations}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#D8CDBF] bg-white px-3 py-1.5 text-xs font-semibold text-[#493F37] shadow-2xs transition hover:bg-[#FAF8F5]"
              >
                <ArrowLeftRight className="h-3.5 w-3.5 text-[#6B5D52]" />
                <span>Cash Operations</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setSelectedSession(activeSession);
                  setIsHandoverModalOpen(true);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-blue-300 bg-blue-50 px-3 py-1.5 text-xs font-semibold text-blue-900 shadow-2xs transition hover:bg-blue-100"
              >
                <ArrowLeftRight className="h-3.5 w-3.5" />
                <span>Hand Over</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setSelectedSession(activeSession);
                  setIsCloseDrawerModalOpen(true);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-700 bg-[#163E32] px-3.5 py-1.5 text-xs font-semibold text-white shadow-2xs transition hover:bg-[#1B4D3E]"
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                <span>Day Close</span>
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className="rounded-xl border border-amber-200 bg-white p-4 shadow-2xs">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-amber-50 text-amber-800">
                <Banknote className="h-5 w-5" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-sm font-bold text-[#1E1916]">
                    {initialData.cashSessions?.availableDrawers?.[0]?.name ||
                      "Front Desk Cash Drawer"}
                  </span>
                  <span className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[10px] font-bold text-amber-900 uppercase">
                    <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
                    Closed
                  </span>
                </div>
                <p className="mt-0.5 text-xs text-[#6B5D52]">
                  No active cash drawer session for this branch. Open drawer to start receiving
                  cash.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setIsOpenDrawerModalOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3.5 py-1.5 text-xs font-semibold text-amber-900 shadow-2xs transition hover:bg-amber-100"
            >
              <Banknote className="h-3.5 w-3.5" />
              <span>Open Cash Session</span>
            </button>
          </div>
        </div>
      )}

      {reviewSession && incomingStaff ? (
        <section
          aria-label="Review shift handover"
          className="rounded-xl border border-amber-300 bg-amber-50 p-4 shadow-sm"
        >
          <h2 className="text-base font-bold text-amber-950">Review shift handover</h2>
          <p className="mt-1 text-sm text-amber-900">
            Review the open session below, then count the physical cash before confirming the
            transfer.
          </p>
          <dl className="mt-3 grid gap-2 text-sm sm:grid-cols-2">
            <div>
              <dt className="font-semibold">Current operator</dt>
              <dd>{reviewSession.currentCustodianName || reviewSession.openedByName || "Staff"}</dd>
            </div>
            <div>
              <dt className="font-semibold">Incoming operator</dt>
              <dd>{incomingStaff.name}</dd>
            </div>
            <div>
              <dt className="font-semibold">Branch</dt>
              <dd>{initialData.branchName}</dd>
            </div>
            <div>
              <dt className="font-semibold">Session opened</dt>
              <dd>{new Date(reviewSession.openedAt).toLocaleString("en-PH")}</dd>
            </div>
            <div>
              <dt className="font-semibold">Opening float</dt>
              <dd>{formatPeso(reviewSession.openingFloat)}</dd>
            </div>
            <div>
              <dt className="font-semibold">Expected cash</dt>
              <dd>{formatPeso(reviewSession.expectedCash)}</dd>
            </div>
          </dl>
          {reviewSession.openingNote ? (
            <p className="mt-2 text-sm">Opening note: {reviewSession.openingNote}</p>
          ) : null}
          <button
            type="button"
            className="mt-4 rounded-lg bg-[#163E32] px-4 py-2 text-sm font-semibold text-white"
            onClick={() => {
              setSelectedSession(reviewSession);
              setIsHandoverModalOpen(true);
            }}
          >
            Start Handover
          </button>
        </section>
      ) : null}
      <CrmModuleTabs
        tabs={tabs}
        activeKey={activeTab}
        onChange={handleTabChange}
        ariaLabel="Cash flow sections"
      />

      {activeTab === "today" && !syncCrmRouteState && (
        <div>
          {initialData.cashSessions?.activeSessions?.length ? (
            <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
              {initialData.cashSessions.activeSessions.map((session) => (
                <div
                  key={session.id}
                  className="rounded-xl border border-emerald-200 bg-[#F6FBF8] px-4 py-3.5 shadow-[0_1px_2px_rgba(0,0,0,0.02)]"
                >
                  <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-500" />
                        <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-800">
                          Drawer Open
                        </span>
                      </div>

                      <p className="mt-1 truncate text-sm font-bold text-[#1E1916]">
                        {session.cashDrawerName}
                      </p>

                      <p className="mt-0.5 text-[11px] text-[#7B6D61]">
                        Opened by {session.openedByName || "Staff"} ·{" "}
                        {new Date(session.openedAt).toLocaleTimeString("en-PH", {
                          hour: "numeric",
                          minute: "2-digit",
                        })}
                      </p>
                    </div>

                    <div className="grid grid-cols-2 gap-x-5 gap-y-1 sm:text-right">
                      <div>
                        <p className="text-[9px] font-bold uppercase tracking-wider text-[#9C8878]">
                          Opening float
                        </p>
                        <p className="mt-0.5 text-sm font-semibold tabular-nums text-[#493F37]">
                          ₱
                          {session.openingFloat.toLocaleString("en-PH", {
                            minimumFractionDigits: 2,
                            maximumFractionDigits: 2,
                          })}
                        </p>
                      </div>

                      <div>
                        <p className="text-[9px] font-bold uppercase tracking-wider text-[#9C8878]">
                          Expected cash
                        </p>
                        <p className="mt-0.5 text-sm font-bold tabular-nums text-emerald-800">
                          ₱
                          {session.expectedCash.toLocaleString("en-PH", {
                            minimumFractionDigits: 2,
                            maximumFractionDigits: 2,
                          })}
                        </p>
                      </div>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="flex flex-col justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-3.5 sm:flex-row sm:items-center">
              <div>
                <div className="flex items-center gap-2">
                  <span className="h-2 w-2 rounded-full bg-amber-500" />
                  <span className="text-[10px] font-bold uppercase tracking-wider text-amber-800">
                    Drawer Closed
                  </span>
                </div>

                <p className="mt-1 text-sm font-semibold text-[#1E1916]">
                  No cash drawer session is open
                </p>

                <p className="mt-0.5 text-[11px] text-[#7B6D61]">
                  Count the physical opening float before starting cash operations.
                </p>
              </div>

              <button
                type="button"
                onClick={() => setIsOpenDrawerModalOpen(true)}
                className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg bg-[#163E32] px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-[#1B4D3E]"
              >
                <Banknote className="h-3.5 w-3.5" />
                Open drawer
              </button>
            </div>
          )}
        </div>
      )}
      {/* ── Active Tab Content ──────────────────────────────────────── */}
      <div>
        {activeTab === "today" && (
          syncCrmRouteState ? (
            <CashFlowTodayOperations
              data={initialData}
              onNavigateToLedger={() => handleTabChange("ledger")}
              onRecordPaymentClick={openRecordPayment}
            />
          ) : (
            <TodayTab
              kpis={initialData.today.kpis}
              paymentMix={initialData.today.paymentMix}
              totalInflow={initialData.today.totalInflow}
              coverage={initialData.today.coverage}
              recentPayments={initialData.today.recentPayments}
              onNavigateToLedger={() => handleTabChange("ledger")}
              onRecordPaymentClick={openRecordPayment}
              onRecordExpenseClick={openRecordExpense}
            />
          )
        )}

        {activeTab === "ledger" && (
          <div className="space-y-4">
            <LedgerTab
              kpis={initialData.ledger.kpis}
              records={initialData.ledger.records}
              totalRecords={initialData.ledger.totalRecords}
              businessDate={initialData.businessDate}
            />
          </div>
        )}

        {activeTab === "day-close" && (
          <DayCloseTab
            summary={initialData.dayClose}
            onNavigateToLedger={() => handleTabChange("ledger")}
            reconciliationHref={reconciliationHref}
          />
        )}

        {activeTab === "history" && (
          <HistoryTab history={initialData.history} businessDate={initialData.businessDate} />
        )}
      </div>

      {isOpenDrawerModalOpen && (
        <OpenCashDrawerModal
          open={isOpenDrawerModalOpen}
          onOpenChange={setIsOpenDrawerModalOpen}
          branchId={initialData.branchId}
          businessDate={initialData.businessDate}
          availableDrawers={initialData.cashSessions?.availableDrawers ?? []}
          activeSessions={initialData.cashSessions?.activeSessions ?? []}
          onSuccess={() => {
            notifyStationAssignmentChanged({ branchId: initialData.branchId, source: "cash-flow" });
            handleConfirmedMutation();
          }}
        />
      )}

      {isHandoverModalOpen && (selectedSession || activeSession) && (
        <HandoverDrawerModal
          open={isHandoverModalOpen}
          onOpenChange={setIsHandoverModalOpen}
          session={(selectedSession || activeSession)!}
          staffOptions={initialData.staffOptions ?? []}
          preferredIncomingStaffId={incomingStaffId}
          onSuccess={(handoverId) => {
            notifyStationAssignmentChanged({ branchId: initialData.branchId, source: "cash-flow" });
            handleConfirmedMutation();
            if (reviewSession && handoverId) {
              router.push(`/crm/today?handover=${encodeURIComponent(handoverId)}`);
            }
          }}
        />
      )}

      {isCloseDrawerModalOpen && (selectedSession || activeSession) && (
        <CloseDrawerModal
          open={isCloseDrawerModalOpen}
          onOpenChange={setIsCloseDrawerModalOpen}
          session={(selectedSession || activeSession)!}
          onSuccess={() => {
            notifyStationAssignmentChanged({ branchId: initialData.branchId, source: "cash-flow" });
            handleConfirmedMutation();
          }}
        />
      )}

      {/* ── Record Financial Entry Modal ─────────────────────────────── */}
      {effectiveRecordPaymentOpen && effectiveEntryMode === "customer_payment" ? (
        <CradleFlowQuickPaymentModal
          data={initialData}
          loading={false}
          requestedOrderId={targetOrderId}
          initialPaymentMethod={targetPaymentMethod}
          onClose={() => handleRecordPaymentOpenChange(false)}
          onRetry={() => {
            void handleRefresh();
          }}
          onSuccess={handleConfirmedMutation}
          onLegacyCheckout={() => handleRecordPaymentOpenChange(false)}
        />
      ) : (
        <RecordFinancialEntryModal
          open={effectiveRecordPaymentOpen}
          onOpenChange={handleRecordPaymentOpenChange}
          accounts={initialData.accounts}
          expenseCategories={initialData.expenseCategories}
          staffOptions={initialData.staffOptions}
          payableOrders={initialData.payableOrders}
          activeCashSessions={initialData.cashSessions?.activeSessions ?? []}
          initialOrderId={targetOrderId}
          initialPaymentMethod={targetPaymentMethod}
          initialMode={effectiveEntryMode}
          branchId={initialData.branchId}
          businessDate={initialData.businessDate}
          onSuccess={handleConfirmedMutation}
        />
      )}
    </div>
  );
}
