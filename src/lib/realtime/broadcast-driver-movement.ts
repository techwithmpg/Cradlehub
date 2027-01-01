import "server-only";
import { after } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { crmOpsChannel, DRIVER_MOVED_EVENT } from "./driver-movement";

/**
 * Tells open dispatch maps that a driver moved or a trip changed stage.
 *
 * Driver locations are not in the database's live publication, so without this
 * the map only learns of them by asking. The message carries no location, name
 * or booking: maps respond by loading the data they are authorized to see.
 * Never throws, because the location itself has already been saved.
 */
async function broadcastDriverMovement(branchId: string | null | undefined): Promise<void> {
  if (!branchId) return;
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) return;
  try {
    const admin = createAdminClient();
    const channel = admin.channel(crmOpsChannel(branchId));
    try {
      await channel.httpSend(DRIVER_MOVED_EVENT, { at: Date.now() }, { timeout: 1000 });
    } finally {
      await admin.removeChannel(channel);
    }
  } catch {
    // A hint only; the map's safety refresh covers a lost message.
  }
}

/** Sends the signal after the response, so the driver's phone does not wait for it. */
export function announceDriverMovement(branchId: string | null | undefined): void {
  try {
    after(() => broadcastDriverMovement(branchId));
  } catch {
    // Outside a request, such as in a script or test, there is no map to tell.
  }
}
