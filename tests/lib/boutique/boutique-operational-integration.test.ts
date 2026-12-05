import { describe, expect, it, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const apiMocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  from: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    rpc: apiMocks.rpc,
    from: apiMocks.from,
  }),
}));

import { POST as submitPublicBoutiqueOrder } from "@/app/api/public/boutique-orders/route";
import { POST as submitPublicGiftRequest } from "@/app/api/public/gift-requests/route";
import { recordOrderPaymentWithBoutique } from "@/lib/cash-flow/payment-writer";

describe("Boutique operational integration contracts", () => {
  beforeEach(() => {
    apiMocks.rpc.mockReset();
    apiMocks.from.mockReset();
  });

  it("validates public Boutique pickup orders, merges duplicate SKUs, and persists via atomic RPC", async () => {
    apiMocks.rpc.mockResolvedValue({
      data: {
        ok: true,
        is_idempotent_replay: false,
        order_id: "55555555-5555-4555-8555-555555555555",
        order_number: "CRD-BTQ-20261204-ABC123",
        branch_id: "11111111-1111-4111-8111-111111111111",
        branch_name: "Main Spa · Lacson",
        status: "pending_pickup",
        payment_status: "unpaid",
        total_amount: 900,
        reserved_until: "2026-12-06T12:00:00Z",
        items: [],
      },
      error: null,
    });

    const req = new NextRequest("http://localhost:3000/api/public/boutique-orders", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        branchId: "11111111-1111-4111-8111-111111111111",
        customerName: "Clarisse Mendoza",
        customerPhone: "0917 555 0199",
        idempotencyKey: "pub_order_retry_key_001",
        items: [
          { sku: "ginger-oil", quantity: 1 },
          { sku: "ginger-oil", quantity: 2 },
        ],
      }),
    });

    const res = await submitPublicBoutiqueOrder(req);
    const json = (await res.json()) as Record<string, unknown>;

    expect(res.status).toBe(200);
    expect(json.ok).toBe(true);
    expect((json.order as Record<string, unknown>).orderNumber).toBe("CRD-BTQ-20261204-ABC123");
    expect(apiMocks.rpc).toHaveBeenCalledWith("public_create_boutique_order_atomic", {
      p_branch_id: "11111111-1111-4111-8111-111111111111",
      p_items: [{ sku: "ginger-oil", quantity: 3, option_key: null }],
      p_customer_name: "Clarisse Mendoza",
      p_customer_phone: "0917 555 0199",
      p_notes: null,
      p_idempotency_key: "pub_order_retry_key_001",
      p_hold_hours: 48,
    });
  });

  it("maps branch INSUFFICIENT_STOCK conflicts cleanly on public pickup submission", async () => {
    apiMocks.rpc.mockResolvedValue({
      data: null,
      error: { message: "INSUFFICIENT_STOCK: Only 1 left of Ginger Oil at Main Spa · Lacson." },
    });

    const req = new NextRequest("http://localhost:3000/api/public/boutique-orders", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        branchId: "11111111-1111-4111-8111-111111111111",
        customerName: "Clarisse Mendoza",
        customerPhone: "0917 555 0199",
        idempotencyKey: "pub_order_retry_key_002",
        items: [{ sku: "ginger-oil", quantity: 5 }],
      }),
    });

    const res = await submitPublicBoutiqueOrder(req);
    const json = (await res.json()) as { ok: boolean; error: string };
    expect(res.status).toBe(409);
    expect(json.ok).toBe(false);
    expect(json.error).toContain("Only 1 left of Ginger Oil");
  });

  it("marshals combined spa + Boutique payload atomically through post_order_payment_with_boutique_atomic", async () => {
    const rpcClient = {
      rpc: vi.fn().mockResolvedValue({
        data: {
          success: true,
          is_idempotent_replay: false,
          transaction_id: "88888888-8888-4888-8888-888888888888",
          order_id: "22222222-2222-4222-8222-222222222222",
          branch_id: "11111111-1111-4111-8111-111111111111",
          business_date: "2026-12-04",
          total_paid: 1500,
          total_payable: 1500,
          net_allocated: 1500,
          remaining_balance: 0,
          payment_state: "paid",
          movements: [
            {
              id: "99999999-9999-4999-8999-999999999999",
              financial_account_id: "33333333-3333-4333-8333-333333333333",
              amount: 1500,
              payment_method: "gcash",
              external_reference: "GC-101",
            },
          ],
          allocations: [],
          payable_items: [
            { id: "p-1", description: "Hilot Massage", amount: 1200, charge_type: "service" },
            { id: "p-2", description: "Ginger Oil × 1", amount: 300, charge_type: "retail_product" },
          ],
        },
        error: null,
      }),
    };

    const result = await recordOrderPaymentWithBoutique(rpcClient, {
      orderId: "22222222-2222-4222-8222-222222222222",
      idempotencyKey: "combined_checkout_001",
      payments: [
        {
          amount: 1500,
          paymentMethod: "gcash",
          financialAccountId: "33333333-3333-4333-8333-333333333333",
          externalReference: "GC-101",
        },
      ],
      retailItems: [{ sku: "ginger-oil", quantity: 1 }],
      attachedBoutiqueOrderId: "44444444-4444-4444-8444-444444444444",
      businessDate: "2026-12-04",
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.totalPaid).toBe(1500);
    expect(result.data.payableItems).toHaveLength(2);
    expect(rpcClient.rpc).toHaveBeenCalledWith("post_order_payment_with_boutique_atomic", {
      p_order_id: "22222222-2222-4222-8222-222222222222",
      p_idempotency_key: "combined_checkout_001",
      p_payments: [
        {
          amount: 1500,
          payment_method: "gcash",
          financial_account_id: "33333333-3333-4333-8333-333333333333",
          external_reference: "GC-101",
        },
      ],
      p_retail_items: [{ sku: "ginger-oil", quantity: 1 }],
      p_attached_boutique_order_id: "44444444-4444-4444-8444-444444444444",
      p_discount_selections: null,
      p_discount_quote_version: null,
      p_business_date: "2026-12-04",
      p_external_reference: null,
      p_notes: null,
    });
  });

  it("submits standalone public Gift Certificate requests directly to CRM via public_create_gift_certificate_request_atomic", async () => {
    apiMocks.rpc.mockResolvedValue({
      data: {
        ok: true,
        is_idempotent_replay: false,
        request_id: "77777777-7777-4777-8777-777777777777",
        request_number: "CRD-GFT-20261204-XYZ123",
        branch_id: "11111111-1111-4111-8111-111111111111",
        branch_name: "Main Spa · Lacson",
        option_key: "gc-1500-physical",
        format: "Physical In-Spa Card",
        amount: 1500,
        purchaser_name: "Andrea Lim",
        purchaser_phone: "0917 888 9900",
        recipient_name: "Maria Santos",
        status: "pending_issuance",
      },
      error: null,
    });

    const req = new NextRequest("http://localhost:3000/api/public/gift-requests", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        branchId: "11111111-1111-4111-8111-111111111111",
        optionKey: "gc-1500-physical",
        purchaserName: "Andrea Lim",
        purchaserPhone: "0917 888 9900",
        recipientName: "Maria Santos",
        giftMessage: "Happy Birthday!",
        idempotencyKey: "pub_gift_req_001",
      }),
    });

    const res = await submitPublicGiftRequest(req);
    const json = (await res.json()) as {
      ok: boolean;
      request?: { requestNumber: string; amount: number; status: string };
    };

    expect(res.status).toBe(200);
    expect(json.ok).toBe(true);
    expect(json.request?.requestNumber).toBe("CRD-GFT-20261204-XYZ123");
    expect(json.request?.amount).toBe(1500);
    expect(apiMocks.rpc).toHaveBeenCalledWith("public_create_gift_certificate_request_atomic", {
      p_branch_id: "11111111-1111-4111-8111-111111111111",
      p_option_key: "gc-1500-physical",
      p_purchaser_name: "Andrea Lim",
      p_purchaser_phone: "0917 888 9900",
      p_recipient_name: "Maria Santos",
      p_gift_message: "Happy Birthday!",
      p_idempotency_key: "pub_gift_req_001",
    });
  });
});
