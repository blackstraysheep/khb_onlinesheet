// Round 2 E2E: GUI フィードバック対応分の API 検証
// - CONFIRM / ADVANCE(E5・E6 個別アクション)と final_bout_reached ガード
// - kuawase-get-scores(読み上げ用スコア)
// - kuawase-sync-report が enabled を返す(OES 側解除の kk 検出)
// - admin-delete-match(進行中は拒否 → 解除後に削除)
// - sanitizeText の <br> allowlist(試合名)
const fs = require("fs");
const assert = require("assert");
const { execSync } = require("child_process");

const BASE = "http://127.0.0.1:54321/functions/v1";
const ANON =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0";
const ADMIN_SECRET = fs
  .readFileSync(require("path").join(__dirname, "../../supabase/functions/.env"), "utf8")
  .match(/ADMIN_SETUP_SECRET=(.+)/)[1].trim();

function psql(sql) {
  // Windows の cmd 経由では改行入り SQL が確実に通らないため単一行化する
  const oneLine = sql.replace(/\s*\r?\n\s*/g, " ");
  return execSync(
    `docker exec supabase_db_khb_onlinesheet psql -U postgres -d postgres -t -A -c "${oneLine.replace(/"/g, '\\"')}"`
  ).toString().trim();
}

async function post(fn, headers, body) {
  for (let attempt = 1; ; attempt += 1) {
    const res = await fetch(`${BASE}/${fn}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
    if (res.status !== 502 || attempt >= 5) {
      return { status: res.status, data: await res.json().catch(() => ({})) };
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
}

const adminHeaders = {
  apikey: ANON,
  Authorization: `Bearer ${ANON}`,
  Origin: "http://localhost:3000",
};
const callAdmin = (fn, body) => post(fn, adminHeaders, { admin_secret: ADMIN_SECRET, ...body });
const callK = (fn, token, body) => post(fn, { "x-kuawase-sync-token": token }, body);

let step = 0;
const log = (msg, extra = "") => console.log(`[r2-${String(++step).padStart(2, "0")}] ${msg} ${extra}`);

async function main() {
  // 0. クリーンアップ(token は自分の label のみ消す。手動テスト用 token を巻き込まない)
  psql(`DELETE FROM public.kuawase_sync_tokens WHERE label='r2';
        DELETE FROM public.kuawase_sync_status WHERE venue_id=(SELECT id FROM public.venues WHERE code='default');
        DELETE FROM public.kuawase_candidates;
        UPDATE public.state SET current_match_id=NULL WHERE current_match_id IN (SELECT id FROM public.matches WHERE code='R2-1');
        DELETE FROM public.event_log WHERE match_id IN (SELECT id FROM public.matches WHERE code='R2-1');
        DELETE FROM public.match_snapshots WHERE match_id IN (SELECT id FROM public.matches WHERE code='R2-1');
        DELETE FROM public.submissions WHERE match_id IN (SELECT id FROM public.matches WHERE code='R2-1');
        DELETE FROM public.expected_judges WHERE match_id IN (SELECT id FROM public.matches WHERE code='R2-1');
        DELETE FROM public.event_log WHERE event_type='ADMIN_DELETE_MATCH' AND detail->>'match_code'='R2-1';
        DELETE FROM public.expected_judges WHERE match_id IN (SELECT id FROM public.matches WHERE code IN ('R2-B','R2-C','R2-DUP'));
        DELETE FROM public.matches WHERE code IN ('R2-1','R2-B','R2-C','R2-DUP');`);
  log("cleanup done");

  // 1. token + 試合(3番勝負、審査員1名)。試合名に <br> と不許可タグを混ぜる
  let r = await callAdmin("admin-issue-kuawase-token", { venue_code: "default", label: "r2", expires_in_hours: 1 });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  const TOKEN = r.data.token;

  r = await callAdmin("admin-setup-match", {
    venue_code: "default", match_code: "R2-1",
    match_name: "R2決勝<br>第一試合<b>x</b>",
    timeline: 96, num_bouts: 3,
    red_team_name: "紅組", white_team_name: "白組",
    judges: [{ name: "R2審査員" }],
  });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  const matchId = psql("SELECT id FROM public.matches WHERE code='R2-1';");
  const judgeId = psql(`SELECT judge_id FROM public.expected_judges WHERE match_id='${matchId}' LIMIT 1;`);
  psql(`UPDATE public.judges SET voice_key='r2judge' WHERE id='${judgeId}';`);
  const storedName = psql("SELECT name FROM public.matches WHERE code='R2-1';");
  assert.strictEqual(storedName, "R2決勝<br>第一試合x", `sanitized name: ${storedName}`);
  log("match seeded; name keeps <br>, strips other tags:", storedName);

  // 2. 候補インポート → connect。R2-1 は kuawase_ref なし(手入力)だが、
  //    チーム名が候補から一意に解決できるためプリセットに載る(名前解決)。
  r = await callK("kuawase-import-candidates", TOKEN, {
    event_id: "r2-imp", device_id: "devR2",
    compe_name: "R2大会",
    teams: [{ cell: "B3", name: "紅組" }, { cell: "B4", name: "白組" }],
    kendai: [{ cell: "H1", name: "夏の月" }],
    excel_hash: "sha256:" + "d".repeat(64),
  });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));

  r = await callK("kuawase-sync-connect", TOKEN, { event_id: "r2-c1", device_id: "devR2" });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  const preset = (r.data.presets || []).find((p) => p.code === "R2-1");
  assert.ok(preset, "manually-entered match should be resolvable by name: " + JSON.stringify(r.data.presets));
  assert.strictEqual(preset.red.cell, "B3");
  assert.strictEqual(preset.white.cell, "B4");
  assert.strictEqual(preset.resolved_by_name, true);
  log("connect -> manual match resolved by name (B3/B4)");

  r = await callK("kuawase-sync-control", TOKEN, { event_id: "r2-sm", device_id: "devR2", action: "SET_MATCH", match_code: "R2-1" });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.strictEqual(r.data.state.epoch, 1);
  log("SET_MATCH epoch=1");

  // 3. report のレスポンスに enabled が含まれ、loaded_ref 一致なら警告なし
  const loadedRef = {
    red_cell: "B3", red_name: "紅組",
    white_cell: "B4", white_name: "白組",
    kendai_cell: null, kendai_name: null,
  };
  r = await callK("kuawase-sync-report", TOKEN, {
    event_id: "r2-rp1", device_id: "devR2", kind: "view", match_code: "R2-1", slot: 1, source_page: "1.html",
    loaded_ref: loadedRef,
  });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.strictEqual(r.data.enabled, true, JSON.stringify(r.data));
  assert.ok(!(r.data.warnings || []).some((w) => w.code === "MATCH_CONFIG_CHANGED"), JSON.stringify(r.data.warnings));
  const fp1 = r.data.presets_fingerprint;
  assert.ok(typeof fp1 === "string" && fp1.length > 0, "report must include presets_fingerprint");
  log("report -> enabled=true, fingerprint present, no config-changed warning");

  // 3b. OES 側で試合を編集(チーム名変更)→ MATCH_CONFIG_CHANGED 警告
  psql(`UPDATE public.matches SET red_team_name='紅組改' WHERE id='${matchId}';`);
  r = await callK("kuawase-sync-report", TOKEN, {
    event_id: "r2-rp1b", device_id: "devR2", kind: "view", match_code: "R2-1", slot: 1, source_page: "1.html",
    loaded_ref: loadedRef,
  });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.ok((r.data.warnings || []).some((w) => w.code === "MATCH_CONFIG_CHANGED"), JSON.stringify(r.data.warnings));
  assert.notStrictEqual(r.data.presets_fingerprint, fp1, "fingerprint must change when a match is edited");
  psql(`UPDATE public.matches SET red_team_name='紅組' WHERE id='${matchId}';`);
  log("edit match on OES -> MATCH_CONFIG_CHANGED warning + fingerprint changed");

  // 3c. 同会場・同一タイムラインの試合作成 → 409 duplicate_timeline
  r = await callAdmin("admin-setup-match", {
    venue_code: "default", match_code: "R2-DUP", match_name: "重複TL", timeline: 96, num_bouts: 3,
  });
  assert.strictEqual(r.status, 409, JSON.stringify(r.data));
  assert.strictEqual(r.data.error, "duplicate_timeline");
  log("same venue + same timeline -> 409 duplicate_timeline");

  // 3d. 同一タイムラインの他試合に同一審査員の割当 → 409 same_timeline_judge_conflict
  //     (R2-B は psql で直接作成し、割当 API 側の拒否を検証する)
  const defVenueId = psql("SELECT id FROM public.venues WHERE code='default';");
  psql(`INSERT INTO public.matches (code, name, timeline, num_bouts, venue_id) VALUES ('R2-B', 'tl96別試合', 96, 3, '${defVenueId}');`);
  r = await callAdmin("admin-set-match-judges", {
    venue_code: "default", match_code: "R2-B", judge_ids: [judgeId],
  });
  assert.strictEqual(r.status, 409, JSON.stringify(r.data));
  assert.strictEqual(r.data.error, "same_timeline_judge_conflict");
  assert.ok((r.data.conflicts || []).some((c) => c.other_match_code === "R2-1"), JSON.stringify(r.data));
  log("assign same judge to another same-TL match -> 409 same_timeline_judge_conflict");

  // 3e. 別タイムラインでも、担当審査員が審査中(R2-1 受付中)の試合は開始不可
  psql(`INSERT INTO public.matches (code, name, timeline, num_bouts, venue_id) VALUES ('R2-C', 'tl95別試合', 95, 3, '${defVenueId}');`);
  const r2cId = psql("SELECT id FROM public.matches WHERE code='R2-C';");
  psql(`INSERT INTO public.expected_judges (match_id, judge_id, sort_order) VALUES ('${r2cId}', '${judgeId}', 1);`);
  r = await callK("kuawase-sync-control", TOKEN, {
    event_id: "r2-smc", device_id: "devR2", action: "SET_MATCH", match_code: "R2-C",
  });
  assert.strictEqual(r.status, 409, JSON.stringify(r.data));
  assert.strictEqual(r.data.error, "judge_busy_conflict");
  assert.strictEqual(psql("SELECT epoch FROM public.state WHERE venue_id='" + defVenueId + "';"), "1", "state must be unchanged");
  psql(`DELETE FROM public.expected_judges WHERE match_id='${r2cId}'; DELETE FROM public.matches WHERE code IN ('R2-B','R2-C');`);
  log("judge busy in another accepting match -> SET_MATCH blocked (judge_busy_conflict)");

  // 4. 未提出のまま CONFIRM → 拒否
  r = await callK("kuawase-sync-control", TOKEN, {
    event_id: "r2-cf0", device_id: "devR2", action: "CONFIRM", match_code: "R2-1", slot: 1,
  });
  assert.strictEqual(r.status, 400, JSON.stringify(r.data));
  assert.ok(String(r.data.error).includes("not all judges"), JSON.stringify(r.data));
  log("CONFIRM without submissions -> rejected");

  // 5. 提出 → CONFIRM(E5のみ): epoch は進まず accepting=false、snapshot に句
  function submit(epoch, redFlag, whiteFlag) {
    psql(`INSERT INTO public.submissions (match_id, judge_id, epoch, revision, red_work, red_app, red_total, red_flag, white_work, white_app, white_total, white_flag) VALUES ('${matchId}', '${judgeId}', ${epoch}, 1, 5, 2, 7, ${redFlag}, 4, 0, 4, ${whiteFlag});`);
  }
  submit(1, true, false);
  r = await callK("kuawase-sync-control", TOKEN, {
    event_id: "r2-cf1", device_id: "devR2", action: "CONFIRM", match_code: "R2-1", slot: 1,
    haiku: { red: "紅の句一", white: "白の句一" },
  });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.strictEqual(r.data.applied.action, "CONFIRM");
  assert.strictEqual(r.data.applied.winner, "red");
  assert.strictEqual(r.data.is_final, false);
  assert.strictEqual(r.data.state.epoch, 1, "CONFIRM must not advance");
  assert.strictEqual(r.data.state.accepting, false);
  const snapHaiku = psql(`SELECT snapshot->'haiku'->>'red' FROM public.match_snapshots WHERE match_id='${matchId}' AND epoch=1;`);
  assert.strictEqual(snapHaiku, "紅の句一");
  log("CONFIRM -> confirmed only (epoch stays 1, accepting=false, haiku saved)");

  // 6. kuawase-get-scores: 読み上げに必要なデータが返る
  r = await callK("kuawase-get-scores", TOKEN, { device_id: "devR2" });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.strictEqual(r.data.match.code, "R2-1");
  assert.strictEqual(r.data.epoch, 1);
  assert.strictEqual(r.data.judges.length, 1);
  assert.strictEqual(r.data.judges[0].voice_key, "r2judge");
  assert.strictEqual(r.data.submissions.length, 1);
  assert.strictEqual(r.data.submissions[0].red_total, 7);
  log("get-scores -> judges + submissions for current bout");

  // 7. ADVANCE(E6のみ) → epoch=2, accepting=true
  r = await callK("kuawase-sync-control", TOKEN, {
    event_id: "r2-ad1", device_id: "devR2", action: "ADVANCE", match_code: "R2-1",
  });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.strictEqual(r.data.applied.action, "ADVANCE");
  assert.strictEqual(r.data.state.epoch, 2);
  assert.strictEqual(r.data.state.accepting, true);
  log("ADVANCE -> epoch=2 accepting=true");

  // 8. epoch2, 3 を消化して最終対戦まで
  submit(2, false, true);
  r = await callK("kuawase-sync-control", TOKEN, {
    event_id: "r2-cf2", device_id: "devR2", action: "CONFIRM", match_code: "R2-1", slot: 3,
  });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  r = await callK("kuawase-sync-control", TOKEN, { event_id: "r2-ad2", device_id: "devR2", action: "ADVANCE", match_code: "R2-1" });
  assert.strictEqual(r.data.state.epoch, 3, JSON.stringify(r.data));
  submit(3, true, false);
  r = await callK("kuawase-sync-control", TOKEN, {
    event_id: "r2-cf3", device_id: "devR2", action: "CONFIRM", match_code: "R2-1", slot: 5,
  });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.strictEqual(r.data.is_final, true);
  log("bouts 2-3 confirmed; final bout is_final=true");

  // 9. 最終対戦後の ADVANCE → 409 final_bout_reached(kk 版・secret 版とも)
  r = await callK("kuawase-sync-control", TOKEN, { event_id: "r2-ad3", device_id: "devR2", action: "ADVANCE", match_code: "R2-1" });
  assert.strictEqual(r.status, 409, JSON.stringify(r.data));
  assert.strictEqual(r.data.error, "final_bout_reached");
  r = await callAdmin("control_advance_with_secret", { venue_code: "default" });
  assert.strictEqual(r.status, 409, JSON.stringify(r.data));
  assert.strictEqual(r.data.error, "final_bout_reached");
  assert.strictEqual(psql("SELECT epoch FROM public.state WHERE current_match_id='" + matchId + "';"), "3");
  log("ADVANCE past final bout -> 409 for both kk and admin-secret E6");

  // 10. OES 側解除 → report が enabled=false を返す(kk 検出経路)
  r = await callAdmin("admin-toggle-kuawase-sync", { venue_code: "default", enabled: false });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  r = await callK("kuawase-sync-report", TOKEN, {
    event_id: "r2-rp2", device_id: "devR2", kind: "view", match_code: "R2-1", slot: 5, source_page: "5.html",
  });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.strictEqual(r.data.enabled, false, JSON.stringify(r.data));
  assert.strictEqual(psql(`SELECT enabled FROM public.kuawase_sync_status WHERE venue_id='${defVenueId}';`), "f", "report must not re-enable");
  log("admin disable -> report returns enabled=false (and stays disabled)");

  // 11. 進行中の試合の削除 → 409、current 解除後 → 削除成功
  r = await callAdmin("admin-delete-match", { match_code: "R2-1" });
  assert.strictEqual(r.status, 409, JSON.stringify(r.data));
  assert.strictEqual(r.data.error, "match_in_progress");
  psql(`UPDATE public.state SET current_match_id=NULL WHERE current_match_id='${matchId}';`);
  r = await callAdmin("admin-delete-match", { match_code: "R2-1" });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.strictEqual(psql("SELECT count(*) FROM public.matches WHERE code='R2-1';"), "0");
  assert.strictEqual(psql(`SELECT count(*) FROM public.submissions WHERE match_id='${matchId}';`), "0");
  assert.strictEqual(psql(`SELECT count(*) FROM public.match_snapshots WHERE match_id='${matchId}';`), "0");
  const delLog = psql("SELECT count(*) FROM public.event_log WHERE event_type='ADMIN_DELETE_MATCH' AND detail->>'match_code'='R2-1';");
  assert.strictEqual(delLog, "1");
  log("delete-match: 409 while current, then deleted with children + audit log");

  // 12. 会場作成 API: 新規作成で state 行も自動作成、再実行は名称更新
  psql("DELETE FROM public.state WHERE venue_id IN (SELECT id FROM public.venues WHERE code='r2-venue'); DELETE FROM public.venues WHERE code='r2-venue';");
  r = await callAdmin("admin-upsert-venue", { venue_code: "r2-venue", venue_name: "R2会場" });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.strictEqual(r.data.created, true);
  const venueStateCount = psql("SELECT count(*) FROM public.state WHERE venue_id IN (SELECT id FROM public.venues WHERE code='r2-venue');");
  assert.strictEqual(venueStateCount, "1", "state row must be created with the venue");
  r = await callAdmin("admin-upsert-venue", { venue_code: "r2-venue", venue_name: "R2会場改" });
  assert.strictEqual(r.data.created, false);
  assert.strictEqual(psql("SELECT name FROM public.venues WHERE code='r2-venue';"), "R2会場改");
  r = await callAdmin("admin-upsert-venue", { venue_code: "bad code!", venue_name: "x" });
  assert.strictEqual(r.status, 400);
  psql("DELETE FROM public.state WHERE venue_id IN (SELECT id FROM public.venues WHERE code='r2-venue'); DELETE FROM public.venues WHERE code='r2-venue';");
  log("upsert-venue: create(+state row), rename, invalid code rejected");

  // 13. 審査員削除 API: 使用中(割当あり)は 409、空なら TOKEN ごと削除
  const r2JudgeId = judgeId; // R2-1 は削除済み → 割当・提出は消えている
  const defaultVenueId = psql("SELECT id FROM public.venues WHERE code='default';");
  psql(`INSERT INTO public.matches (code, name, timeline, num_bouts, venue_id) VALUES ('R2-TMP', 'tmp', 99.9, 3, '${defaultVenueId}');`);
  const tmpMatchId = psql("SELECT id FROM public.matches WHERE code='R2-TMP';");
  psql(`INSERT INTO public.expected_judges (match_id, judge_id, sort_order) VALUES ('${tmpMatchId}', '${r2JudgeId}', 0);`);
  r = await callAdmin("admin-delete-judge", { judge_id: r2JudgeId });
  assert.strictEqual(r.status, 409, JSON.stringify(r.data));
  assert.strictEqual(r.data.error, "judge_in_use");
  psql(`DELETE FROM public.expected_judges WHERE match_id='${tmpMatchId}'; DELETE FROM public.matches WHERE id='${tmpMatchId}';`);
  r = await callAdmin("admin-delete-judge", { judge_id: r2JudgeId });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.strictEqual(psql(`SELECT count(*) FROM public.judges WHERE id='${r2JudgeId}';`), "0");
  assert.strictEqual(psql(`SELECT count(*) FROM public.access_tokens WHERE judge_id='${r2JudgeId}';`), "0");
  log("delete-judge: 409 while assigned, then deleted with tokens");

  // 14. 失効・期限切れトークンは 7 日経過で一覧取得時に自動掃除される
  psql(`INSERT INTO public.kuawase_sync_tokens (token_hash, token_last4, venue_id, label, created_at, expires_at) VALUES ('deadhash-r2', 'dead', '${defVenueId}', 'r2-dead', now() - interval '10 days', now() - interval '9 days');`);
  r = await callAdmin("admin-list-kuawase-tokens", {});
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.ok(!(r.data.tokens || []).some((t) => t.token_last4 === "dead"), "old expired token must be purged");
  assert.strictEqual(psql("SELECT count(*) FROM public.kuawase_sync_tokens WHERE token_hash='deadhash-r2';"), "0");
  log("dead token older than 7 days -> purged on list");

  // 15. トークンの手動削除(admin-delete-kuawase-token)
  psql(`INSERT INTO public.kuawase_sync_tokens (token_hash, token_last4, venue_id, label, created_at, expires_at) VALUES ('manualdel-r2', 'mdel', '${defVenueId}', 'r2-manual', now(), now() + interval '1 day');`);
  r = await callAdmin("admin-delete-kuawase-token", { token_hash: "manualdel-r2" });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.strictEqual(psql("SELECT count(*) FROM public.kuawase_sync_tokens WHERE token_hash='manualdel-r2';"), "0");
  const delTokenLog = psql("SELECT count(*) FROM public.event_log WHERE event_type='KUAWASE_TOKEN_DELETED' AND detail->>'token_last4'='mdel';");
  assert.strictEqual(delTokenLog, "1");
  psql("DELETE FROM public.event_log WHERE event_type='KUAWASE_TOKEN_DELETED' AND detail->>'token_last4'='mdel';");
  r = await callAdmin("admin-delete-kuawase-token", { token_hash: "manualdel-r2" });
  assert.strictEqual(r.status, 404);
  log("manual token delete -> removed + audit log, second delete 404");

  // 後始末(自分の token・テスト用候補のみ。実運用側は kk の再接続で自動同期される)
  psql("DELETE FROM public.kuawase_sync_tokens WHERE label='r2'; DELETE FROM public.kuawase_sync_status WHERE venue_id=(SELECT id FROM public.venues WHERE code='default'); DELETE FROM public.kuawase_candidates;");
  console.log("\nRound2 E2E: all steps passed");
}

main().catch((e) => {
  console.error("Round2 E2E FAILED:", e.message);
  process.exit(1);
});
