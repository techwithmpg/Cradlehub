import 'server-only';
import { DiscountReceiptSchema } from './discount-contract';

import {
  PostOrderPaymentPayloadSchema,
  type PostOrderPaymentPayload,
  type PostOrderPaymentResult,
} from './financial-contract';

export interface CombinedBoutiquePayableItem {
  id: string;
  description: string;
  amount: number;
  chargeType: string;
}

export type RecordOrderPaymentResult =
  | {
      ok: true;
      data: PostOrderPaymentResult & {
        payableItems?: CombinedBoutiquePayableItem[];
      };
    }
  | { ok: false; error: string; code?: string };

export interface PostOrderPaymentWithBoutiquePayload extends PostOrderPaymentPayload {
  retailItems?: Array<{ sku: string; quantity: number }>;
  attachedBoutiqueOrderId?: string | null;
}

interface SupabaseRpcClient {
  rpc: (
    fn:
      | 'post_order_payment_atomic'
      | 'post_order_payment_with_discounts_atomic'
      | 'post_order_payment_with_boutique_atomic',
    args: Record<string, unknown>
  ) => Promise<{ data: unknown; error: { message: string; code?: string } | null }>;
}

function normalizePostOrderPaymentRpcResult(
  raw: Record<string, unknown>
): PostOrderPaymentResult & { payableItems?: CombinedBoutiquePayableItem[] } {
  const receipt = DiscountReceiptSchema.safeParse(raw.discount_receipt);
  const rawPayableItems = Array.isArray(raw.payable_items)
    ? (raw.payable_items as Array<Record<string, unknown>>).map((it) => ({
        id: String(it.id),
        description: String(it.description),
        amount: Number(it.amount),
        chargeType: String(it.charge_type ?? 'service'),
      }))
    : undefined;

  return {
    ...(receipt.success ? { discountReceipt: receipt.data } : {}),
    ...(rawPayableItems ? { payableItems: rawPayableItems } : {}),
    success: Boolean(raw.success),
    isIdempotentReplay: Boolean(raw.is_idempotent_replay),
    transactionId:
      typeof raw.transaction_id === 'string' && raw.transaction_id.trim() !== ''
        ? raw.transaction_id.trim()
        : '',
    orderId: String(raw.order_id),
    branchId: String(raw.branch_id),
    businessDate: String(raw.business_date),
    totalPaid: Number(raw.total_paid),
    totalPayable: Number(raw.total_payable),
    netAllocated: Number(raw.net_allocated),
    remainingBalance: Number(raw.remaining_balance),
    paymentState: raw.payment_state as PostOrderPaymentResult['paymentState'],
    movements: Array.isArray(raw.movements)
      ? raw.movements.map((m: Record<string, unknown>) => ({
          id: String(m.id),
          financialAccountId: String(m.financial_account_id),
          amount: Number(m.amount),
          paymentMethod: m.payment_method as PostOrderPaymentResult['movements'][number]['paymentMethod'],
          externalReference: m.external_reference ? String(m.external_reference) : null,
        }))
      : [],
    allocations: Array.isArray(raw.allocations)
      ? raw.allocations.map((a: Record<string, unknown>) => ({
          id: String(a.id),
          financialAccountMovementId: String(a.financial_account_movement_id),
          payableItemId: a.payable_item_id ? String(a.payable_item_id) : null,
          amount: Number(a.amount),
        }))
      : [],
  };
}

/**
 * Server-authoritative adapter for posting customer order payments atomically.
 * Validates payload schema, marshals payment tenders and allocation parts,
 * and calls public.post_order_payment_atomic RPC.
 */
export async function recordOrderPayment(
  client: unknown,
  payload: PostOrderPaymentPayload
): Promise<RecordOrderPaymentResult> {
  const parsed = PostOrderPaymentPayloadSchema.safeParse(payload);
  if (!parsed.success) {
    const errorMsg = parsed.error.issues.map((i) => i.message).join('; ');
    return { ok: false, error: `VALIDATION_FAILED: ${errorMsg}` };
  }

  const data = parsed.data;
  if (data.discount && process.env.CRADLEHUB_DISCOUNTS_ENABLED !== 'true') {
    return { ok: false, error: 'DISCOUNT_RELEASE_PENDING: Discount checkout is awaiting backend release.' };
  }

  const paymentsJson = data.payments.map((p) => ({
    amount: p.amount,
    payment_method: p.paymentMethod,
    financial_account_id: p.financialAccountId,
    external_reference: p.externalReference ?? null,
  }));

  const allocationsJson =
    data.allocations && data.allocations.length > 0
      ? data.allocations.map((a) => ({
          payable_item_id: a.payableItemId,
          amount: a.amount,
        }))
      : null;

  const { data: rpcData, error } = await (client as SupabaseRpcClient).rpc(
    data.discount ? 'post_order_payment_with_discounts_atomic' : 'post_order_payment_atomic',
    {
      p_order_id: data.orderId,
      p_idempotency_key: data.idempotencyKey,
      p_payments: paymentsJson,
      p_allocations: allocationsJson,
      p_business_date: data.businessDate ?? null,
      p_external_reference: data.externalReference ?? null,
      p_notes: data.notes ?? null,
      ...(data.discount ? { p_selections: data.discount.selections, p_quote_version: data.discount.quoteVersion } : {}),
    }
  );

  if (error) {
    return { ok: false, error: error.message, code: error.code };
  }

  if (!rpcData || typeof rpcData !== 'object') {
    return { ok: false, error: 'PAYMENT_RPC_NO_DATA: RPC returned empty or invalid response' };
  }

  return { ok: true, data: normalizePostOrderPaymentRpcResult(rpcData as Record<string, unknown>) };
}

/**
 * Server-authoritative adapter for combined Spa Service + Boutique Retail checkout
 * inside a single atomic database transaction.
 */
export async function recordOrderPaymentWithBoutique(
  client: unknown,
  payload: PostOrderPaymentWithBoutiquePayload
): Promise<RecordOrderPaymentResult> {
  const parsed = PostOrderPaymentPayloadSchema.safeParse(payload);
  if (!parsed.success) {
    const errorMsg = parsed.error.issues.map((i) => i.message).join('; ');
    return { ok: false, error: `VALIDATION_FAILED: ${errorMsg}` };
  }

  const data = parsed.data;
  if (data.discount && process.env.CRADLEHUB_DISCOUNTS_ENABLED !== 'true') {
    return { ok: false, error: 'DISCOUNT_RELEASE_PENDING: Discount checkout is awaiting backend release.' };
  }

  const paymentsJson = data.payments.map((p) => ({
    amount: p.amount,
    payment_method: p.paymentMethod,
    financial_account_id: p.financialAccountId,
    external_reference: p.externalReference ?? null,
  }));

  const retailItems = (payload.retailItems ?? [])
    .filter((i) => i.sku.trim().length > 0 && Number.isInteger(i.quantity) && i.quantity > 0)
    .map((i) => ({ sku: i.sku.trim(), quantity: i.quantity }));

  const { data: rpcData, error } = await (client as SupabaseRpcClient).rpc(
    'post_order_payment_with_boutique_atomic',
    {
      p_order_id: data.orderId,
      p_idempotency_key: data.idempotencyKey,
      p_payments: paymentsJson,
      p_retail_items: retailItems,
      p_attached_boutique_order_id: payload.attachedBoutiqueOrderId ?? null,
      p_discount_selections: data.discount ? data.discount.selections : null,
      p_discount_quote_version: data.discount ? data.discount.quoteVersion : null,
      p_business_date: data.businessDate ?? null,
      p_external_reference: data.externalReference ?? null,
      p_notes: data.notes ?? null,
    }
  );

  if (error) {
    return { ok: false, error: error.message, code: error.code };
  }

  if (!rpcData || typeof rpcData !== 'object') {
    return { ok: false, error: 'PAYMENT_RPC_NO_DATA: RPC returned empty or invalid response' };
  }

  return { ok: true, data: normalizePostOrderPaymentRpcResult(rpcData as Record<string, unknown>) };
}
