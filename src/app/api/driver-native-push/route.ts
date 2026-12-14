import { NextRequest, NextResponse } from "next/server";
import { processDriverNativePush } from "@/lib/driver/native-push";
import { releaseDueScheduledHomeServiceDispatches } from "@/lib/home-service/auto-dispatch";
export const runtime = "nodejs";
export const maxDuration = 60;
export async function GET(request: NextRequest) {
  return POST(request);
}

export async function POST(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`)
    return NextResponse.json({ ok: false }, { status: 401 });
  try {
    const dispatchRelease = await releaseDueScheduledHomeServiceDispatches().catch(() => ({
      checked: 0,
      released: 0,
    }));
    return NextResponse.json({
      ok: true,
      dispatchRelease,
      result: await processDriverNativePush(),
    });
  } catch {
    return NextResponse.json(
      { ok: false, message: "Native push could not be processed." },
      { status: 503 }
    );
  }
}
