import "server-only";

import { canApproveBoutiqueCatalogChanges, BOUTIQUE_OPERATIONAL_CAPABILITIES } from "@/lib/auth/crm-permissions";
import { BOUTIQUE_CATEGORIES, BOUTIQUE_GIFT_CARD_OPTIONS, BOUTIQUE_HERO_IMAGE, formatPhp, type BoutiqueCategoryId } from "@/lib/public/boutique-catalog";
import { getAllBranches } from "@/lib/queries/branches";
import type { FrontDeskContext } from "@/lib/queries/crm-context";
import { getMarketingBrandSettings } from "@/lib/queries/marketing-brand";
import { getPublicSiteSections } from "@/lib/queries/public-site";
import { createClient } from "@/lib/supabase/server";
import {
  buildBoutiqueCapabilityMatrix,
  buildBoutiqueCatalogViews,
  buildBoutiqueCategorySummaries,
  buildBoutiqueCollectionSummaries,
  buildBoutiqueGiftCardOverview,
  buildBoutiqueStockMatrix,
  type BoutiqueFinancialAccountOption,
  type BoutiqueLiveInventoryCell,
  type BoutiqueLiveOrderRow,
  type BoutiqueLiveProductRow,
  type BoutiqueLiveVoucherRow,
  type BoutiqueSkuKind,
  type CrmBoutiqueBranchRecord,
  type CrmBoutiqueWorkspaceData,
} from "./crm-boutique-model";

type BranchQueryRow = {
  id: string;
  name: string;
  address?: string | null;
  phone?: string | null;
  email?: string | null;
  opening_hours?: string | null;
  is_active?: boolean;
};

function toBranchRecords(
  rows: readonly BranchQueryRow[],
  currentBranchId: string
): CrmBoutiqueBranchRecord[] {
  return rows.map((branch) => ({
    id: branch.id,
    name: branch.name,
    address: branch.address ?? null,
    phone: branch.phone ?? null,
    email: branch.email ?? null,
    openingHours: branch.opening_hours ?? null,
    isActive: branch.is_active ?? true,
    isCurrentScope: branch.id === currentBranchId,
    pickupConciergeStatus: "In-Spa Concierge Ready (Front Desk Handoff)",
  }));
}

async function safeQuery<T>(fn: () => PromiseLike<T>): Promise<T | null> {
  try {
    return await fn();
  } catch {
    return null;
  }
}

export async function loadCrmBoutiqueWorkspaceData(
  context: Pick<FrontDeskContext, "role" | "branchId" | "branchName">
): Promise<CrmBoutiqueWorkspaceData> {
  let branchLoadError: string | null = null;
  let marketingLoadError: string | null = null;

  const supabase = await createClient();
  const dynamicClient = supabase as unknown as {
    rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message: string } | null }>;
  };

  // Sweep expired pickup holds cleanly before reading stock & orders
  await safeQuery(() =>
    dynamicClient.rpc("boutique_release_expired_orders", {
      p_branch_id: context.role === "owner" ? null : context.branchId,
    })
  );

  const [branchesResult, sectionsResult, brandResult, productsRes, invRes, ordersRes, vouchersRes, accountsRes, sessionsRes] =
    await Promise.all([
      getAllBranches().catch((error: unknown) => {
        branchLoadError =
          error instanceof Error
            ? error.message
            : "Live branch directory could not be loaded; showing active branch context only.";
        return null;
      }),
      getPublicSiteSections({ includeDisabled: true }).catch((error: unknown) => {
        marketingLoadError =
          error instanceof Error
            ? error.message
            : "Public site section status unavailable in read-only mode.";
        return [];
      }),
      getMarketingBrandSettings().catch((error: unknown) => {
        marketingLoadError =
          marketingLoadError ??
          (error instanceof Error
            ? error.message
            : "Marketing brand settings summary unavailable.");
        return [];
      }),
      safeQuery(() =>
        (supabase as unknown as { from: (t: string) => { select: (c: string) => { order: (c: string) => PromiseLike<{ data: unknown[] | null; error: unknown }> } } })
          .from("boutique_products")
          .select("*")
          .order("created_at")
      ).then((r) => r ?? { data: null }),
      safeQuery(() =>
        (supabase as unknown as { from: (t: string) => { select: (c: string) => PromiseLike<{ data: unknown[] | null; error: unknown }> } })
          .from("boutique_branch_inventory")
          .select("branch_id, sku, is_available, on_hand, reserved")
      ).then((r) => r ?? { data: null }),
      safeQuery(() =>
        (supabase as unknown as { from: (t: string) => { select: (c: string) => { order: (c: string, opts: { ascending: boolean }) => { limit: (n: number) => PromiseLike<{ data: unknown[] | null; error: unknown }> } } } })
          .from("boutique_orders")
          .select("id, order_number, branch_id, source, customer_name, customer_phone, customer_notes, payment_reference, status, payment_status, subtotal_amount, voucher_discount_amount, total_amount, booking_order_id, financial_transaction_id, reserved_until, created_at, boutique_order_items(sku, product_name, sku_type, option_key, quantity, unit_price, line_total)")
          .order("created_at", { ascending: false })
          .limit(80)
      ).then((r) => r ?? { data: null }),
      safeQuery(() =>
        (supabase as unknown as { from: (t: string) => { select: (c: string) => { order: (c: string, opts: { ascending: boolean }) => { limit: (n: number) => PromiseLike<{ data: unknown[] | null; error: unknown }> } } } })
          .from("boutique_gift_vouchers")
          .select("id, voucher_code, option_key, delivery_format, branch_id, recipient_name, purchaser_name, initial_amount, remaining_balance, status, issued_at")
          .order("issued_at", { ascending: false })
          .limit(50)
      ).then((r) => r ?? { data: null }),
      safeQuery(() =>
        (supabase as unknown as { from: (t: string) => { select: (c: string) => { eq: (c: string, v: unknown) => PromiseLike<{ data: unknown[] | null; error: unknown }> } } })
          .from("v_financial_accounts")
          .select("id, branch_id, name, account_type, identifier_mask")
          .eq("is_active", true)
      ).then((r) => r ?? { data: null }),
      safeQuery(() =>
        (supabase as unknown as { from: (t: string) => { select: (c: string) => { eq: (c: string, v: unknown) => PromiseLike<{ data: unknown[] | null; error: unknown }> } } })
          .from("cash_sessions")
          .select("cash_drawer_account_id, branch_id")
          .eq("status", "open")
      ).then((r) => r ?? { data: null }),
    ]);

  const branches: CrmBoutiqueBranchRecord[] =
    branchesResult && branchesResult.length > 0
      ? toBranchRecords(branchesResult as BranchQueryRow[], context.branchId)
      : [
          {
            id: context.branchId,
            name: context.branchName,
            address: null,
            phone: null,
            email: null,
            openingHours: null,
            isActive: true,
            isCurrentScope: true,
            pickupConciergeStatus: "Current Branch Scope (Fallback)",
          },
        ];

  const liveProducts: BoutiqueLiveProductRow[] = Array.isArray(productsRes.data)
    ? (productsRes.data as Array<Record<string, unknown>>).map((row) => ({
        sku: String(row.sku),
        name: String(row.name),
        subtitle: String(row.subtitle ?? ""),
        category: String(row.category ?? "Oils"),
        skuType: (row.sku_type as BoutiqueSkuKind) || "retail",
        formatVolume: String(row.format_volume ?? ""),
        retailPrice: Number(row.retail_price ?? 0),
        badge: row.badge ? String(row.badge) : null,
        trackInventory: Boolean(row.track_inventory),
        isActive: row.is_active !== false,
      }))
    : [];

  const liveInventory: BoutiqueLiveInventoryCell[] = Array.isArray(invRes.data)
    ? (invRes.data as Array<Record<string, unknown>>).map((row) => {
        const onHand = Number(row.on_hand ?? 0);
        const reserved = Number(row.reserved ?? 0);
        return {
          branchId: String(row.branch_id),
          sku: String(row.sku),
          isAvailable: row.is_available !== false,
          onHand,
          reserved,
          available: Math.max(0, onHand - reserved),
        };
      })
    : [];

  const allBoutiqueOrders: BoutiqueLiveOrderRow[] = Array.isArray(ordersRes.data)
    ? (ordersRes.data as Array<Record<string, unknown>>).map((row) => {
        const rawItems = Array.isArray(row.boutique_order_items)
          ? (row.boutique_order_items as Array<Record<string, unknown>>)
          : [];
        return {
          id: String(row.id),
          orderNumber: String(row.order_number),
          branchId: String(row.branch_id),
          source: String(row.source),
          customerName: String(row.customer_name || "Walk-in Guest"),
          customerPhone: row.customer_phone ? String(row.customer_phone) : null,
          customerNotes: row.customer_notes ? String(row.customer_notes) : null,
          paymentReference: row.payment_reference ? String(row.payment_reference) : null,
          status: String(row.status),
          paymentStatus: String(row.payment_status),
          subtotalAmount: Number(row.subtotal_amount ?? 0),
          voucherDiscountAmount: Number(row.voucher_discount_amount ?? 0),
          totalAmount: Number(row.total_amount ?? 0),
          bookingOrderId: row.booking_order_id ? String(row.booking_order_id) : null,
          financialTransactionId: row.financial_transaction_id ? String(row.financial_transaction_id) : null,
          reservedUntil: row.reserved_until ? String(row.reserved_until) : null,
          createdAt: String(row.created_at),
          items: rawItems.map((it) => ({
            sku: String(it.sku),
            productName: String(it.product_name),
            skuType: (it.sku_type as BoutiqueSkuKind) || "retail",
            optionKey: it.option_key ? String(it.option_key) : null,
            quantity: Number(it.quantity ?? 0),
            unitPrice: Number(it.unit_price ?? 0),
            lineTotal: Number(it.line_total ?? 0),
          })),
        };
      })
    : [];

  const liveOrders = allBoutiqueOrders.filter((row) => row.source !== "public_gift_request");
  const liveGiftRequests = allBoutiqueOrders.filter((row) => row.source === "public_gift_request");

  const liveVouchers: BoutiqueLiveVoucherRow[] = Array.isArray(vouchersRes.data)
    ? (vouchersRes.data as Array<Record<string, unknown>>).map((row) => ({
        id: String(row.id),
        voucherCode: String(row.voucher_code),
        optionKey: String(row.option_key),
        deliveryFormat: String(row.delivery_format ?? "virtual"),
        branchId: String(row.branch_id),
        recipientName: row.recipient_name ? String(row.recipient_name) : null,
        purchaserName: row.purchaser_name ? String(row.purchaser_name) : null,
        initialAmount: Number(row.initial_amount ?? 0),
        remainingBalance: Number(row.remaining_balance ?? 0),
        status: String(row.status),
        issuedAt: String(row.issued_at),
      }))
    : [];

  const openDrawerSet = new Set<string>(
    Array.isArray(sessionsRes.data)
      ? (sessionsRes.data as Array<Record<string, unknown>>).map((s) => String(s.cash_drawer_account_id))
      : []
  );

  const financialAccounts: BoutiqueFinancialAccountOption[] = Array.isArray(accountsRes.data)
    ? (accountsRes.data as Array<Record<string, unknown>>).map((acc) => ({
        id: String(acc.id),
        branchId: acc.branch_id ? String(acc.branch_id) : null,
        name: String(acc.name),
        accountType: String(acc.account_type),
        identifierMask: String(acc.identifier_mask ?? ""),
        hasOpenSession:
          acc.account_type === "cash_drawer" ? openDrawerSet.has(String(acc.id)) : true,
      }))
    : [];

  // Merge DB product updates cleanly onto canonical catalog views
  const baseCatalog = buildBoutiqueCatalogViews();
  const baseMap = new Map(baseCatalog.map((item) => [item.product.id, item]));
  const catalog =
    liveProducts.length > 0
      ? liveProducts
          .filter((row) => row.isActive)
          .map((row) => {
            const base = baseMap.get(row.sku);
            if (base) {
              return {
                ...base,
                categoryLabel: row.category || base.categoryLabel,
                skuKind: row.skuType,
                stockTrackingLabel: row.trackInventory ? "Tracked in Branch Ledger" : "Voucher (Serialized Ledger)",
                product: {
                  ...base.product,
                  name: row.name,
                  subtitle: row.subtitle || base.product.subtitle,
                  sizeOrVolume: row.formatVolume || base.product.sizeOrVolume,
                  price: row.retailPrice,
                  priceLabel: base.product.isGiftCertificate
                    ? `From ${formatPhp(row.retailPrice)}`
                    : formatPhp(row.retailPrice),
                  badge: row.badge ?? undefined,
                },
              };
            }
            const fallbackTemplate = baseCatalog[0]!;
            const catId: BoutiqueCategoryId = row.category.toLowerCase().includes("spray")
              ? "sprays"
              : row.category.toLowerCase().includes("gift")
                ? "gift-cards"
                : row.category.toLowerCase().includes("kit")
                  ? "wellness-kits"
                  : "oils";
            return {
              ...fallbackTemplate,
              categoryLabel: row.category,
              skuKind: row.skuType,
              stockTrackingLabel: row.trackInventory ? "Tracked in Branch Ledger" : "Voucher (Serialized Ledger)",
              product: {
                ...fallbackTemplate.product,
                id: row.sku,
                name: row.name,
                subtitle: row.subtitle || "Boutique Retail SKU",
                category: catId,
                sizeOrVolume: row.formatVolume || "Standard Format",
                price: row.retailPrice,
                priceLabel: formatPhp(row.retailPrice),
                badge: row.badge ?? undefined,
                isGiftCertificate: row.skuType === "voucher",
              },
            };
          })
      : baseCatalog;

  const categories = buildBoutiqueCategorySummaries();
  const collections = buildBoutiqueCollectionSummaries();
  const giftCards = buildBoutiqueGiftCardOverview();
  const stockMatrix = buildBoutiqueStockMatrix(branches, liveInventory, liveProducts);
  const capabilityMatrix = buildBoutiqueCapabilityMatrix(context.role);

  const enabledSections = sectionsResult.filter((section) => section.is_enabled);
  const publishedBrandSettings = brandResult.filter((row) => row.status === "published");

  return {
    actorRole: context.role,
    currentBranchId: context.branchId,
    currentBranchName: context.branchName,
    canApproveCatalogChanges: canApproveBoutiqueCatalogChanges(context.role),
    operationalCapabilities: BOUTIQUE_OPERATIONAL_CAPABILITIES,
    catalog,
    categories,
    collections,
    giftCards,
    branches,
    stockMatrix,
    capabilityMatrix,
    liveProducts,
    liveOrders,
    liveGiftRequests,
    liveVouchers,
    financialAccounts,
    governance: {
      publicRoute: "/products",
      catalogSourcePath: "src/lib/public/boutique-catalog.ts",
      heroImageUrl: BOUTIQUE_HERO_IMAGE,
      publicSectionCount: sectionsResult.length,
      enabledSectionCount: enabledSections.length,
      brandSettingCount: brandResult.length,
      publishedBrandSettingCount: publishedBrandSettings.length,
      conciergeStorageKey: "cradle_boutique_cart_v1",
      wishlistStorageKey: "cradle_boutique_wishlist_v1",
      ownerMarketingHref: "/owner/marketing",
      marketingStudioHref: "/marketing",
    },
    overview: {
      totalSkus: catalog.length,
      physicalSkus: catalog.filter((item) => !item.product.isGiftCertificate).length,
      giftOptionsCount: BOUTIQUE_GIFT_CARD_OPTIONS.length,
      activeCategoriesCount: BOUTIQUE_CATEGORIES.filter((cat) => cat.id !== "all").length,
      activeBranchesCount: branches.filter((branch) => branch.isActive).length,
    },
    notices: {
      branchLoadError,
      marketingLoadError,
    },
  };
}
