import "server-only";

import { createAuthedServerClient } from "./supabase-server";

export interface AccountContext {
  userId: string;
  accountId: string;
  role: "owner";
}

/** Resolve the current web actor from verified Auth and an RLS-scoped membership. */
export async function resolveAccountContext(): Promise<AccountContext | null> {
  const client = await createAuthedServerClient();
  if (!client) return null;

  const { data: { user }, error: authError } = await client.auth.getUser();
  if (authError || !user) return null;

  const { data, error } = await client
    .from("account_memberships")
    .select("account_id, role")
    .eq("user_id", user.id)
    .maybeSingle();
  if (error) throw error;
  if (!data || data.role !== "owner") return null;

  return { userId: user.id, accountId: data.account_id, role: "owner" };
}
