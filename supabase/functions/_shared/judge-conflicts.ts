// supabase/functions/_shared/judge-conflicts.ts
// 「同一タイムラインの複数試合に同じ審査員を割り当てない」制約の共通チェック。
// 会場はまたいで全試合を対象にする(審査員は同時刻に 1 試合しか審査できない。
// KHB-Kuawase 連携では会場ごとに並行進行するため、割当段階で構造的に排除する)。
//
// 使い所:
// - admin-setup-match(試合の作成・編集時: 既存割当+judges パラメータ)
// - admin-set-match-judges(担当割当の保存時)

// deno-lint-ignore no-explicit-any
type SupabaseClientLike = any;

export type TimelineJudgeConflict = {
  judge_id: string;
  judge_name: string | null;
  other_match_code: string;
  other_match_name: string | null;
  timeline: number | null;
};

export async function findSameTimelineJudgeConflicts({
  supabase,
  timeline,
  judgeIds,
  excludeMatchId = null,
}: {
  supabase: SupabaseClientLike;
  timeline: number | null | undefined;
  judgeIds: string[];
  excludeMatchId?: string | null;
}): Promise<TimelineJudgeConflict[]> {
  if (timeline === null || timeline === undefined || !Number.isFinite(timeline)) return [];
  const ids = [...new Set(judgeIds.map((id) => String(id)))].filter(Boolean);
  if (ids.length === 0) return [];

  let query = supabase
    .from("matches")
    .select("id, code, name, timeline")
    .eq("timeline", timeline);
  if (excludeMatchId) query = query.neq("id", excludeMatchId);
  const { data: otherMatches } = await query;
  if (!otherMatches || otherMatches.length === 0) return [];

  // deno-lint-ignore no-explicit-any
  const otherIds = otherMatches.map((m: any) => String(m.id));
  const { data: rows } = await supabase
    .from("expected_judges")
    .select("match_id, judge_id")
    .in("match_id", otherIds)
    .in("judge_id", ids);
  if (!rows || rows.length === 0) return [];

  // deno-lint-ignore no-explicit-any
  const matchMap = new Map(otherMatches.map((m: any) => [String(m.id), m]));
  // deno-lint-ignore no-explicit-any
  const judgeIdSet = [...new Set(rows.map((r: any) => String(r.judge_id)))];
  const { data: judgeRows } = await supabase
    .from("judges")
    .select("id, name")
    .in("id", judgeIdSet);
  const nameMap = new Map(
    // deno-lint-ignore no-explicit-any
    (judgeRows ?? []).map((j: any) => [String(j.id), j.name ?? null]),
  );

  // deno-lint-ignore no-explicit-any
  return rows.map((r: any) => {
    // deno-lint-ignore no-explicit-any
    const m = matchMap.get(String(r.match_id)) as any;
    return {
      judge_id: String(r.judge_id),
      judge_name: nameMap.get(String(r.judge_id)) ?? null,
      other_match_code: m?.code ?? "",
      other_match_name: m?.name ?? null,
      timeline: m?.timeline ?? null,
    };
  });
}
