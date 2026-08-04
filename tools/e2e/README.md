# KHB-Kuawase 連携 E2E テスト

ローカル Supabase に対して kuawase 連携 API(Phase 1-2)を一気通貫で検証するスクリプト。
2026-07-10 の Phase 2 完了時点で全ステップ通過を確認済み。

## 前提

- Docker + `supabase start` 済み(ポートは既定の 54321/54322)
- Edge Functions を配信中:
  `npx supabase functions serve --env-file supabase/functions/.env`
  (`.env` に `ADMIN_SETUP_SECRET` が必要)
- migration 適用済み: `npx supabase migration up`
- `e2e-kk.js` は KHB-Kuawase リポジトリの実コード
  (`apps/khb-kuawase/src/ipc/oes-sync-ipc.js`)を直接 require する。
  場所が既定(`../Kuawase-intergrated`)と違う場合は `KK_APP_DIR` 環境変数で指定。

## 実行順(依存あり)

```sh
node tools/e2e/e2e-oes.js            # OES API 全 22 ステップ(試合 E2E-1 を作成。
                                     # 披講句が revealed_haiku に写り anon で読めることも検証)
node tools/e2e/e2e-disable-check.js  # 連携解除が受動 report で戻らないことの DB 検証
node tools/e2e/e2e-kk.js             # kk main プロセス実装の実接続検証(E2E-1 を使用)
node tools/e2e/e2e-phase3.js         # CONFIRM_AND_ADVANCE(E5+E6)・DISCONNECT(自己完結、P3-1 を作成)
node tools/e2e/e2e-judge-haiku.js    # 審査員向け披講済み句 API(自己完結)
node tools/e2e/e2e-round2.js         # CONFIRM/ADVANCE 個別・final_bout ガード・get-scores・
                                     # report の enabled・delete-match・<br> sanitize(自己完結、R2-1 を作成)
node tools/e2e/e2e-venue-admin.js    # 会場管理トークン(スコープ強制・master専用操作)(自己完結)
```

- ローカル edge runtime のホットリロードによる一過性 502 は自動リトライする。
- 再実行前・実行後のクリーンアップ。**必ず会場(`default`)スコープで流すこと。**
  E2E が触るのは `default` 会場だけなので、他会場の行を消す理由は無い:

```sql
DELETE FROM public.kuawase_sync_tokens
  WHERE venue_id=(SELECT id FROM public.venues WHERE code='default');
DELETE FROM public.kuawase_sync_status
  WHERE venue_id=(SELECT id FROM public.venues WHERE code='default');
DELETE FROM public.kuawase_candidates
  WHERE venue_id=(SELECT id FROM public.venues WHERE code='default');
DELETE FROM public.revealed_haiku
  WHERE venue_id=(SELECT id FROM public.venues WHERE code='default');
UPDATE public.state SET current_match_id=NULL
  WHERE current_match_id IN (SELECT id FROM public.matches WHERE code='E2E-1');
DELETE FROM public.event_log
  WHERE match_id IN (SELECT id FROM public.matches WHERE code='E2E-1');
DELETE FROM public.matches WHERE code='E2E-1';
```

> **なぜ会場スコープが必須か（2026-08-04 に実害寸前だった）**
>
> 以前ここには `DELETE FROM public.kuawase_sync_tokens;` のように WHERE 句の無い
> 全件削除が並んでいた。実機 kk は別会場(例: 会場 B)で稼働しており、その状態でこれを
> 流すと**他会場の連携トークンと連携状態(`enabled` / `last_view` / 端末バインド)まで
> 消える**。トークンが消えると kk は 401 になり、**再発行して kk に貼り直すまで連携が
> 止まる**。実際 2026-08-04 の実行前には会場 B の `kuawase_sync_status` 行が存在しており、
> 旧 SQL のままなら巻き添えで消えていた。
>
> `event_log` から `event_type LIKE 'KUAWASE%'` を外したのも同じ理由(全会場の連携監査ログが
> 消えるため)。E2E-1 の試合に紐づく行だけを消せば足りる。
>
> スクリプト本体(`e2e-phase3` / `e2e-round2` など)は既に会場スコープ化済みで、
> この手動 SQL だけが取り残されていた。

注意: `e2e-oes.js` の SET_MATCH は対象 venue(default)の `state` を実際に書き換える。
本番プロジェクトに向けて実行しないこと(URL がローカル固定なのはそのため)。
