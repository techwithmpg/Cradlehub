"use server";

import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";

export async function driverProfileLogoutAction() {
  const supabase = await createClient();
  await supabase.auth.signOut();
  redirect("/login?loggedOut=1");
}
