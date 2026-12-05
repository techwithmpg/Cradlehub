"use client";

import { useMemo, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { ExternalLink, Eye, Pencil, Plus, Sparkles, Trash2 } from "lucide-react";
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
  WorkspaceSection,
} from "@/components/features/crm/shared/crm-workspace-primitives";
import {
  BOUTIQUE_CATEGORIES,
  type BoutiqueCategoryId,
} from "@/lib/public/boutique-catalog";
import {
  filterAndSortBoutiqueCatalog,
  type BoutiqueCatalogItemView,
  type BoutiqueProductSortKey,
} from "@/lib/boutique/crm-boutique-model";
import { upsertBoutiqueProductAction } from "@/lib/boutique/boutique-actions";

export function BoutiqueProductsTab({
  items,
  selectedCategory,
  onCategoryChange,
  canApproveCatalogChanges = false,
  onMutated,
}: {
  items: readonly BoutiqueCatalogItemView[];
  selectedCategory: BoutiqueCategoryId;
  onCategoryChange: (category: BoutiqueCategoryId) => void;
  canApproveCatalogChanges?: boolean;
  onMutated?: () => void;
}) {
  const [searchQuery, setSearchQuery] = useState("");
  const [sortBy, setSortBy] = useState<BoutiqueProductSortKey>("catalog");
  const [inspectedItemId, setInspectedItemId] = useState<string | null>(null);
  const [deletingSku, setDeletingSku] = useState<string | null>(null);

  const [editorOpen, setEditorOpen] = useState(false);
  const [editingSku, setEditingSku] = useState<string | null>(null);
  const [formSku, setFormSku] = useState("");
  const [formName, setFormName] = useState("");
  const [formSubtitle, setFormSubtitle] = useState("");
  const [formCategory, setFormCategory] = useState("Oils");
  const [formFormat, setFormFormat] = useState("100 ml Bottle");
  const [formPrice, setFormPrice] = useState("300");
  const [formBadge, setFormBadge] = useState("");
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  const filteredItems = useMemo(
    () =>
      filterAndSortBoutiqueCatalog(items, {
        category: selectedCategory,
        search: searchQuery,
        sort: sortBy,
      }),
    [items, selectedCategory, searchQuery, sortBy]
  );

  const inspectedItem = useMemo(
    () => items.find((item) => item.product.id === inspectedItemId) ?? null,
    [items, inspectedItemId]
  );

  const openCreateModal = () => {
    if (!canApproveCatalogChanges) return;
    setEditingSku(null);
    setFormSku("");
    setFormName("");
    setFormSubtitle("");
    setFormCategory("Oils");
    setFormFormat("100 ml Bottle");
    setFormPrice("300");
    setFormBadge("");
    setFeedback(null);
    setEditorOpen(true);
  };

  const openEditModal = (item: BoutiqueCatalogItemView) => {
    if (!canApproveCatalogChanges) return;
    setEditingSku(item.product.id);
    setFormSku(item.product.id);
    setFormName(item.product.name);
    setFormSubtitle(item.product.subtitle);
    setFormCategory(item.categoryLabel);
    setFormFormat(item.product.sizeOrVolume);
    setFormPrice(String(item.product.price));
    setFormBadge(item.product.badge ?? "");
    setFeedback(null);
    setEditorOpen(true);
  };

  const handleSaveProduct = async () => {
    if (!formSku.trim() || !formName.trim()) {
      setFeedback("SKU and Product Name are required.");
      return;
    }
    setSaving(true);
    setFeedback(null);

    const cleanSku = formSku.trim().toLowerCase().replace(/\s+/g, "-");
    const skuType =
      cleanSku === "gift-certificate" || formCategory === "Gift Cards"
        ? "voucher"
        : formCategory === "Wellness Kits"
          ? "kit"
          : "retail";

    const result = await upsertBoutiqueProductAction({
      sku: cleanSku,
      name: formName.trim(),
      subtitle: formSubtitle.trim(),
      category: formCategory,
      skuType,
      formatVolume: formFormat.trim(),
      retailPrice: Math.max(0, Number(formPrice) || 0),
      badge: formBadge.trim() || null,
      trackInventory: skuType !== "voucher",
      isActive: true,
    });

    setSaving(false);
    if (!result.ok) {
      setFeedback(result.error);
      return;
    }

    setEditorOpen(false);
    onMutated?.();
  };

  const handleDeactivateProduct = async (item: BoutiqueCatalogItemView) => {
    if (!canApproveCatalogChanges) return;
    const confirmed = window.confirm(
      `Deactivate "${item.product.name}" (SKU: ${item.product.id})? Historical orders and ledger entries remain preserved.`
    );
    if (!confirmed) return;

    setDeletingSku(item.product.id);
    try {
      const result = await upsertBoutiqueProductAction({
        sku: item.product.id,
        name: item.product.name,
        subtitle: item.product.subtitle,
        category: item.categoryLabel,
        skuType: item.skuKind,
        formatVolume: item.product.sizeOrVolume,
        retailPrice: item.product.price,
        badge: item.product.badge ?? null,
        trackInventory: !item.product.isGiftCertificate,
        isActive: false,
      });
      if (!result.ok) {
        window.alert(result.error);
        return;
      }
      if (inspectedItemId === item.product.id) setInspectedItemId(null);
      if (editingSku === item.product.id) setEditorOpen(false);
      onMutated?.();
    } finally {
      setDeletingSku(null);
    }
  };

  const hasFilters =
    selectedCategory !== "all" || searchQuery.trim().length > 0 || sortBy !== "catalog";

  const handleResetFilters = () => {
    onCategoryChange("all");
    setSearchQuery("");
    setSortBy("catalog");
  };

  return (
    <div className="space-y-4">
      <WorkspaceSection
        title="Canonical Boutique Catalogue"
        description="Live operational directory synced with public.boutique_products and the /products storefront."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href="/products"
              target="_blank"
              rel="noreferrer"
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--cs-border)] bg-[var(--cs-surface)] px-2.5 text-xs font-medium text-[var(--cs-text)] hover:bg-[var(--cs-surface-warm)]"
            >
              <ExternalLink className="size-3.5" aria-hidden="true" />
              <span>View /products</span>
            </Link>
            <Button
              type="button"
              size="sm"
              disabled={!canApproveCatalogChanges}
              title={canApproveCatalogChanges ? undefined : "Owner authorization required to add SKUs"}
              onClick={openCreateModal}
            >
              <Plus className="size-3.5" aria-hidden="true" />
              <span>Add Product SKU</span>
            </Button>
          </div>
        }
      >
        <div className="space-y-4 p-4">
          <ToolbarShell
            fieldsClassName="md:grid-cols-[minmax(220px,1.4fr)_minmax(160px,0.8fr)_minmax(160px,0.8fr)]"
            actions={
              <div className="flex items-center gap-2">
                {hasFilters ? (
                  <Button type="button" variant="outline" size="sm" onClick={handleResetFilters}>
                    Reset
                  </Button>
                ) : null}
              </div>
            }
          >
            <ToolbarSearch
              label="Search Products"
              value={searchQuery}
              onChange={setSearchQuery}
              placeholder="Search name, ID, badge, or description..."
            />
            <ToolbarSelect
              label="Category"
              value={selectedCategory}
              onChange={(value) => onCategoryChange(value as BoutiqueCategoryId)}
            >
              {BOUTIQUE_CATEGORIES.map((category) => (
                <option key={category.id} value={category.id}>
                  {category.label}
                </option>
              ))}
            </ToolbarSelect>
            <ToolbarSelect
              label="Sort"
              value={sortBy}
              onChange={(value) => setSortBy(value as BoutiqueProductSortKey)}
            >
              <option value="catalog">Storefront Order</option>
              <option value="price-asc">Price: Low to High</option>
              <option value="price-desc">Price: High to Low</option>
              <option value="name">Name (A–Z)</option>
            </ToolbarSelect>
          </ToolbarShell>

          <div className="overflow-x-auto rounded-xl border border-[var(--cs-border-soft)]">
            <table className="w-full min-w-[740px] border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-[var(--cs-border-soft)] bg-[var(--cs-surface-warm)] text-[11px] font-semibold tracking-wider text-[var(--cs-text-muted)] uppercase">
                  <th className="px-4 py-3">Product & SKU</th>
                  <th className="px-3 py-3">Category</th>
                  <th className="px-3 py-3">Format / Volume</th>
                  <th className="px-3 py-3">Retail Price</th>
                  <th className="px-3 py-3">Inventory Status</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--cs-border-soft)] bg-[var(--cs-surface)]">
                {filteredItems.map((item) => (
                  <tr
                    key={item.product.id}
                    className="transition-colors hover:bg-[var(--cs-surface-warm)]/50"
                  >
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-3">
                        <div className="relative h-12 w-12 shrink-0 overflow-hidden rounded-lg border border-[var(--cs-border-soft)] bg-[var(--cs-surface-warm)]">
                          <Image
                            src={item.product.image}
                            alt={item.product.imageAlt}
                            fill
                            sizes="48px"
                            className="object-cover"
                          />
                        </div>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-semibold text-[var(--cs-text)]">
                              {item.product.name}
                            </span>
                            {item.product.badge ? (
                              <CrmStatusBadge variant="gold" label={item.product.badge} size="sm" />
                            ) : null}
                          </div>
                          <p className="truncate text-xs text-[var(--cs-text-muted)]">
                            {item.product.subtitle}
                          </p>
                          <p className="mt-0.5 font-mono text-[10px] text-[var(--cs-text-muted)]">
                            SKU: {item.product.id}
                          </p>
                        </div>
                      </div>
                    </td>
                    <td className="px-3 py-3 text-xs font-medium text-[var(--cs-text-secondary)]">
                      <div>{item.categoryLabel}</div>
                      <div className="mt-0.5 text-[11px] capitalize text-[var(--cs-text-muted)]">
                        {item.skuKind} SKU
                      </div>
                    </td>
                    <td className="px-3 py-3 text-xs text-[var(--cs-text-secondary)]">
                      {item.product.sizeOrVolume}
                    </td>
                    <td className="px-3 py-3 font-semibold text-[var(--cs-text)]">
                      {item.product.priceLabel}
                    </td>
                    <td className="px-3 py-3">
                      <CrmStatusBadge
                        variant={item.product.isGiftCertificate ? "info" : "active"}
                        label={item.stockTrackingLabel}
                        size="sm"
                      />
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="flex justify-end gap-1.5">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={!canApproveCatalogChanges}
                          onClick={() => openEditModal(item)}
                        >
                          <Pencil className="size-3.5" aria-hidden="true" />
                          <span>Edit</span>
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => setInspectedItemId(item.product.id)}
                        >
                          <Eye className="size-3.5" aria-hidden="true" />
                          <span>Inspect</span>
                        </Button>
                        {canApproveCatalogChanges ? (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={deletingSku === item.product.id}
                            onClick={() => handleDeactivateProduct(item)}
                            className="border-red-200 bg-red-50/60 text-red-700 hover:bg-red-100 hover:text-red-800"
                          >
                            <Trash2 className="size-3.5" aria-hidden="true" />
                            <span>{deletingSku === item.product.id ? "Updating..." : "Deactivate"}</span>
                          </Button>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </WorkspaceSection>

      <Dialog
        open={Boolean(inspectedItem)}
        onOpenChange={(open) => {
          if (!open) setInspectedItemId(null);
        }}
      >
        <DialogContent className="sm:max-w-xl">
          {inspectedItem ? (
            <>
              <DialogHeader>
                <DialogTitle className="flex flex-wrap items-center gap-2">
                  <span>{inspectedItem.product.name}</span>
                  {inspectedItem.product.badge ? (
                    <CrmStatusBadge variant="gold" label={inspectedItem.product.badge} size="sm" />
                  ) : null}
                </DialogTitle>
                <DialogDescription>
                  Canonical SKU ID: <code className="font-mono">{inspectedItem.product.id}</code> ·{" "}
                  {inspectedItem.categoryLabel}
                </DialogDescription>
              </DialogHeader>

              <div className="grid gap-4 sm:grid-cols-[160px_1fr]">
                <div className="relative aspect-[4/3] overflow-hidden rounded-lg border border-[var(--cs-border-soft)] bg-[var(--cs-surface-warm)] sm:aspect-square">
                  <Image
                    src={inspectedItem.product.image}
                    alt={inspectedItem.product.imageAlt}
                    fill
                    sizes="180px"
                    className="object-cover"
                  />
                </div>
                <div className="space-y-3 text-xs text-[var(--cs-text-secondary)]">
                  <div>
                    <p className="font-semibold text-[var(--cs-text)]">
                      {inspectedItem.product.subtitle}
                    </p>
                    <p className="mt-1 leading-relaxed">{inspectedItem.product.description}</p>
                  </div>
                  <dl className="grid grid-cols-2 gap-2 rounded-lg border border-[var(--cs-border-soft)] bg-[var(--cs-surface-warm)]/60 p-3">
                    <div>
                      <dt className="text-[10px] uppercase tracking-wider text-[var(--cs-text-muted)]">
                        Retail Price
                      </dt>
                      <dd className="mt-0.5 text-sm font-semibold text-[var(--cs-text)]">
                        {inspectedItem.product.priceLabel}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[10px] uppercase tracking-wider text-[var(--cs-text-muted)]">
                        Volume / Format
                      </dt>
                      <dd className="mt-0.5 font-medium text-[var(--cs-text)]">
                        {inspectedItem.product.sizeOrVolume}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[10px] uppercase tracking-wider text-[var(--cs-text-muted)]">
                        Concierge Flow
                      </dt>
                      <dd className="mt-0.5 font-medium">{inspectedItem.fulfillmentLabel}</dd>
                    </div>
                    <div>
                      <dt className="text-[10px] uppercase tracking-wider text-[var(--cs-text-muted)]">
                        Stock Ledger
                      </dt>
                      <dd className="mt-0.5 font-medium">{inspectedItem.stockTrackingLabel}</dd>
                    </div>
                  </dl>
                  {inspectedItem.matchedCollections.length > 0 ? (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Sparkles className="size-3.5 text-[var(--cs-sand-dark)]" aria-hidden="true" />
                      <span>Collections:</span>
                      {inspectedItem.matchedCollections.map((collection) => (
                        <CrmStatusBadge
                          key={collection.id}
                          variant="neutral"
                          label={collection.title}
                          size="sm"
                        />
                      ))}
                    </div>
                  ) : null}
                </div>
              </div>

              <DialogFooter className="gap-2 sm:justify-between">
                <Link
                  href={inspectedItem.publicHref}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex h-8 items-center justify-center gap-1.5 rounded-lg border border-[var(--cs-border)] bg-[var(--cs-surface)] px-3 text-xs font-medium text-[var(--cs-text)] hover:bg-[var(--cs-surface-warm)]"
                >
                  <ExternalLink className="size-3.5" aria-hidden="true" />
                  <span>Open Storefront Filter</span>
                </Link>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    disabled={!canApproveCatalogChanges}
                    onClick={() => {
                      const current = inspectedItem;
                      setInspectedItemId(null);
                      openEditModal(current);
                    }}
                  >
                    <Pencil className="size-3.5" aria-hidden="true" />
                    <span>Edit Price / Details</span>
                  </Button>
                  <Button type="button" variant="outline" size="sm" onClick={() => setInspectedItemId(null)}>
                    Close
                  </Button>
                </div>
              </DialogFooter>
            </>
          ) : null}
        </DialogContent>
      </Dialog>

      <Dialog open={editorOpen} onOpenChange={setEditorOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{editingSku ? `Edit SKU: ${editingSku}` : "Add New Boutique SKU"}</DialogTitle>
            <DialogDescription>
              Owner-governed master update saved to <code>public.boutique_products</code>.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 text-xs">
            <div>
              <label className="block font-semibold text-[var(--cs-text)]">SKU ID</label>
              <input
                type="text"
                disabled={Boolean(editingSku)}
                value={formSku}
                onChange={(e) => setFormSku(e.target.value)}
                placeholder="e.g. lavender-mist"
                className="mt-1 w-full rounded-lg border border-[var(--cs-border)] bg-[var(--cs-surface)] px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block font-semibold text-[var(--cs-text)]">Product Name</label>
              <input
                type="text"
                value={formName}
                onChange={(e) => setFormName(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[var(--cs-border)] bg-[var(--cs-surface)] px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block font-semibold text-[var(--cs-text)]">Subtitle / Notes</label>
              <input
                type="text"
                value={formSubtitle}
                onChange={(e) => setFormSubtitle(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[var(--cs-border)] bg-[var(--cs-surface)] px-3 py-2 text-sm"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block font-semibold text-[var(--cs-text)]">Retail Price (₱)</label>
                <input
                  type="number"
                  value={formPrice}
                  onChange={(e) => setFormPrice(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-[var(--cs-border)] bg-[var(--cs-surface)] px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block font-semibold text-[var(--cs-text)]">Format / Volume</label>
                <input
                  type="text"
                  value={formFormat}
                  onChange={(e) => setFormFormat(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-[var(--cs-border)] bg-[var(--cs-surface)] px-3 py-2 text-sm"
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block font-semibold text-[var(--cs-text)]">Category</label>
                <select
                  value={formCategory}
                  onChange={(e) => setFormCategory(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-[var(--cs-border)] bg-[var(--cs-surface)] px-3 py-2 text-sm"
                >
                  <option value="Oils">Oils</option>
                  <option value="Sprays">Sprays</option>
                  <option value="Wellness Kits">Wellness Kits</option>
                  <option value="Gift Cards">Gift Cards</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold text-[var(--cs-text)]">Badge (Optional)</label>
                <input
                  type="text"
                  value={formBadge}
                  onChange={(e) => setFormBadge(e.target.value)}
                  placeholder="Best Seller, Save..."
                  className="mt-1 w-full rounded-lg border border-[var(--cs-border)] bg-[var(--cs-surface)] px-3 py-2 text-sm"
                />
              </div>
            </div>
            {feedback ? <p className="text-xs font-medium text-red-600">{feedback}</p> : null}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" size="sm" onClick={() => setEditorOpen(false)}>
              Cancel
            </Button>
            <Button type="button" size="sm" disabled={saving} onClick={handleSaveProduct}>
              {saving ? "Saving..." : "Save SKU"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
