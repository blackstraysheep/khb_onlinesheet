-- ================================================================
-- revealed_haiku: 披講済みの句を審査員端末へ Realtime 配信するための公開テーブル
--
-- 設計意図:
--   句の live な置き場は kuawase_sync_status.last_view.reveal だが、この行には
--   source_device_id や kk の表示状態が同居しており、句のために anon へ開くと
--   行ごと露出してしまう。Realtime の postgres_changes は anon 権限で RLS を
--   評価する（審査員トークンを解釈できない）ため、購読させるには anon SELECT が要る。
--   そこで「披講済み＝会場で既に公開された情報」だけを持つ専用テーブルを分離し、
--   ここだけを anon に開く。
--
--   露出を最小に保つため venue ごとに 1 行のみ（履歴を溜めない）。対戦や試合が
--   変わると kuawase-sync-report が red/white を null にリセットするので、どの
--   瞬間も存在するのは「今映っている 1 対戦の紅白 2 句」だけになる。
--
--   恒久保存は従来どおり E5 確定時の match_snapshots.snapshot.haiku 側が担う。
--   このテーブルは last_view と同じく揮発扱いで、正本ではない。
-- ================================================================
CREATE TABLE IF NOT EXISTS public.revealed_haiku (
  venue_id    uuid        PRIMARY KEY REFERENCES public.venues (id) ON DELETE CASCADE,
  match_code  text,
  slot        integer,
  red         text,
  white       text,
  revealed_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE  public.revealed_haiku IS '披講済みの句（venue ごとに現在の 1 対戦分のみ）。審査員端末が Realtime で購読するための公開テーブルで、anon から SELECT 可能。正本ではなく揮発扱い（恒久保存は match_snapshots.snapshot.haiku）。';
COMMENT ON COLUMN public.revealed_haiku.venue_id IS 'この句が披講された会場。venue ごとに 1 行だけ保持する（履歴を溜めない＝露出を現在の対戦に限定する）。';
COMMENT ON COLUMN public.revealed_haiku.match_code IS '披講中の試合コード。審査員端末はこの列でフィルタして購読する（matches.code は全体で UNIQUE）。';
COMMENT ON COLUMN public.revealed_haiku.slot IS '披講中の対戦（kk 側 slot）。対戦が変わると red/white は null にリセットされる。';
COMMENT ON COLUMN public.revealed_haiku.red IS '紅側の披講済みの句。未披講なら null。';
COMMENT ON COLUMN public.revealed_haiku.white IS '白側の披講済みの句。未披講なら null。';
COMMENT ON COLUMN public.revealed_haiku.revealed_at IS '直近にこの行が更新された日時。';

ALTER TABLE public.revealed_haiku ENABLE ROW LEVEL SECURITY;

-- 披講済み＝会場で公開済みの情報のみを保持するテーブルなので anon SELECT を開く。
-- 書き込みは Edge Function (service_role) のみ。
DROP POLICY IF EXISTS "revealed_haiku_select" ON public.revealed_haiku;
CREATE POLICY "revealed_haiku_select"
  ON public.revealed_haiku
  FOR SELECT TO anon, authenticated
  USING (true);

-- Realtime 配信を有効化する。
ALTER TABLE public.revealed_haiku REPLICA IDENTITY FULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'revealed_haiku'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.revealed_haiku;
  END IF;
END $$;
