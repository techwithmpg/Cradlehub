'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { canApproveBoutiqueCatalogChanges, canManageBoutique } from '@/lib/auth/crm-permissions';
import {
  PaymentPartPayloadSchema,
  type FinancialPaymentMethod,
} from '@/lib/cash-flow/financial-contract';
import { revalidateOperationalBookingSurfaces } from '@/lib/bookings/revalidate-booking-surfaces';
import { cacheTags, invalidateTag } from '@/lib/cache/cache-tags';

function getManilaBusinessDate(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date());
}

type GenericRpcClient = {
  rpc: (
    fn: string,
    args: Record<string, unknown>
  ) => Promise<{ data: Record<string, unknown> | null; error: { message: string; code?: string } | null }>;
};

type DynamicSelectChain = {
  eq: (col: string, val: unknown) => DynamicSelectChain;
  in: (col: string, vals: unknown[]) => DynamicSelectChain;
  or: (expr: string) => DynamicSelectChain;
  order: (col: string, opts?: { ascending?: boolean }) => DynamicSelectChain;
  limit: (n: number) => Promise<{ data: unknown[] | null; error: { message: string } | null }>;
  maybeSingle: () => Promise<{ data: Record<string, unknown> | null; error: { message: string } | null }>;
};

type DynamicFromClient = {
  from: (table: string) => {
    select: (cols: string) => DynamicSelectChain;
  };
};

async function requireAuthenticatedBoutiqueStaff(): Promise<
  | {
      ok: true;
      supabase: Awaited<ReturnType<typeof createClient>>;
      staffId: string;
      staffName: string;
      role: string;
      branchId: string;
    }
  | { ok: false; error: string }
> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return { ok: false, error: 'AUTH_REQUIRED: Please sign in again to manage Boutique operations.' };
  }

  const { data: staff, error } = await supabase
    .from('staff')
    .select('id, full_name, system_role, branch_id, is_active')
    .eq('auth_user_id', user.id)
    .maybeSingle();

  if (error || !staff || staff.is_active === false) {
    return { ok: false, error: 'STAFF_UNAUTHORIZED: Active staff profile required.' };
  }

  if (!canManageBoutique(staff.system_role)) {
    return { ok: false, error: 'BOUTIQUE_ROLE_UNAUTHORIZED: Your role cannot access Boutique operations.' };
  }

  return {
    ok: true,
    supabase,
    staffId: staff.id,
    staffName: staff.full_name || 'Staff',
    role: staff.system_role,
    branchId: staff.branch_id,
  };
}

function revalidateBoutiqueSurfaces(branchId?: string) {
  invalidateTag(cacheTags.boutiqueCatalog);
  revalidatePath('/crm/boutique');
  revalidatePath('/crm/cash-flow');
  revalidatePath('/crm/today');
  revalidatePath('/owner/cash-flow');
  revalidatePath('/owner/reports');
  revalidatePath('/products');
  if (branchId) {
    revalidateOperationalBookingSurfaces(branchId);
  }
}

async function ensureCashDrawerOpen(
  supabase: Awaited<ReturnType<typeof createClient>>,
  branchId: string,
  payments: Array<{ paymentMethod: FinancialPaymentMethod; financialAccountId: string }>
): Promise<{ ok: true } | { ok: false; error: string }> {
  const cashParts = payments.filter((p) => p.paymentMethod === 'cash');
  if (cashParts.length === 0) return { ok: true };

  const client = supabase as unknown as DynamicFromClient;
  for (const part of cashParts) {
    const { data, error } = await client
      .from('cash_sessions')
      .select('id')
      .eq('branch_id', branchId)
      .eq('cash_drawer_account_id', part.financialAccountId)
      .eq('status', 'open')
      .maybeSingle();

    if (error) {
      return { ok: false, error: `CASH_SESSION_CHECK_FAILED: ${error.message}` };
    }
    if (!data) {
      return {
        ok: false,
        error: 'CASH_SESSION_REQUIRED: Open the branch cash drawer before recording cash Boutique sales.',
      };
    }
  }
  return { ok: true };
}

// ─── 1. OWNER-ONLY PRODUCT CATALOG UPSERT ─────────────────────────────────────
const UpsertProductSchema = z.object({
  sku: z.string().trim().min(2).max(64),
  name: z.string().trim().min(2).max(120),
  subtitle: z.string().trim().max(200).default(''),
  category: z.string().trim().min(2).max(64),
  skuType: z.enum(['retail', 'kit', 'voucher']),
  formatVolume: z.string().trim().max(80).default(''),
  retailPrice: z.number().nonnegative(),
  badge: z.string().trim().max(64).nullish(),
  trackInventory: z.boolean().default(true),
  isActive: z.boolean().default(true),
});

export async function upsertBoutiqueProductAction(input: z.infer<typeof UpsertProductSchema>) {
  const auth = await requireAuthenticatedBoutiqueStaff();
  if (!auth.ok) return { ok: false as const, error: auth.error };

  if (!canApproveBoutiqueCatalogChanges(auth.role)) {
    return {
      ok: false as const,
      error: 'OWNER_ONLY: Only an Owner account may create, edit, or deactivate Boutique catalog SKUs.',
    };
  }

  const parsed = UpsertProductSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false as const, error: parsed.error.issues[0]?.message ?? 'Invalid product payload.' };
  }

  const d = parsed.data;
  const rpc = auth.supabase as unknown as GenericRpcClient;
  const { data, error } = await rpc.rpc('crm_upsert_boutique_product_atomic', {
    p_sku: d.sku,
    p_name: d.name,
    p_subtitle: d.subtitle,
    p_category: d.category,
    p_sku_type: d.skuType,
    p_format_volume: d.formatVolume,
    p_retail_price: d.retailPrice,
    p_badge: d.badge ?? null,
    p_track_inventory: d.skuType === 'voucher' ? false : d.trackInventory,
    p_is_active: d.isActive,
  });

  if (error || !data) {
    return { ok: false as const, error: error?.message ?? 'Failed to save Boutique product.' };
  }

  revalidateBoutiqueSurfaces();
  return { ok: true as const, product: data.product };
}

// ─── 2. INVENTORY ADJUSTMENT & TRANSFER ──────────────────────────────────────
const AdjustStockSchema = z.object({
  branchId: z.guid(),
  sku: z.string().trim().min(1).max(64),
  delta: z.number().int().min(-5000).max(5000),
  movementType: z.enum(['opening_count', 'restock', 'adjustment']).default('adjustment'),
  reason: z.string().trim().max(200).optional().nullable(),
  idempotencyKey: z.string().trim().min(6).max(128).optional().nullable(),
  isAvailable: z.boolean().optional().nullable(),
});

export async function adjustBoutiqueStockAction(input: z.infer<typeof AdjustStockSchema>) {
  const auth = await requireAuthenticatedBoutiqueStaff();
  if (!auth.ok) return { ok: false as const, error: auth.error };

  const parsed = AdjustStockSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false as const, error: parsed.error.issues[0]?.message ?? 'Invalid stock adjustment.' };
  }

  const d = parsed.data;
  if (auth.role !== 'owner' && auth.branchId !== d.branchId) {
    return { ok: false as const, error: 'BRANCH_UNAUTHORIZED: You may only adjust stock for your branch.' };
  }

  const rpc = auth.supabase as unknown as GenericRpcClient;
  const { data, error } = await rpc.rpc('crm_adjust_boutique_stock_atomic', {
    p_branch_id: d.branchId,
    p_sku: d.sku,
    p_delta: d.delta,
    p_movement_type: d.movementType,
    p_reason: d.reason ?? null,
    p_idempotency_key: d.idempotencyKey ?? null,
    p_is_available: d.isAvailable ?? null,
  });

  if (error || !data) {
    return { ok: false as const, error: error?.message ?? 'Failed to update branch stock.' };
  }

  revalidateBoutiqueSurfaces(d.branchId);
  return {
    ok: true as const,
    onHand: Number(data.on_hand ?? 0),
    reserved: Number(data.reserved ?? 0),
    available: Number(data.available ?? 0),
    isAvailable: Boolean(data.is_available ?? true),
  };
}

const TransferStockSchema = z.object({
  fromBranchId: z.guid(),
  toBranchId: z.guid(),
  sku: z.string().trim().min(1).max(64),
  quantity: z.number().int().min(1).max(1000),
  reason: z.string().trim().max(200).optional().nullable(),
  idempotencyKey: z.string().trim().min(6).max(128).optional().nullable(),
});

export async function transferBoutiqueStockAction(input: z.infer<typeof TransferStockSchema>) {
  const auth = await requireAuthenticatedBoutiqueStaff();
  if (!auth.ok) return { ok: false as const, error: auth.error };

  const parsed = TransferStockSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false as const, error: parsed.error.issues[0]?.message ?? 'Invalid transfer request.' };
  }

  const d = parsed.data;
  const rpc = auth.supabase as unknown as GenericRpcClient;
  const { data, error } = await rpc.rpc('crm_transfer_boutique_stock_atomic', {
    p_from_branch_id: d.fromBranchId,
    p_to_branch_id: d.toBranchId,
    p_sku: d.sku,
    p_quantity: d.quantity,
    p_reason: d.reason ?? null,
    p_idempotency_key: d.idempotencyKey ?? null,
  });

  if (error || !data) {
    return { ok: false as const, error: error?.message ?? 'Failed to transfer stock.' };
  }

  revalidateBoutiqueSurfaces(d.fromBranchId);
  revalidateBoutiqueSurfaces(d.toBranchId);
  return {
    ok: true as const,
    fromOnHand: Number(data.from_on_hand ?? 0),
    toOnHand: Number(data.to_on_hand ?? 0),
  };
}

// ─── 3. STANDALONE RETAIL SALE / PICKUP SETTLEMENT ───────────────────────────
const RetailSaleItemSchema = z.object({
  sku: z.string().trim().min(1).max(64),
  quantity: z.number().int().min(1).max(100),
  optionKey: z.string().trim().max(64).nullish(),
});

const StandaloneRetailSaleSchema = z.object({
  branchId: z.guid(),
  idempotencyKey: z.string().trim().min(6).max(200),
  payments: z.array(PaymentPartPayloadSchema).default([]),
  items: z.array(RetailSaleItemSchema).default([]),
  boutiqueOrderId: z.guid().optional().nullable(),
  customerName: z.string().trim().max(120).optional().nullable(),
  customerPhone: z.string().trim().max(30).optional().nullable(),
  voucherCode: z.string().trim().max(40).optional().nullable(),
  businessDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  externalReference: z.string().trim().max(120).optional().nullable(),
  notes: z.string().trim().max(500).optional().nullable(),
});

export async function postStandaloneRetailSaleAction(input: z.infer<typeof StandaloneRetailSaleSchema>) {
  const auth = await requireAuthenticatedBoutiqueStaff();
  if (!auth.ok) return { ok: false as const, error: auth.error };

  const parsed = StandaloneRetailSaleSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false as const, error: parsed.error.issues[0]?.message ?? 'Invalid retail checkout payload.' };
  }

  const d = parsed.data;
  if (auth.role !== 'owner' && auth.branchId !== d.branchId) {
    return { ok: false as const, error: 'BRANCH_UNAUTHORIZED: Cannot settle sales for another branch.' };
  }

  const cashCheck = await ensureCashDrawerOpen(auth.supabase, d.branchId, d.payments);
  if (!cashCheck.ok) {
    return { ok: false as const, error: cashCheck.error };
  }

  const mergedItems = new Map<string, { sku: string; quantity: number; option_key: string | null }>();
  for (const item of d.items) {
    const key = `${item.sku}::${item.optionKey ?? ''}`;
    const prev = mergedItems.get(key);
    if (prev) prev.quantity += item.quantity;
    else mergedItems.set(key, { sku: item.sku, quantity: item.quantity, option_key: item.optionKey ?? null });
  }

  const businessDate = d.businessDate ?? getManilaBusinessDate();
  const rpc = auth.supabase as unknown as GenericRpcClient;
  const { data, error } = await rpc.rpc('crm_post_retail_sale_atomic', {
    p_branch_id: d.branchId,
    p_idempotency_key: d.idempotencyKey,
    p_payments: d.payments.map((p) => ({
      amount: p.amount,
      payment_method: p.paymentMethod,
      financial_account_id: p.financialAccountId,
      external_reference: p.externalReference ?? null,
    })),
    p_items: Array.from(mergedItems.values()),
    p_boutique_order_id: d.boutiqueOrderId ?? null,
    p_customer_name: d.customerName ?? null,
    p_customer_phone: d.customerPhone ?? null,
    p_voucher_code: d.voucherCode ?? null,
    p_business_date: businessDate,
    p_external_reference: d.externalReference ?? null,
    p_notes: d.notes ?? null,
  });

  if (error || !data) {
    return { ok: false as const, error: error?.message ?? 'Failed to record retail sale.' };
  }

  const { data: branchRow } = await auth.supabase
    .from('branches')
    .select('name')
    .eq('id', d.branchId)
    .maybeSingle();
  const branchName = branchRow?.name ?? 'Cradle Sanctuary';

  revalidateBoutiqueSurfaces(d.branchId);
  return {
    ok: true as const,
    sale: {
      boutiqueOrderId: String(data.boutique_order_id),
      orderNumber: String(data.order_number),
      transactionId: data.transaction_id ? String(data.transaction_id) : null,
      branchId: String(data.branch_id ?? d.branchId),
      branchName,
      businessDate: String(data.business_date ?? businessDate),
      subtotalAmount: Number(data.subtotal_amount ?? 0),
      voucherDiscountAmount: Number(data.voucher_discount_amount ?? 0),
      totalAmount: Number(data.total_amount ?? 0),
      customerName: String(data.customer_name ?? d.customerName ?? 'Walk-in Guest'),
      customerPhone: data.customer_phone ? String(data.customer_phone) : null,
      cashierName: auth.staffName,
      isIdempotentReplay: Boolean(data.is_idempotent_replay),
      items: Array.isArray(data.items)
        ? (data.items as Array<{ product_name: string; quantity: number; line_total: number }>)
        : [],
      movements: Array.isArray(data.movements)
        ? (data.movements as Array<{
            payment_method: string;
            amount: number;
            external_reference?: string | null;
          }>)
        : [],
    },
  };
}

// ─── 4. ORDER STATUS / CANCEL / REFUND ───────────────────────────────────────
export async function markBoutiqueOrderReadyAction(orderId: string) {
  const auth = await requireAuthenticatedBoutiqueStaff();
  if (!auth.ok) return { ok: false as const, error: auth.error };

  const rpc = auth.supabase as unknown as GenericRpcClient;
  const { error } = await rpc.rpc('crm_mark_boutique_order_ready_atomic', {
    p_order_id: orderId,
  });
  if (error) return { ok: false as const, error: error.message };

  revalidateBoutiqueSurfaces();
  return { ok: true as const };
}

export async function cancelBoutiqueOrderAction(orderId: string, reason?: string) {
  const auth = await requireAuthenticatedBoutiqueStaff();
  if (!auth.ok) return { ok: false as const, error: auth.error };

  const rpc = auth.supabase as unknown as GenericRpcClient;
  const { error } = await rpc.rpc('crm_cancel_boutique_order_atomic', {
    p_order_id: orderId,
    p_reason: reason?.trim() || null,
  });
  if (error) return { ok: false as const, error: error.message };

  revalidateBoutiqueSurfaces();
  return { ok: true as const };
}

export async function refundBoutiqueOrderAction(input: {
  orderId: string;
  idempotencyKey: string;
  reason?: string;
}) {
  const auth = await requireAuthenticatedBoutiqueStaff();
  if (!auth.ok) return { ok: false as const, error: auth.error };

  const rpc = auth.supabase as unknown as GenericRpcClient;
  const { data, error } = await rpc.rpc('crm_refund_boutique_order_atomic', {
    p_order_id: input.orderId,
    p_idempotency_key: input.idempotencyKey,
    p_reason: input.reason?.trim() || null,
    p_business_date: getManilaBusinessDate(),
  });
  if (error) return { ok: false as const, error: error.message };

  revalidateBoutiqueSurfaces();
  return {
    ok: true as const,
    refundTransactionId: data?.refund_transaction_id ? String(data.refund_transaction_id) : null,
  };
}

// ─── 5. GIFT VOUCHERS ────────────────────────────────────────────────────────
const IssueGiftVoucherSchema = z.object({
  branchId: z.guid(),
  optionKey: z.string().trim().min(1).max(64),
  recipientName: z.string().trim().max(120).optional().nullable(),
  purchaserName: z.string().trim().max(120).optional().nullable(),
  payments: z.array(PaymentPartPayloadSchema).min(1),
  idempotencyKey: z.string().trim().min(6).max(200),
  businessDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  notes: z.string().trim().max(300).optional().nullable(),
  requestOrderId: z.guid().optional().nullable(),
});

export async function issueGiftVoucherAction(input: z.infer<typeof IssueGiftVoucherSchema>) {
  const auth = await requireAuthenticatedBoutiqueStaff();
  if (!auth.ok) return { ok: false as const, error: auth.error };

  const parsed = IssueGiftVoucherSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false as const, error: parsed.error.issues[0]?.message ?? 'Invalid voucher issuance payload.' };
  }

  const d = parsed.data;
  if (auth.role !== 'owner' && auth.branchId !== d.branchId) {
    return { ok: false as const, error: 'BRANCH_UNAUTHORIZED' };
  }

  const cashCheck = await ensureCashDrawerOpen(auth.supabase, d.branchId, d.payments);
  if (!cashCheck.ok) return { ok: false as const, error: cashCheck.error };

  const rpc = auth.supabase as unknown as GenericRpcClient;
  const { data, error } = await rpc.rpc('crm_issue_gift_voucher_atomic', {
    p_branch_id: d.branchId,
    p_option_key: d.optionKey,
    p_recipient_name: d.recipientName ?? null,
    p_purchaser_name: d.purchaserName ?? null,
    p_payments: d.payments.map((p) => ({
      amount: p.amount,
      payment_method: p.paymentMethod,
      financial_account_id: p.financialAccountId,
      external_reference: p.externalReference ?? null,
    })),
    p_idempotency_key: d.idempotencyKey,
    p_business_date: d.businessDate ?? getManilaBusinessDate(),
    p_notes: d.notes ?? null,
    p_request_order_id: d.requestOrderId ?? null,
  });

  if (error || !data) {
    return { ok: false as const, error: error?.message ?? 'Failed to issue gift voucher.' };
  }

  revalidateBoutiqueSurfaces(d.branchId);
  return {
    ok: true as const,
    voucherCode: String(data.voucher_code),
    initialAmount: Number(data.initial_amount ?? 0),
    deliveryFormat: data.delivery_format ? String(data.delivery_format) : null,
    transactionId: data.transaction_id ? String(data.transaction_id) : null,
    requestOrderId: data.request_order_id ? String(data.request_order_id) : d.requestOrderId ?? null,
  };
}

export async function lookupGiftVoucherAction(voucherCode: string) {
  const auth = await requireAuthenticatedBoutiqueStaff();
  if (!auth.ok) return { ok: false as const, error: auth.error };

  const clean = voucherCode.trim().toUpperCase();
  if (!clean) return { ok: false as const, error: 'Enter a voucher code.' };

  const client = auth.supabase as unknown as DynamicFromClient;
  const { data, error } = await client
    .from('boutique_gift_vouchers')
    .select('id, voucher_code, option_key, remaining_balance, initial_amount, status, recipient_name, expires_at')
    .eq('voucher_code', clean)
    .maybeSingle();

  if (error) return { ok: false as const, error: error.message };
  if (!data) return { ok: false as const, error: 'Gift voucher code not found.' };

  return {
    ok: true as const,
    voucher: {
      id: String(data.id),
      voucherCode: String(data.voucher_code),
      optionKey: String(data.option_key),
      initialAmount: Number(data.initial_amount ?? 0),
      remainingBalance: Number(data.remaining_balance ?? 0),
      status: String(data.status),
      recipientName: data.recipient_name ? String(data.recipient_name) : null,
      expiresAt: data.expires_at ? String(data.expires_at) : null,
    },
  };
}

// ─── 6. ONLINE PICKUP ORDER LOOKUP (FOR CHECKOUT & RECEPTION) ───────────────
export type LookedUpBoutiquePickupOrder = {
  id: string;
  orderNumber: string;
  branchId: string;
  source: string;
  customerName: string;
  customerPhone: string | null;
  status: string;
  paymentStatus: string;
  totalAmount: number;
  reservedUntil: string | null;
  createdAt: string;
  items: Array<{
    sku: string;
    productName: string;
    skuType: string;
    quantity: number;
    unitPrice: number;
    lineTotal: number;
  }>;
};

export async function lookupBoutiquePickupOrdersAction(input: {
  branchId: string;
  query?: string;
}): Promise<{ ok: true; orders: LookedUpBoutiquePickupOrder[] } | { ok: false; error: string }> {
  const auth = await requireAuthenticatedBoutiqueStaff();
  if (!auth.ok) return { ok: false, error: auth.error };

  if (!z.guid().safeParse(input.branchId).success) {
    return { ok: false, error: 'Valid branchId required.' };
  }
  if (auth.role !== 'owner' && auth.branchId !== input.branchId) {
    return { ok: false, error: 'BRANCH_UNAUTHORIZED' };
  }

  const rpc = auth.supabase as unknown as GenericRpcClient;
  try {
    await rpc.rpc('boutique_release_expired_orders', { p_branch_id: input.branchId });
  } catch {
    // Non-fatal
  }

  const client = auth.supabase as unknown as DynamicFromClient;
  let q = client
    .from('boutique_orders')
    .select(
      'id, order_number, branch_id, source, customer_name, customer_phone, status, payment_status, total_amount, reserved_until, created_at, boutique_order_items(sku, product_name, sku_type, quantity, unit_price, line_total)'
    )
    .eq('branch_id', input.branchId)
    .in('status', ['pending_pickup', 'ready_for_pickup', 'completed']);

  const search = input.query?.trim();
  if (search) {
    const clean = search.replace(/[%_,()]/g, '');
    const digits = clean.replace(/\D/g, '');
    if (digits.length >= 4) {
      q = q.or(
        `order_number.ilike.%${clean}%,customer_name.ilike.%${clean}%,normalized_phone.ilike.%${digits}%`
      );
    } else {
      q = q.or(`order_number.ilike.%${clean}%,customer_name.ilike.%${clean}%`);
    }
  }

  const { data, error } = await q.order('created_at', { ascending: false }).limit(25);
  if (error) return { ok: false, error: error.message };

  const orders: LookedUpBoutiquePickupOrder[] = ((data ?? []) as Array<Record<string, unknown>>)
    .filter((row) => String(row.source) !== 'public_gift_request')
    .map((row) => {
    const rawItems = Array.isArray(row.boutique_order_items)
      ? (row.boutique_order_items as Array<Record<string, unknown>>)
      : [];
    return {
      id: String(row.id),
      orderNumber: String(row.order_number),
      branchId: String(row.branch_id),
      source: String(row.source),
      customerName: String(row.customer_name || 'Walk-in Guest'),
      customerPhone: row.customer_phone ? String(row.customer_phone) : null,
      status: String(row.status),
      paymentStatus: String(row.payment_status),
      totalAmount: Number(row.total_amount ?? 0),
      reservedUntil: row.reserved_until ? String(row.reserved_until) : null,
      createdAt: String(row.created_at),
      items: rawItems.map((it) => ({
        sku: String(it.sku),
        productName: String(it.product_name),
        skuType: String(it.sku_type),
        quantity: Number(it.quantity ?? 0),
        unitPrice: Number(it.unit_price ?? 0),
        lineTotal: Number(it.line_total ?? 0),
      })),
    };
  });

  return { ok: true, orders };
}

export type BoutiqueCheckoutCatalogItem = {
  sku: string;
  name: string;
  category: string;
  retailPrice: number;
  availableQty: number;
  isAvailable: boolean;
};

export async function loadBoutiqueCheckoutCatalogAction(branchId: string): Promise<
  | { ok: true; items: BoutiqueCheckoutCatalogItem[] }
  | { ok: false; error: string }
> {
  const auth = await requireAuthenticatedBoutiqueStaff();
  if (!auth.ok) return { ok: false, error: auth.error };
  if (!z.guid().safeParse(branchId).success) {
    return { ok: false, error: 'Valid branchId required.' };
  }

  const client = auth.supabase as unknown as {
    rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<unknown>;
    from: (table: string) => {
      select: (cols: string) => {
        eq: (col: string, val: unknown) => PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>;
      };
    };
  };

  try {
    await client.rpc('boutique_release_expired_orders', { p_branch_id: branchId });
  } catch {
    // Non-fatal
  }

  try {
    const [prodRes, invRes] = await Promise.all([
      client.from('boutique_products').select('sku, name, category, retail_price, sku_type, track_inventory, is_active').eq('is_active', true),
      client.from('boutique_branch_inventory').select('sku, is_available, on_hand, reserved').eq('branch_id', branchId),
    ]);

    const invMap = new Map<string, { availableQty: number; isAvailable: boolean }>();
    for (const row of (invRes.data ?? []) as Array<Record<string, unknown>>) {
      const onHand = Number(row.on_hand ?? 0);
      const reserved = Number(row.reserved ?? 0);
      invMap.set(String(row.sku), {
        availableQty: Math.max(0, onHand - reserved),
        isAvailable: row.is_available !== false,
      });
    }

    const items: BoutiqueCheckoutCatalogItem[] = ((prodRes.data ?? []) as Array<Record<string, unknown>>)
      .filter((p) => p.sku_type !== 'voucher' && p.track_inventory !== false)
      .map((p) => {
        const sku = String(p.sku);
        const inv = invMap.get(sku);
        return {
          sku,
          name: String(p.name),
          category: String(p.category ?? 'Oils'),
          retailPrice: Number(p.retail_price ?? 0),
          availableQty: inv?.availableQty ?? 0,
          isAvailable: inv?.isAvailable ?? true,
        };
      });

    return { ok: true, items };
  } catch (err: unknown) {
    return { ok: false, error: err instanceof Error ? err.message : 'Unable to load Boutique catalog.' };
  }
}
