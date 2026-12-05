import "server-only";

import { cache } from "react";
import { unstable_cache } from "next/cache";
import { cacheTags } from "@/lib/cache/cache-tags";
import { isRenderableManagedSiteImageUrl } from "@/lib/marketing/website-images-inventory";
import {
  BOUTIQUE_COLLECTIONS,
  BOUTIQUE_GIFT_CARD_OPTIONS,
  BOUTIQUE_HERO_IMAGE,
  BOUTIQUE_PRODUCTS,
  formatPhp,
  type BoutiqueCategoryId,
  type BoutiqueCollection,
  type BoutiqueProduct,
} from "@/lib/public/boutique-catalog";

export type DbBoutiqueProductRow = {
  sku: string;
  name: string;
  subtitle?: string | null;
  category?: string | null;
  sku_type?: string | null;
  format_volume?: string | null;
  retail_price: number | string;
  badge?: string | null;
  image_url?: string | null;
  is_active: boolean;
  storefront_order?: number | null;
};
import { resolveHybridImage } from "@/lib/public/public-image-resolver";
import { isPublicReadTransportFailure } from "@/lib/public/public-read-error";
import { publicAssetExistsOnServer } from "@/lib/public/server-image-assets";
import { createAdminClient } from "@/lib/supabase/admin";
import type { PublicSiteAssetRow, PublicSiteSectionRow } from "@/lib/queries/public-site";

export const BOUTIQUE_HERO_SECTION_KEY = "boutique";
export const BOUTIQUE_PRODUCT_ASSET_SECTION_KEY = "boutique_product";
export const BOUTIQUE_COLLECTION_ASSET_SECTION_KEY = "boutique_collection";

export type ResolvedBoutiqueCatalog = {
  heroImage: string;
  heroAlt: string;
  products: BoutiqueProduct[];
  collections: BoutiqueCollection[];
};

function metadataObject(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function isRenderableOrFallback(url: string): boolean {
  if (!isRenderableManagedSiteImageUrl(url)) return false;
  return publicAssetExistsOnServer(url);
}

/**
 * Pure transformer that applies optional database/Storage overrides from
 * `public_site_sections` (`section_key = "boutique"`) and `public_site_assets`
 * (`section_key IN ("boutique_product", "boutique_collection")`) onto the
 * canonical Boutique catalog without altering product IDs, prices, or stock rules.
 */
function mapDbCategory(raw?: string | null, skuType?: string | null): Exclude<BoutiqueCategoryId, "all"> {
  if (skuType === "voucher") return "gift-cards";
  if (skuType === "kit") return "wellness-kits";
  const normalized = (raw ?? "").trim().toLowerCase();
  if (normalized.includes("spray") || normalized.includes("mist")) return "sprays";
  if (normalized.includes("gift")) return "gift-cards";
  if (normalized.includes("kit") || normalized.includes("duo") || normalized.includes("set")) return "wellness-kits";
  return "oils";
}

export function resolveBoutiqueCatalog(input: {
  heroSection?: PublicSiteSectionRow | null;
  assets?: readonly PublicSiteAssetRow[];
  dbProducts?: readonly DbBoutiqueProductRow[];
  verifyAssets?: boolean;
}): ResolvedBoutiqueCatalog {
  const verify = input.verifyAssets ?? true;
  const check = (url: string) =>
    isRenderableManagedSiteImageUrl(url) && (!verify || publicAssetExistsOnServer(url));

  const heroMeta = metadataObject(input.heroSection?.metadata);
  const heroAlt =
    typeof heroMeta.imageAltText === "string" && heroMeta.imageAltText.trim().length > 0
      ? heroMeta.imageAltText.trim()
      : "Cradle Boutique botanical massage oils and glowing lantern";

  const { url: heroImage } = resolveHybridImage(
    [{ value: input.heroSection?.image_url, tier: "database" }],
    BOUTIQUE_HERO_IMAGE,
    check
  );

  const productAssetById = new Map<string, PublicSiteAssetRow>();
  const collectionAssetById = new Map<string, PublicSiteAssetRow>();

  for (const asset of input.assets ?? []) {
    if (!asset.is_enabled) continue;
    const meta = metadataObject(asset.metadata);
    if (asset.section_key === BOUTIQUE_PRODUCT_ASSET_SECTION_KEY && typeof meta.productId === "string") {
      productAssetById.set(meta.productId.trim(), asset);
    } else if (
      asset.section_key === BOUTIQUE_COLLECTION_ASSET_SECTION_KEY &&
      typeof meta.collectionId === "string"
    ) {
      collectionAssetById.set(meta.collectionId.trim(), asset);
    }
  }

  const dbBySku = new Map<string, DbBoutiqueProductRow>();
  for (const row of input.dbProducts ?? []) {
    if (row?.sku) dbBySku.set(row.sku, row);
  }

  const seenSkus = new Set<string>();
  const products: BoutiqueProduct[] = [];

  for (const base of BOUTIQUE_PRODUCTS) {
    seenSkus.add(base.id);
    const dbRow = dbBySku.get(base.id);
    if (dbRow && dbRow.is_active === false) {
      continue;
    }
    const asset = productAssetById.get(base.id);
    const { url: image } = resolveHybridImage(
      [
        { value: asset?.image_url, tier: "database" },
        { value: dbRow?.image_url ?? undefined, tier: "database" },
      ],
      base.image,
      check
    );
    const imageAlt =
      asset?.alt_text && asset.alt_text.trim().length > 0 ? asset.alt_text.trim() : base.imageAlt;
    if (!dbRow) {
      products.push({ ...base, image, imageAlt });
      continue;
    }
    const priceNum = Number(dbRow.retail_price);
    const resolvedPrice = Number.isFinite(priceNum) && priceNum >= 0 ? priceNum : base.price;
    const isVoucher = dbRow.sku_type === "voucher" || Boolean(base.isGiftCertificate);
    products.push({
      ...base,
      name: dbRow.name?.trim() || base.name,
      subtitle: dbRow.subtitle?.trim() || base.subtitle,
      category: mapDbCategory(dbRow.category, dbRow.sku_type),
      price: resolvedPrice,
      priceLabel: isVoucher ? `From ${formatPhp(resolvedPrice)}` : formatPhp(resolvedPrice),
      badge: dbRow.badge === undefined ? base.badge : dbRow.badge || undefined,
      sizeOrVolume: dbRow.format_volume?.trim() || base.sizeOrVolume,
      image,
      imageAlt,
    });
  }

  for (const dbRow of input.dbProducts ?? []) {
    if (!dbRow?.sku || seenSkus.has(dbRow.sku) || dbRow.is_active === false) continue;
    seenSkus.add(dbRow.sku);
    const asset = productAssetById.get(dbRow.sku);
    const { url: image } = resolveHybridImage(
      [
        { value: asset?.image_url, tier: "database" },
        { value: dbRow.image_url ?? undefined, tier: "database" },
      ],
      BOUTIQUE_HERO_IMAGE,
      check
    );
    const priceNum = Number(dbRow.retail_price);
    const resolvedPrice = Number.isFinite(priceNum) && priceNum >= 0 ? priceNum : 0;
    const isVoucher = dbRow.sku_type === "voucher";
    products.push({
      id: dbRow.sku,
      slug: dbRow.sku,
      name: dbRow.name,
      subtitle: dbRow.subtitle?.trim() || dbRow.category?.trim() || "Boutique Essential",
      description: dbRow.subtitle?.trim() || "Prepared fresh for in-spa pickup at our Bacolod sanctuaries.",
      category: mapDbCategory(dbRow.category, dbRow.sku_type),
      price: resolvedPrice,
      priceLabel: isVoucher ? `From ${formatPhp(resolvedPrice)}` : formatPhp(resolvedPrice),
      badge: dbRow.badge || undefined,
      image,
      imageAlt: asset?.alt_text?.trim() || dbRow.name,
      sizeOrVolume: dbRow.format_volume?.trim() || "In-Spa Edition",
      isGiftCertificate: isVoucher,
      giftOptions: isVoucher ? BOUTIQUE_GIFT_CARD_OPTIONS : undefined,
      inSpaNote: "Available for in-spa pickup or front-desk reservation.",
    });
  }

  const collections = BOUTIQUE_COLLECTIONS.map((collection) => {
    const asset = collectionAssetById.get(collection.id);
    const { url: image } = resolveHybridImage(
      [{ value: asset?.image_url, tier: "database" }],
      collection.image,
      check
    );
    const imageAlt =
      asset?.alt_text && asset.alt_text.trim().length > 0
        ? asset.alt_text.trim()
        : collection.imageAlt;
    return { ...collection, image, imageAlt };
  });

  return { heroImage, heroAlt, products, collections };
}

function isMissingBoutiqueSiteTableError(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    (lower.includes("public_site_sections") ||
      lower.includes("public_site_assets") ||
      lower.includes("boutique_products")) &&
    (lower.includes("does not exist") ||
      lower.includes("schema cache") ||
      lower.includes("could not find"))
  );
}

const _getPublicBoutiqueCatalogUncached = unstable_cache(
  async (): Promise<ResolvedBoutiqueCatalog> => {
    if (!process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() || !process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()) {
      return resolveBoutiqueCatalog({ verifyAssets: true });
    }
    const supabase = createAdminClient();
    const dbClient = supabase as unknown as {
      from: (table: string) => {
        select: (cols: string) => {
          order: (col: string, opts?: { ascending?: boolean }) => Promise<{
            data: DbBoutiqueProductRow[] | null;
            error: { message: string } | null;
          }>;
        };
      };
    };
    const [sectionRes, assetsRes, dbProductsRes] = await Promise.all([
      supabase
        .from("public_site_sections")
        .select(
          "id, section_key, title, subtitle, body, cta_label, cta_href, image_url, secondary_image_url, sort_order, is_enabled, metadata, created_at, updated_at"
        )
        .eq("section_key", BOUTIQUE_HERO_SECTION_KEY)
        .eq("is_enabled", true)
        .maybeSingle(),
      supabase
        .from("public_site_assets")
        .select(
          "id, section_key, title, alt_text, image_url, link_href, sort_order, is_enabled, metadata, created_at, updated_at"
        )
        .in("section_key", [
          BOUTIQUE_PRODUCT_ASSET_SECTION_KEY,
          BOUTIQUE_COLLECTION_ASSET_SECTION_KEY,
        ])
        .eq("is_enabled", true)
        .order("sort_order")
        .order("created_at"),
      dbClient
        .from("boutique_products")
        .select(
          "sku, name, subtitle, category, sku_type, format_volume, retail_price, badge, image_url, is_active, storefront_order"
        )
        .order("storefront_order", { ascending: true }),
    ]);

    const heroSection =
      sectionRes.error && isMissingBoutiqueSiteTableError(sectionRes.error.message)
        ? null
        : sectionRes.error
          ? (() => {
              throw new Error(sectionRes.error.message);
            })()
          : sectionRes.data ?? null;

    const assets =
      assetsRes.error && isMissingBoutiqueSiteTableError(assetsRes.error.message)
        ? []
        : assetsRes.error
          ? (() => {
              throw new Error(assetsRes.error.message);
            })()
          : assetsRes.data ?? [];

    const dbProducts =
      dbProductsRes.error && isMissingBoutiqueSiteTableError(dbProductsRes.error.message)
        ? []
        : dbProductsRes.error
          ? []
          : dbProductsRes.data ?? [];

    return resolveBoutiqueCatalog({
      heroSection,
      assets,
      dbProducts,
      verifyAssets: isRenderableOrFallback(BOUTIQUE_HERO_IMAGE),
    });
  },
  ["public-boutique-catalog"],
  {
    tags: [cacheTags.boutiqueCatalog, cacheTags.publicSiteSections],
    revalidate: 300,
  }
);

/** Cached public Boutique catalog reader with deterministic fallback on offline transport failures. */
export const getPublicBoutiqueCatalogCached = cache(async (): Promise<ResolvedBoutiqueCatalog> => {
  try {
    return await _getPublicBoutiqueCatalogUncached();
  } catch (error) {
    if (!isPublicReadTransportFailure(error)) throw error;
    return resolveBoutiqueCatalog({ verifyAssets: true });
  }
});
