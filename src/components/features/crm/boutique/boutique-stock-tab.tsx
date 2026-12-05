"use client";

import { useMemo, useRef, useState } from "react";
import { ArrowLeftRight, Boxes, Plus } from "lucide-react";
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
  ToolbarSelect,
  ToolbarShell,
  WorkspaceNotice,
  WorkspaceSection,
} from "@/components/features/crm/shared/crm-workspace-primitives";
import type { BoutiqueSkuKind, BoutiqueStockMatrixRow } from "@/lib/boutique/crm-boutique-model";
import { adjustBoutiqueStockAction, transferBoutiqueStockAction } from "@/lib/boutique/boutique-actions";
import {
  clearPinnedIdempotencyKey,
  resolvePinnedIdempotencyKey,
  type PinnedAttemptState,
} from "@/lib/idempotency/pinned-attempt";

export function BoutiqueStockTab({
  rows,
  currentBranchId,
  onMutated,
}: {
  rows: readonly BoutiqueStockMatrixRow[];
  currentBranchId?: string;
  onMutated?: () => void;
}) {
  const [searchQuery, setSearchQuery] = useState("");
  const [kindFilter, setKindFilter] = useState<"all" | BoutiqueSkuKind>("all");
  const [overrides, setOverrides] = useState<
    Record<string, { onHand: number; reserved: number; available: number; isAvailable: boolean }>
  >({});

  const [modalOpen, setModalOpen] = useState(false);
  const [isTransfer, setIsTransfer] = useState(false);
  const [selectedSku, setSelectedSku] = useState(
    rows.find((r) => r.isTracked)?.productId ?? "ginger-oil"
  );
  const branchHeaders = rows[0]?.branchAssignments ?? [];
  const [selectedBranchId, setSelectedBranchId] = useState(
    currentBranchId || branchHeaders[0]?.branchId || ""
  );
  const [targetBranchId, setTargetBranchId] = useState(
    branchHeaders.find((b) => b.branchId !== (currentBranchId || branchHeaders[0]?.branchId))
      ?.branchId ?? ""
  );
  const [movementType, setMovementType] = useState<"opening_count" | "restock" | "adjustment">(
    "restock"
  );
  const [deltaQty, setDeltaQty] = useState("10");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const stockIdempotencyRef = useRef<PinnedAttemptState | null>(null);

  const handleSaveStock = async () => {
    setBusy(true);
    setErrorMsg(null);
    const qty = Number(deltaQty) || 0;

    if (isTransfer) {
      const idempotencyKey = resolvePinnedIdempotencyKey(stockIdempotencyRef, "trf", {
        fromBranchId: selectedBranchId,
        toBranchId: targetBranchId,
        sku: selectedSku,
        quantity: Math.abs(qty),
        reason: reason.trim() || "Inter-branch stock transfer",
      });
      const result = await transferBoutiqueStockAction({
        fromBranchId: selectedBranchId,
        toBranchId: targetBranchId,
        sku: selectedSku,
        quantity: Math.abs(qty),
        reason: reason.trim() || "Inter-branch stock transfer",
        idempotencyKey,
      });
      setBusy(false);
      if (!result.ok) {
        setErrorMsg(result.error);
        return;
      }
      clearPinnedIdempotencyKey(stockIdempotencyRef);
      setModalOpen(false);
      setReason("");
      onMutated?.();
      return;
    }

    const adjustKey = resolvePinnedIdempotencyKey(stockIdempotencyRef, "adj", {
      branchId: selectedBranchId,
      sku: selectedSku,
      delta: qty,
      movementType,
      reason: reason.trim() || `CRM ${movementType}`,
    });
    const result = await adjustBoutiqueStockAction({
      branchId: selectedBranchId,
      sku: selectedSku,
      delta: qty,
      movementType,
      reason: reason.trim() || `CRM ${movementType}`,
      idempotencyKey: adjustKey,
    });
    setBusy(false);
    if (!result.ok) {
      setErrorMsg(result.error);
      return;
    }
    clearPinnedIdempotencyKey(stockIdempotencyRef);
    setOverrides((prev) => ({
      ...prev,
      [`${selectedSku}::${selectedBranchId}`]: {
        onHand: result.onHand,
        reserved: result.reserved,
        available: result.available,
        isAvailable: result.isAvailable,
      },
    }));
    setModalOpen(false);
    setReason("");
    onMutated?.();
  };

  const filteredRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return rows.filter((row) => {
      if (kindFilter !== "all" && row.skuKind !== kindFilter) return false;
      if (!q) return true;
      return (
        row.productName.toLowerCase().includes(q) ||
        row.productId.toLowerCase().includes(q) ||
        row.categoryLabel.toLowerCase().includes(q)
      );
    });
  }, [rows, searchQuery, kindFilter]);

  return (
    <div className="space-y-4">
      <WorkspaceNotice
        tone="info"
        title={
          <span className="inline-flex items-center gap-2">
            <Boxes className="size-4 shrink-0 text-[#1F4E33]" aria-hidden="true" />
            Authoritative Branch Inventory Ledger
          </span>
        }
      >
        <p className="m-0 text-xs leading-5">
          All branches initialize at <strong>0 in stock</strong> until physical opening counts or
          restocks are logged. Online pickup holds increment <code>Reserved</code> cleanly without
          deducting <code>On Hand</code> until reception settlement.
        </p>
      </WorkspaceNotice>

      <WorkspaceSection
        title="Branch SKU Stock Readiness Matrix"
        description="Live SKU inventory (Available / On Hand / Reserved) across active Bacolod sanctuaries."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              onClick={() => {
                setIsTransfer(false);
                setErrorMsg(null);
                setModalOpen(true);
              }}
            >
              <Plus className="size-3.5" aria-hidden="true" />
              <span>Adjust Stock</span>
            </Button>
            {branchHeaders.length > 1 ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setIsTransfer(true);
                  setErrorMsg(null);
                  setModalOpen(true);
                }}
              >
                <ArrowLeftRight className="size-3.5" aria-hidden="true" />
                <span>Transfer Stock</span>
              </Button>
            ) : null}
          </div>
        }
      >
        <div className="space-y-4 p-4">
          <ToolbarShell fieldsClassName="md:grid-cols-[minmax(220px,1.4fr)_minmax(180px,0.8fr)]">
            <ToolbarSearch
              label="Search Stock"
              value={searchQuery}
              onChange={setSearchQuery}
              placeholder="Filter stock rows by SKU name or ID..."
            />
            <ToolbarSelect
              label="SKU Type"
              value={kindFilter}
              onChange={(value) => setKindFilter(value as "all" | BoutiqueSkuKind)}
            >
              <option value="all">All SKU Types</option>
              <option value="retail">Physical Retail Items</option>
              <option value="kit">Wellness Kits</option>
              <option value="voucher">Gift Certificate Vouchers</option>
            </ToolbarSelect>
          </ToolbarShell>

          <div className="overflow-x-auto rounded-xl border border-[var(--cs-border-soft)]">
            <table className="w-full min-w-[700px] border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-[var(--cs-border-soft)] bg-[var(--cs-surface-warm)] text-[11px] font-semibold uppercase tracking-wider text-[var(--cs-text-muted)]">
                  <th className="px-4 py-3">SKU & Packaging</th>
                  <th className="px-3 py-3">SKU Type</th>
                  <th className="px-3 py-3">Retail Price</th>
                  {branchHeaders.map((branch) => (
                    <th key={branch.branchId} className="px-3 py-3">
                      {branch.branchName}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--cs-border-soft)] bg-[var(--cs-surface)]">
                {filteredRows.map((row) => (
                  <tr key={row.productId}>
                    <td className="px-4 py-3">
                      <div className="font-semibold text-[var(--cs-text)]">{row.productName}</div>
                      <div className="text-xs text-[var(--cs-text-muted)]">
                        <code>{row.productId}</code> · {row.sizeOrVolume}
                      </div>
                    </td>
                    <td className="px-3 py-3 text-xs capitalize text-[var(--cs-text-secondary)]">
                      {row.skuKind} ({row.categoryLabel})
                    </td>
                    <td className="px-3 py-3 font-semibold text-[var(--cs-text)]">
                      {row.priceLabel}
                    </td>
                    {row.branchAssignments.map((cell) => {
                      const live = overrides[`${row.productId}::${cell.branchId}`] ?? cell;
                      return (
                        <td key={`${row.productId}-${cell.branchId}`} className="px-3 py-3">
                          {row.skuKind === "voucher" ? (
                            <CrmStatusBadge
                              variant="info"
                              label="Voucher (Serialized Ledger)"
                              size="sm"
                            />
                          ) : (
                            <div className="space-y-1">
                              <CrmStatusBadge
                                variant={
                                  !live.isAvailable
                                    ? "neutral"
                                    : live.available > 5
                                      ? "active"
                                      : "warning"
                                }
                                label={
                                  live.isAvailable
                                    ? `${live.available} avail`
                                    : "Disabled at branch"
                                }
                                size="sm"
                              />
                              <div className="text-[11px] text-[var(--cs-text-muted)]">
                                On hand: {live.onHand} · Reserved: {live.reserved}
                              </div>
                            </div>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </WorkspaceSection>

      <Dialog open={modalOpen} onOpenChange={setModalOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{isTransfer ? "Transfer Branch Stock" : "Record Stock Movement"}</DialogTitle>
            <DialogDescription>
              Writes an audited movement row in <code>public.boutique_stock_movements</code> and
              updates branch stock transactionally.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 text-xs">
            <div>
              <label className="block font-semibold">SKU</label>
              <select
                value={selectedSku}
                onChange={(e) => setSelectedSku(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[var(--cs-border)] bg-[var(--cs-surface)] px-3 py-2 text-sm"
              >
                {rows
                  .filter((r) => r.skuKind !== "voucher")
                  .map((r) => (
                    <option key={r.productId} value={r.productId}>
                      {r.productName} ({r.productId})
                    </option>
                  ))}
              </select>
            </div>
            <div>
              <label className="block font-semibold">{isTransfer ? "From Branch" : "Branch"}</label>
              <select
                value={selectedBranchId}
                onChange={(e) => setSelectedBranchId(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[var(--cs-border)] bg-[var(--cs-surface)] px-3 py-2 text-sm"
              >
                {branchHeaders.map((b) => (
                  <option key={b.branchId} value={b.branchId}>
                    {b.branchName}
                  </option>
                ))}
              </select>
            </div>
            {isTransfer ? (
              <div>
                <label className="block font-semibold">To Branch</label>
                <select
                  value={targetBranchId}
                  onChange={(e) => setTargetBranchId(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-[var(--cs-border)] bg-[var(--cs-surface)] px-3 py-2 text-sm"
                >
                  {branchHeaders
                    .filter((b) => b.branchId !== selectedBranchId)
                    .map((b) => (
                      <option key={b.branchId} value={b.branchId}>
                        {b.branchName}
                      </option>
                    ))}
                </select>
              </div>
            ) : (
              <div>
                <label className="block font-semibold">Movement Type</label>
                <select
                  value={movementType}
                  onChange={(e) =>
                    setMovementType(e.target.value as "opening_count" | "restock" | "adjustment")
                  }
                  className="mt-1 w-full rounded-lg border border-[var(--cs-border)] bg-[var(--cs-surface)] px-3 py-2 text-sm"
                >
                  <option value="opening_count">Opening Physical Count</option>
                  <option value="restock">Supplier Restock (+)</option>
                  <option value="adjustment">Manual Audit Adjustment (+/-)</option>
                </select>
              </div>
            )}
            <div>
              <label className="block font-semibold">
                {isTransfer ? "Quantity to Transfer" : "Quantity Delta (+ to add, - to deduct)"}
              </label>
              <input
                type="number"
                value={deltaQty}
                onChange={(e) => setDeltaQty(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[var(--cs-border)] bg-[var(--cs-surface)] px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block font-semibold">Audit Note / Reason</label>
              <input
                type="text"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="e.g. Initial shelf count or supplier delivery"
                className="mt-1 w-full rounded-lg border border-[var(--cs-border)] bg-[var(--cs-surface)] px-3 py-2 text-sm"
              />
            </div>
            {errorMsg ? <p className="font-semibold text-red-600">{errorMsg}</p> : null}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" size="sm" onClick={() => setModalOpen(false)}>
              Cancel
            </Button>
            <Button type="button" size="sm" disabled={busy} onClick={handleSaveStock}>
              {busy ? "Saving..." : "Apply Stock Change"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
