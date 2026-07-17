// supabase/functions/control_advance_with_secret/index.ts
import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { buildCorsHeaders, isAllowedOrigin } from "../_shared/cors.ts";
import { advanceBout } from "../_shared/confirm-bout.ts";
import { authorizeAdmin, canAccessVenue, resolveVenueCode } from "../_shared/admin-auth.ts";

const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

const supabase = createClient(supabaseUrl, serviceRoleKey);

function json(body: unknown, corsHeaders: HeadersInit, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      ...corsHeaders,
    },
  });
}

serve(async (req) => {
  const corsHeaders = buildCorsHeaders(req);
  if (!isAllowedOrigin(req)) {
    return json({ error: "forbidden origin" }, corsHeaders, 403);
  }
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return json({ error: "Method not allowed" }, corsHeaders, 405);
  }

  try {
    const body = await req.json().catch(() => null) as {
      admin_secret?: string;
      venue_code?: string;
    } | null;

    const auth = await authorizeAdmin(supabase, body?.admin_secret);
    if (!auth.ok) {
      return json({ error: auth.error }, corsHeaders, auth.status);
    }

    // 会場を解決(会場管理トークンは自会場のみ)
    const venueCode = resolveVenueCode(auth, body?.venue_code);
    const { data: venueRow, error: venueErr } = await supabase
      .from("venues").select("id").eq("code", venueCode).maybeSingle();
    if (venueErr || !venueRow) {
      return json({ error: `venue not found: ${venueCode}` }, corsHeaders, 404);
    }
    const venueId = venueRow.id as string;
    if (!canAccessVenue(auth, venueId)) {
      return json({ error: "forbidden_venue" }, corsHeaders, 403);
    }

    // E6 本体は共有モジュールへ委譲(num_bouts 超過ガード込み)
    const result = await advanceBout({
      supabase,
      venueId,
      logDetail: { source: "admin_secret" },
    });

    if (!result.ok) {
      return json({
        error: result.error,
        ...(result.detail ? { detail: result.detail } : {}),
      }, corsHeaders, result.status);
    }

    return json({
      ok: true,
      event_type: "E6",
      venue_code: venueCode,
      from_epoch: result.from_epoch,
      to_epoch: result.to_epoch,
    }, corsHeaders);
  } catch (e) {
    console.error(e);
    return json({ error: "internal error" }, corsHeaders, 500);
  }
});
