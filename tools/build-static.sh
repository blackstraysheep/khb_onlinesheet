#!/bin/sh
# 静的配信物を組み立てる。GitHub Actions(Pages)から呼ばれるが、
# ローカルでも同じ結果を確認できるようスクリプトに切り出してある。
#
#   OUT_DIR=dist SUPABASE_URL=... SUPABASE_ANON_KEY=... ./tools/build-static.sh
#
# 配信するのはブラウザが必要とするものだけ。docs/ supabase/ tools/ old/ backups/ などは
# 含めない(従来の Deploy from a branch 方式ではこれらも全て公開されていた)。
set -eu

: "${OUT_DIR:=dist}"
: "${SUPABASE_URL:=}"
: "${SUPABASE_ANON_KEY:=}"
: "${AUDIO_BASE_URL:=../audio_zundamon/}"
: "${TOKEN_PREFIX:=khb-}"
: "${TOKEN_LENGTH:=32}"

if [ -z "$SUPABASE_URL" ] || [ -z "$SUPABASE_ANON_KEY" ]; then
  echo "error: SUPABASE_URL と SUPABASE_ANON_KEY は必須です。" >&2
  echo "  Actions から呼ぶ場合はリポジトリの Variables に設定してください。" >&2
  exit 1
fi

rm -rf "$OUT_DIR"
mkdir -p "$OUT_DIR"

for dir in html css js audio audio_zundamon; do
  cp -r "$dir" "$OUT_DIR/$dir"
done

# config.js はテンプレートから生成する。リポジトリには置かない(.gitignore 済み)。
export SUPABASE_URL SUPABASE_ANON_KEY AUDIO_BASE_URL TOKEN_PREFIX TOKEN_LENGTH
envsubst '${SUPABASE_URL} ${SUPABASE_ANON_KEY} ${AUDIO_BASE_URL} ${TOKEN_PREFIX} ${TOKEN_LENGTH}' \
  < js/config.template.js > "$OUT_DIR/js/config.js"

# テンプレートは配信しない(未展開の設定ファイルを公開しても意味がないため)
rm -f "$OUT_DIR/js/config.template.js"

# ルートに置く入口。docker(nginx)では `/` を 302 で管理パネルへ回しているが、
# Pages ではサーバー側リダイレクトが使えないため meta refresh で同じ挙動にする。
cat > "$OUT_DIR/index.html" <<'HTML'
<!DOCTYPE html>
<html lang="ja">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="refresh" content="0; url=html/admin.html" />
  <title>KHB Online Sheet</title>
</head>
<body>
  <p><a href="html/admin.html">管理パネルへ</a></p>
</body>
</html>
HTML

# Jekyll による加工を止める(アンダースコア始まりのファイル等が落とされるのを防ぐ)
touch "$OUT_DIR/.nojekyll"

echo "built: $OUT_DIR"
find "$OUT_DIR" -maxdepth 1 -mindepth 1 | sort
echo "--- 生成された config.js ---"
sed -n '1,6p' "$OUT_DIR/js/config.js"
