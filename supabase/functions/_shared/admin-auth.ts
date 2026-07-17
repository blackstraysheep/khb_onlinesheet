// supabase/functions/_shared/admin-auth.ts
// 管理系 API の共通認可。2 段階のスコープを持つ:
//
// - master: 環境変数 ADMIN_SETUP_SECRET と一致(主催者用・全会場に作用できる)
// - venue : venue_admin_tokens のトークンと一致(会場担当者用・自会場のみ)
//
// 使い方(各関数):
//   const auth = await authorizeAdmin(supabase, body?.admin_secret);
//   if (!auth.ok) return json({ error: auth.error }, auth.status);
//   ...venueId を解決したら...
//   if (!canAccessVenue(auth, venueId)) return json({ error: "forbidden_venue" }, 403);
//
// master 専用の操作(会場作成・会場管理トークンの発行等)は
//   if (auth.scope !== "master") return json({ error: "master_secret_required" }, 403);

import { timingSafeEqual } from "./secret.ts";
import { sha256Hex } from "./token.ts";

// deno-lint-ignore no-explicit-any
type SupabaseClientLike = any;

export type AdminAuth =
  | { ok: true; scope: "master" }
  | {
    ok: true;
    scope: "venue";
    venueId: string;
    venueCode: string;
    tokenLast4: string;
    label: string | null;
  }
  | { ok: false; status: number; error: string };

export async function authorizeAdmin(
  supabase: SupabaseClientLike,
  secretInput: unknown,
): Promise<AdminAuth> {
  const adminSecret = (Deno.env.get("ADMIN_SETUP_SECRET") ?? "").trim();
  if (!adminSecret) {
    return { ok: false, status: 500, error: "server misconfigured: ADMIN_SETUP_SECRET not set" };
  }

  const provided = typeof secretInput === "string" ? secretInput.trim() : "";
  if (!provided) {
    return { ok: false, status: 401, error: "unauthorized" };
  }

  if (timingSafeEqual(provided, adminSecret)) {
    return { ok: true, scope: "master" };
  }

  // 会場管理トークン(hash 照合)
  const tokenHash = await sha256Hex(provided);
  const { data: row } = await supabase
    .from("venue_admin_tokens")
    .select("token_hash, token_last4, venue_id, label, expires_at, revoked_at")
    .eq("token_hash", tokenHash)
    .maybeSingle();

  if (!row) {
    return { ok: false, status: 401, error: "unauthorized" };
  }
  if (row.revoked_at) {
    return { ok: false, status: 401, error: "unauthorized" };
  }
  if (row.expires_at && new Date(row.expires_at).getTime() <= Date.now()) {
    return { ok: false, status: 401, error: "token expired" };
  }

  const { data: venue } = await supabase
    .from("venues")
    .select("id, code")
    .eq("id", row.venue_id)
    .maybeSingle();
  if (!venue) {
    return { ok: false, status: 401, error: "unauthorized" };
  }

  // 利用記録(ベストエフォート)
  await supabase
    .from("venue_admin_tokens")
    .update({ last_used_at: new Date().toISOString() })
    .eq("token_hash", tokenHash);

  return {
    ok: true,
    scope: "venue",
    venueId: String(venue.id),
    venueCode: String(venue.code),
    tokenLast4: row.token_last4,
    label: row.label ?? null,
  };
}

export function canAccessVenue(auth: AdminAuth, venueId: string | null | undefined): boolean {
  if (!auth.ok) return false;
  if (auth.scope === "master") return true;
  return !!venueId && String(venueId) === auth.venueId;
}

// venue スコープのとき、リクエストの venue_code 省略時に自会場を既定にする
export function resolveVenueCode(auth: AdminAuth, requested: unknown): string {
  const code = typeof requested === "string" && requested.trim() ? requested.trim() : "";
  if (code) return code;
  if (auth.ok && auth.scope === "venue") return auth.venueCode;
  return "default";
}
