// ============================
// admin-venue-tokens.js — 会場管理トークン（会場担当者用）の発行・一覧・失効・削除
// ============================
// 自己完結モジュール（admin-venues.html で読み込む）。
// サーバは admin-venue-tokens 関数（action: issue / list / revoke / delete、マスタ専用）。
// 会場管理トークンをシークレット欄に入れた場合は master_secret_required が返るため、
// その旨を表示するだけでカードは操作不能になる。
(function () {
  const CONFIG = window.KHB_APP_CONFIG || {};
  const SUPABASE_URL = CONFIG.SUPABASE_URL;
  const SUPABASE_ANON_KEY = CONFIG.SUPABASE_ANON_KEY;
  if (!SUPABASE_URL || !SUPABASE_ANON_KEY) return;

  const ADMIN_VENUE_TOKENS_URL = SUPABASE_URL + '/functions/v1/admin-venue-tokens';
  const ADMIN_SELECT_URL = SUPABASE_URL + '/functions/v1/admin-select';

  const headers = {
    apikey: SUPABASE_ANON_KEY,
    Authorization: 'Bearer ' + SUPABASE_ANON_KEY,
    'Content-Type': 'application/json',
  };

  const $ = (s) => document.querySelector(s);
  if (!$('#venueTokenListBody')) return;

  let allTokens = [];
  let venues = [];

  function esc(s) {
    const d = document.createElement('div');
    d.textContent = s ?? '';
    return d.innerHTML;
  }

  function fmtDateTime(iso) {
    if (!iso) return '-';
    try {
      return new Date(iso).toLocaleString('ja-JP');
    } catch (_e) {
      return iso;
    }
  }

  function showMsg(sel, text, type) {
    const el = $(sel);
    if (!el) return;
    el.textContent = text || '';
    el.className = 'msg' + (type === 'err' ? ' err' : type === 'ok' ? ' ok' : type === 'warn' ? ' warn' : '');
  }

  function getSecret() {
    return $('#adminSecret')?.value.trim() || '';
  }

  async function callApi(payload) {
    const res = await fetch(ADMIN_VENUE_TOKENS_URL, {
      method: 'POST',
      headers,
      body: JSON.stringify({ admin_secret: getSecret(), ...payload }),
    });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, data };
  }

  async function refreshVenues() {
    const secret = getSecret();
    if (!secret) return;
    try {
      const res = await fetch(ADMIN_SELECT_URL, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          admin_secret: secret,
          table: 'venues',
          params: { select: 'id,code,name', order: 'code.asc' },
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || res.statusText);
      venues = data.data || [];
      renderVenueSelect();
    } catch (e) {
      console.error('venue-tokens: venues fetch error', e);
    }
  }

  function renderVenueSelect() {
    const select = $('#venueTokenVenueSelect');
    if (!select) return;
    const previousValue = select.value;
    select.innerHTML = '';
    for (const v of venues) {
      const opt = document.createElement('option');
      opt.value = v.id;
      opt.textContent = v.name ? `${v.code} - ${v.name}` : v.code;
      select.appendChild(opt);
    }
    if (previousValue && venues.some((v) => String(v.id) === String(previousValue))) {
      select.value = previousValue;
    }
  }

  function tokenState(t) {
    if (t.revoked_at) return { label: '失効', cls: 'tag-warn' };
    if (t.expires_at && new Date(t.expires_at).getTime() <= Date.now()) return { label: '期限切れ', cls: 'tag-warn' };
    return { label: '有効', cls: '' };
  }

  function renderTokenList() {
    const tbody = $('#venueTokenListBody');
    if (!tbody) return;
    tbody.innerHTML = '';
    for (const t of allTokens) {
      const state = tokenState(t);
      const venueLabel = t.venue_name ? `${t.venue_code || ''} - ${t.venue_name}` : (t.venue_code || '-');
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td class="token-text">...${esc(t.token_last4 || '')}</td>
        <td>${esc(t.label || '-')}</td>
        <td>${esc(venueLabel)}</td>
        <td>${esc(fmtDateTime(t.expires_at))}</td>
        <td>${esc(fmtDateTime(t.last_used_at))}</td>
        <td><span class="tag ${state.cls}">${state.label}</span></td>
        <td>
          <span class="action-links">
            <span class="link" data-action="revoke-venue-token">失効</span>
            <span class="link link-delete" data-action="delete-venue-token">削除</span>
          </span>
        </td>
      `;
      const revokeLink = tr.querySelector('[data-action="revoke-venue-token"]');
      if (t.revoked_at) {
        revokeLink.classList.add('text-muted');
        revokeLink.style.pointerEvents = 'none';
        revokeLink.textContent = '失効済み';
      } else {
        revokeLink.addEventListener('click', () => revokeToken(t));
      }
      tr.querySelector('[data-action="delete-venue-token"]')
        .addEventListener('click', () => deleteToken(t));
      tbody.appendChild(tr);
    }
  }

  function describeApiError(result) {
    if (result.data?.error === 'master_secret_required') {
      return '会場管理トークンの管理はマスタシークレットでのみ行えます。';
    }
    return result.data?.error || String(result.status);
  }

  async function refreshTokens() {
    if (!getSecret()) {
      showMsg('#venueTokenListMsg', '管理用シークレットを入力すると会場管理トークンを表示できます。', 'warn');
      return;
    }
    const result = await callApi({ action: 'list' });
    if (!result.ok) {
      showMsg('#venueTokenListMsg', `一覧取得失敗: ${describeApiError(result)}`, result.data?.error === 'master_secret_required' ? 'warn' : 'err');
      return;
    }
    allTokens = result.data.tokens ?? [];
    renderTokenList();
    showMsg('#venueTokenListMsg', `会場管理トークン一覧を表示中 (${allTokens.length}件)`, 'ok');
  }

  async function issueToken() {
    if (!getSecret()) return showMsg('#venueTokenIssueMsg', '管理用シークレットを入力', 'err');

    const venueId = $('#venueTokenVenueSelect')?.value || '';
    if (!venueId) return showMsg('#venueTokenIssueMsg', '会場を選択してください', 'err');

    const label = $('#venueTokenLabel')?.value.trim() || '';
    const expiresRaw = $('#venueTokenExpiresHours')?.value.trim() || '';
    const expiresInHours = expiresRaw ? Number(expiresRaw) : undefined;

    const result = await callApi({
      action: 'issue',
      venue_id: venueId,
      label: label || undefined,
      expires_in_hours: expiresInHours,
    });
    if (!result.ok) {
      showMsg('#venueTokenIssueMsg', describeApiError(result), 'err');
      return;
    }
    showIssuedToken(result.data);
    await refreshTokens();
  }

  function showIssuedToken(data) {
    const box = $('#venueTokenIssuedBox');
    if (!box) return;
    box.innerHTML = '';

    const wrap = document.createElement('div');
    wrap.className = 'msg ok';
    wrap.textContent = `発行完了: 会場 ${data.venue_code} / 期限 ${fmtDateTime(data.expires_at)}（このトークンは今だけ表示されます。再表示はできません）`;

    const tokenRow = document.createElement('div');
    tokenRow.className = 'row mb-8';
    const tokenField = document.createElement('input');
    tokenField.type = 'text';
    tokenField.readOnly = true;
    tokenField.value = data.token;
    tokenField.className = 'input-lg token-text';
    tokenField.style.width = '100%';
    const copyBtn = document.createElement('button');
    copyBtn.className = 'btn-blue';
    copyBtn.textContent = 'コピー';
    copyBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(tokenField.value);
        copyBtn.textContent = 'コピー済み';
        setTimeout(() => { copyBtn.textContent = 'コピー'; }, 1500);
      } catch (_e) {
        tokenField.select();
      }
    });
    tokenRow.appendChild(tokenField);
    tokenRow.appendChild(copyBtn);

    box.appendChild(wrap);
    box.appendChild(tokenRow);

    const labelInput = $('#venueTokenLabel');
    if (labelInput) labelInput.value = '';
    showMsg('#venueTokenIssueMsg', '', 'ok');
  }

  async function revokeToken(t) {
    if (!getSecret()) return showMsg('#venueTokenListMsg', '管理用シークレットを入力', 'err');
    const label = t.label ? `「${t.label}」` : '';
    const ok = window.confirm(`会場 ${t.venue_code || ''} の会場管理トークン${label}(...${t.token_last4}) を失効します。この担当者は管理操作できなくなります。よろしいですか？`);
    if (!ok) return;
    const result = await callApi({ action: 'revoke', token_hash: t.token_hash });
    if (!result.ok) {
      showMsg('#venueTokenListMsg', describeApiError(result), 'err');
      return;
    }
    showMsg('#venueTokenListMsg', `失効しました (...${t.token_last4})`, 'ok');
    await refreshTokens();
  }

  async function deleteToken(t) {
    if (!getSecret()) return showMsg('#venueTokenListMsg', '管理用シークレットを入力', 'err');
    const label = t.label ? `「${t.label}」` : '';
    const activeNote = t.revoked_at ? '' : '\nこのトークンはまだ有効です。削除すると即座に使えなくなります。';
    const ok = window.confirm(`会場 ${t.venue_code || ''} の会場管理トークン${label}(...${t.token_last4}) を一覧から完全に削除します。${activeNote}\nよろしいですか？`);
    if (!ok) return;
    const result = await callApi({ action: 'delete', token_hash: t.token_hash });
    if (!result.ok) {
      showMsg('#venueTokenListMsg', describeApiError(result), 'err');
      return;
    }
    showMsg('#venueTokenListMsg', `削除しました (...${t.token_last4})`, 'ok');
    await refreshTokens();
  }

  async function refreshAll() {
    await refreshVenues();
    await refreshTokens();
  }

  $('#btnIssueVenueToken')?.addEventListener('click', issueToken);
  $('#btnRefreshVenueTokens')?.addEventListener('click', refreshAll);

  // 会場カードで会場を保存したら、会場プルダウンにも反映する
  document.addEventListener('khb:venues-updated', refreshVenues);

  // シークレット入力(復元含む)後に一覧を読めるよう、変更時にも更新する
  let reloadTimer = null;
  $('#adminSecret')?.addEventListener('input', () => {
    clearTimeout(reloadTimer);
    reloadTimer = setTimeout(refreshAll, 400);
  });

  refreshAll();

  // 一覧の自動更新(フォーカス時+60秒間隔)
  const autoRefresh = () => {
    if (getSecret()) refreshAll();
  };
  window.addEventListener('focus', autoRefresh);
  setInterval(() => {
    if (document.visibilityState === 'visible') autoRefresh();
  }, 60000);
})();
