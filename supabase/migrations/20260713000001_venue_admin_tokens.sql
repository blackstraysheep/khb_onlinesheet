-- 20260713000001_venue_admin_tokens.sql
-- 会場管理トークン: 会場担当者向けの管理操作用トークン(平文は保存せず hash のみ)。
--
-- マスタの ADMIN_SETUP_SECRET は主催者専用とし、会場ごとの担当者には
-- このトークンを配布する。トークンで認証した場合、管理 API は
-- その会場のデータにのみ作用する(venue スコープ)。
--
-- アクセス方針: kuawase_sync_tokens と同じく Edge Functions (service_role)
-- からのみアクセスするため、RLS 有効化+ポリシーなし。

CREATE TABLE IF NOT EXISTS public.venue_admin_tokens (
  token_hash    text        PRIMARY KEY,
  token_last4   text        NOT NULL,
  venue_id      uuid        NOT NULL REFERENCES public.venues (id),
  label         text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL,
  revoked_at    timestamptz,
  last_used_at  timestamptz
);

COMMENT ON TABLE  public.venue_admin_tokens IS '会場担当者向けの管理トークン。マスタシークレットの配布を避け、会場スコープの管理操作を許可する。';
COMMENT ON COLUMN public.venue_admin_tokens.token_hash IS 'token の SHA-256 hex digest。lookup key。';
COMMENT ON COLUMN public.venue_admin_tokens.token_last4 IS 'token 末尾4文字(識別表示用。平文は保持しない)。';
COMMENT ON COLUMN public.venue_admin_tokens.venue_id IS 'このトークンで管理できる会場。他会場のデータには作用できない。';
COMMENT ON COLUMN public.venue_admin_tokens.label IS '発行時に付与する識別用ラベル(担当者名など・任意)。';
COMMENT ON COLUMN public.venue_admin_tokens.expires_at IS '有効期限(既定: 発行から168時間)。';
COMMENT ON COLUMN public.venue_admin_tokens.revoked_at IS '即時失効させた場合の失効日時。';
COMMENT ON COLUMN public.venue_admin_tokens.last_used_at IS '直近にこのトークンで管理操作があった日時。';

ALTER TABLE public.venue_admin_tokens ENABLE ROW LEVEL SECURITY;
-- ポリシーなし = anon/authenticated からは deny all。service_role (Edge Functions) のみアクセス可能。
