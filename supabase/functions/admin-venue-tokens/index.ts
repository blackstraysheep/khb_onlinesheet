// supabase/functions/admin-venue-tokens/index.ts
// 会場管理トークンの発行・一覧・失効・削除(マスタシークレット専用)。
// 会場担当者にはマスタの ADMIN_SETUP_SECRET を配らず、ここで発行した
// vad- トークンを配布する。トークンは各管理 API の admin_secret 欄に
// そのまま入力でき、自会場のデータにのみ作用する(_shared/admin-auth.ts)。
//
// action:
//   issue  { venue_id | venue_code, label?, expires_in_hours? } → 平文は一度だけ返す
//   list   {}                                                   → 一覧(7日超の死にトークンは自動掃除)
//   revoke { token_hash }                                       → 即時失効
//   delete { token_hash }                                       → 完全削除
import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { buildCorsHeaders, isAllowedOrigin } from "../_shared/cors.ts";
import { authorizeAdmin } from "../_shared/admin-auth.ts";
import { sha256Hex, tokenLast4 } from "../_shared/token.ts";

const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

const supabase = createClient(supabaseUrl, serviceRoleKey);

const DEFAULT_EXPIRES_IN_HOURS = 168; // 7日(大会週をカバー)
const MIN_EXPIRES_IN_HOURS = 1;
const MAX_EXPIRES_IN_HOURS = 2160; // 90日

function generateToken(prefix = "vad-", tokenLength = 32): string {
  const bytes = new Uint8Array(Math.ceil(tokenLength / 2));
  crypto.getRandomValues(bytes);
  const hex = [...bytes]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, tokenLength);
  return prefix + hex;
}

function clampExpiresInHours(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return DEFAULT_EXPIRES_IN_HOURS;
  }
  return Math.min(MAX_EXPIRES_IN_HOURS, Math.max(MIN_EXPIRES_IN_HOURS, Math.round(value)));
}

serve(async (req) => {
  const corsHeaders = buildCorsHeaders(req);
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json", ...corsHeaders },
    });

  if (!isAllowedOrigin(req)) {
    return json({ error: "forbidden origin" }, 403);
  }
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return json({ error: "Method not allowed" }, 405);
  }

  try {
    const body = await req.json().catch(() => null) as {
      admin_secret?: string;
      action?: string;
      venue_id?: string;
      venue_code?: string;
      label?: string;
      expires_in_hours?: number;
      token_hash?: string;
    } | null;

    const auth = await authorizeAdmin(supabase, body?.admin_secret);
    if (!auth.ok) {
      return json({ error: auth.error }, auth.status);
    }
    // 会場管理トークンの管理自体はマスタ専用(担当者が自分でトークンを増やせない)
    if (auth.scope !== "master") {
      return json({ error: "master_secret_required" }, 403);
    }

    const action = typeof body?.action === "string" ? body.action.trim() : "";

    if (action === "issue") {
      const venueId = typeof body?.venue_id === "string" ? body.venue_id.trim() : "";
      const venueCode = typeof body?.venue_code === "string" ? body.venue_code.trim() : "";
      if (!venueId && !venueCode) {
        return json({ error: "venue_id or venue_code is required" }, 400);
      }
      let venueQuery = supabase.from("venues").select("id, code, name");
      venueQuery = venueId ? venueQuery.eq("id", venueId) : venueQuery.eq("code", venueCode);
      const { data: venue, error: venueError } = await venueQuery.maybeSingle();
      if (venueError) {
        return json({ error: "failed to fetch venue" }, 500);
      }
      if (!venue) {
        return json({ error: `venue not found: ${venueId || venueCode}` }, 404);
      }

      const label = typeof body?.label === "string" ? body.label.trim().slice(0, 200) || null : null;
      const expiresInHours = clampExpiresInHours(body?.expires_in_hours);
      const expiresAt = new Date(Date.now() + expiresInHours * 60 * 60 * 1000);

      const token = generateToken("vad-", 32);
      const tokenHash = await sha256Hex(token);
      const last4 = tokenLast4(token);

      const { error: insertError } = await supabase
        .from("venue_admin_tokens")
        .insert({
          token_hash: tokenHash,
          token_last4: last4,
          venue_id: venue.id,
          label,
          expires_at: expiresAt.toISOString(),
        });
      if (insertError) {
        console.error("venue_admin_tokens insert error", insertError);
        return json({ error: "failed to issue token" }, 500);
      }

      await supabase.from("event_log").insert({
        event_type: "VENUE_ADMIN_TOKEN_ISSUED",
        match_id: null,
        judge_id: null,
        epoch: null,
        detail: {
          venue_id: venue.id,
          venue_code: venue.code,
          token_last4: last4,
          label,
          expires_at: expiresAt.toISOString(),
        },
      });

      return json({
        ok: true,
        token,
        token_last4: last4,
        venue_code: venue.code,
        expires_at: expiresAt.toISOString(),
        token_visible_once: true,
      });
    }

    if (action === "list") {
      // 死んだトークン(失効・期限切れ)は 7 日経過で自動掃除
      const purgeCutoff = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
      await supabase.from("venue_admin_tokens").delete().lt("revoked_at", purgeCutoff);
      await supabase.from("venue_admin_tokens").delete().lt("expires_at", purgeCutoff);

      const { data, error } = await supabase
        .from("venue_admin_tokens")
        .select(
          "token_hash, token_last4, label, created_at, expires_at, revoked_at, last_used_at, venue_id, venues(code, name)",
        )
        .order("created_at", { ascending: false });
      if (error) {
        console.error("venue_admin_tokens select error", error);
        return json({ error: "failed to fetch tokens" }, 500);
      }

      type VenueJoin = { code: string | null; name: string | null } | null;
      const tokens = (data ?? []).map((row) => {
        const venue = (row as unknown as { venues: VenueJoin }).venues;
        return {
          token_hash: row.token_hash,
          token_last4: row.token_last4,
          label: row.label,
          venue_id: row.venue_id,
          venue_code: venue?.code ?? null,
          venue_name: venue?.name ?? null,
          created_at: row.created_at,
          expires_at: row.expires_at,
          revoked_at: row.revoked_at,
          last_used_at: row.last_used_at,
        };
      });

      return json({ ok: true, tokens });
    }

    if (action === "revoke" || action === "delete") {
      const tokenHash = typeof body?.token_hash === "string" ? body.token_hash.trim() : "";
      if (!tokenHash) {
        return json({ error: "token_hash is required" }, 400);
      }
      const { data: existing, error: fetchError } = await supabase
        .from("venue_admin_tokens")
        .select("token_hash, venue_id, token_last4, label, revoked_at")
        .eq("token_hash", tokenHash)
        .maybeSingle();
      if (fetchError) {
        return json({ error: "failed to fetch token" }, 500);
      }
      if (!existing) {
        return json({ error: "token not found" }, 404);
      }

      const nowIso = new Date().toISOString();
      if (action === "revoke") {
        if (!existing.revoked_at) {
          const { error: updateError } = await supabase
            .from("venue_admin_tokens")
            .update({ revoked_at: nowIso })
            .eq("token_hash", tokenHash);
          if (updateError) {
            return json({ error: "failed to revoke token" }, 500);
          }
          await supabase.from("event_log").insert({
            event_type: "VENUE_ADMIN_TOKEN_REVOKED",
            match_id: null,
            judge_id: null,
            epoch: null,
            detail: {
              venue_id: existing.venue_id,
              token_last4: existing.token_last4,
              label: existing.label ?? null,
            },
          });
        }
        return json({ ok: true, token_hash: tokenHash, revoked_at: existing.revoked_at ?? nowIso });
      }

      const { error: deleteError } = await supabase
        .from("venue_admin_tokens")
        .delete()
        .eq("token_hash", tokenHash);
      if (deleteError) {
        return json({ error: "failed to delete token" }, 500);
      }
      await supabase.from("event_log").insert({
        event_type: "VENUE_ADMIN_TOKEN_DELETED",
        match_id: null,
        judge_id: null,
        epoch: null,
        detail: {
          venue_id: existing.venue_id,
          token_last4: existing.token_last4,
          label: existing.label ?? null,
        },
      });
      return json({ ok: true, deleted: { token_last4: existing.token_last4 } });
    }

    return json({ error: `unsupported action: ${action}` }, 400);
  } catch (e) {
    console.error(e);
    return json({ error: "internal error" }, 500);
  }
});
