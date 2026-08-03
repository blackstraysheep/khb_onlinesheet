// 会場管理トークン E2E: 発行・スコープ強制・master 専用操作の検証(自己完結)
// - master で会場 va-venue を作成し、その会場の管理トークンを発行
// - トークンで: 自会場の試合作成/開始 OK・他会場(default)へは 403
//   一覧系は自会場のみ・トークン管理は master_secret_required
// - 失効後は 401
const fs = require("fs");
const assert = require("assert");
const { execSync } = require("child_process");

const BASE = "http://127.0.0.1:54321/functions/v1";
const ANON =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0";
const MASTER = fs
  .readFileSync(require("path").join(__dirname, "../../supabase/functions/.env"), "utf8")
  .match(/ADMIN_SETUP_SECRET=(.+)/)[1].trim();

function psql(sql) {
  const oneLine = sql.replace(/\s*\r?\n\s*/g, " ");
  return execSync(
    `docker exec supabase_db_khb_onlinesheet psql -U postgres -d postgres -t -A -c "${oneLine.replace(/"/g, '\\"')}"`
  ).toString().trim();
}

async function post(fn, body) {
  for (let attempt = 1; ; attempt += 1) {
    const res = await fetch(`${BASE}/${fn}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: ANON,
        Authorization: `Bearer ${ANON}`,
        Origin: "http://localhost:3000",
      },
      body: JSON.stringify(body),
    });
    if (res.status !== 502 || attempt >= 5) {
      return { status: res.status, data: await res.json().catch(() => ({})) };
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
}
const asMaster = (fn, body) => post(fn, { admin_secret: MASTER, ...body });

let step = 0;
const log = (msg, extra = "") => console.log(`[va-${String(++step).padStart(2, "0")}] ${msg} ${extra}`);

async function main() {
  // 0. クリーンアップ
  psql(`DELETE FROM public.venue_admin_tokens WHERE label='va-e2e';
        UPDATE public.state SET current_match_id=NULL WHERE current_match_id IN (SELECT id FROM public.matches WHERE code IN ('VA-1','VA-X'));
        DELETE FROM public.event_log WHERE match_id IN (SELECT id FROM public.matches WHERE code IN ('VA-1','VA-X'));
        DELETE FROM public.expected_judges WHERE match_id IN (SELECT id FROM public.matches WHERE code IN ('VA-1','VA-X'));
        DELETE FROM public.matches WHERE code IN ('VA-1','VA-X');
        DELETE FROM public.state WHERE venue_id IN (SELECT id FROM public.venues WHERE code='va-venue');
        DELETE FROM public.venues WHERE code='va-venue';`);
  log("cleanup done");

  // 1. master: 会場作成 + 会場管理トークン発行
  let r = await asMaster("admin-upsert-venue", { venue_code: "va-venue", venue_name: "VA会場" });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  r = await asMaster("admin-venue-tokens", { action: "issue", venue_code: "va-venue", label: "va-e2e", expires_in_hours: 1 });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.ok(r.data.token.startsWith("vad-"));
  const VTOKEN = r.data.token;
  const asVenue = (fn, body) => post(fn, { admin_secret: VTOKEN, ...body });
  log("venue + token issued", `last4=${r.data.token_last4}`);

  // 2. トークンで自会場に試合作成 → OK(venue_code 省略時は自会場に解決される)
  r = await asVenue("admin-setup-match", {
    match_code: "VA-1", match_name: "VA予選", timeline: 93, num_bouts: 3,
    red_team_name: "紅VA", white_team_name: "白VA",
  });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.strictEqual(psql("SELECT v.code FROM public.matches m JOIN public.venues v ON v.id=m.venue_id WHERE m.code='VA-1';"), "va-venue");
  log("venue token: create match in own venue -> ok");

  // 3. トークンで default 会場に試合作成 → 403
  r = await asVenue("admin-setup-match", {
    venue_code: "default", match_code: "VA-X", match_name: "越境", timeline: 92, num_bouts: 3,
  });
  assert.strictEqual(r.status, 403, JSON.stringify(r.data));
  assert.strictEqual(r.data.error, "forbidden_venue");
  log("venue token: create match in other venue -> 403 forbidden_venue");

  // 4. 一覧系は自会場のみ
  r = await asVenue("admin-list-matches", {});
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.ok(r.data.matches.every((m) => m.code === "VA-1"), JSON.stringify(r.data.matches.map((m) => m.code)));
  assert.ok(r.data.venues.every((v) => v.code === "va-venue"));
  r = await asVenue("admin-select", { table: "venues", params: { select: "code" } });
  assert.strictEqual(r.status, 200);
  assert.ok(r.data.data.every((v) => v.code === "va-venue"), JSON.stringify(r.data.data));
  r = await asVenue("admin-select", { table: "matches", params: { select: "code" } });
  assert.ok(r.data.data.every((m) => m.code === "VA-1"));
  r = await asVenue("admin-select", { table: "judges", params: { select: "id", limit: "1" } });
  assert.strictEqual(r.status, 200, "judges must stay readable (global)");
  log("venue token: lists are venue-scoped (judges stay global)");

  // 5. 試合開始(SET_MATCH)は自会場 OK・他会場 403
  r = await asVenue("control_set_current_match_with_secret", { match_code: "VA-1", epoch: 1 });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  r = await asVenue("control_advance_with_secret", { venue_code: "default" });
  assert.strictEqual(r.status, 403, JSON.stringify(r.data));
  log("venue token: start own match ok, E6 on other venue -> 403");

  // 6. kuawase 連携トークンも自会場のみ発行可
  r = await asVenue("admin-issue-kuawase-token", { venue_code: "va-venue", label: "va-kk", expires_in_hours: 1 });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  r = await asVenue("admin-issue-kuawase-token", { venue_code: "default", label: "va-kk-x", expires_in_hours: 1 });
  assert.strictEqual(r.status, 403, JSON.stringify(r.data));
  r = await asVenue("admin-list-kuawase-tokens", {});
  assert.strictEqual(r.status, 200);
  assert.ok(r.data.tokens.every((t) => t.venue_code === "va-venue"), JSON.stringify(r.data.tokens));
  log("venue token: kuawase tokens scoped to own venue");

  // 7. master 専用操作は拒否される
  r = await asVenue("admin-venue-tokens", { action: "list" });
  assert.strictEqual(r.status, 403, JSON.stringify(r.data));
  assert.strictEqual(r.data.error, "master_secret_required");
  r = await asVenue("admin-upsert-venue", { venue_code: "va-venue2", venue_name: "x" });
  assert.strictEqual(r.status, 403, JSON.stringify(r.data));
  log("venue token: master-only ops rejected");

  // 8. 失効 → 401
  r = await asMaster("admin-venue-tokens", { action: "list" });
  const mine = (r.data.tokens || []).find((t) => t.label === "va-e2e");
  assert.ok(mine, JSON.stringify(r.data.tokens));
  r = await asMaster("admin-venue-tokens", { action: "revoke", token_hash: mine.token_hash });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  r = await asVenue("admin-list-matches", {});
  assert.strictEqual(r.status, 401, JSON.stringify(r.data));
  r = await asMaster("admin-venue-tokens", { action: "delete", token_hash: mine.token_hash });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  log("revoke -> 401, delete -> removed");

  // 後始末
  psql(`DELETE FROM public.kuawase_sync_tokens WHERE label IN ('va-kk');
        DELETE FROM public.kuawase_sync_status WHERE venue_id IN (SELECT id FROM public.venues WHERE code='va-venue');
        UPDATE public.state SET current_match_id=NULL WHERE current_match_id IN (SELECT id FROM public.matches WHERE code='VA-1');
        DELETE FROM public.event_log WHERE match_id IN (SELECT id FROM public.matches WHERE code='VA-1');
        DELETE FROM public.event_log WHERE event_type LIKE 'VENUE_ADMIN_TOKEN%' AND detail->>'label'='va-e2e';
        DELETE FROM public.matches WHERE code='VA-1';
        DELETE FROM public.state WHERE venue_id IN (SELECT id FROM public.venues WHERE code='va-venue');
        DELETE FROM public.venues WHERE code='va-venue';`);
  console.log("\nvenue-admin E2E: all steps passed");
}

main().catch((e) => {
  console.error("venue-admin E2E FAILED:", e.message);
  process.exit(1);
});
