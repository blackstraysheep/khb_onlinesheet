// supabase/functions/control_set_current_match_with_secret/index.ts
// 現在試合の設定(SET_MATCH)。本体ロジックは _shared/set-match.ts に共通化されており、
// この関数は管理者 secret 認可と入出力の互換維持のみを担う。
import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { buildCorsHeaders, isAllowedOrigin } from "../_shared/cors.ts";
import { setCurrentMatch } from "../_shared/set-match.ts";
import { authorizeAdmin, canAccessVenue, resolveVenueCode } from "../_shared/admin-auth.ts";

const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

const supabase = createClient(supabaseUrl, serviceRoleKey);

serve(async (req) => {
  const corsHeaders = buildCorsHeaders(req);
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: {
        "Content-Type": "application/json",
        ...corsHeaders,
      },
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
      venue_code?: string;
      match_code?: string;
      epoch?: number;
    } | null;

    const auth = await authorizeAdmin(supabase, body?.admin_secret);
    if (!auth.ok) {
      return json({ error: auth.error }, auth.status);
    }

    // 会場を解決(会場管理トークンは自会場のみ)
    const venueCode = resolveVenueCode(auth, body?.venue_code);
    const { data: venueRow, error: venueErr } = await supabase
      .from("venues").select("id").eq("code", venueCode).maybeSingle();
    if (venueErr || !venueRow) {
      return json({ error: `venue not found: ${venueCode}` }, 404);
    }
    const venueId = venueRow.id as string;
    if (!canAccessVenue(auth, venueId)) {
      return json({ error: "forbidden_venue" }, 403);
    }

    const match_code = body?.match_code?.trim();
    if (!match_code) {
      return json({ error: "match_code is required" }, 400);
    }

    const result = await setCurrentMatch({
      supabase,
      venueId,
      matchCode: match_code,
      epoch: body?.epoch,
    });

    if (!result.ok) {
      return json({
        error: result.error,
        ...(result.message ? { message: result.message } : {}),
        ...(result.conflicts ? { conflicts: result.conflicts } : {}),
      }, result.status);
    }

    return json({
      ok: true,
      match: result.match,
      epoch: result.epoch,
      accepting: true,
      ...(result.warnings.length > 0 ? { warnings: result.warnings } : {}),
    });
  } catch (e) {
    console.error(e);
    return json({ error: "internal error" }, 500);
  }
});
