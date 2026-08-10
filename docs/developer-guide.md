# KHB オンライン採点シート — 開発者ガイド

## 1. アーキテクチャ概要

```
┌─────────────┐   ┌──────────────────┐   ┌───────────────────┐
│ 静的 HTML/JS │──→│ Supabase REST API │──→│ PostgreSQL (RLS)  │
│ (ブラウザ)   │   │ (読み取り専用)    │   │                   │
└─────────────┘   └──────────────────┘   └───────────────────┘
       │                                          ↑
       ↓                                          │
┌─────────────────────┐                           │
│ Supabase Edge Func. │───────────────────────────┘
│ (Deno / service_role)│
└─────────────────────┘
```

- **フロントエンド**: 静的 HTML＋バニラ JS（フレームワークなし）
- **バックエンド**: Supabase Edge Functions（Deno / TypeScript）
- **データベース**: PostgreSQL（Supabase ホスティング）
- **認証モデル**: anon は SELECT のみ。書き込みは全て Edge Functions（`service_role`）経由
- **管理者認証**: 環境変数 `ADMIN_SETUP_SECRET` との定数時間比較
- **審査員認証**: `access_tokens` テーブルでトークン照合

---

## 2. データベーススキーマ

### 2.1 テーブル一覧

| テーブル | 概要 | 主キー |
|----------|------|--------|
| `venues` | 会場マスタ | `id` (uuid) |
| `judges` | 審査員マスタ | `id` (uuid) |
| `matches` | 試合マスタ | `id` (uuid) |
| `state` | 会場ごとの進行状態（1行/会場） | `venue_id` (uuid) |
| `expected_judges` | 試合×審査員の割り当て | (`match_id`, `judge_id`) 複合 |
| `submissions` | 審査員の採点データ | `id` (uuid) |
| `match_snapshots` | 対戦確定時のスナップショット | `id` (bigint) |
| `access_tokens` | 審査員トークン | `token` (text) |
| `event_log` | イベント監査ログ | `id` (bigint) |

### 2.2 venues

| カラム | 型 | 制約 |
|--------|------|------|
| `id` | uuid | PK, DEFAULT `gen_random_uuid()` |
| `code` | text | NOT NULL, UNIQUE |
| `name` | text | NOT NULL |
| `created_at` | timestamptz | DEFAULT `now()` |

初期データ: `('default', 'メイン会場')`

### 2.3 judges

| カラム | 型 | 制約 |
|--------|------|------|
| `id` | uuid | PK, DEFAULT `gen_random_uuid()` |
| `name` | text | NOT NULL |
| `created_at` | timestamptz | DEFAULT `now()` |
| `voice_key` | text | UNIQUE, nullable |

### 2.4 matches

| カラム | 型 | 制約 |
|--------|------|------|
| `id` | uuid | PK, DEFAULT `gen_random_uuid()` |
| `code` | text | UNIQUE, nullable |
| `name` | text | nullable |
| `created_at` | timestamptz | DEFAULT `now()` |
| `red_team_name` | text | nullable |
| `white_team_name` | text | nullable |
| `num_bouts` | integer | nullable |
| `timeline` | real | NOT NULL, DEFAULT `1` |
| `venue_id` | uuid | NOT NULL, FK → `venues(id)` |

### 2.5 state（会場ごとシングルトン）

| カラム | 型 | 制約 |
|--------|------|------|
| `epoch` | integer | NOT NULL, DEFAULT `1` |
| `accepting` | boolean | NOT NULL, DEFAULT `false` |
| `e3_reached` | boolean | NOT NULL, DEFAULT `false` |
| `updated_at` | timestamptz | DEFAULT `now()` |
| `current_match_id` | uuid | FK → `matches(id)`, nullable |
| `scoreboard_visible` | boolean | DEFAULT `false` |
| `red_wins` | integer | NOT NULL, DEFAULT `0` |
| `white_wins` | integer | NOT NULL, DEFAULT `0` |
| `wins_updated_at` | timestamptz | NOT NULL, DEFAULT `now()` |
| `venue_id` | uuid | PK, FK → `venues(id)` |

`venue_id` が主キーのため、1 会場につき state は 1 行。

### 2.6 expected_judges

| カラム | 型 | 制約 |
|--------|------|------|
| `match_id` | uuid | PK (複合), FK → `matches(id)` ON DELETE CASCADE |
| `judge_id` | uuid | PK (複合), FK → `judges(id)` ON DELETE CASCADE |
| `sort_order` | integer | DEFAULT `0` |

### 2.7 submissions

| カラム | 型 | 制約 |
|--------|------|------|
| `id` | uuid | PK, DEFAULT `gen_random_uuid()` |
| `match_id` | uuid | NOT NULL, FK → `matches(id)` ON DELETE CASCADE |
| `judge_id` | uuid | NOT NULL, FK → `judges(id)` |
| `epoch` | integer | NOT NULL |
| `revision` | integer | NOT NULL, DEFAULT `1` |
| `red_work` | integer | NOT NULL |
| `red_app` | integer | NOT NULL |
| `red_total` | integer | NOT NULL |
| `red_flag` | boolean | NOT NULL |
| `white_work` | integer | NOT NULL |
| `white_app` | integer | NOT NULL |
| `white_total` | integer | NOT NULL |
| `white_flag` | boolean | NOT NULL |
| `created_at` | timestamptz | DEFAULT `now()` |
| `updated_at` | timestamptz | DEFAULT `now()` |

**ユニーク制約**: `submissions_match_judge_epoch_idx` ON `(match_id, judge_id, epoch)` — 1審査員 × 1試合 × 1epoch に 1 行。UPDATE（revision++）で上書き。

### 2.8 match_snapshots

| カラム | 型 | 制約 |
|--------|------|------|
| `id` | bigint | PK, シーケンス |
| `match_id` | uuid | NOT NULL, FK → `matches(id)` ON DELETE CASCADE |
| `epoch` | integer | NOT NULL |
| `snapshot` | jsonb | NOT NULL |
| `created_at` | timestamptz | NOT NULL, DEFAULT `now()` |
| `github_path` | text | nullable |
| `github_pushed_at` | timestamptz | nullable |
| `winner` | text | CHECK (`'red'` / `'white'` / `'draw'`), nullable |

**ユニーク制約**: `match_snapshots_match_epoch_unique` ON `(match_id, epoch)`

**snapshot JSON 構造** (spec_version `v3.0`):
```json
{
  "spec_version": "v3.0",
  "venue": {
    "id": "uuid",
    "code": "A"
  },
  "match": {
    "id": "uuid",
    "code": "A-1",
    "name": "予選A 1試合目"
  },
  "teams": {
    "red": "紅チーム名",
    "white": "白チーム名"
  },
  "epoch": 1,
  "bout": { "slot": 1, "label": "先鋒戦" },
  "haiku": {
    "red": null,
    "white": null
  },
  "saved_at": "ISO 8601",
  "items": [
    {
      "judge_id": "uuid",
      "judge_name": "string",
      "sort_order": 1,
      "revision": 1,
      "red": { "work_point": 7, "app_point": 1, "total": 8, "flag": true },
      "white": { "work_point": 6, "app_point": 0, "total": 6, "flag": false }
    }
  ]
}
```

- `venue`: 会場情報（id, code）
- `teams`: 紅白チーム名（`{ red, white }` 構造）
- `haiku`: 句情報プレースホルダ（将来のソフトウェア連携用、現在は `null`）
- `items[]`: `sort_order` 昇順でソート済み。`revision` は提出修正回数
- 旧バージョン (`v2.8-bout`) にあった items 内の `match_id`, `match_code`, `match_name`, `epoch` の重複は廃止

### 2.9 access_tokens

| カラム | 型 | 制約 |
|--------|------|------|
| `token` | text | PK |
| `judge_id` | uuid | NOT NULL, FK → `judges(id)` ON DELETE CASCADE |
| `role` | text | NOT NULL, DEFAULT `'judge'` |
| `created_at` | timestamptz | DEFAULT `now()` |
| `venue_id` | uuid | FK → `venues(id)`, nullable |

トークン形式: `khb-` + 16 バイトの暗号論的乱数 hex 文字列。

### 2.10 event_log

| カラム | 型 | 制約 |
|--------|------|------|
| `id` | bigint | PK, シーケンス |
| `event_type` | text | NOT NULL |
| `match_id` | uuid | nullable |
| `judge_id` | uuid | nullable |
| `epoch` | integer | nullable |
| `detail` | jsonb | nullable |
| `created_at` | timestamptz | DEFAULT `now()` |

`event_type` の値: `E1`, `E2`, `E3`, `E5`, `E6`, `SET_MATCH`

### 2.11 外部キー一覧

| ソース | カラム | 参照先 | ON DELETE |
|--------|--------|--------|-----------|
| `access_tokens.judge_id` | → | `judges(id)` | CASCADE |
| `access_tokens.venue_id` | → | `venues(id)` | — |
| `expected_judges.match_id` | → | `matches(id)` | CASCADE |
| `expected_judges.judge_id` | → | `judges(id)` | CASCADE |
| `match_snapshots.match_id` | → | `matches(id)` | CASCADE |
| `state.current_match_id` | → | `matches(id)` | — |
| `state.venue_id` | → | `venues(id)` | — |
| `submissions.match_id` | → | `matches(id)` | CASCADE |
| `submissions.judge_id` | → | `judges(id)` | — |
| `matches.venue_id` | → | `venues(id)` | — |

---

## 3. RLS ポリシー

全テーブルで RLS が有効。`service_role`（Edge Functions）は RLS バイパス。

| テーブル | ポリシー | 操作 | ロール | ルール |
|----------|----------|------|--------|--------|
| `submissions` | `submissions_select` | SELECT | anon, authenticated | `USING (true)` |
| `match_snapshots` | `match_snapshots_select` | SELECT | anon, authenticated | `USING (true)` |
| `state` | `state_select` | SELECT | anon, authenticated | `USING (true)` |
| `matches` | `matches_select` | SELECT | anon, authenticated | `USING (true)` |
| `judges` | `judges_select` | SELECT | anon, authenticated | `USING (true)` |
| `expected_judges` | `expected_judges_select` | SELECT | anon, authenticated | `USING (true)` |
| `venues` | `venues_select` | SELECT | anon, authenticated | `USING (true)` |
| `access_tokens` | （なし） | SELECT | anon | アクセス不可。管理用 Edge Function 経由のみ |

**書き込みなし**: anon/authenticated からの INSERT/UPDATE/DELETE はすべて拒否（Edge Functions の `service_role` のみ）。  
**event_log**: anon/authenticated からの全操作を拒否。

---

## 4. Edge Functions API リファレンス

全関数共通仕様:
- **HTTP メソッド**: POST のみ（他は 405）
- **CORS**: 許可オリジンのみ許可、OPTIONS で preflight 対応
- **DB 接続**: `service_role` キーで Supabase クライアント作成（RLS バイパス）
- **認証**: リクエストボディの `admin_secret` を環境変数 `ADMIN_SETUP_SECRET` と定数時間比較

### 4.1 admin-setup-match

**目的**: 試合・審査員・トークンの一括セットアップ

```
POST /functions/v1/admin-setup-match

Body:
{
  "admin_secret": "string",
  "venue_code": "string (default: 'default')",
  "match_code": "string (必須)",
  "match_name": "string (必須)",
  "timeline": number (必須),
  "num_bouts": number (default: 5),
  "red_team_name": "string?",
  "white_team_name": "string?",
  "judges": [{ "name": "string" }],
  "token_prefix": "string (default: 'khb-')",
  "token_length": "number (default: 8, random hex chars)"
}
```

**処理フロー**:
1. `venues` → `venue_code` で `venue_id` 解決（404 if not found）
2. `matches` を `code` で検索 → 存在すれば UPDATE、なければ INSERT（`venue_id` 付き）
3. 各審査員（入力配列順）:
   - `judges` を `name` で検索 → なければ INSERT
   - `expected_judges` を DELETE → INSERT（`sort_order = judges[]` の順番）
   - `access_tokens` → 既存あれば再利用、なければ `token_prefix` + ランダムhex文字列（長さ `token_length`）で生成

**レスポンス (200)**:
```json
{
  "ok": true,
  "match": { "id", "code", "name", "timeline", "num_bouts" },
  "judge_tokens": [{ "judge_id", "judge_name", "token", "role" }]
}
```

### 4.2 admin-add-judge

**目的**: 審査員追加（＋トークン自動生成）

```
POST /functions/v1/admin-add-judge

Body:
{
  "admin_secret": "string",
  "name": "string (必須)",
  "voice_key": "string?",
  "token_prefix": "string (default: 'khb-')",
  "token_length": "number (default: 8, random hex chars)"
}
```

**処理**: `judges` を name で upsert → `access_tokens` を検索/生成

**レスポンス**: `{ ok, judge_id, judge_name, token }`

### 4.3 admin-patch-state

**目的**: state の部分更新

```
POST /functions/v1/admin-patch-state

Body:
{
  "admin_secret": "string",
  "venue_code": "string (default: 'default')",
  "patch": {
    "accepting": boolean?,
    "scoreboard_visible": boolean?,
    "epoch": integer? (>= 1)
  }
}
```

**処理**: `patch` からホワイトリストフィールドのみ抽出 → `state` を `venue_id` で UPDATE

**レスポンス**: `{ ok, venue_code, state: { accepting, scoreboard_visible, epoch, venue_id } }`

### 4.4 admin-set-match-judges

**目的**: 試合の審査員割り当て（並び順含む）

```
POST /functions/v1/admin-set-match-judges

Body:
{
  "admin_secret": "string",
  "venue_code": "string (default: 'default')",
  "match_code": "string (必須)",
  "match_name": "string?",
  "red_team_name": "string?",
  "white_team_name": "string?",
  "num_bouts": number?,
  "judge_ids": ["uuid", ...] (必須, min 1, 順序=sort_order)
}
```

**処理**:
1. `venues` → `venue_id` 解決
2. `matches` を `code` で upsert（`venue_id` 設定）
3. `expected_judges` を `match_id` で全削除 → `judge_ids` を `sort_order` 付きで再 INSERT

**レスポンス**: `{ ok, match: { id, code }, judge_count, venue_code }`

### 4.5 control_set_current_match_with_secret (SET_MATCH)

**目的**: 現在の試合を設定

```
POST /functions/v1/control_set_current_match_with_secret

Body:
{
  "admin_secret": "string",
  "venue_code": "string (default: 'default')",
  "match_code": "string (必須)",
  "epoch": number (default: 1)
}
```

**処理**:
1. `venues` → `venue_id`、`matches` → `match_id` 解決
2. **会場チェック**: `matchRow.venue_id !== venueId` → **403 エラー**（「この試合は別の会場に所属」）
3. **勝数復元**: `match_snapshots` から `match_id` の `winner` を集計 → `red_wins`, `white_wins`
4. **E3 再判定**: `expected_judges` と `submissions` を比較し、当該 epoch で全審査員提出済みなら `e3_reached=true`、そうでなければ `false`
5. `state` を UPDATE: `current_match_id`, `epoch`, `accepting=true`, `e3_reached`（再判定結果）, `red_wins`, `white_wins`
6. `event_log` に `SET_MATCH` 記録

**レスポンス**: `{ ok, match: { id, code, name }, epoch, accepting: true }`

### 4.6 control_confirm_with_secret (E5)

**目的**: 対戦を確定（スナップショット保存＋勝敗決定）

```
POST /functions/v1/control_confirm_with_secret

Body:
{
  "admin_secret": "string",
  "venue_code": "string (default: 'default')",
  "match_code": "string (必須)"
}
```

**処理**:
1. `venues` → `venue_id`、`matches` → `match_id`・`num_bouts` 解決
2. `state` から `epoch` 取得
3. `slot = getSlot(epoch, num_bouts)`、`slot_label = getBoutLabel(epoch, num_bouts)` を計算（DB 参照なし）
4. `expected_judges` → 全期待審査員 ID + `sort_order`
5. `submissions` → `match_id` + `epoch` の提出データ取得（**全員未提出なら 400**）
6. スナップショット JSON を構築（`spec_version: "v3.0"`、`sort_order` 昇順ソート）
7. **Winner 判定**: `decideWinnerFromSnapshotItems()` で旗数カウント → `"red"` / `"white"` / `"draw"`
8. `match_snapshots` に UPSERT（`onConflict: "match_id,epoch"`）
9. **累計勝数再集計**: `match_snapshots` WHERE `match_id` の全 `winner` を COUNT
10. `state` UPDATE: `accepting=false`, `red_wins`, `white_wins`, `wins_updated_at`
11. `event_log` に `E5` 記録

**Winner 判定アルゴリズム**:
```typescript
function decideWinnerFromSnapshotItems(items): "red" | "white" | "draw" {
  let redFlags = 0, whiteFlags = 0;
  for (const item of items) {
    if (item.red.flag) redFlags++;
    if (item.white.flag) whiteFlags++;
  }
  if (redFlags > whiteFlags) return "red";
  if (whiteFlags > redFlags) return "white";
  return "draw";
}
```

**レスポンス**:
```json
{
  "ok": true, "event_type": "E5",
  "match_id", "epoch", "snapshot_count",
  "slot", "slot_label", "winner",
  "red_wins", "white_wins"
}
```

### 4.7 control_advance_with_secret (E6)

**目的**: 次の対戦へ進行

```
POST /functions/v1/control_advance_with_secret

Body:
{
  "admin_secret": "string",
  "venue_code": "string (default: 'default')"
}
```

**処理**:
1. `state` 取得
2. `epoch` +1、`accepting=true`、`e3_reached=false` に UPDATE
3. `event_log` に `E6` 記録

**レスポンス**: `{ ok, event_type: "E6", venue_code, from_epoch, to_epoch }`

### 4.8 judge-submit-with-token

**目的**: 審査員の採点情報取得＋採点提出

```
POST /functions/v1/judge-submit-with-token

Body:
{
  "token": "string (必須)",
  "mode": "info" | undefined,
  "payload": {
    "red": { "work": N, "app": N, "total": N, "flag": boolean },
    "white": { "work": N, "app": N, "total": N, "flag": boolean }
  }
}
```

#### 候補試合選択アルゴリズム（タイムライン方式）

```
1. access_tokens → judge_id を取得
2. state の全行取得（accepting 問わず）
3. 各行の current_match_id について:
   - expected_judges に自分の judge_id があるか確認
4. match_snapshots で確定済み最大 epoch を取得
5. maxConfirmed >= num_bouts → isComplete=true（除外せず保持）
6. 候補を優先度付きソート:
   priority 0 = accepting=true  かつ 未完了   （アクティブ受付中）
   priority 1 = accepting=false かつ 未完了   （受付停止中）
   priority 2 =                      完了済み （試合終了・講評中）
   同優先度内: timeline 昇順 → match.code 辞書順
7. 先頭を選択
```

#### info モード

試合情報と既存提出データを返す。候補なしの場合は `{ waiting: true }` を返す。

**レスポンス**:
```json
{
  "ok": true, "mode": "info",
  "match": { "id", "code", "name", "red_team_name", "white_team_name", "num_bouts" },
  "epoch": 1, "accepting": true,
  "match_complete": false,
  "judge_id", "judge_name",
  "bout": { "slot": 1, "label": "先鋒戦" },
  "submission": { "red": {...}, "white": {...}, "revision": 1 } | null
}
```

- `match_complete: true` の場合: 全対戦スナップショットが保存済み（試合終了・講評中）
- 候補なし（全試合完了 or 割り当てなし）の場合: `{ waiting: true }`

#### 提出モード

**バリデーション**:
- `work`, `app`, `total`: 0–100 の有限数値
- `flag`: boolean
- `total === work + app`

**処理**:
1. `accepting=false` または `match_complete=true` → **409**
2. `submissions` を `(match_id, judge_id, epoch)` で検索:
   - なし → INSERT（**E1**）
   - あり → `revision+1` で UPDATE（**E2**）
3. `event_log` に E1/E2 記録
4. **E3 自動検知**:
   - `expected_judges` の全審査員 ID を取得
   - `submissions` で `match_id` + `epoch` の提出済み judge_id を取得
   - 全員提出済み → `state.e3_reached = true`、`event_log` に E3 記録

**レスポンス**: `{ ok, event_type, revision, match, epoch, bout }`

---

## 5. イベントライフサイクル（E1〜E6）

```
SET_MATCH: 試合開始 (epoch=1, accepting=true)
  │
  ├──→ [対戦 1 (epoch=1)]
  │      E1: 審査員が初回提出
  │      E2: 審査員が修正提出（0回以上）
  │      E3: 全審査員提出完了（自動検知）
  │      E5: 管理者が確定 → snapshot保存, winner判定, accepting=false
  │      E6: 管理者が次対戦へ → epoch=2, accepting=true, e3_reached=false
  │
  ├──→ [対戦 2 (epoch=2)]
  │      E1 → E2 → E3 → E5 → E6
  │
  ├──→ ... (num_bouts 回繰り返し)
  │
  └──→ [最終対戦 (epoch=num_bouts)]
         E1 → E2 → E3 → E5 → (試合終了)
```

### 状態遷移表

| 状態 | accepting | e3_reached | epoch | トリガー |
|------|-----------|------------|-------|----------|
| 試合開始 | `true` | `false` | 1 | SET_MATCH |
| 提出受付中 | `true` | `false` | N | E6 実行後 |
| 全員提出 | `true` | `true` | N | E3 自動検知 |
| 確定済み | `false` | `true` | N | E5 実行後 |
| 次対戦へ | `true` | `false` | N+1 | E6 実行後 |

---

## 6. タイムラインシステム

`matches.timeline`（REAL 型）による試合進行順序管理:

- **同一 timeline 値** → 同時進行（並行試合）
- **小さい値** → 先に進行
- 審査員が複数試合に割り当てられている場合、候補試合の選択優先度は通常送信モード・`info` モードともに共通:
  1. `accepting=true` かつ未完了
  2. `accepting=false` かつ未完了
  3. 試合完了済み
  - 同優先度内: timeline 昇順 → match.code 辞書順
- **受付停止中も画面を保持**: `info` モードでは、E5後などで `accepting=false` になっても、試合が未完了である限り既完了試合より優先して返す。これにより審査員画面に当該試合の採点内訳を保持できる
- **試合完了後も画面を保持**: `info` モードでは、未完了試合が他に存在しない限り `match_complete: true` を返し、審査員画面に最終採点内訳を講評終了まで表示し続ける（送信ボタンは無効化）
- 試合完了判定: `match_snapshots` の確定済み epoch 数 ≥ `matches.num_bouts`

REAL 型のため `1.5` のような中間値も可能。

---

## 7. 対戦ラベル・スロット番号（getBoutLabel / getSlot）

**`getBoutLabel(epoch, numBouts)`**: epoch と対戦数から対戦名ラベルを計算。

```typescript
function getBoutLabel(epoch: number, numBouts: number): string {
  if (numBouts === 5) {
    return ['先鋒戦', '次鋒戦', '中堅戦', '副将戦', '大将戦'][epoch - 1];
  }
  if (numBouts === 3) {
    return ['先鋒戦', '中堅戦', '大将戦'][epoch - 1];
  }
  return `第${epoch}対戦`;
}
```

**`getSlot(epoch, numBouts)`**: epoch から「ポジション番号」（先鋒=1, 次鋒=2, 中堅=3, 副将=4, 大将=5）を計算。

```typescript
function getSlot(epoch: number, numBouts: number): number {
  if (numBouts === 3) {
    // 3番勝負: 先鋒(epoch1)→slot1, 中堅(epoch2)→slot3, 大将(epoch3)→slot5
    return { 1: 1, 2: 3, 3: 5 }[epoch] ?? epoch;
  }
  return epoch; // 5番勝負・その他: slot と epoch は一致
}
```

> **注意**: `epoch` は「何対戦目か」を表す通し番号（1, 2, 3…）であり、`slot` は先鋒〜大将のポジション番号（1〜5 固定）。  
> 3 番勝負では `epoch=3, slot=5`（大将戦）のようにズレが生じる。

---

## 8. フロントエンド

### 8.1 ファイル一覧

| ファイル | 用途 |
|----------|------|
| ファイル | 用途 |
|----------|------|
| `config.js` | 全画面共通: Supabase URL・anon key・judge 用 Function URL の定義 |
| `admin-config.js` | 管理画面用: `KHBAdmin` 名前空間の初期化、DOM 参照・定数・共有 state |
| `admin-api.js` | 管理画面用: `KHBAdmin.api` を構成する REST API / Edge Function 呼び出しヘルパー |
| `admin-utils.js` | 管理画面用: `KHBAdmin.utils` を構成する UI ユーティリティ |
| `admin-ui.js` | 管理画面用: `KHBAdmin.ui` を構成する会場・試合ドロップダウン・審査員並び替え |
| `admin-audio.js` | 管理画面用: `KHBAdmin.audio` / `KHBAdmin.audioState` を構成する得点読み上げ制御 |
| `admin-scoreboard.js` | 管理画面用: `KHBAdmin.scoreboard` を構成する横型・縦型 wrapper |
| `admin-core.js` | 管理画面用: `KHBAdmin.core` を構成するデータ読み込み・イベントリスナー・初期化 |
| `admin.html` + `admin.css` | 管理パネル（試合進行・スコアボード・音声読み上げ） |
| `admin-match.html` | 試合管理（CRUD） |
| `admin-judges.html` | 審査員管理（CRUD＋トークン発行） |
| `admin-venues.html` | 会場・連携設定（会場の作成・名称変更＋KHB-Kuawase 連携トークン管理） |
| `judge.html` + `judge.css` | 審査員入力画面 |
| `scoreboard.js` | OBS 用スコアボード共通ロジック（`reorderIdsForScoreboard`・`getBoutLabel`） |
| `obs-scoreboard.js` | OBS スコアボードのデータ取得・Realtime 購読（横型・縦型で共用） |
| `obs-scoreboard.html` | OBS スコアボード（横型） |
| `obs-scoreboard-vertical.html` | OBS スコアボード（縦型）。`<body data-scoreboard-variant="vertical">` で縦型描画に切り替える |
| `winnum_obs_overlay.html` | OBS 勝数オーバーレイ |
| `snapshot_viewer.html` | 保存済み `match_snapshots.snapshot` JSON を縦型表示で確認するツール |

### 8.1.1 OBS スコアボードの Realtime 更新

`obs-scoreboard.html` と `obs-scoreboard-vertical.html` は Supabase Realtime クライアントを読み込み、以下の変更を購読する。
ロジックは両ページとも `js/obs-scoreboard.js` 1 本を共用し、レイアウトの違いは
`<body data-scoreboard-variant="vertical">` の有無だけで分岐する（描画は `buildScoreboard` /
`buildVerticalScoreboard` に委譲）。

| テーブル | フィルタ | 用途 |
|----------|----------|------|
| `state` | `venue_id=eq.<currentVenueId>` | current match、epoch、表示/非表示の即時反映 |
| `submissions` | `match_id=eq.<currentMatchId>` | 審査員提出・修正の即時反映 |
| `expected_judges` | `match_id=eq.<currentMatchId>` | 審査員割り当て変更の即時反映 |
| `matches` | `id=eq.<currentMatchId>` | 試合名・チーム名変更の即時反映 |

Realtime が使えない場合も既存の REST 再取得で動作する。購読成立後はフォールバックポーリングを低頻度化し、切断・エラー時は通常ポーリングに戻る。

### 8.1.2 審査員画面の披講句 Realtime 更新

`judge.html` は披講済みの句を `revealed_haiku` テーブルの Realtime 購読で即時反映する
（`match_code` で絞り込む。`matches.code` は全体で UNIQUE なので他会場の句は流れてこない）。

句だけ専用テーブルを設けている理由は、live な置き場である `kuawase_sync_status.last_view`
には `source_device_id` や kk の表示状態が同居しており、Realtime の `postgres_changes` が
**anon 権限で RLS を評価する**（審査員トークンを解釈できない）以上、句のために開くと行ごと
露出してしまうため。`revealed_haiku` は「披講済み＝会場で既に公開された情報」だけを持ち、
venue ごとに 1 行しか保持しない（対戦・試合が変わると `red` / `white` は null にリセット、
連携解除時は行ごと削除）。恒久保存は従来どおり `match_snapshots.snapshot.haiku`。

`judge-get-revealed-haiku` は廃止せず、次の 2 つの役割で残している。

1. 連携会場かどうか（`integrated`）の判定。これは `kuawase_sync_status.enabled` 由来で
   anon からは読めないため、Edge Function 経由でしか取得できない
2. Realtime が使えない環境・購読確立前のフォールバック

購読が成立している間、句のポーリング間隔は 5 秒から 60 秒に落ちる（試合が変わったときは
間隔に関わらず即取得する）。

あわせて `state`（epoch / accepting / 現在試合）も `venue_id` で絞って購読し、変化時だけ
`loadMatchInfo()` を呼ぶ。`state` は anon SELECT が `USING (true)` で開いており publication
にも入っているため、マイグレーションは不要。venue_id は info レスポンスの venue コードから
1 回だけ解決してキャッシュする。購読成立中は info のポーリングも 5 秒 → 20 秒に落ちる。

**ポーリングは購読が成立していても止めない。** Realtime は会場ネットワークやプロキシで
WebSocket が塞がれることがあり、購読が黙って切れた場合にポーリングが無いと画面が
古いまま復帰しない。購読状態に応じて間隔を変えるだけに留めている（OBS スコアボードも同じ方針）。

### 8.2 config.js

```javascript
window.KHB_APP_CONFIG = {
  SUPABASE_URL: 'http://127.0.0.1:54321',
  JUDGE_FUNCTION_URL: 'http://127.0.0.1:54321/functions/v1/judge-submit-with-token',
  SUPABASE_ANON_KEY: '...',
  AUDIO_BASE_URL: '../audio/',
  TOKEN_PREFIX: 'khb-',
  TOKEN_LENGTH: 8
};
```

`judge.html`、`admin.html`、`admin-match.html`、`admin-judges.html`、OBS 用 HTML はすべて `window.KHB_APP_CONFIG` を参照する。

- `AUDIO_BASE_URL`: 管理画面の得点読み上げで使う音声フォルダ
- `TOKEN_PREFIX`: 新規トークン発行時の接頭辞
- `TOKEN_LENGTH`: prefix を除いたランダムhex文字列の長さ
- ローカル検証時は `AUDIO_BASE_URL` に `../audio/` や `../audio_zundamon/` のような相対パスを指定できる

### 8.3 admin（分割 JS）主要構造

**共有名前空間**: `window.KHBAdmin`
- `config`: Supabase URL / anon key
- `constants`: Edge Function URL、ポーリング間隔、音声用定数
- `dom`: 管理画面の主要 DOM 参照
- `state`: 会場選択・試合キャッシュ・`loadData()` キュー状態
- `audioState`: 音声キュー・再生状態
- `helpers`, `api`, `utils`, `ui`, `audio`, `scoreboard`, `core`: 機能別 API

**内部状態**（`KHBAdmin.state` で管理）:
| 変数 | 型 | 説明 |
|------|------|------|
| `lastState` | object | 最新の state 行 |
| `scoreboardMode` | string | `'horizontal'` / `'vertical'` |
| `currentVenueId` | string | 選択中の会場 UUID |
| `currentVenueCode` | string | 選択中の会場コード |
| `matchesCache` | array | 試合一覧キャッシュ |
| `loadDataInFlight` | boolean | `loadData()` 実行中フラグ |
| `pendingAutoReload` | boolean | 自動再読込キュー |
| `pendingManualReload` | boolean | 手動再読込キュー |

**REST API 呼び出し**: `fetchJson(path, params)` → `SUPABASE_URL/rest/v1/{path}?{params}` GET（`apikey` + `Authorization: Bearer` ヘッダ）

**自動更新**: `KHBAdmin.constants.ADMIN_AUTO_REFRESH_MS` 間隔で 2 秒ポーリング

**主要関数**:
| 関数 | 説明 |
|------|------|
| `populateVenues()` | 会場一覧を取得しドロップダウンに反映 |
| `populateMatches()` | 選択中会場の試合一覧取得 |
| `onVenueChange()` | 会場変更ハンドラ |
| `onMatchChange()` | 試合変更ハンドラ |
| `loadData(isAuto)` | 全データ取得＋スコアボード描画＋音声キュー構築 |
| `patchState(patch)` | admin-patch-state 呼び出し |
| `onClickE5()` | E5 確定処理 |
| `onClickE6()` | E6 次対戦へ |
| `loadJudgeOrder()` | 審査員並び順の読み込み＋D&D リスト構築 |
| `saveJudgeOrder()` | 審査員並び順の保存 |
| `buildScoreboard_horizontal()` | 横型スコアボード描画 |
| `buildScoreboard_vertical()` | 縦型スコアボード描画 |
| `buildAudioSuite()` | 音声キュー構築 |

**実装メモ**:
- `admin-*.js` の主要ファイルは IIFE で閉じてあり、トップレベル関数を直接共有しない
- 共有が必要なものだけ `KHBAdmin.*` に公開する

### 8.4 scoreboard.js

**`reorderIdsForScoreboard(ids)`**: スコアボード表示用に ID 配列を中心から外側へ並び替え:
```
入力: [1, 2, 3, 4, 5, 6, 7]
出力: [6, 4, 2, 1, 3, 5, 7]  (奇数インデックスを逆順 → 偶数インデックス昇順)
```

**`buildScoreboard(expectedIds, judgesMap, subMap, meta, container)`**: OBS 用スコアボード HTML テーブル（9 行構成）:
1. 紅 旗
2. 紅 合計
3. 紅 鑑賞点
4. 紅 作品点
5. **審査員名**（中央行）
6. 白 作品点
7. 白 鑑賞点
8. 白 合計
9. 白 旗

### 8.5 judge.html の採点ロジック

**旗の自動決定（クライアント側）**:
```javascript
function updateFlagsAuto() {
  if (redTotal > whiteTotal) → 紅に旗
  else if (whiteTotal > redTotal) → 白に旗
  else {
    if (redWork > whiteWork) → 紅に旗        // 合計同点 → 作品点で判定
    else if (whiteWork > redWork) → 白に旗
    else → 旗なし（完全同点）
  }
}
```

**鑑賞点の排他制御**: `enforceAppExclusion(changedSide)` — 鑑賞点は紅白の一方のみに付与。片方に入力すると他方は 0 にリセット。

**ポーリング**: 5 秒間隔、`document.visibilityState === 'visible'` のときのみ実行。試合/epoch の変化を検知して自動リセット。

**状態変数**:

| 変数 | 型 | 説明 |
|------|------|------|
| `currentMatchId` | string\|null | 現在表示中の試合 ID |
| `currentEpoch` | number\|null | 現在の epoch |
| `currentMatchComplete` | boolean | 試合完了（講評中）フラグ |
| `hasLoadedSubmission` | boolean | 提出済みデータを読み込んだか |
| `initialSent` | boolean | 初回送信済みか |
| `inEdit` | boolean | 現在編集モードか |

**ステータス表示** (`#match-status`):

| 状態 | 表示テキスト |
|------|----------|
| `match_complete: true` | `試合終了（講評中）` |
| `accepting: false`（未完了） | `現在は受付停止中です` |
| 通常受付中 | （空白） |

`match_complete: true` のときは送信ボタンを `disabled` にし、最終採点内訳を画面に保持する。

### 8.6 音声読み上げ

審査員ごとの音声クリップ配列:
```
[judge_{voice_key}, num_{redWork}, vs, num_{whiteWork},
 kansyou_{score}_{side},
 num_{redTotal}, vs, num_{whiteTotal},
 win_{side} | win_draw_{side}]
```

全体キュー: `[start, ...全審査員clips..., end]`

再生開始時に `scoreboard_visible=true`、完了/停止時に `false` を自動設定（`admin-patch-state` 呼び出し）。

音声ファイルの参照先は `config.js` の `AUDIO_BASE_URL` で切り替える。
音声セットを差し替える場合は、少なくとも以下の命名規則に合わせること:

- 定型音声: `start.mp3`, `end.mp3`, `vs.mp3`, `kansyo_*.mp3`, `de*.mp3`
- 数字音声: `1.mp3` 〜 `12.mp3`
- 審査員音声: `judge_<voice_key>.mp3` または `judge_<judge_id>.mp3`

---

## 9. URL パラメータ一覧

| 画面 | パラメータ | 説明 |
|------|-----------|------|
| `judge.html` | `?token=khb-xxx` | 審査員トークン（必須） |
| `obs-scoreboard.html` | `?venue=<code>` | 会場コード（default: `default`） |
| `obs-scoreboard-vertical.html` | `?venue=<code>` | 会場コード（default: `default`） |
| `winnum_obs_overlay.html` | `?venue=<code>` | 会場コード（default: `default`） |
| `admin.html` | なし | 管理パネル |

---

## 10. マイグレーション履歴

| ファイル | 目的 |
|----------|------|
| `20260208041306_remote_schema.sql` | 初期スキーマ（全テーブル・FK・インデックス） |
| `20260304000001_enable_rls.sql` | RLS 有効化 + 暫定 `_temp` 書き込みポリシー |
| `20260304000002_add_venues.sql` | `venues` テーブル新設、`state.venue_id`、デフォルト会場 |
| `20260304000003_tighten_rls.sql` | `_temp` ポリシー全削除（書き込みは service_role のみ） |
| `20260306000001_timeline_and_single_token.sql` | `matches.timeline` 追加、`access_tokens.venue_id` nullable 化 |
| `20260306000002_drop_accepting_since.sql` | `state.accepting_since` カラム削除 |
| `20260306000003_matches_venue_id.sql` | `matches.venue_id` 追加（NOT NULL, FK） |
| `20260306000004_access_tokens_select_policy.sql` | `access_tokens` の anon SELECT ポリシー追加 |
| `20260708000002_enable_obs_realtime.sql` | OBS用に `state` / `submissions` / `matches` / `expected_judges` を Realtime 対象化 |
| `20260803000001_revealed_haiku.sql` | 披講済みの句を審査員端末へ配信する公開テーブル `revealed_haiku` を追加（anon SELECT 可・Realtime 対象） |

---

## 11. イベントフロー図

```
[管理者]                    [Edge Functions]              [DB]                [審査員画面]
   │                            │                         │                       │
   │── SET_MATCH ──────────────→│── state UPDATE ─────────→│                       │
   │                            │── event_log INSERT ─────→│                       │
   │                            │                         │                       │
   │── toggle accepting ──────→│── admin-patch-state ────→│                       │
   │                            │                         │                       │
   │                            │                         │←── poll (5s) ─────────│
   │                            │                         │── info response ─────→│
   │                            │                         │                       │
   │                            │←── E1 submit ──────────────────────────────────│
   │                            │── submission INSERT ───→│                       │
   │                            │── event_log E1 ────────→│                       │
   │                            │── E3 check → state ────→│                       │
   │                            │                         │                       │
   │── E5 (確定) ─────────────→│── snapshot UPSERT ─────→│                       │
   │                            │── winner 判定           │                       │
   │                            │── state UPDATE ─────────→│                       │
   │                            │── event_log E5 ────────→│                       │
   │                            │                         │                       │
   │── E6 (次対戦) ───────────→│── state UPDATE ─────────→│                       │
   │                            │── event_log E6 ────────→│                       │
```

---

## 12. ローカル開発環境

### 前提条件
- Supabase CLI
- Deno（Edge Functions 用）

### セットアップ

```bash
# Supabase ローカル起動
supabase start

# マイグレーション適用
supabase db reset

# Edge Functions 起動
supabase functions serve
```

### フロントエンド配信（docker-compose）

`http://127.0.0.1:8080` は `http-server` ではなく、リポジトリ直下の `docker-compose.yml`（nginx イメージ、ビルド時に静的ファイルを COPY）で配信している。

```bash
docker compose up -d --build
```

- `js/config.js` はコンテナ起動時に `js/config.template.js` から `envsubst` で生成される（anon key はルート `.env` の `SUPABASE_ANON_KEY`）。
- **html/js/css を変更した場合は `--build` 付きで再ビルドしないと反映されない**（イメージがビルド時点の内容を焼き込んでいるため、コンテナ再起動だけでは古いまま）。

### 環境変数

| 変数 | ローカル値 |
|------|-----------|
| `ADMIN_SETUP_SECRET` | `local-test-secret` |
| `SUPABASE_URL` | `http://127.0.0.1:54321` |
| `SUPABASE_ANON_KEY` | config.js 参照 |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase CLI 出力参照 |

### フロントエンドの URL 切り替え

`js/config.js` は **Git 管理外**（`.gitignore` 済み）。コンテナ起動時に `js/config.template.js` から
`envsubst` で生成される（値の出所はルート `.env`）。anon key を含むためコミットしないこと。

Docker を使わずに静的配信する場合のみ、`js/config.template.js` を `js/config.js` にコピーして
`${SUPABASE_URL}` などを手で埋める。`admin-config.js` は個別に URL を持たず、`config.js` を参照する。

### IDE / 型解決

`supabase/functions` は Deno / Edge Functions 前提であり、IDE の通常 TypeScript 設定では誤検出が出やすい。

- `supabase/functions/deno.json`: Deno 用設定
- `supabase/functions/tsconfig.json`: IDE 補助用 TypeScript 設定
- `supabase/functions/global.d.ts`: `Deno` と URL import の型シム

IntelliJ / VS Code で赤線が残る場合は、`supabase/functions` を Deno プロジェクトとして再読込する。

### ブラウザ確認

`file://` 直開きではなく、静的サーバー経由で確認する。

```bash
python -m http.server 8080
```

- `http://127.0.0.1:8080/html/admin.html`
- `http://127.0.0.1:8080/html/judge.html`

---

### CORS メモ

管理系 / 審査員系 Edge Function では `supabase/functions/_shared/cors.ts` で許可オリジンを検証する。

既定許可:
- `http://127.0.0.1:3000`
- `http://127.0.0.1:8080`
- `http://localhost:3000`
- `http://localhost:8080`
- `https://blackstraysheep.github.io`

追加許可が必要な場合は `ALLOWED_ORIGINS` 環境変数にカンマ区切りで設定する。

補足:
- ローカル Supabase の Kong は `functions-v1` ルートに `cors` プラグインを持つ
- そのため、最終レスポンスヘッダの `Access-Control-Allow-Origin` は Kong 側で `*` になる場合がある
- ただし Function 本体では未知の `Origin` に対して `403 forbidden origin` を返すため、アクセス制御自体は Function 側で有効

---

## 13. 配布・デプロイ

配信経路は 2 つあり、併用できる。

| 経路 | 用途 | config.js の出どころ |
|------|------|----------------------|
| **GitHub Pages（Actions）** | 本番。審査員・OBS がインターネット経由で使う | ワークフローが `js/config.template.js` から生成 |
| **docker-compose（nginx）** | ローカル開発、現地フォールバック | コンテナ起動時に entrypoint が生成 |

どちらも `js/config.template.js` から環境変数で生成する点は同じ。**`js/config.js` は Git 管理外**なので、リポジトリに実ファイルは存在しない。

### 13.1 GitHub Pages（Actions）

`.github/workflows/pages.yml` が `main` への push（と手動実行）で走り、`tools/build-static.sh` が配信物を組み立てる。

配信するのは `html/ css/ js/ audio/ audio_zundamon/` と生成した `index.html` だけ。`docs/` `supabase/` `tools/` `old/` は**含まれない**（従来の「Deploy from a branch」方式ではこれらも全て公開されていた）。

ルートの `index.html` はビルド時に生成され、meta refresh で `html/admin.html` へ送る。docker(nginx) 側で `/` を 302 で管理パネルへ回しているのと同じ挙動を、サーバー側リダイレクトが使えない Pages で再現するため。

#### 一度きりの設定

1. リポジトリ設定 → Pages → **Source を「GitHub Actions」に変更**（従来の「Deploy from a branch」のままだとワークフローの成果物が反映されない）
2. リポジトリ設定 → Secrets and variables → Actions → **Variables** に登録:

| 変数 | 必須 | 例 |
|------|------|-----|
| `SUPABASE_URL` | ✅ | `https://xxxx.supabase.co` |
| `SUPABASE_ANON_KEY` | ✅ | `eyJhbGciOi...` |
| `AUDIO_BASE_URL` | | 未設定なら `../audio_zundamon/` |
| `TOKEN_PREFIX` | | 未設定なら `khb-` |
| `TOKEN_LENGTH` | | 未設定なら `32` |

anon key は**秘密ではない**。配信された `config.js` に必ず載る＝ブラウザで誰でも読める値であり、保護は RLS 側が担う。そのため Secrets ではなく Variables でよい。

CORS については `https://blackstraysheep.github.io` が `_shared/cors.ts` の既定許可に入っているため、Pages 配信では追加設定は不要。

#### ローカルでの確認

ワークフローを通さずに同じ成果物を作れる。

```bash
OUT_DIR=dist \
SUPABASE_URL=http://127.0.0.1:54321 \
SUPABASE_ANON_KEY=<ローカルの anon key> \
  ./tools/build-static.sh

# 配信して確認（Origin を許可済みの :3000 にする）
docker run --rm -p 3000:80 -v "$PWD/dist:/usr/share/nginx/html:ro" nginx:1.27-alpine
```

### 13.2 協力先ごとに配信を分ける

協力先が**自分の Supabase プロジェクトを持つ**場合、`SUPABASE_URL` と anon key が変わるため配信物も分ける必要がある。1 つの Pages サイト内にサブディレクトリを作れば対応できる。

```
https://blackstraysheep.github.io/khb_onlinesheet/           ← 本番
https://blackstraysheep.github.io/khb_onlinesheet/partner-a/ ← 協力先A
```

手順:

1. Variables に協力先用の値を追加する（例: `SUPABASE_URL_PARTNER_A` / `SUPABASE_ANON_KEY_PARTNER_A`）
2. `pages.yml` の「配信物を組み立てる」ステップを複製し、`OUT_DIR` を `dist/partner-a` に、`vars.*` を協力先用の名前に変える
3. **協力先の Supabase 側で** `ALLOWED_ORIGINS` に `https://blackstraysheep.github.io` を設定する（協力先のプロジェクトから見ると、この Origin は既定許可に入っていないため必須）
4. 協力先の Supabase に migration を適用し（`supabase db push`）、Edge Functions をデプロイする

資産は `html`+`css`+`js`+`audio` 系を合わせて 4MB 弱なので、環境ごとに複製しても問題にならない。

協力先に fork させる方法もあるが、更新のたびに相手側で追従作業が発生するため、こちらで 1 サイトにまとめて配る方が保守しやすい。

### 13.3 会場管理トークンで共有する（Supabase を分けない場合）

協力先に**自分の Supabase を持たせない**なら、配信物を分ける必要はない。本番の 1 サイトをそのまま使い、会場管理トークン（`venue_admin_tokens`、7.x 参照）を発行して渡す。相手は自分の会場の試合・審査員・進行のみ操作でき、他会場には触れない。渡すものは URL とトークンだけで、デプロイ作業は発生しない。

### 13.4 現地フォールバック

Pages は push しただけでは反映されず、ワークフローが失敗すると公開されない。大会直前に配信を差し替えたい場合に備え、docker-compose 配信を現地フォールバックとして用意しておくとよい（12.x 参照）。

会場 LAN で運用する場合の注意:

- `SUPABASE_URL` を運営 PC の LAN IP に向ける（`127.0.0.1` のままでは審査員端末から届かない）
- その Origin（例 `http://192.168.1.10:8080`）を `ALLOWED_ORIGINS` に追加する
- 会場 Wi-Fi の client isolation（AP アイソレーション）が有効だと端末間通信ができず成立しない。持ち込みルーターを使うか、事前に確認すること
- HTTPS ではないため、ブラウザによっては警告が出る
