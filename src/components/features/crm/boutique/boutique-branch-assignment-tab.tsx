"use client";

import { useState } from "react";
import { Building2, Clock, Mail, MapPin, Phone, SlidersHorizontal } from "lucide-react";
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
import type {
  BoutiqueCatalogItemView,
  BoutiqueStockMatrixRow,
  CrmBoutiqueBranchRecord,
} from "@/lib/boutique/crm-boutique-model";
import { adjustBoutiqueStockAction } from "@/lib/boutique/boutique-actions";

export function BoutiqueBranchAssignmentTab({
  branches,
  catalog = [],
  stockMatrix = [],
  currentBranchName,
  totalSkus,
  onMutated,
}: {
  branches: readonly CrmBoutiqueBranchRecord[];
  catalog?: readonly BoutiqueCatalogItemView[];
  stockMatrix?: readonly BoutiqueStockMatrixRow[];
  currentBranchName: string;
  totalSkus: number;
  onMutated?: () => void;
}) {
  const [overrideOpen, setOverrideOpen] = useState(false);
  const [branchId, setBranchId] = useState(branches[0]?.id ?? "");
  const [sku, setSku] = useState(catalog.find((c) => !c.product.isGiftCertificate)?.product.id ?? "ginger-oil");
  const [isAssigned, setIsAssigned] = useState(true);
  const [busy, setBusy] = useState(false);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const physicalCatalog = catalog.filter((c) => !c.product.isGiftCertificate);

  const openModalForBranch = (targetBranchId: string) => {
    setBranchId(targetBranchId);
    const cell = stockMatrix
      .find((r) => r.productId === sku)
      ?.branchAssignments.find((b) => b.branchId === targetBranchId);
    setIsAssigned(cell?.isAvailable ?? true);
    setErrorMsg(null);
    setOverrideOpen(true);
  };

  const handleSaveAvailability = async () => {
    setBusy(true);
    setSavedNotice(null);
    setErrorMsg(null);
    const res = await adjustBoutiqueStockAction({
      branchId,
      sku,
      delta: 0,
      movementType: "adjustment",
      reason: isAssigned ? "Enabled SKU at branch" : "Disabled SKU at branch",
      isAvailable: isAssigned,
    });
    setBusy(false);
    if (!res.ok) {
      setErrorMsg(res.error);
      return;
    }
    setSavedNotice(`Updated pickup availability for ${sku}.`);
    setOverrideOpen(false);
    onMutated?.();
  };

  return (
    <div className="space-y-4">
      <WorkspaceNotice tone="info" title="Global SKU Pricing & Branch Availability">
        <p className="m-0 text-xs">
          Standard retail pricing is Owner-governed from <code>Products</code>; CRM & Managers can
          enable or pause individual SKU pickup availability per branch below.
        </p>
      </WorkspaceNotice>

      {savedNotice ? (
        <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-900">
          {savedNotice}
        </p>
      ) : null}

      <WorkspaceSection
        title="Branch Pickup & SKU Eligibility Directory"
        description="Live active sanctuaries loaded from CradleHub's branches directory."
        actions={
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => openModalForBranch(branchId || branches[0]?.id || "")}
          >
            <SlidersHorizontal className="size-3.5" aria-hidden="true" />
            <span>Assign Branch SKUs</span>
          </Button>
        }
      >
        <div className="grid gap-4 p-4 md:grid-cols-2">
          {branches.map((branch) => (
            <div
              key={branch.id}
              className="flex flex-col justify-between rounded-xl border border-[var(--cs-border-soft)] bg-[var(--cs-surface)] p-4 shadow-[var(--cs-shadow-xs)]"
            >
              <div>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-[#EEF7F1] text-[#1F4E33]">
                      <Building2 className="size-4" aria-hidden="true" />
                    </span>
                    <div>
                      <h3 className="text-sm font-semibold text-[var(--cs-text)]">{branch.name}</h3>
                      <p className="text-xs text-[var(--cs-text-muted)]">
                        {totalSkus} catalog SKUs ({physicalCatalog.length} physical)
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {branch.isCurrentScope ? (
                      <CrmStatusBadge variant="active" label="Current Branch Scope" size="sm" />
                    ) : null}
                    <CrmStatusBadge
                      variant={branch.isActive ? "info" : "neutral"}
                      label={branch.isActive ? "Active" : "Inactive"}
                      size="sm"
                    />
                  </div>
                </div>

                <dl className="mt-4 space-y-1.5 text-xs text-[var(--cs-text-secondary)]">
                  {branch.address ? (
                    <div className="flex items-start gap-2">
                      <MapPin className="mt-0.5 size-3.5 shrink-0 text-[var(--cs-text-muted)]" />
                      <span>{branch.address}</span>
                    </div>
                  ) : null}
                  {branch.phone ? (
                    <div className="flex items-center gap-2">
                      <Phone className="size-3.5 shrink-0 text-[var(--cs-text-muted)]" />
                      <span>{branch.phone}</span>
                    </div>
                  ) : null}
                  {branch.email ? (
                    <div className="flex items-center gap-2">
                      <Mail className="size-3.5 shrink-0 text-[var(--cs-text-muted)]" />
                      <span>{branch.email}</span>
                    </div>
                  ) : null}
                  {branch.openingHours ? (
                    <div className="flex items-center gap-2">
                      <Clock className="size-3.5 shrink-0 text-[var(--cs-text-muted)]" />
                      <span>{branch.openingHours}</span>
                    </div>
                  ) : null}
                </dl>
              </div>

              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--cs-border-soft)] pt-3">
                <span className="text-[11px] font-medium text-[#1F4E33]">
                  Active branch: {currentBranchName}
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => openModalForBranch(branch.id)}
                >
                  Configure Branch SKUs
                </Button>
              </div>
            </div>
          ))}
        </div>
      </WorkspaceSection>

      <Dialog open={overrideOpen} onOpenChange={setOverrideOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Branch SKU Availability</DialogTitle>
            <DialogDescription>
              Updates <code>public.boutique_branch_inventory.is_available</code> for the selected
              branch.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 text-xs">
            <div>
              <label className="block font-semibold">Branch</label>
              <select
                value={branchId}
                onChange={(e) => setBranchId(e.target.value)}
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
              <label className="block font-semibold">Physical SKU</label>
              <select
                value={sku}
                onChange={(e) => setSku(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[var(--cs-border)] bg-[var(--cs-surface)] px-3 py-2 text-sm"
              >
                {(physicalCatalog.length > 0
                  ? physicalCatalog.map((c) => ({ id: c.product.id, name: c.product.name }))
                  : [
                      { id: "ginger-oil", name: "Ginger Oil" },
                      { id: "borneol-oil", name: "Borneol Oil" },
                      { id: "linen-spray", name: "Linen Spray" },
                      { id: "calm-evening-duo", name: "Calm Evening Duo" },
                      { id: "sanctuary-body-trilogy", name: "Sanctuary Body Trilogy" },
                    ]
                ).map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex items-center justify-between rounded-lg border border-[var(--cs-border-soft)] bg-[var(--cs-surface-warm)]/60 p-3">
              <label className="font-semibold">Available for Pickup &amp; Sale at Branch</label>
              <input
                type="checkbox"
                checked={isAssigned}
                onChange={(e) => setIsAssigned(e.target.checked)}
              />
            </div>
            {errorMsg ? <p className="font-semibold text-red-600">{errorMsg}</p> : null}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" size="sm" onClick={() => setOverrideOpen(false)}>
              Cancel
            </Button>
            <Button type="button" size="sm" disabled={busy} onClick={handleSaveAvailability}>
              {busy ? "Saving..." : "Save Branch Availability"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
