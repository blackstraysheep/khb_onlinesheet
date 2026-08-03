// supabase/functions/_shared/revealed-haiku.ts
// 披講済みの句を公開テーブル revealed_haiku に反映するヘルパー。
//
// 句の live な置き場は kuawase_sync_status.last_view.reveal だが、あの行には
// source_device_id や kk の表示状態が同居しており、句のために anon へ開けない。
// Realtime の postgres_changes は anon 権限で RLS を評価する(審査員トークンを
// 解釈できない)ため、審査員端末に購読させるには anon SELECT が要る。
// そこで「披講済み = 会場で既に公開された情報」だけを持つテーブルへ写し、
// そちらだけを公開する。詳細は 20260803000001_revealed_haiku.sql のコメント参照。
//
// 露出を最小に保つため venue ごとに 1 行のみ。連携が無効な会場では行を削除する。

// deno-lint-ignore no-explicit-any
type SupabaseClientLike = any;

function asHaiku(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

/**
 * last_view 相当のビュー情報から revealed_haiku を更新する。
 * enabled=false の会場では行を削除し、審査員画面に句エリアを出させない。
 */
export async function mirrorRevealedHaiku(
  supabase: SupabaseClientLike,
  venueId: string,
  enabled: boolean,
  // deno-lint-ignore no-explicit-any
  view: Record<string, any> | null,
  nowIso: string,
): Promise<void> {
  if (!enabled) {
    await clearRevealedHaiku(supabase, venueId);
    return;
  }

  const reveal = (view?.reveal ?? {}) as Record<string, unknown>;
  const { error } = await supabase
    .from("revealed_haiku")
    .upsert({
      venue_id: venueId,
      match_code: view?.match_code ?? null,
      slot: typeof view?.slot === "number" ? view.slot : null,
      red: asHaiku(reveal.red),
      white: asHaiku(reveal.white),
      revealed_at: nowIso,
    }, { onConflict: "venue_id" });

  // 句の配信は補助経路。失敗しても report 自体は成功扱いにする
  // (審査員画面はフォールバックのポーリングで Edge Function から取得できる)。
  if (error) console.error("revealed_haiku upsert error", error);
}

/** 連携解除・切断時に公開中の句を消す。 */
export async function clearRevealedHaiku(
  supabase: SupabaseClientLike,
  venueId: string,
): Promise<void> {
  const { error } = await supabase
    .from("revealed_haiku")
    .delete()
    .eq("venue_id", venueId);
  if (error) console.error("revealed_haiku delete error", error);
}
