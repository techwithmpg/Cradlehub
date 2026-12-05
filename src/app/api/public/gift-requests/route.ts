import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/admin";
import { BOUTIQUE_GIFT_CARD_OPTIONS } from "@/lib/public/boutique-catalog";
import { logBusinessEvent, logError } from "@/lib/logger";

const MAX_PAYLOAD_BYTES = 12_000;

const PublicGiftRequestSchema = z
  .object({
    website: z.string().max(0, "Unable to submit this request").optional(),
    branchId: z.guid("Please select a preferred Bacolod branch."),
    optionKey: z
      .string()
      .trim()
      .refine((v) => BOUTIQUE_GIFT_CARD_OPTIONS.some((o) => o.id === v), {
        message: "Please select a valid Gift Certificate option.",
      }),
    purchaserName: z.string().trim().min(2, "Please enter your full name.").max(120),
    purchaserPhone: z
      .string()
      .trim()
      .min(7, "Please enter a valid mobile number.")
      .max(25)
      .refine((v) => v.replace(/\D/g, "").length >= 7, "Please enter a valid mobile number."),
    recipientName: z.string().trim().max(120).optional().nullable(),
    giftMessage: z.string().trim().max(240).optional().nullable(),
    idempotencyKey: z.string().trim().min(8).max(128),
  })
  .strict();

function mapGiftRpcError(message: string): { status: number; message: string } {
  if (message.includes("BRANCH_UNAVAILABLE")) {
    return { status: 400, message: "Selected branch is currently unavailable." };
  }
  if (message.includes("INVALID_GIFT_OPTION") || message.includes("GIFT_PRODUCT_UNAVAILABLE")) {
    return { status: 400, message: "Selected Gift Certificate tier is unavailable." };
  }
  if (message.includes("CUSTOMER_NAME_REQUIRED") || message.includes("CUSTOMER_PHONE_REQUIRED")) {
    return { status: 400, message: "Please provide both your name and mobile number." };
  }
  return { status: 500, message: "We could not submit your Gift Certificate request right now. Please try again." };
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
    return NextResponse.json({ ok: false, error: "Please check your Gift Certificate details and try again." }, { status: 400 });
  }

  const parsed = PublicGiftRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { ok: false, error: parsed.error.issues[0]?.message ?? "Please complete your Gift Certificate request details." },
      { status: 400 }
    );
  }

  const input = parsed.data;

  try {
    const supabase = createAdminClient();
    const { data, error } = await (supabase as unknown as {
      rpc: (
        fn: string,
        args: Record<string, unknown>
      ) => Promise<{ data: Record<string, unknown> | null; error: { message: string } | null }>;
    }).rpc("public_create_gift_certificate_request_atomic", {
      p_branch_id: input.branchId,
      p_option_key: input.optionKey,
      p_purchaser_name: input.purchaserName,
      p_purchaser_phone: input.purchaserPhone,
      p_recipient_name: input.recipientName?.trim() || null,
      p_gift_message: input.giftMessage?.trim() || null,
      p_idempotency_key: input.idempotencyKey,
    });

    if (error || !data) {
      const mapped = mapGiftRpcError(error?.message ?? "");
      if (mapped.status === 500) {
        logError("boutique.public.gift_request_failed", {
          branchId: input.branchId,
          error: error?.message ?? "No data returned",
        });
      }
      return NextResponse.json({ ok: false, error: mapped.message }, { status: mapped.status });
    }

    logBusinessEvent("boutique.public.gift_request_created", {
      branchId: input.branchId,
      requestId: String(data.request_id ?? ""),
      requestNumber: String(data.request_number ?? ""),
      amount: Number(data.amount ?? 0),
    });

    const opt = BOUTIQUE_GIFT_CARD_OPTIONS.find((o) => o.id === input.optionKey);
    return NextResponse.json(
      {
        ok: true,
        request: {
          id: String(data.request_id),
          requestNumber: String(data.request_number),
          branchId: String(data.branch_id),
          branchName: String(data.branch_name ?? ""),
          optionKey: String(data.option_key ?? input.optionKey),
          format: String(data.format ?? opt?.format ?? "Virtual E-Card"),
          amount: Number(data.amount ?? opt?.amount ?? 0),
          purchaserName: String(data.purchaser_name ?? input.purchaserName),
          purchaserPhone: String(data.purchaser_phone ?? input.purchaserPhone),
          recipientName: data.recipient_name ? String(data.recipient_name) : input.recipientName?.trim() || null,
          status: String(data.status ?? "pending_issuance"),
          isIdempotentReplay: Boolean(data.is_idempotent_replay),
        },
      },
      { status: 200 }
    );
  } catch (err) {
    logError("boutique.public.gift_request_exception", {
      branchId: input.branchId,
      error: err instanceof Error ? err.message : String(err),
    });
    return NextResponse.json(
      { ok: false, error: "We could not submit your Gift Certificate request right now. Please try again." },
      { status: 500 }
    );
  }
}
