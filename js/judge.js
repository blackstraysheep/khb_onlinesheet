(function () {
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  const CONFIG = window.KHB_APP_CONFIG || {};
  const FUNCTION_URL = CONFIG.JUDGE_FUNCTION_URL;
  const HAIKU_FUNCTION_URL = CONFIG.JUDGE_REVEALED_HAIKU_FUNCTION_URL;
  const SUPABASE_ANON_KEY = CONFIG.SUPABASE_ANON_KEY;
  const CONFIG_ERROR = '設定ファイル(config.js)の読み込みに失敗しました。';
  const FLAG_SYMBOL = '◆';
  const HAIKU_WAITING_TEXT = '披講待ち';

  // 試合名等は <br>(改行指定)だけ許可される。KHB-Kuawase の投影では改行として
  // 効くが、この画面(表形式)では全角スペースに置換して1行で表示する。
  const stripBr = (value) => String(value ?? '').replace(/<br\s*\/?\s*>/gi, '　');

  function parseOrZero(s) {
    if (!s) return 0;
    const n = Number(s);
    return Number.isFinite(n) ? n : 0;
  }

  function hasSelectedValue(el) {
    return !!(el && el.value !== '');
  }

  // DOM要素をキャッシュ
  const redElems = {
    works: $(`.works[data-side="red"]`),
    app: $(`.app[data-side="red"]`),
    total: $(`.total[data-side="red"]`),
    flag: $(`.flag[data-side="red"]`),
  };

  const whiteElems = {
    works: $(`.works[data-side="white"]`),
    app: $(`.app[data-side="white"]`),
    total: $(`.total[data-side="white"]`),
    flag: $(`.flag[data-side="white"]`),
  };

  function getSideElems(side) {
    return side === 'red' ? redElems : whiteElems;
  }

  function updateTotals() {
    ['red', 'white'].forEach(side => {
      const elems = getSideElems(side);
      const w = parseOrZero(elems.works && elems.works.value);
      const a = parseOrZero(elems.app && elems.app.value);
      const total = w + a;
      if (elems.total) elems.total.textContent = String(total);
    });
    updateFlagsAuto();
  }

  function enforceAppExclusion(changedSide) {
    const r = getSideElems('red');
    const w = getSideElems('white');
    const hasPoint = (el) => el && (el.value === '1' || el.value === '2');
    const lockOther = (other) => {
      if (!other) return;
      other.value = '0';
      other.disabled = true;
    };
    const unlock = (el) => {
      if (!el) return;
      el.disabled = false;
    };

    const redHas = hasPoint(r.app);
    const whiteHas = hasPoint(w.app);
    const prefer = changedSide || (redHas ? 'red' : (whiteHas ? 'white' : null));

    if (prefer === 'red') {
      if (redHas) {
        lockOther(w.app);
        unlock(r.app);
      } else {
        unlock(w.app);
      }
    } else if (prefer === 'white') {
      if (whiteHas) {
        lockOther(r.app);
        unlock(w.app);
      } else {
        unlock(r.app);
      }
    } else {
      unlock(r.app);
      unlock(w.app);
    }
  }

  function updateFlagsAuto() {
    const r = getSideElems('red');
    const w = getSideElems('white');
    const rTotal = parseOrZero(r.total && r.total.textContent);
    const wTotal = parseOrZero(w.total && w.total.textContent);

    if (r.flag) r.flag.textContent = '';
    if (w.flag) w.flag.textContent = '';

    if (rTotal > wTotal) {
      if (r.flag) r.flag.textContent = FLAG_SYMBOL;
    } else if (wTotal > rTotal) {
      if (w.flag) w.flag.textContent = FLAG_SYMBOL;
    } else {
      const rWork = parseOrZero(r.works && r.works.value);
      const wWork = parseOrZero(w.works && w.works.value);
      if (rWork > wWork) {
        if (r.flag) r.flag.textContent = FLAG_SYMBOL;
      } else if (wWork > rWork) {
        if (w.flag) w.flag.textContent = FLAG_SYMBOL;
      }
    }
  }

  const submitBtn = $('#submitBtn');
  const result = $('#result');
  const haikuCells = $$('.haiku-cell');
  const haikuRedText = $('#haiku-red-text');
  const haikuWhiteText = $('#haiku-white-text');
  let initialSent = false;
  let inEdit = true;
  let editCount = 0;
  let isSubmitting = false;
  let prevBtnLabel = '';
  let currentMatchId = null;
  let currentEpoch = null;
  let hasLoadedSubmission = false;
  let currentMatchComplete = false;

  function setInputsEditable(editable) {
    $$('.ipt').forEach(i => { i.disabled = !editable; });
    document.body.classList.toggle('inputs-locked', !editable);
  }

  function setResult(msg, ok) {
    if (!result) return;
    result.textContent = msg;
    result.classList.toggle('ok', !!ok);
    result.classList.toggle('ng', ok === false);
  }

  function beginLoading(label) {
    if (!submitBtn) return;
    prevBtnLabel = submitBtn.textContent;
    submitBtn.textContent = label || '送信中…';
    submitBtn.disabled = true;
    submitBtn.setAttribute('aria-busy', 'true');
  }

  function endLoading() {
    if (!submitBtn) return;
    submitBtn.disabled = false;
    submitBtn.removeAttribute('aria-busy');
    submitBtn.textContent = prevBtnLabel || '送信';
  }

  function resetForNewContext() {
    $$('.ipt').forEach(el => {
      el.disabled = false;
      if (el.tagName === 'SELECT' || el.tagName === 'INPUT') {
        el.value = '';
      }
    });
    $$('.total').forEach(el => { el.textContent = '0'; });
    $$('.flag').forEach(el => { el.textContent = ''; });
    document.body.classList.remove('inputs-locked');

    initialSent = false;
    inEdit = true;
    editCount = 0;
    hasLoadedSubmission = false;
    currentMatchComplete = false;
    if (submitBtn) submitBtn.textContent = '送信';

    if (result) {
      result.textContent = '';
      result.classList.remove('ok', 'ng');
    }

    enforceAppExclusion();
    updateTotals();
    updateFlagsAuto();
  }

  function applySubmissionFromServer(submission) {
    if (!submission || !submission.red || !submission.white) return;

    const red = getSideElems('red');
    const white = getSideElems('white');
    const toInputValue = (n) => (typeof n === 'number' && Number.isFinite(n)) ? String(n) : '';

    if (red.works) red.works.value = toInputValue(submission.red.work);
    if (red.app) red.app.value = toInputValue(submission.red.app);
    if (white.works) white.works.value = toInputValue(submission.white.work);
    if (white.app) white.app.value = toInputValue(submission.white.app);

    enforceAppExclusion();
    updateTotals();
    updateFlagsAuto();

    initialSent = true;
    inEdit = false;
    editCount = Math.max(0, (submission.revision || 1) - 1);
    setInputsEditable(false);
    if (submitBtn) submitBtn.textContent = '修正する';

    const revMessage = editCount > 0 ? `（サーバ上では修正送信が ${editCount} 回行われています）` : '';
    setResult(`前回送信済みの内容を読み込みました${revMessage}`, true);
  }

  function getToken() {
    const params = new URLSearchParams(location.search);
    return params.get('token') || '';
  }

  // 「披講済みの句」表示(採点表内のチーム名直下の行)。連携なしの大会では行ごと隠す。
  function hideHaikuArea() {
    haikuCells.forEach(cell => { cell.hidden = true; });
  }

  function applyRevealedHaiku(data) {
    if (!haikuCells.length) return;
    if (!data || data.integrated !== true) {
      // 非連携の大会 → 表示を邪魔しないよう隠す
      hideHaikuArea();
      return;
    }
    // 連携中の大会では常に行を出す(未披講は「披講待ち」)
    const reveal = (data.reveal && typeof data.reveal === 'object') ? data.reveal : {};
    haikuCells.forEach(cell => { cell.hidden = false; });
    if (haikuRedText) haikuRedText.textContent = (typeof reveal.red === 'string' && reveal.red) ? stripBr(reveal.red) : HAIKU_WAITING_TEXT;
    if (haikuWhiteText) haikuWhiteText.textContent = (typeof reveal.white === 'string' && reveal.white) ? stripBr(reveal.white) : HAIKU_WAITING_TEXT;
  }

  // 披講済みの句は revealed_haiku テーブル(anon SELECT 可・publication 済み)を
  // Realtime 購読して即時反映する。Edge Function 側の取得は
  //   1. 連携会場かどうか(integrated)の判定
  //   2. Realtime が使えない/確立前のフォールバック
  // のために残す。購読が成立している間はポーリング間隔を大きく落とす。
  let realtimeClient = null;
  let haikuChannel = null;
  let haikuChannelCode = null;
  let haikuRealtimeAvailable = false;
  let lastHaikuFetchAt = 0;
  let lastHaikuMatchCode = null;

  function getRealtimeClient() {
    if (realtimeClient) return realtimeClient;
    const factory = window.supabase && window.supabase.createClient;
    if (!factory || !CONFIG.SUPABASE_URL || !SUPABASE_ANON_KEY) return null;
    realtimeClient = factory(CONFIG.SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    return realtimeClient;
  }

  function unsubscribeRevealedHaiku() {
    if (realtimeClient && haikuChannel) realtimeClient.removeChannel(haikuChannel);
    haikuChannel = null;
    haikuChannelCode = null;
    haikuRealtimeAvailable = false;
  }

  function subscribeRevealedHaiku(matchCode) {
    if (!matchCode || haikuChannelCode === matchCode) return;
    const client = getRealtimeClient();
    if (!client) return; // supabase-js 未読込 → ポーリングのみで動作する
    unsubscribeRevealedHaiku();
    haikuChannelCode = matchCode;

    // matches.code は全体で UNIQUE なので、この絞り込みで他会場の句は流れてこない。
    haikuChannel = client
      .channel(`judge-haiku-${matchCode}`)
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'revealed_haiku',
        filter: `match_code=eq.${matchCode}`,
      }, (payload) => {
        // DELETE(連携解除)では new が空 → 「披講待ち」に戻す
        const row = (payload && payload.new && payload.new.match_code) ? payload.new : null;
        applyRevealedHaiku({
          integrated: true,
          reveal: row ? { red: row.red, white: row.white } : {},
        });
      })
      .subscribe((status, err) => {
        if (status === 'SUBSCRIBED') {
          haikuRealtimeAvailable = true;
          return;
        }
        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          console.warn('Realtime revealed_haiku status:', status, err || '');
          haikuRealtimeAvailable = false;
        }
      });
  }

  // state(epoch / accepting / 現在試合)の変更も購読して、変化時だけ
  // loadMatchInfo() を呼ぶ。state は anon SELECT が開いており publication 済みなので
  // マイグレーションは不要。venue_id は venue コードから 1 回だけ解決してキャッシュする。
  let stateChannel = null;
  let stateChannelVenueId = null;
  let stateRealtimeAvailable = false;
  let venueIdByCode = {};
  let lastInfoLoadAt = 0;
  let stateReloadTimer = null;

  async function resolveVenueId(venueCode) {
    if (!venueCode || !CONFIG.SUPABASE_URL || !SUPABASE_ANON_KEY) return null;
    if (venueIdByCode[venueCode] !== undefined) return venueIdByCode[venueCode];
    try {
      const url = `${CONFIG.SUPABASE_URL}/rest/v1/venues?select=id&code=eq.${encodeURIComponent(venueCode)}`;
      const res = await fetch(url, {
        headers: { apikey: SUPABASE_ANON_KEY, Authorization: 'Bearer ' + SUPABASE_ANON_KEY },
      });
      if (!res.ok) return null;
      const rows = await res.json();
      venueIdByCode[venueCode] = rows[0]?.id || null;
      return venueIdByCode[venueCode];
    } catch (err) {
      console.error('resolveVenueId error', err);
      return null;
    }
  }

  async function subscribeState(venueCode) {
    const client = getRealtimeClient();
    if (!client || !venueCode) return;
    const venueId = await resolveVenueId(venueCode);
    if (!venueId || stateChannelVenueId === venueId) return;

    if (stateChannel) client.removeChannel(stateChannel);
    stateChannelVenueId = venueId;
    stateChannel = client
      .channel(`judge-state-${venueId}`)
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'state',
        filter: `venue_id=eq.${venueId}`,
      }, () => {
        // 短時間に複数回届くことがあるのでまとめて 1 回だけ取得する
        window.clearTimeout(stateReloadTimer);
        stateReloadTimer = window.setTimeout(() => loadMatchInfo(), 150);
      })
      .subscribe((status, err) => {
        if (status === 'SUBSCRIBED') {
          stateRealtimeAvailable = true;
          return;
        }
        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          console.warn('Realtime state status:', status, err || '');
          stateRealtimeAvailable = false;
        }
      });
  }

  // 句の取得が必要かどうか。試合が変わった時は必ず取得し、それ以外は
  // 購読成立中なら 60 秒・未成立なら 5 秒の間隔でのみ取得する。
  function shouldFetchHaiku(matchCode) {
    if (matchCode !== lastHaikuMatchCode) return true;
    const intervalMs = haikuRealtimeAvailable ? 60000 : 5000;
    return Date.now() - lastHaikuFetchAt >= intervalMs;
  }

  async function fetchRevealedHaiku(matchCode) {
    if (!HAIKU_FUNCTION_URL || !SUPABASE_ANON_KEY || !matchCode) {
      hideHaikuArea();
      return;
    }
    const token = getToken();
    if (!token) {
      hideHaikuArea();
      return;
    }

    try {
      const res = await fetch(HAIKU_FUNCTION_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: SUPABASE_ANON_KEY,
          Authorization: 'Bearer ' + SUPABASE_ANON_KEY,
        },
        body: JSON.stringify({ token, match_code: matchCode }),
      });

      const text = await res.text();
      let data = {};
      try { data = JSON.parse(text); } catch (_) {}

      if (!res.ok || !data.ok) {
        // 取得失敗時は直前の表示状態を維持する（頻繁なポーリングのため通信エラーで一喜一憂させない）
        return;
      }

      lastHaikuMatchCode = matchCode;
      lastHaikuFetchAt = Date.now();
      applyRevealedHaiku(data);

      if (data.integrated === true) {
        subscribeRevealedHaiku(matchCode);
      } else {
        unsubscribeRevealedHaiku();
      }
    } catch (err) {
      console.error('fetchRevealedHaiku error', err);
    }
  }

  async function loadMatchInfo() {
    lastInfoLoadAt = Date.now();
    const token = getToken();
    const labelEl = document.getElementById('match-label');
    if (labelEl) labelEl.classList.remove('text-error');

    const judgeEl = document.querySelector('.judge');
    const midLabelEl = document.getElementById('grid-match-title');
    const boutLabelEl = document.getElementById('match-header');
    if (!labelEl) return;

    if (!FUNCTION_URL || !SUPABASE_ANON_KEY) {
      labelEl.textContent = CONFIG_ERROR;
      labelEl.classList.add('text-error');
      hideHaikuArea();
      return;
    }

    if (!token) {
      labelEl.textContent = 'URL に token パラメータがありません。';
      labelEl.classList.add('text-error');
      hideHaikuArea();
      return;
    }

    try {
      const res = await fetch(FUNCTION_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: SUPABASE_ANON_KEY,
          Authorization: 'Bearer ' + SUPABASE_ANON_KEY,
        },
        body: JSON.stringify({ token, mode: 'info' }),
      });

      const text = await res.text();
      let data = {};
      try { data = JSON.parse(text); } catch (_) {}

      if (!res.ok || !data.ok) {
        const msg = data.error || data.message || res.status;
        labelEl.textContent = '対戦情報取得失敗: ' + msg;
        labelEl.classList.add('text-error');
        hideHaikuArea();
        return;
      }

      const match = data.match || {};
      const epoch = data.epoch;
      const accepting = data.accepting;
      const matchComplete = data.match_complete || false;
      const bout = data.bout || null;
      const judgeName = data.judge_name || null;
      const submission = data.submission || null;
      const venue = data.venue || null;
      const multipleVenues = data.multiple_venues || false;
      const newMatchId = match.id || null;

      if (venue && venue.code) subscribeState(venue.code);

      if (match.code) {
        if (shouldFetchHaiku(match.code)) fetchRevealedHaiku(match.code);
      } else {
        unsubscribeRevealedHaiku();
        lastHaikuMatchCode = null;
        hideHaikuArea();
      }

      if (newMatchId && currentMatchId !== null && currentMatchId !== newMatchId) {
        currentMatchId = newMatchId;
        currentEpoch = (typeof epoch === 'number') ? epoch : null;
        resetForNewContext();
      } else if (currentMatchId === null && newMatchId) {
        currentMatchId = newMatchId;
        currentEpoch = (typeof epoch === 'number') ? epoch : null;
      }

      if (typeof epoch === 'number') {
        if (currentEpoch !== null && currentEpoch !== epoch) {
          currentEpoch = epoch;
          resetForNewContext();
        } else if (currentEpoch === null) {
          currentEpoch = epoch;
        }
      }

      const parts = [];
      if (multipleVenues && venue && venue.name) parts.push(stripBr(venue.name));
      if (match.name) parts.push(stripBr(match.name));
      if (bout && bout.label) {
        parts.push(bout.label);
      } else if (typeof epoch === 'number') {
        parts.push(`第${epoch}対戦`);
      }

      if (judgeName && judgeEl) {
        judgeEl.textContent = `審査員名：${judgeName} 先生`;
      }

      const statusEl = document.getElementById('match-status');
      if (statusEl) {
        if (matchComplete) {
          statusEl.textContent = '試合終了（講評中）';
        } else if (accepting === false) {
          statusEl.textContent = '現在は受付停止中です';
        } else {
          statusEl.textContent = '';
        }
      }
      currentMatchComplete = matchComplete;
      labelEl.textContent = parts.join(' ／ ');

      const matchTitle = (match.name && match.name.trim() !== '') ? stripBr(match.name) : (match.code || '試合');
      if (midLabelEl) midLabelEl.textContent = matchTitle;

      const boutTitleCell = document.querySelector('#teams .cell.mid.label');
      if (boutTitleCell) {
        if (bout && bout.label) {
          boutTitleCell.textContent = bout.label;
          boutTitleCell.classList.add('text-ink');
        } else if (typeof epoch === 'number') {
          boutTitleCell.textContent = `第${epoch}対戦`;
        } else {
          boutTitleCell.textContent = '対戦名';
        }
      }

      const redTeamEl = document.getElementById('team-red-name');
      const whiteTeamEl = document.getElementById('team-white-name');
      if (redTeamEl) {
        redTeamEl.textContent = (match.red_team_name && match.red_team_name.trim() !== '') ? stripBr(match.red_team_name) : '紅チーム';
      }
      if (whiteTeamEl) {
        whiteTeamEl.textContent = (match.white_team_name && match.white_team_name.trim() !== '') ? stripBr(match.white_team_name) : '白チーム';
      }

      if (boutLabelEl) {
        const segs = [];
        if (multipleVenues && venue) segs.push(`会場: ${venue.name || ''} (venue_code=${venue.code || ''})`);
        if (match.code || match.name) {
          const matchDisp = stripBr(match.name) || match.code;
          segs.push(`試合: ${matchDisp} (match_code=${match.code || ''})`);
        }
        if (typeof epoch === 'number') {
          const boutDisp = (bout && bout.label) ? bout.label : `第${epoch}対戦`;
          segs.push(`対戦: ${boutDisp} (epoch=${epoch})`);
        }
        if (match.timeline != null) {
          segs.push(`タイムライン: ${match.timeline} (timeline=${match.timeline})`);
        }
        boutLabelEl.textContent = segs.length > 0 ? '［技術情報］' + segs.join(' ／ ') : '';
      }

      if (submission && !hasLoadedSubmission) {
        applySubmissionFromServer(submission);
        hasLoadedSubmission = true;
      }

      if (submitBtn && !isSubmitting) {
        submitBtn.disabled = !!matchComplete;
      }
    } catch (err) {
      console.error('loadMatchInfo error', err);
      labelEl.textContent = '対戦情報の取得中にエラーが発生しました。';
      labelEl.classList.add('text-error');
    }
  }

  async function sendToServer(isEdit) {
    const token = getToken();
    if (!FUNCTION_URL || !SUPABASE_ANON_KEY) {
      setResult(CONFIG_ERROR, false);
      return false;
    }
    if (!token) {
      setResult('URL に token パラメータがありません', false);
      return false;
    }

    const red = getSideElems('red');
    const white = getSideElems('white');
    const payload = {
      red: {
        work: parseOrZero(red.works && red.works.value),
        app: parseOrZero(red.app && red.app.value),
        total: parseOrZero(red.total && red.total.textContent),
        flag: !!(red.flag && red.flag.textContent === FLAG_SYMBOL),
      },
      white: {
        work: parseOrZero(white.works && white.works.value),
        app: parseOrZero(white.app && white.app.value),
        total: parseOrZero(white.total && white.total.textContent),
        flag: !!(white.flag && white.flag.textContent === FLAG_SYMBOL),
      },
      isEdit: !!isEdit,
    };

    if (!hasSelectedValue(red.works) || !hasSelectedValue(white.works)) {
      setResult('作品点を両チームとも選択してください。', false);
      return false;
    }
    if (payload.red.work < 0 || payload.white.work < 0) {
      setResult('作品点は 0 以上で入力してください。', false);
      return false;
    }
    if (payload.red.app < 0 || payload.white.app < 0) {
      setResult('鑑賞点は 0 以上で入力してください。', false);
      return false;
    }
    if (payload.red.app === 0 && payload.white.app === 0) {
      setResult('鑑賞点はいずれかのチームに1点または2点を入れてください。', false);
      return false;
    }

    try {
      const res = await fetch(FUNCTION_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: SUPABASE_ANON_KEY,
          Authorization: 'Bearer ' + SUPABASE_ANON_KEY,
        },
        body: JSON.stringify({ token, payload }),
      });

      const text = await res.text();

      let data = {};
      try { data = JSON.parse(text); } catch (_) {}

      if (!res.ok || !data.ok) {
        const msg = data.error || data.message || res.status;
        const detail = data.detail ? ` (${data.detail})` : '';
        setResult(`送信失敗: ${msg}${detail}`, false);
        return false;
      }

      return true;
    } catch (err) {
      console.error('sendToServer error', err);
      setResult('送信中にエラーが発生しました。', false);
      return false;
    }
  }

  if (submitBtn) {
    submitBtn.addEventListener('click', async () => {
      if (isSubmitting || currentMatchComplete) return;

      if (!initialSent) {
        isSubmitting = true;
        beginLoading('送信中…');
        const ok = await sendToServer(false);
        endLoading();
        isSubmitting = false;
        if (!ok) return;

        initialSent = true;
        inEdit = false;
        editCount = 0;
        setInputsEditable(false);
        submitBtn.textContent = '修正する';
        setResult('送信成功', true);
        return;
      }

      if (!inEdit) {
        inEdit = true;
        setInputsEditable(true);
        submitBtn.textContent = '修正を送信する';
        setResult('点数を修正して「修正を送信する」を押してください。', null);
        return;
      }

      isSubmitting = true;
      beginLoading('修正送信中…');
      const ok = await sendToServer(true);
      endLoading();
      isSubmitting = false;
      if (!ok) return;

      inEdit = false;
      editCount++;
      setInputsEditable(false);
      submitBtn.textContent = '修正する';
      setResult(`修正送信しました（修正回数: ${editCount}回）`, true);
    });
  }

  function onValueChange(e) {
    const t = e.target;
    if (!t.classList.contains('ipt')) return;

    const side = t.getAttribute('data-side');
    if (t.classList.contains('app')) {
      enforceAppExclusion(side);
    }

    updateTotals();
    if (initialSent && !inEdit) {
      inEdit = true;
      setInputsEditable(true);
      if (submitBtn) submitBtn.textContent = '修正を送信する';
      setResult('点数を修正して「修正を送信する」を押してください。', null);
    }
  }

  $$('.ipt').forEach(el => {
    el.addEventListener('input', onValueChange);
    if (el.tagName === 'SELECT') el.addEventListener('change', onValueChange);
  });

  enforceAppExclusion();
  updateTotals();
  updateFlagsAuto();
  loadMatchInfo();

  // フォールバックのポーリング。state の購読が成立している間は 20 秒、
  // 未成立(Realtime 不可・切断中)なら従来どおり 5 秒で回す。
  // Realtime が使えない環境でも従来と同じ挙動になるよう、購読は「補助」であって
  // ポーリングを置き換えるものではない。
  setInterval(() => {
    if (document.visibilityState !== 'visible') return;
    const intervalMs = stateRealtimeAvailable ? 20000 : 5000;
    if (Date.now() - lastInfoLoadAt < intervalMs) return;
    loadMatchInfo();
  }, 1000);
})();
