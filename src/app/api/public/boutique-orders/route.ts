import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/admin";
import { BOUTIQUE_GIFT_CARD_OPTIONS } from "@/lib/public/boutique-catalog";
import { logBusinessEvent, logError } from "@/lib/logger";

const MAX_PAYLOAD_BYTES = 16_000;

const OrderItemSchema = z.object({
  sku: z.string().trim().min(1).max(64),
  quantity: z.number().int().min(1).max(25),
  optionKey: z.string().trim().max(64).optional().nullable(),
});

const PublicBoutiqueOrderSchema = z
  .object({
    website: z.string().max(0, "Unable to submit this request").optional(),
    branchId: z.guid("Please select a valid branch."),
    customerName: z.string().trim().min(2, "Please enter your full name.").max(100),
    customerPhone: z
      .string()
      .trim()
      .min(7, "Please enter a valid mobile number.")
      .max(25)
      .refine((v) => v.replace(/\D/g, "").length >= 7, "Please enter a valid mobile number."),
    notes: z.string().trim().max(300).optional().nullable(),
    idempotencyKey: z.string().trim().min(8).max(128),
    items: z.array(OrderItemSchema).min(1, "Your bag is empty.").max(25),
  })
  .strict();

function resolveGiftOptionKey(item: z.infer<typeof OrderItemSchema>): string | null {
  if (item.optionKey && BOUTIQUE_GIFT_CARD_OPTIONS.some((o) => o.id === item.optionKey)) {
    return item.optionKey;
  }
  return item.optionKey ?? null;
}

function mapRpcError(message: string): { status: number; message: string } {
  if (message.includes("INSUFFICIENT_STOCK:")) {
    return { status: 409, message: message.replace(/^.*INSUFFICIENT_STOCK:\s*/, "") };
  }
  if (message.includes("BRANCH_PRODUCT_UNAVAILABLE:")) {
    return { status: 409, message: message.replace(/^.*BRANCH_PRODUCT_UNAVAILABLE:\s*/, "") };
  }
  if (message.includes("PRODUCT_UNAVAILABLE:")) {
    return { status: 409, message: message.replace(/^.*PRODUCT_UNAVAILABLE:\s*/, "") };
  }
  if (message.includes("BRANCH_UNAVAILABLE:")) {
    return { status: 400, message: "Selected branch is currently unavailable for pickup." };
  }
  if (message.includes("INVALID_GIFT_OPTION")) {
    return { status: 400, message: "Please select a valid Gift Certificate denomination." };
  }
  if (message.includes("CUSTOMER_NAME_REQUIRED") || message.includes("CUSTOMER_PHONE_REQUIRED")) {
    return { status: 400, message: "Please provide both your name and mobile number for pickup coordination." };
  }
  return { status: 500, message: "We could not reserve your Boutique pickup order right now. Please try again." };
}

export async function GET(request: NextRequest) {
  const branchId = request.nextUrl.searchParams.get("branchId")?.trim();
  if (!branchId || !z.guid().safeParse(branchId).success) {
    return NextResponse.json({ ok: false, error: "Valid branchId is required." }, { status: 400 });
  }

  try {
    const supabase = createAdminClient();
    const rpcClient = supabase as unknown as {
      rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;
      from: (table: string) => {
        select: (cols: string) => {
          eq: (col: string, val: unknown) => Promise<{
            data: Array<{ sku: string; is_available: boolean; on_hand: number; reserved: number }> | null;
            error: { message: string } | null;
          }>;
        };
      };
    };

    try {
      await rpcClient.rpc("boutique_release_expired_orders", { p_branch_id: branchId });
    } catch {
      // Non-fatal if migration not yet applied
    }

    const { data, error } = await rpcClient
      .from("boutique_branch_inventory")
      .select("sku, is_available, on_hand, reserved")
      .eq("branch_id", branchId);

    if (error || !data) {
      return NextResponse.json({ ok: true, availabilityBySku: {} }, { status: 200 });
    }

    const availabilityBySku: Record<string, { isAvailable: boolean; availableQty: number }> = {};
    for (const row of data) {
      availabilityBySku[row.sku] = {
        isAvailable: row.is_available,
        availableQty: Math.max(0, Number(row.on_hand) - Number(row.reserved)),
      };
    }

    return NextResponse.json({ ok: true, availabilityBySku }, { status: 200 });
  } catch {
    return NextResponse.json({ ok: true, availabilityBySku: {} }, { status: 200 });
  }
}

export async function POST(request: NextRequest) {
  const declaredLength = Number(request.headers.get("content-length") ?? "0");
  if (declaredLength > MAX_PAYLOAD_BYTES) {
    return NextResponse.json({ ok: false, error: "Request payload too large." }, { status: 413 });
  }

  let body: unknown;
  try {
    const rawBody = await request.text();
    if (new TextEncoder().encode(rawBody).length > MAX_PAYLOAD_BYTES) {
      return NextResponse.json({ ok: false, error: "Request payload too large." }, { status: 413 });
    }
    body = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ ok: false, error: "Please check your order details and try again." }, { status: 400 });
  }

  const parsed = PublicBoutiqueOrderSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { ok: false, error: parsed.error.issues[0]?.message ?? "Please complete your pickup details." },
      { status: 400 }
    );
  }

  const input = parsed.data;

  // Consolidate duplicate (sku, optionKey) entries cleanly
  const merged = new Map<string, { sku: string; quantity: number; option_key: string | null }>();
  for (const item of input.items) {
    const optKey = resolveGiftOptionKey(item);
    const mapKey = `${item.sku}::${optKey ?? ""}`;
    const prev = merged.get(mapKey);
    if (prev) {
      prev.quantity += item.quantity;
    } else {
      merged.set(mapKey, { sku: item.sku, quantity: item.quantity, option_key: optKey });
    }
  }

  try {
    const supabase = createAdminClient();
    const { data, error } = await (supabase as unknown as {
      rpc: (
        fn: string,
        args: Record<string, unknown>
      ) => Promise<{ data: Record<string, unknown> | null; error: { message: string } | null }>;
    }).rpc("public_create_boutique_order_atomic", {
      p_branch_id: input.branchId,
      p_items: Array.from(merged.values()),
      p_customer_name: input.customerName,
      p_customer_phone: input.customerPhone,
      p_notes: input.notes ?? null,
      p_idempotency_key: input.idempotencyKey,
      p_hold_hours: 48,
    });

    if (error || !data) {
      const mapped = mapRpcError(error?.message ?? "");
      if (mapped.status === 500) {
        logError("boutique.public.order_create_failed", {
          branchId: input.branchId,
          error: error?.message ?? "No data returned",
        });
      }
      return NextResponse.json({ ok: false, error: mapped.message }, { status: mapped.status });
    }

    logBusinessEvent("boutique.public.order_created", {
      branchId: input.branchId,
      orderId: String(data.order_id ?? ""),
      orderNumber: String(data.order_number ?? ""),
      totalAmount: Number(data.total_amount ?? 0),
    });

    return NextResponse.json(
      {
        ok: true,
        order: {
          id: String(data.order_id),
          orderNumber: String(data.order_number),
          branchId: String(data.branch_id),
          branchName: String(data.branch_name ?? ""),
          status: String(data.status ?? "pending_pickup"),
          paymentStatus: String(data.payment_status ?? "unpaid"),
          totalAmount: Number(data.total_amount ?? 0),
          reservedUntil: data.reserved_until ? String(data.reserved_until) : null,
          isIdempotentReplay: Boolean(data.is_idempotent_replay),
          items: Array.isArray(data.items) ? data.items : [],
        },
      },
      { status: 200 }
    );
  } catch (err: unknown) {
    logError("boutique.public.order_exception", { error: err instanceof Error ? err.message : String(err) });
    return NextResponse.json(
      { ok: false, error: "We could not submit your pickup order. Please try again." },
      { status: 500 }
    );
  }
}
