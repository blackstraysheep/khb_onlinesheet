# 将来の改善項目

このドキュメントでは、現在のコードベースで検討すべき改善項目について説明します。

---

## 1. ドキュメント運用方針

### 方針

- ✅ `user-guide.md`: 利用者向けの確定仕様
- ✅ `developer-guide.md`: 実装・運用の確定仕様
- ✅ `future-improvements.md`: 改善バックログと検討メモ（暫定案を含む）

### 運用ルール

- このファイルは削除せず、今後も「検討中」「保留」「あとで調べる」を残す。
- 項目ごとに日付と状態（案/検討中/保留/決定）を付ける。
- 確定した仕様は `user-guide.md` / `developer-guide.md` に反映し、このファイルには要約とリンクのみ残す。

---

## 2. current_match=false 時の進行操作を禁止する

> 2026-05-11: 実装済み。`js/admin-core.js` と `js/admin-utils.js` で、current match 以外を表示中のときは `受付開始/停止`、`E5`、`E6`、`Epoch設定` を無効化する。

### 問題の詳細

**対象:** `admin.html` の進行操作（受付開始/停止、E5、E6、Epoch 手動設定）

管理画面では選択中の試合を閲覧できる一方で、進行操作の実体は会場ごとの `state.current_match_id` に対して行われる。
このため、選択中試合が `current_match=false` の状態でも `accepting=true` や `epoch` の操作ができてしまい、
「見ている試合」と「実際に更新される state」がずれる。

### 問題点

- 操作者には選択中の試合を操作しているように見える
- 実際には別の `current_match_id` を持つ試合の `state` が更新されうる
- `accepting` / `epoch` の手動操作は試合進行に直結するため、運用事故の影響が大きい

### 推奨方針

最も安全なのは、`current_match=false` のときは state 操作を全面的に禁止すること。

- `受付開始/停止`
- `E5`
- `E6`
- `Epoch設定`

を disabled にし、「現在の試合に切り替えてから操作してください」と明示する。

### 代替案

1. state 操作前に、選択中試合を自動で current match に同期する
2. 閲覧用 UI と進行操作用 UI を明確に分離する

ただし 1 は暗黙の対象切替で分かりにくく、2 は UI 変更量が大きい。
短期的には「current_match=false なら操作禁止」が妥当。

---

## 3. L14: 設定ファイルのハードコード問題

> **2026-08-03: 対応済み（方法2）。** `js/config.template.js` + docker entrypoint の `envsubst` 生成に移行し、
> `js/config.js` は `.gitignore` に追加して Git 管理から外した（`git rm --cached`）。
> 以下は当時の検討記録として残す。

### 問題の詳細

**ファイル:** `js/config.js`

```javascript
const SUPABASE_URL = 'http://127.0.0.1:54321';
const SUPABASE_ANON_KEY = '<redacted>';
```

**問題点:**
- localhost URLがハードコードされている
- 本番環境にデプロイすると動作しない
- ローカル開発用のanon keyが本番環境で使われてしまう

---

### 解決策の選択肢

#### 方法1: 手動置換

**デプロイ前:**
```bash
cp js/config.js js/config.prod.js
# config.prod.js を手動で編集
```

**デプロイ時:**
```bash
cp js/config.prod.js js/config.js
git add js/config.js
git commit -m "chore: use production config"
git push production main
git reset --hard HEAD~1  # ローカル用に戻す
```

**メリット:** シンプル、追加ツール不要
**デメリット:** 手動操作でミスしやすい、Gitに本番keyが残る

---

#### 方法2: .gitignore + テンプレート（推奨）

**初期セットアップ:**

1. `js/config.example.js` を作成:

```javascript
const SUPABASE_URL = '%%SUPABASE_URL%%';
const SUPABASE_ANON_KEY = '%%SUPABASE_ANON_KEY%%';

const appConfig = Object.freeze({
  SUPABASE_URL,
  SUPABASE_ANON_KEY,
  JUDGE_FUNCTION_URL: SUPABASE_URL + '/functions/v1/judge-submit-with-token',
});

window.KHB_APP_CONFIG = appConfig;
```

2. `.gitignore` に追加:

```gitignore
# 環境固有の設定ファイル
js/config.js
```

3. README に記載:

```markdown
## セットアップ

1. `js/config.example.js` を `js/config.js` にコピー
2. Supabaseの認証情報（URL, anon key）を設定
```

**デプロイスクリプト（deploy.sh）:**

```bash
#!/bin/bash
set -e

# 環境変数から本番設定を注入
cp js/config.example.js js/config.js
sed -i "s|%%SUPABASE_URL%%|$PROD_SUPABASE_URL|g" js/config.js
sed -i "s|%%SUPABASE_ANON_KEY%%|$PROD_SUPABASE_ANON_KEY|g" js/config.js

# デプロイ処理
# ...
```

**GitHub Actions例:**

```yaml
- name: Configure production settings
  run: |
    cp js/config.example.js js/config.js
    sed -i "s|%%SUPABASE_URL%%|${{ secrets.SUPABASE_URL }}|g" js/config.js
    sed -i "s|%%SUPABASE_ANON_KEY%%|${{ secrets.SUPABASE_ANON_KEY }}|g" js/config.js
```

**メリット:**
- 本番keyがGitに入らない（セキュア）
- CI/CDで自動化しやすい
- 環境ごとの設定を明確に分離

**デメリット:**
- 初回セットアップが少し面倒
- デプロイスクリプトが必要

---

#### 方法3: ビルドツール（Vite等）で環境変数注入

**package.json:**

```json
{
  "scripts": {
    "dev": "vite",
    "build": "vite build"
  },
  "devDependencies": {
    "vite": "^5.0.0"
  }
}
```

**js/config.js:**

```javascript
const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL;
const SUPABASE_ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY;
```

**.env.development:**

```env
VITE_SUPABASE_URL=http://127.0.0.1:54321
VITE_SUPABASE_ANON_KEY=<redacted>
```

**.env.production:**

```env
VITE_SUPABASE_URL=https://your-project.supabase.co
VITE_SUPABASE_ANON_KEY=eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...
```

**デプロイ時:**

```bash
npm run build  # dist/ に本番用のファイルが生成される
```

**メリット:**
- 環境ごとの切り替えが完全自動
- モダンな開発環境
- ホットリロード等の開発体験向上

**デメリット:**
- ビルドステップが必須（静的HTMLではなくなる）
- プロジェクトが複雑化
- Node.js環境が必要

---

### 推奨アプローチ

**現時点では「方法2」（.gitignore + テンプレート）が最適です：**

1. ✅ シンプル（ビルドツール不要）
2. ✅ 安全（本番keyがGitに入らない）
3. ✅ 自動化可能（CIパイプラインで対応可）
4. ✅ 既存のプロジェクト構造を維持

---

## 3. L17: `parseOrZero` の型安全性不足

### 問題の詳細

**ファイル:** `js/judge.js:11-15`

**現在の実装:**

```javascript
function parseOrZero(s) {
  if (!s) return 0;  // 空文字列、null、undefined すべて0になる
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
}
```

**問題点:**

セレクト要素の未選択状態（`value=""`）も0として扱われるため、「未選択」と「0点」を区別できません。

---

### 問題が起きる具体的なシナリオ

#### シナリオ1: セレクト要素の未選択

**HTML:**

```html
<select class="works" data-side="red">
  <option value="">-- 選択してください --</option>
  <option value="5">5点</option>
  <option value="6">6点</option>
  <option value="7">7点</option>
</select>
```

**ユーザー操作:**
1. 審査員が「-- 選択してください --」のまま（`value=""`）
2. 「送信」ボタンを押す

**現在の挙動:**

```javascript
const redWork = parseOrZero(redElems.works.value);
// redElems.works.value === "" → parseOrZero("") → 0
```

→ **0点として送信されてしまう**

---

#### シナリオ2: 将来のコード変更でバグが再発

誰かが以下のように変更すると：

```javascript
// 悪い例：M6の検証を削除
async function sendToServer(isEdit) {
  // ... hasSelectedValue チェックを削除 ...
  const payload = {
    red: {
      work: parseOrZero(red.works && red.works.value),  // 未選択でも0になる
      // ...
    }
  };
}
```

→ 未選択が0点として送信される脆弱性が復活

---

### 修正案: `parseOrNull` 関数を追加

```javascript
function parseOrNull(s) {
  if (!s || s === '') return null;  // 明示的にnullを返す
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function parseOrZero(s) {
  const result = parseOrNull(s);
  return result !== null ? result : 0;
}
```

#### 使用例: より厳密なバリデーション

```javascript
async function sendToServer(isEdit) {
  const red = {
    work: parseOrNull(redElems.works.value),
    app: parseOrNull(redElems.app.value),
  };

  const white = {
    work: parseOrNull(whiteElems.works.value),
    app: parseOrNull(whiteElems.app.value),
  };

  // nullチェックで未選択を検出
  if (red.work === null || white.work === null) {
    setResult('作品点を両チームとも選択してください。', false);
    return false;
  }

  // 0点と未選択を区別できる
  if (red.app === null) red.app = 0;  // 鑑賞点は0でもOK
  if (white.app === null) white.app = 0;

  const payload = { red, white, isEdit };
  // ...
}
```

---

### メリット・デメリット

#### メリット:
- ✅ 未選択と0点を明確に区別できる
- ✅ 将来のバグ（M6の検証削除など）を防げる
- ✅ TypeScript導入時に型安全性が向上

#### デメリット:
- ❌ 既存コードの多くの箇所（20箇所以上）で`parseOrZero`を使っているため、変更の影響範囲が大きい
- ❌ テストが不十分だとバグを埋め込むリスク
- ❌ **現状ではM6の検証があるため、修正の実益が少ない**

---

### 結論

**L17は現時点で修正不要です：**

1. ✅ M6で入力検証が入っているため、未選択の送信は既に防止されている
2. ✅ 修正の実益よりもリスクの方が大きい
3. ✅ 将来TypeScript化する際に型システムで解決できる

**ただし、以下の場合は修正を検討すべき:**
- TypeScript へ移行する
- フォームバリデーションを大幅に変更する
- バックエンドAPIが`null`と`0`を区別する必要がある

---

## 4. Supabase Realtime への移行

> 2026-07-08: Phase 1（OBSスコアボード）は着手済み。`obs-scoreboard.js` / `obs-scoreboard-vertical.js` は Realtime 購読で `state`、現在試合の `submissions` / `expected_judges` / `matches` 変更を検知し、既存ポーリングをフォールバックとして残す構成にした。DB側は `20260708000002_enable_obs_realtime.sql` で対象テーブルを `supabase_realtime` publication に追加する。

### 現在のポーリング方式の問題点

**現状（`js/admin-core.js`, `js/obs-scoreboard.js`等）:**

```javascript
// 2秒ごとにデータを取得
setInterval(() => {
  loadData(true);
}, 2000);
```

**問題:**

1. **ネットワーク負荷**: 2秒ごとに5〜6個のREST APIリクエスト
2. **遅延**: データ変更から最大2秒の遅延
3. **無駄な通信**: 変更がなくても毎回取得
4. **バッテリー消費**: モバイル端末で不利

**具体例:**

- 管理画面（admin.html）が10台開いている
- 10台 × 6リクエスト/2秒 = **毎秒30リクエスト**
- 1時間で **108,000リクエスト**

---

### Supabase Realtime とは

Supabase が提供する WebSocket ベースのリアルタイム通信機能。
データベースの変更を **PostgreSQL の LISTEN/NOTIFY** 機能で検知し、接続中のクライアントに即座に通知します。

**仕組み:**

```
PostgreSQL
  ↓ (INSERT/UPDATE/DELETE)
  ↓ WAL (Write-Ahead Log)
  ↓
Realtime Server (Elixir)
  ↓ WebSocket
  ↓
Browser (JavaScript)
```

---

### コード比較

#### 現在のコード（ポーリング）:

```javascript
// js/admin-core.js
setInterval(async () => {
  const matches = await fetchJson('matches', { ... });
  const subs = await fetchJson('submissions', { ... });
  updateUI(matches, subs);
}, 2000);
```

#### Realtime移行後:

```javascript
// js/admin-core.js
import { createClient } from '@supabase/supabase-js';

const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

// 初回読み込み
const { data: initialData } = await supabase
  .from('submissions')
  .select('*')
  .eq('match_id', matchId)
  .eq('epoch', epoch);

updateUI(initialData);

// リアルタイム購読
const channel = supabase
  .channel('submissions-changes')
  .on(
    'postgres_changes',
    {
      event: '*',  // INSERT, UPDATE, DELETE
      schema: 'public',
      table: 'submissions',
      filter: `match_id=eq.${matchId}`
    },
    (payload) => {
      console.log('Change received!', payload);
      // payload.new にデータが入っている
      updateUI(payload.new);
    }
  )
  .subscribe();

// クリーンアップ
// supabase.removeChannel(channel);
```

---

### 移行に必要な作業

#### 1. Supabase側の設定（Realtime有効化）

Supabase ダッシュボード → Database → Replication:

```sql
-- 対象テーブルでReplicationを有効化
ALTER TABLE submissions REPLICA IDENTITY FULL;
ALTER TABLE state REPLICA IDENTITY FULL;
ALTER TABLE expected_judges REPLICA IDENTITY FULL;
```

#### 2. RLSポリシーの確認

Realtime は `anon` ロールで動作するため、SELECT ポリシーが必要です（既に設定済み）。

#### 3. フロントエンドコードの書き換え

**対象ファイル:**

- `js/admin-core.js` (管理画面の自動更新) — 未対応（Phase 2）
- `js/obs-scoreboard.js` (OBSスコアボード) — ✅ 対応済み。2026-08-03 に横型・縦型の
  スクリプトを 1 本に統合したため `js/obs-scoreboard-vertical.js` は存在しない
  （分岐は `<body data-scoreboard-variant="vertical">` の有無のみ）
- `js/judge.js` (審査員画面) — ✅ 対応済み（Phase 4）
- `js/winnum-obs-overlay.js` — 未対応（Phase 3）

**作業量:** 各ファイル 50〜100行の修正

#### 4. テスト

- 複数ブラウザで同時に開いて、片方で変更したときに即座に反映されるか
- ネットワーク切断→再接続時の挙動
- 大量の変更が連続した場合のパフォーマンス

---

### メリット・デメリット比較

| 項目 | ポーリング | Realtime |
|------|-----------|----------|
| 遅延 | 0〜2秒 | **即座（<100ms）** |
| ネットワーク | 6 req/2秒 | **WebSocket 1本** |
| CPU使用率 | setInterval常時実行 | **イベント駆動** |
| バッテリー | 高 | **低** |
| UX | 遅れて更新 | **リアルタイム更新** |
| 複雑性 | 低 | **中〜高** |
| デバッグ難易度 | 低 | **中〜高** |
| Supabase依存 | 低 | **高** |

**具体的な改善効果:**

- 審査員Aが採点送信 → 管理画面に**即座に**表示
- 管理者がE5確定 → OBSスコアボードが**即座に**更新
- ネットワークトラフィックが **90%削減**

---

### 移行の優先度

#### 高優先度の箇所:

1. **OBSスコアボード** (`obs-scoreboard.js`) → 配信に即座に反映させたい
2. **管理画面** (`admin-core.js`) → 審査員の提出を即座に確認したい

#### 低優先度の箇所:

- 審査員画面 (`judge.html`) → 5秒ポーリングで十分（自分の採点しか見ない）

> **2026-08-03 追記: 上の「低優先度」は再検討が必要。**
> （→ 2026-08-04 に「Phase 4: 審査員画面」として実装済み。以下は判断の経緯として残す）
>
> この判定は **UX の即時性だけ**を軸にしており、通信量・端末の電力・Edge Function の
> 実行回数は考慮されていない。さらにこの記述は審査員画面への句表示（`d943880`）が
> 入る**前**のもので、現状の負荷は当時の想定の 2 倍になっている。
>
> **現状の実測**: `judge.js` は 5 秒ごとに `loadMatchInfo()` を呼び、その中で
> `match.code` があれば毎回 `fetchRevealedHaiku()` も呼ぶ。つまり試合中は
> **5 秒ごとに Edge Function を 2 本**叩いている。
>
> | | 1 端末あたり |
> |---|---|
> | リクエスト | 2 回 / 5 秒 = **1,440 回/時** |
> | 審査員 5 人 × 3 時間 | 約 **21,600 回**の Edge Function 実行 |
>
> Realtime 化してフォールバックを 30 秒に落とせば 240 回/時、同条件で約 3,600 回
> （**約 1/6**）。効果が大きいのは電力よりも **API 実行回数（本番コスト・レート制限）**、
> **反映遅延（受付開始/停止・対戦前進が最大 5 秒遅れる）**、**同時ポーリングの山**。
> 電力については、審査員端末は採点中ずっと画面が点いているためディスプレイが主因であり、
> かつ `judge.js` は既に `document.visibilityState === 'visible'` の間しかポーリング
> しないので、体感の改善は限定的と見込まれる。
>
> **実装上の制約（重要）**:
>
> - `state` は anon の SELECT が `USING (true)` で開放済み、かつ publication 済みなので
>   **マイグレーション不要で購読できる**。epoch / accepting / current_match の変化は
>   これで検知でき、変化時だけ既存の `loadMatchInfo()` を呼べばよい。
>   venue code → venue_id の解決は OBS と同じ手口（`venues` を 1 回引く）。
> - ただし**披講済みの句は `state` では検知できない**。句は
>   `kuawase_sync_status.last_view.reveal` にあり、このテーブルは RLS ポリシーが無い
>   （= anon は deny all）うえ publication にも入っていない。理由は「§ 句が他の要素と
>   別テーブルにある理由」を参照。
> - 句の扱いは 3 案:
>   1. **句だけ低頻度ポーリングを残す**（例 15 秒）。RLS を一切触らず最も簡単。披講の
>      反映が最大 15 秒遅れる。
>   2. **Realtime Broadcast** を Edge Function 側から送る。RLS を緩めずに即時化できるが
>      送信側の実装が必要。
>   3. `kuawase_sync_status` に anon SELECT ポリシーを足して publication に入れる。
>      最短だが**接続端末 ID や kk の表示状態が anon に露出する**ため非推奨。
>
> 案 1（state は Realtime・句は 15 秒ポーリング）だけでもリクエストは半分以下になる。

#### 句が他の要素と別テーブルにある理由

審査員画面が読む要素のうち、句だけが `matches` や `submissions` ではなく
`kuawase_sync_status.last_view.reveal`（venue 単位の jsonb）に入っている。これは意図的で、
理由は 4 つ:

1. **句は OES のマスタデータではない。** 役割分担は「Excel＝コンテンツのマスタ /
   OES＝設定・進行・採点のマスタ / kk＝表示端末」。句は kk 側 Excel が正であり、
   OES は永続的な持ち主ではない。
2. **未披講の句を OES に置かない（漏洩対策）。** 句は事前インポートの対象から意図的に
   外してある。披講の瞬間に kk から送られてくる方式なので、DB 上に「まだ公開して
   いない句」が存在する時間そのものを作らない。
3. **揮発データとして扱っている。** `last_view` は「今 kk が何を映しているか」の
   スナップショットで、句はその表示状態の一部として運ばれてくるだけ。**恒久保存先は
   E5 確定時に書かれる `match_snapshots.snapshot.haiku`** であり、live と durable で
   置き場が分かれている（`_shared/confirm-bout.ts`、`kuawase-sync-report/index.ts` の
   冒頭コメント参照）。
4. **露出制御を 1 箇所に閉じる。** 句が複数テーブルに散ると admin / judge / snapshot
   ごとに制御が要る。`judge-get-revealed-haiku` は「唯一の審査員向け読取口」として
   `kuawase_sync_status` のみを参照し、句を含みうる `kuawase_candidates` 等には
   一切触れない（同ファイルのコメントに明記）。

粒度の観点でも、句は「試合 × 対戦(slot) × 紅白」の軸で、試合単位の `matches` には
カラム化できず、`submissions`（審査員 × 対戦）とも軸が違う。恒久価値は snapshot 側に
あるため、専用テーブルは設けていない。

---

### 実装ステップ

#### Phase 1: OBSスコアボード（最小限の変更）

1. ✅ `obs-scoreboard.js` でRealtime購読を実装
2. ✅ `obs-scoreboard-vertical.js` でRealtime購読を実装
   （2026-08-03 に 1 と統合。現在このファイルは存在せず `obs-scoreboard.js` が横型・縦型を兼ねる）
3. ✅ DB側のRealtime publication設定マイグレーションを追加
4. ✅ ローカル環境で挙動テスト（2026-08-03。publication に 4 テーブルが入っていること、
   WS が 101 で確立すること、購読成立でフォールバックが 15 秒間隔に落ちることを確認）
5. 本番環境で試験運用（`supabase db push` で `20260708000002` を適用し、本番 OBS で同じ確認）

#### Phase 2: 管理画面

1. `admin-core.js` でRealtime購読を実装
2. 複数の管理者が同時に操作する場合のテスト

> 注: 管理画面のデータは `admin-select` **Edge Function 経由**で読んでおり、anon の
> postgres_changes とは経路が別。実装形は「Realtime で通知だけ受けて既存の `loadData()`
> を叩く」（OBS と同じパターン）になる。また `submissions` / `matches` の anon SELECT
> ポリシーは「表示中かつ現在試合」に限定されているため、**スコアボード非表示中は通知が
> 来ない**。ポーリング併用は必須。

#### Phase 3: その他の画面

1. `winnum-obs-overlay.js` — 2 秒ポーリングで `state` の `red_wins` / `white_wins` のみを
   読む最も単純な構造。OBS の `state` 購読をほぼそのまま流用できる。ただし
   `winnum_obs_overlay.html` は現在 `supabase-js` を読み込んでいないので script タグの追加が要る
2. `snapshot_viewer.js`（必要に応じて）

#### Phase 4: 審査員画面 ✅ 完了（2026-08-04）

上の「低優先度の箇所」への 2026-08-03 追記で挙げた課題のうち、句の扱いは**案 3 の変形**で
決着した。「披講済みの句は会場で既に公開された情報だから anon に見えてよい」というユーザー
判断のもと、`kuawase_sync_status` を開くのではなく**公開用の専用テーブルを分離**した
（`kuawase_sync_status` には `source_device_id` や kk の表示状態が同居しており、行ごと
露出してしまうため）。

1. ✅ migration `20260803000001_revealed_haiku.sql` — 披講済みの句だけを持つ
   `revealed_haiku`（anon SELECT 可・publication 済み）。venue ごとに 1 行のみで履歴を
   溜めないため、露出は常に「今映っている 1 対戦の紅白 2 句」に限定される
2. ✅ `_shared/revealed-haiku.ts` — `kuawase-sync-report` が披講・対戦遷移のたびに写す。
   対戦や試合が変わると `red` / `white` は null にリセット、連携解除時は行ごと削除
3. ✅ `judge.js` — 句は `match_code` で絞って購読、`state` は `venue_id` で絞って購読
4. ✅ ローカル検証（anon での購読成立、実トークンでの画面描画、`e2e-oes.js` 全 22 ステップ）
5. 本番環境で試験運用（`supabase db push` 後に確認）

`judge-get-revealed-haiku` は廃止していない。`integrated`（連携会場かどうか）は
`kuawase_sync_status.enabled` 由来で anon からは読めないため、この判定とフォールバックに
必要だからである。

**結果**: 試合中の定常状態で 2 req/5 秒（1,440 req/時/端末）→ info 20 秒 + 句 60 秒
＝ 240 req/時。約 1/6。

> **ポーリングは購読が成立していても止めない。** Realtime の失敗モードは「エラーで落ちる」
> ではなく「黙って止まる」であり、会場ネットワークやプロキシで WebSocket が塞がれた場合、
> ポーリングが無いと画面が古いまま復帰せず本人も気づけない。残存コストは 240 req/時で
> 無視できるため、リスクに見合わない。購読状態に応じて間隔を変えるだけに留める
> （OBS スコアボードも同じ方針）。この方針は Phase 1〜4 すべてに適用する。

---

## まとめ

| 項目 | 優先度 | 推奨アクション |
|------|--------|--------------|
| **マニュアル** | - | ✅ 更新不要（最新） |
| **L14: config.js** | 中 | ✅ 対応済み（2026-08-03・方法2。`config.template.js` + `.gitignore`） |
| **L17: parseOrZero** | 低 | 現状維持（TypeScript化時に対応） |
| **Realtime移行** | 高 | Phase 1（OBS）✅ / Phase 4（審査員画面）✅ / Phase 2（管理画面）・Phase 3（winnum）未着手。本番適用が残り |

---

## 2026-05-10 追記: 大会概念と連携方針

- 大会概念（`tournaments`）導入、トークンprefixの大会単位管理、kuawase連携の方向性は別紙に記録。
- 参照: `docs/tournament-direction-2026-05-10.md`

---

## 2026-07-08 追記: 審査員TOKEN再発行時のQR表示

**状態:** 保留

審査員TOKENは平文保存せず、作成・再発行直後だけ管理画面に表示する方針とする。
現在は再発行後にTOKENと審査員URLを一度だけ表示するが、現場運用ではスマートフォンで読み込めるQR表示があると配布が楽になる。

将来対応する場合は以下の方針が望ましい。

- 再発行成功レスポンスに含まれるURLから、その場でQRを生成する
- DBにはTOKEN平文やQR画像を保存しない
- QR生成ライブラリを使う場合はローカル同梱またはSRI付きCDNにする
- 印刷・拡大表示・コピー用URLを同じ画面に置く
- 再発行後に画面を閉じると再表示できないことを明示する

---

## 次のステップ

> **2026-08-04 時点の現況に更新。**

1. **本番適用（最優先）:** 未適用の migration を `supabase db push` で反映する。
   少なくとも `20260708000002`（OBS Realtime）・`20260713000001`（会場管理トークン）・
   `20260803000001`（revealed_haiku）。適用後、本番の OBS と審査員画面で購読成立
   （WS 101、フォールバックのポーリング間隔が落ちること）を確認する
2. **残りの Realtime 移行:** Phase 3 の `winnum-obs-overlay.js` が最小コスト
   （`state` の 2 列を読むだけ。ただし `winnum_obs_overlay.html` は `supabase-js` 未読込）。
   Phase 2 の管理画面は Edge Function 経由という経路差と RLS 制約の整理が先
3. **対応済み:** L14（config.js）・Phase 1（OBS）・Phase 4（審査員画面）
