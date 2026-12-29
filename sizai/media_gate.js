// 《試掣！》工作台前端模組（P2：② 素材選擇關）
export function createMediaGate({ state, $, api, apiUrl = (u) => u, mediaSrc = (u) => u, authHeaders = () => ({}), toast, renderBadges, renderHistory, playRange }) {
  const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

  // 快取目前題目的 Extracted_Media 資料夾清單
  let epMediaCache = { specPath: null, data: null, loading: false };
  const openPickers = new Map(); // beatId -> selected folder name

  // 記錄各題已摺疊的爆點（持久化至 localStorage）
  let collapsedSpecPath = null;
  let collapsedBeats = new Set();

  function loadCollapsedBeats(specPath) {
    if (collapsedSpecPath === specPath) return;
    collapsedSpecPath = specPath;
    collapsedBeats = new Set();
    if (!specPath) return;
    try {
      const raw = localStorage.getItem(`sizai_wb_collapsed_beats:${specPath}`);
      if (raw) {
        const arr = JSON.parse(raw);
        if (Array.isArray(arr)) collapsedBeats = new Set(arr.filter((x) => typeof x === 'string'));
      }
    } catch (_) {
      // ignore storage errors
    }
  }

  function saveCollapsedBeats() {
    if (!collapsedSpecPath) return;
    try {
      localStorage.setItem(`sizai_wb_collapsed_beats:${collapsedSpecPath}`, JSON.stringify([...collapsedBeats]));
    } catch (_) {
      // ignore storage errors
    }
  }

  function setCardCollapsed(card, collapsed) {
    const beatId = card.dataset.beat;
    card.classList.toggle('beat-collapsed', collapsed);
    if (collapsed) {
      collapsedBeats.add(beatId);
      card.querySelectorAll('video').forEach((v) => v.pause());
    } else {
      collapsedBeats.delete(beatId);
    }
    const btn = card.querySelector('.btn-collapse-beat');
    if (btn) {
      btn.textContent = collapsed ? '▸' : '▾';
      btn.setAttribute('aria-expanded', String(!collapsed));
      btn.title = collapsed ? '展開此爆點' : '摺疊此爆點';
    }
    saveCollapsedBeats();
  }

  function getBeatSummary(beat) {
    if (beat.skipped) return { cls: 'skipped', text: '已略過（免配片）' };
    const chosenIds = getChosenIds(beat);
    const chosenCands = chosenIds
      .map((id) => (beat.candidates || []).find((c) => c.id === id))
      .filter(Boolean);
    const isSplit = beat.layout === 'split_h' || beat.layout === 'split_v';
    const need = isSplit ? 2 : 1;
    if (chosenCands.length >= need) {
      return { cls: '', text: `✓ 已選：${chosenCands.map((c) => c.name).join(' + ')}` };
    }
    if (chosenCands.length > 0) {
      return { cls: 'pending', text: `⚠ 已選 ${chosenCands.length}/${need}：${chosenCands.map((c) => c.name).join(' + ')}` };
    }
    return { cls: 'pending', text: '未選素材' };
  }

  async function ensureEpisodeMedia(force = false) {
    if (!state.specPath) return null;
    if (!force && epMediaCache.specPath === state.specPath && epMediaCache.data) return epMediaCache.data;
    if (epMediaCache.loading) return epMediaCache.data;
    epMediaCache.loading = true;
    try {
      const data = await api(`/api/assets/episode_media?path=${encodeURIComponent(state.specPath)}`);
      epMediaCache = { specPath: state.specPath, data, loading: false };
      return data;
    } catch (err) {
      epMediaCache = { specPath: state.specPath, data: { folders: [], error: err.message }, loading: false };
      return epMediaCache.data;
    }
  }

  function getChosenIds(beat) {
    const isSplit = beat.layout === 'split_h' || beat.layout === 'split_v';
    if (isSplit) {
      const arr = Array.isArray(beat.chosen_list) ? beat.chosen_list.filter(Boolean) : (beat.chosen ? [beat.chosen] : []);
      return arr.slice(0, 2);
    }
    return beat.chosen ? [beat.chosen] : [];
  }

  function isBeatDone(beat) {
    if (beat.skipped) return true;
    const isSplit = beat.layout === 'split_h' || beat.layout === 'split_v';
    const need = isSplit ? 2 : 1;
    const valid = getChosenIds(beat).filter((id) => (beat.candidates || []).some((c) => c.id === id));
    return valid.length >= need;
  }

  function getBeatWindow(beat) {
    const pls = state.report?.placements || [];
    const sp = Math.max(0, Math.min(95, Number(beat.start_pct ?? 0)));
    const ep = Math.max(sp + 5, Math.min(100, Number(beat.end_pct ?? 100)));
    if (beat.at_seg === '__intro__' || beat.at_seg === '__outro__') {
      const firstCand = (beat.candidates || []).find((c) => c.id === beat.chosen) || (beat.candidates || [])[0];
      const baseDur = Number(firstCand?.duration || beat.card_dur || 4);
      const podEnd = pls.length ? pls[pls.length - 1].out_e : 0;
      const baseS = beat.at_seg === '__intro__' ? 0 : podEnd;
      const s = Number((baseS + (baseDur * sp) / 100).toFixed(2));
      const e = Number((baseS + (baseDur * ep) / 100).toFixed(2));
      return { s, e, dur: Number((e - s).toFixed(2)), sp, ep, virtual: beat.at_seg };
    }
    const pStart = pls.find((p) => p.id === beat.at_seg);
    const pEnd = pls.find((p) => p.id === (beat.end_seg || beat.at_seg)) || pStart;
    if (!pStart) return null;
    const baseS = pStart.out_s;
    const baseE = Math.max(baseS, pEnd.out_e);
    const baseDur = baseE - baseS;
    const s = Number((baseS + (baseDur * sp) / 100).toFixed(2));
    const e = Number((baseS + (baseDur * ep) / 100).toFixed(2));
    return { s, e, dur: Number((e - s).toFixed(2)), sp, ep };
  }

  function getBeatSubtitles(beat) {
    if (beat.at_seg === '__intro__' || beat.at_seg === '__outro__') return [];
    const segs = state.spec?.audio?.segments || [];
    const i0 = segs.findIndex((s) => s.id === beat.at_seg);
    const i1 = beat.end_seg ? segs.findIndex((s) => s.id === beat.end_seg) : i0;
    if (i0 < 0) return [];
    return segs.slice(i0, Math.max(i0, i1 >= 0 ? i1 : i0) + 1);
  }

  function getBeatDanglingRefs(beat) {
    if (beat.at_seg === '__intro__' || beat.at_seg === '__outro__') return [];
    const segIds = new Set((state.spec?.audio?.segments || []).map((s) => s.id));
    const bad = [];
    if (beat.at_seg && !segIds.has(beat.at_seg)) bad.push(beat.at_seg);
    if (beat.end_seg && beat.end_seg !== beat.at_seg && !segIds.has(beat.end_seg)) bad.push(beat.end_seg);
    return bad;
  }

  function segTextPreview(seg) {
    if (!seg) return '';
    if ((seg.type || 'speech') === 'pause') return '[暫停]';
    const sub = seg.sub || {};
    let txt = String(sub.zh || '').replace(/<br\s*\/?>/gi, ' ').trim();
    if (!txt && Array.isArray(sub.dual) && sub.dual.length) {
      txt = sub.dual.map((d) => String(d.zh || d.en || '').replace(/<br\s*\/?>/gi, ' ').trim()).filter(Boolean).join(' / ');
    }
    if (!txt) txt = String(sub.en || '').replace(/<br\s*\/?>/gi, ' ').trim();
    return txt;
  }

  function getBeatLiveTitle(beat, segs) {
    if (beat.at_seg === '__intro__') return '🎬 片頭循環 Intro';
    if (beat.at_seg === '__outro__') return '🎬 片尾循環 Outro';
    if (!segs.length) return `（未對齊：${beat.at_seg || '?'}）`;
    const parts = [];
    for (const s of segs) {
      const t = segTextPreview(s);
      if (t && !parts.includes(t)) parts.push(t);
    }
    if (!parts.length) {
      return beat.card?.kind === 'typewriter' ? '讀題打字卡（無底部字幕）' : `（${beat.at_seg}–${beat.end_seg || beat.at_seg} 無字幕文字）`;
    }
    const joined = parts.join(' ／ ');
    return joined.length > 44 ? `${joined.slice(0, 44)}…` : joined;
  }

  function sortedBeats(beats) {
    const segIds = (state.spec?.audio?.segments || []).map((s) => s.id);
    const rank = (id) => {
      if (id === '__intro__') return -1;
      if (id === '__outro__') return segIds.length + 1000;
      const i = segIds.indexOf(id);
      return i >= 0 ? i : segIds.length + 500;
    };
    return [...beats].sort((a, b) => {
      const d = rank(a.at_seg) - rank(b.at_seg);
      if (d !== 0) return d;
      const dp = Number(a.start_pct ?? 0) - Number(b.start_pct ?? 0);
      if (dp !== 0) return dp;
      return rank(a.end_seg || a.at_seg) - rank(b.end_seg || b.at_seg);
    });
  }

  function renderMedia() {
    const root = $('mediaGateRoot');
    if (!root || !state.spec) return;
    loadCollapsedBeats(state.specPath);
    const beats = sortedBeats(state.spec.beats || []);
    const st = state.spec.status || {};
    const doneCount = beats.filter((b) => isBeatDone(b)).length;

    const btnApprove = $('btnApproveMedia');
    if (btnApprove) {
      if (st.media === 'approved') {
        btnApprove.textContent = '🔓 解鎖重改素材';
        btnApprove.className = 'btn danger';
      } else {
        btnApprove.textContent = `✓ 批准素材鎖定 (${doneCount}/${beats.length})`;
        btnApprove.className = 'btn approve';
      }
    }
    const kpi = $('mediaProgressKpi');
    if (kpi) {
      kpi.innerHTML = `已決定：<b>${doneCount} / ${beats.length}</b> 個爆點` +
        (st.audio !== 'approved' ? ' · <span style="color:var(--vermilion)">⚠ 音訊尚未鎖定</span>' : ' · <span style="color:var(--gm)">✓ 音訊已鎖定</span>');
    }

    if (!beats.length) {
      root.innerHTML = `
        <div class="placeholder-box">
          <h3>尚未建立爆點（beats）</h3>
          <p>請按上方「＋ 新增爆點」或由 agent 依已鎖定音軌生成各爆點候選素材。</p>
        </div>`;
      return;
    }

    root.innerHTML = beats.map((b) => renderBeatCard(b)).join('');
    bindBeatEvents(root);

    // 預載本集 Extracted_Media 資料夾，以便一按「📁 本題素材」即可即時顯示縮圖
    if (epMediaCache.specPath !== state.specPath) {
      openPickers.clear();
      ensureEpisodeMedia().then(() => {
        if (epMediaCache.specPath === state.specPath && epMediaCache.data?.folders?.length) {
          root.querySelectorAll('.ep-folder-picker').forEach((el) => {
            if (el.style.display !== 'none') renderFolderPicker(el);
          });
        }
      });
    }
  }

  function renderFolderPicker(container) {
    const beatId = container.dataset.beat;
    const data = epMediaCache.data;
    if (!data) {
      container.innerHTML = '<div class="ep-picker-empty">載入本題素材資料夾中…</div>';
      return;
    }
    if (data.error) {
      container.innerHTML = `<div class="ep-picker-empty">無法讀取資料夾：${esc(data.error)}</div>`;
      return;
    }
    const folders = data.folders || [];
    if (!folders.length) {
      container.innerHTML = `<div class="ep-picker-empty">找不到素材資料夾（<code>${esc(data.base_dir || 'Extracted_Media')}</code>）。</div>`;
      return;
    }
    const activeName = openPickers.get(beatId) || data.matched_folder || folders[0].name;
    const activeFolder = folders.find((f) => f.name === activeName) || folders[0];
    openPickers.set(beatId, activeFolder.name);

    const opts = folders.map((f) => {
      const star = f.is_match ? '★ ' : '';
      const tag = f.is_match ? '（本題）' : '';
      return `<option value="${esc(f.name)}" ${f.name === activeFolder.name ? 'selected' : ''}>${star}${esc(f.name)}${tag} · ${f.files.length}</option>`;
    }).join('');

    const items = activeFolder.files.length
      ? activeFolder.files.map((f, idx) => {
          const src = mediaSrc(`/api/file?file=${encodeURIComponent(f.rel_path)}`);
          const thumb = f.kind === 'video'
            ? `<video src="${src}" muted preload="metadata"></video><span class="ep-kind-badge video">VIDEO</span>`
            : `<img src="${src}" loading="lazy" alt="${esc(f.name)}" /><span class="ep-kind-badge">IMG</span>`;
          return `
            <div class="ep-media-item" data-idx="${idx}">
              <div class="ep-media-thumb">${thumb}</div>
              <div class="ep-media-name" title="${esc(f.name)}">${esc(f.name)}</div>
              <div class="ep-media-actions">
                <button type="button" class="btn small accent btn-ep-quick-add" data-rel="${esc(f.rel_path)}" data-name="${esc(f.suggested_name)}">⚡ 加入候選</button>
                <button type="button" class="btn small btn-ep-fill" data-rel="${esc(f.rel_path)}" data-name="${esc(f.suggested_name)}" title="填入上方表單自行改名">填表</button>
              </div>
            </div>
          `;
        }).join('')
      : '<div class="ep-picker-empty">此資料夾目前沒有圖片或影片檔案。</div>';

    container.innerHTML = `
      <div class="ep-picker-head">
        <span class="ep-picker-title">📁 本題素材資料夾：</span>
        <select class="sel-ep-folder">${opts}</select>
        <button type="button" class="btn small btn-ep-refresh" title="重新掃描資料夾">↻ 重新整理</button>
        <button type="button" class="btn small btn-ep-close" title="收起">收起 ✕</button>
      </div>
      <div class="ep-media-grid">${items}</div>
    `;

    const sel = container.querySelector('.sel-ep-folder');
    if (sel) {
      sel.onchange = () => {
        openPickers.set(beatId, sel.value);
        renderFolderPicker(container);
      };
    }
    const btnRef = container.querySelector('.btn-ep-refresh');
    if (btnRef) {
      btnRef.onclick = async () => {
        btnRef.disabled = true;
        await ensureEpisodeMedia(true);
        renderFolderPicker(container);
      };
    }
    const btnClose = container.querySelector('.btn-ep-close');
    if (btnClose) {
      btnClose.onclick = () => {
        openPickers.delete(beatId);
        container.style.display = 'none';
      };
    }

    const beatCard = container.closest('.beat-card');
    const form = beatCard?.querySelector('.add-cand-form');

    container.querySelectorAll('.btn-ep-fill').forEach((btn) => {
      btn.onclick = () => {
        if (!form) return;
        form.style.display = 'block';
        form.elements.url.value = '';
        form.elements.localFile.value = btn.dataset.rel || '';
        form.elements.name.value = btn.dataset.name || '';
        form.elements.start.value = '';
        form.elements.end.value = '';
        form.elements.name.focus();
        toast(`已填入：${btn.dataset.name}`);
      };
    });

    container.querySelectorAll('.btn-ep-quick-add').forEach((btn) => {
      btn.onclick = async () => {
        const rel = btn.dataset.rel;
        const name = btn.dataset.name;
        btn.disabled = true;
        const origText = btn.textContent;
        btn.textContent = '加入中…';
        try {
          const res = await api(`/api/clips/add?path=${encodeURIComponent(state.specPath)}`, {
            method: 'POST',
            body: JSON.stringify({ beatId, localFile: rel, name }),
          });
          state.spec = res.spec;
          state.history = res.history;
          renderHistory();
          renderMedia();
          toast(`已從本題資料夾加入候選：${res.cand.name}`);
        } catch (err) {
          btn.disabled = false;
          btn.textContent = origText;
          toast(`加入失敗：${err.message}`, 4500);
        }
      };
    });
  }

  function renderBeatCard(b) {
    const win = getBeatWindow(b);
    const segs = getBeatSubtitles(b);
    const dangling = getBeatDanglingRefs(b);
    const liveTitle = getBeatLiveTitle(b, segs);
    const cardDur = win?.dur ?? b.card_dur ?? 0;
    const isSafe = b.spoiler_class === 'pre_buzz_safe';
    const spoilerBadge = isSafe
      ? '<span class="sp-tag safe">🟢 PRE-BUZZ SAFE（防劇透）</span>'
      : '<span class="sp-tag reveal">🔴 REVEAL ONLY（答後顯示）</span>';
    const danglingBadge = dangling.length
      ? `<span class="sp-tag dangling" title="請重新選擇佔用段落">⚠ 段落已刪：${esc(dangling.join(', '))}</span>`
      : '';
    const subHtml = segs.map((s) => {
      const txt = segTextPreview(s);
      const note = s.note ? ` <span class="beat-note-tag">📝 ${esc(s.note)}</span>` : '';
      return `<div class="beat-sub-line"><span class="mono">${s.id}</span> ${esc(txt || '（無字幕）')}${note}</div>`;
    }).join('');
    const hasChosen = isBeatDone(b);
    const layout = b.layout || 'single';
    const isSplit = layout === 'split_h' || layout === 'split_v';
    const chosenIds = getChosenIds(b);
    const sp = Number(b.start_pct ?? 0);
    const ep = Number(b.end_pct ?? 100);

    const otherCands = (state.spec.beats || [])
      .filter((ob) => ob.id !== b.id)
      .flatMap((ob) => (ob.candidates || []).map((c) => ({ beatId: ob.id, cand: c })));

    const allSegs = state.spec?.audio?.segments || [];
    const isVirtual = b.at_seg === '__intro__' || b.at_seg === '__outro__';
    const makeSegOpts = (selId, includeVirtual = false) => {
      const head = includeVirtual
        ? `<option value="__intro__" ${selId === '__intro__' ? 'selected' : ''}>🎬 INTRO 片頭循環（正片前）</option>`
        : '';
      const hasSel = !selId || selId === '__intro__' || selId === '__outro__' || allSegs.some((s) => s.id === selId);
      const missingOpt = !hasSel
        ? `<option value="${esc(selId)}" selected>⚠ ${esc(selId)}（已刪）</option>`
        : '';
      const mid = allSegs.map((s) => {
        const txt = segTextPreview(s).slice(0, 14);
        return `<option value="${esc(s.id)}" ${s.id === selId ? 'selected' : ''}>${esc(s.id)} ${esc(txt)}</option>`;
      }).join('');
      const tail = includeVirtual
        ? `<option value="__outro__" ${selId === '__outro__' ? 'selected' : ''}>🎬 OUTRO 片尾循環（正片後）</option>`
        : '';
      return head + missingOpt + mid + tail;
    };
    const subBoxHtml = isVirtual
      ? `<div class="beat-sub-line" style="color:var(--teal);font-weight:700">${b.at_seg === '__intro__' ? '🎬 獨立片頭循環區間（0:00 播完此片原聲再接 s01 正片）' : '🎬 獨立片尾循環區間（正片最後一句播完後接此片原聲，循環返 0:00）'}</div>`
      : subHtml;

    const isCollapsed = collapsedBeats.has(b.id);
    const summary = getBeatSummary(b);

    return `
      <article class="beat-card ${hasChosen ? 'beat-done' : ''} ${isCollapsed ? 'beat-collapsed' : ''}" data-beat="${esc(b.id)}">
        <header class="beat-head">
          <div class="beat-title-row">
            <button type="button" class="btn-collapse-beat" aria-expanded="${!isCollapsed}" title="${isCollapsed ? '展開此爆點' : '摺疊此爆點'}">${isCollapsed ? '▸' : '▾'}</button>
            <span class="beat-id">${esc(b.id)}</span>
            ${spoilerBadge}
            ${danglingBadge}
            <span class="beat-need" title="即時跟隨目前音軌段落對白">${esc(liveTitle)}</span>
            <span class="mono beat-time">${win ? `${win.s.toFixed(2)}s – ${win.e.toFixed(2)}s` : b.at_seg} · 需求 ≥ <b>${cardDur.toFixed(1)}s</b></span>
            <span class="beat-chosen-summary ${summary.cls}" title="${esc(summary.text)}">${esc(summary.text)}</span>
          </div>
          <div class="beat-actions">
            ${win && !win.virtual ? `<button class="btn small primary btn-play-beat" data-s="${win.s}" data-e="${win.e}">▶ 試聽此段音訊</button>` : ''}
            <button class="btn small approve btn-toggle-folder">📁 本題素材</button>
            <button class="btn small btn-toggle-upload" title="直接從自己電腦／手機上傳圖片或影片到此爆點">⬆ 上傳圖／片</button>
            <button class="btn small btn-toggle-add">＋ 貼 URL 加候選</button>
            <button class="btn small ${b.skipped ? 'accent' : ''} btn-skip-beat">${b.skipped ? '已略過（點此恢復）' : '此段免配片'}</button>
          </div>
        </header>

        <div class="beat-body">
          <div class="beat-span-bar">
          <label>佔用段落：
            <select class="sel-beat-start">${makeSegOpts(b.at_seg, true)}</select>
          </label>
          ${isVirtual ? `<select class="sel-beat-end" style="display:none"><option value="${esc(b.at_seg)}" selected>${esc(b.at_seg)}</option></select>` : `<span>→</span><select class="sel-beat-end">${makeSegOpts(b.end_seg || b.at_seg, false)}</select>`}
          <label title="同一段落內前後切鏡時，可設佔該段 0–50% 與 50–100%">段內
            <input class="inp-sp" type="number" min="0" max="95" step="5" value="${sp}" style="width:52px" />%–
            <input class="inp-ep" type="number" min="5" max="100" step="5" value="${ep}" style="width:52px" />%
          </label>
          <select class="sel-beat-layout" title="單畫面或同屏雙素材並排">
            <option value="single" ${layout === 'single' ? 'selected' : ''}>單畫面 (1素材)</option>
            <option value="split_h" ${layout === 'split_h' ? 'selected' : ''}>左右並排 (2素材)</option>
            <option value="split_v" ${layout === 'split_v' ? 'selected' : ''}>上下並排 (2素材)</option>
          </select>
          <select class="sel-beat-fit" title="9:16 渲染顯示模式">
            <option value="blur_contain" ${((b.card?.fit_mode || 'blur_contain') === 'blur_contain') ? 'selected' : ''}>完整顯示 (Contain)</option>
            <option value="cover" ${(b.card?.fit_mode === 'cover') ? 'selected' : ''}>滿版裁切 (Cover)</option>
          </select>
          <select class="sel-beat-spoiler" title="防劇透分級">
            <option value="pre_buzz_safe" ${isSafe ? 'selected' : ''}>🟢 PRE-BUZZ SAFE</option>
            <option value="reveal_only" ${!isSafe ? 'selected' : ''}>🔴 REVEAL ONLY</option>
          </select>
          <button class="btn small btn-split-beat" title="將此爆點拆成前後兩段切鏡（可各配不同素材）">✂ 拆成前後兩段</button>
          ${isSplit && chosenIds.length === 2 ? '<button class="btn small btn-swap-split" title="對調兩格素材位置">⇄ 對調兩格</button>' : ''}
          <button class="btn small danger btn-del-beat" title="刪除此爆點">🗑</button>
        </div>

        <div class="beat-subs">${subBoxHtml}
          <div class="beat-memo-row">
            <span class="beat-memo-lbl">視覺備註：</span>
            <input class="inp-beat-need" type="text" value="${esc(b.need || '')}" placeholder="可留空或自訂視覺備忘…" />
          </div>
        </div>

        <div class="ep-folder-picker" data-beat="${esc(b.id)}" style="${openPickers.has(b.id) ? 'display:block' : 'display:none'}"></div>

        <div class="upload-dropzone" data-beat="${esc(b.id)}" style="display:none">
          <b>⬆ 上傳本機圖片／影片（支援拖拉至此，上限 200MB）</b>
          <input type="text" class="inp-upload-name" placeholder="語意檔名（可留空自動轉 snake_case）" />
          <input type="file" class="inp-upload-file" accept=".png,.jpg,.jpeg,.webp,.gif,.mp4,.mov,.webm,.m4v" />
          <span class="upload-status mono"></span>
        </div>

        <form class="add-cand-form" style="display:none">
          <div class="add-grid">
            <label>YouTube / Bilibili URL（或留空改用本機檔） <input name="url" type="url" placeholder="https://www.youtube.com/watch?v=..." /></label>
            <label>本機專案檔路徑（與 URL 二選一） <input name="localFile" type="text" placeholder="02_Episodes/.../clip.mp4" /></label>
            <label>語意檔名 (snake_case) <input name="name" type="text" required placeholder="iron_man_funeral_wide" /></label>
            <label>起點 (mm:ss 或秒) <input name="start" type="text" placeholder="00:10" /></label>
            <label>終點 (mm:ss 或秒) <input name="end" type="text" placeholder="00:24" /></label>
            <label>cookies.txt 路徑（YouTube／Bilibili 需驗證時） <input name="cookiesFile" type="text" placeholder="cookies.txt" /></label>
          </div>
          ${otherCands.length ? `
            <div class="suggest-row">
              <span style="font-size:11px;font-weight:700;color:var(--teal)">♻ 重用其他爆點已下載素材：</span>
              <select class="sel-reuse-cand" style="font-size:12px;padding:3px 6px;border-radius:6px;border:1px solid var(--border)">
                <option value="">選擇已下載素材（自動填入）…</option>
                ${otherCands.map((o) => `<option value="${esc(o.cand.raw_file || o.cand.file)}" data-name="${esc(o.cand.name)}_${esc(b.id)}">[${esc(o.beatId)}] ${esc(o.cand.name)} (${o.cand.duration ? o.cand.duration.toFixed(1) + 's' : '圖'})</option>`).join('')}
              </select>
            </div>
          ` : ''}
          ${(b.suggested_urls || []).length ? `
            <div class="suggest-row">
              <span style="font-size:11px;font-weight:700;color:var(--muted)">推薦片源（點按自動填入）：</span>
              ${b.suggested_urls.map((su, si) => `
                <button type="button" class="btn small btn-fill-suggest" data-si="${si}" title="${esc(su.url)}">${esc(su.label)}</button>
              `).join('')}
            </div>
          ` : ''}
          <div class="add-foot">
            <button type="submit" class="btn small accent">⬇ 匯入／下載並生成 4×2 接觸表</button>
            <span class="add-status mono"></span>
          </div>
        </form>

        ${b.skipped ? '<div class="beat-skipped-note">此爆點標記為「免配片」（P3 僅顯示題卡／字幕）。</div>' : `
          <div class="cand-grid">
            ${(b.candidates || []).length
              ? b.candidates.map((c) => renderCandidateCard(b, c, cardDur)).join('')
              : '<div class="cand-empty">尚無候選素材 — 請按右上「＋ 貼 URL 加候選」。</div>'}
          </div>
        `}
        </div>
      </article>
    `;
  }

  function renderCandidateCard(beat, c, cardDur) {
    const chosenIds = getChosenIds(beat);
    const slotIdx = chosenIds.indexOf(c.id);
    const isChosen = slotIdx >= 0;
    const isSplit = beat.layout === 'split_h' || beat.layout === 'split_v';
    const slotLabels = beat.layout === 'split_v' ? ['① 上格', '② 下格'] : ['① 左格', '② 右格'];
    const chosenBadgeText = isSplit ? `✓ ${slotLabels[slotIdx]}` : '✓ 已選用';
    const chooseBtnText = isChosen
      ? (isSplit ? `${chosenBadgeText}（點此取消）` : '✓ 已選用')
      : (isSplit ? `加入並排 (${chosenIds.length}/2)` : '揀這個');
    const isVideo = c.kind !== 'image';
    const ts = c.updated_at || 1;
    const mediaUrl = mediaSrc(`/api/file?file=${encodeURIComponent(c.file)}&v=${ts}`);
    const sheetUrl = c.contact_sheet ? mediaSrc(`/api/file?file=${encodeURIComponent(c.contact_sheet)}&v=${ts}`) : '';
    const frameUrl = c.frame_preview ? mediaSrc(`/api/file?file=${encodeURIComponent(c.frame_preview)}&v=${ts}`) : sheetUrl;
    const tooShort = isVideo && cardDur > 0 && c.duration != null && c.duration + 0.05 < cardDur;
    const crop = c.crop || { x: 0, y: 0, w: c.raw_width || c.width || 1280, h: c.raw_height || c.height || 720 };
    const beatFitMode = beat.card?.fit_mode || 'blur_contain';
    const objPosRaw = String(beat.card?.object_position || '50% center');
    const objPosMatch = /(\d+(?:\.\d+)?)%/.exec(objPosRaw);
    const objPosX = objPosMatch ? Number(objPosMatch[1]) : (/left/i.test(objPosRaw) ? 0 : (/right/i.test(objPosRaw) ? 100 : 50));

    return `
      <div class="cand-card ${isChosen ? 'chosen' : ''}" data-beat="${esc(beat.id)}" data-cand="${esc(c.id)}">
        <div class="cand-top">
          <b class="mono">${esc(c.name)}</b>
          ${isChosen ? `<span class="chosen-pill">${chosenBadgeText}</span>` : ''}
        </div>

        <div class="cand-player">
          ${isVideo
            ? `<video src="${mediaUrl}" controls muted loop playsinline preload="metadata"></video>`
            : `<img src="${mediaUrl}" alt="${esc(c.name)}" />`}
        </div>

        <div class="cand-meta mono">
          <span>${c.width || '?'}×${c.height || '?'}</span>
          ${isVideo ? `<span class="${tooShort ? 'dur-warn' : ''}">${(c.duration ?? 0).toFixed(2)}s${tooShort ? ' ⚠短於需求' : ''}</span>` : '<span>靜態圖</span>'}
          ${c.crop ? `<span class="crop-tag">已裁切</span>` : ''}
          ${c.source_url ? `<a href="${esc(c.source_url)}" target="_blank" rel="noreferrer">來源 ↗</a>` : ''}
        </div>

        ${sheetUrl ? `
          <div class="cand-sheet-wrap">
            <img class="cand-sheet" src="${sheetUrl}" alt="4×2 接觸表" title="點擊放大檢查 4×2 接觸表" />
          </div>
        ` : ''}

        <div class="cand-btns">
          <button class="btn small ${isChosen ? 'approve' : 'primary'} btn-choose">${chooseBtnText}</button>
          <button class="btn small btn-toggle-crop">✂ 入出點／裁切</button>
          <button class="btn small danger btn-del-cand">✕</button>
        </div>

        <div class="crop-panel" style="display:none" data-raww="${c.raw_width || c.width || 1280}" data-rawh="${c.raw_height || c.height || 720}">
          ${isVideo ? `
            <div class="crop-row">
              <label>入點(s) <input class="inp-in" type="number" step="0.1" value="${(c.in ?? 0).toFixed(2)}" /></label>
              <button class="btn small btn-set-cur" data-target="in" title="抓上方影片目前秒數">抓目前</button>
              <label>出點(s) <input class="inp-out" type="number" step="0.1" value="${(c.out ?? c.raw_duration ?? 0).toFixed(2)}" /></label>
              <button class="btn small btn-set-cur" data-target="out" title="抓上方影片目前秒數">抓目前</button>
            </div>
          ` : ''}

          <div class="crop-presets">
            <button class="btn small btn-preset" data-preset="full">還原全畫面</button>
            <button class="btn small btn-preset" data-preset="square">置中 1:1</button>
            <button class="btn small btn-preset" data-preset="43">置中 4:3</button>
            <button class="btn small btn-preset" data-preset="notop">去頂底條 (12%)</button>
            <button class="btn small btn-preset" data-preset="no_corner">去右上浮水印</button>
          </div>

          <div class="crop-render-mode-row">
            <label>渲染模式
              <select class="sel-crop-fit">
                <option value="blur_contain" ${beatFitMode === 'blur_contain' ? 'selected' : ''}>完整顯示 (Contain)</option>
                <option value="cover" ${beatFitMode === 'cover' ? 'selected' : ''}>滿版裁切 (Cover)</option>
              </select>
            </label>
            <label class="lbl-crop-focus" style="display:${beatFitMode === 'cover' ? 'inline-flex' : 'none'};align-items:center;gap:4px">
              水平焦點 <input class="inp-focus-x" type="range" min="0" max="100" step="1" value="${objPosX}" style="width:74px" />
              <span class="mono val-focus-x">${objPosX}%</span>
            </label>
          </div>

          <div class="crop-preview-grid">
            <div class="crop-preview-box" title="原始畫面與裁切框">
              <img class="crop-bg" src="${frameUrl}" alt="crop frame" />
              <div class="crop-rect"></div>
            </div>
            <div>
              <div class="crop-render-box" title="9:16 實際渲染預覽（黃虛線為 IG 安全區）">
                <img class="crop-render-bg" src="${frameUrl}" alt="" />
                <div class="crop-render-fg"><img src="${frameUrl}" alt="9:16 preview" /></div>
                <div class="crop-render-safe-top"></div>
                <div class="crop-render-safe-bot"></div>
                <div class="crop-render-safe-right"></div>
                <span class="crop-render-label">9:16</span>
              </div>
              <div class="crop-render-info mono"></div>
            </div>
          </div>

          <div class="crop-row">
            <label>X <input class="inp-cx" type="number" step="4" value="${crop.x}" /></label>
            <label>Y <input class="inp-cy" type="number" step="4" value="${crop.y}" /></label>
            <label>W <input class="inp-cw" type="number" step="4" value="${crop.w}" /></label>
            <label>H <input class="inp-ch" type="number" step="4" value="${crop.h}" /></label>
          </div>

          <div class="crop-foot">
            <button class="btn small accent btn-apply-crop">套用裁切並重建接觸表</button>
            <span class="crop-status mono"></span>
          </div>
        </div>
      </div>
    `;
  }

  function updateCropRect(panel) {
    const rawW = Number(panel.dataset.raww) || 1280;
    const rawH = Number(panel.dataset.rawh) || 720;
    const x = Math.max(0, Math.min(rawW - 16, Number(panel.querySelector('.inp-cx').value || 0)));
    const y = Math.max(0, Math.min(rawH - 16, Number(panel.querySelector('.inp-cy').value || 0)));
    const w = Math.max(16, Math.min(rawW - x, Number(panel.querySelector('.inp-cw').value || rawW)));
    const h = Math.max(16, Math.min(rawH - y, Number(panel.querySelector('.inp-ch').value || rawH)));
    const rect = panel.querySelector('.crop-rect');
    rect.style.left = `${(x / rawW) * 100}%`;
    rect.style.top = `${(y / rawH) * 100}%`;
    rect.style.width = `${Math.min(100, (w / rawW) * 100)}%`;
    rect.style.height = `${Math.min(100, (h / rawH) * 100)}%`;

    // 同步計算右側 9:16（1080×1920）實際渲染預覽
    const renderBox = panel.querySelector('.crop-render-box');
    const renderBg = panel.querySelector('.crop-render-bg');
    const renderFg = panel.querySelector('.crop-render-fg');
    const renderImg = renderFg?.querySelector('img');
    const infoEl = panel.querySelector('.crop-render-info');
    const fitSel = panel.querySelector('.sel-crop-fit');
    const focusLbl = panel.querySelector('.lbl-crop-focus');
    const focusInp = panel.querySelector('.inp-focus-x');
    const focusVal = panel.querySelector('.val-focus-x');
    if (!renderBox || !renderFg || !renderImg) return;

    const mode = fitSel?.value || 'blur_contain';
    const fx = Number(focusInp?.value ?? 50);
    if (focusLbl) focusLbl.style.display = mode === 'cover' ? 'inline-flex' : 'none';
    if (focusVal) focusVal.textContent = `${fx}%`;
    if (renderBg) renderBg.style.display = mode === 'blur_contain' ? 'block' : 'none';

    const boxW = renderBox.clientWidth || 126;
    const boxH = Math.round((boxW * 16) / 9);
    const canvasAspect = 9 / 16;
    const cropAspect = w / h;

    let dispW, dispH, dispL, dispT, scale;
    let msg = '';
    if (mode === 'blur_contain') {
      if (cropAspect >= canvasAspect) {
        dispW = boxW;
        dispH = boxW / cropAspect;
        dispL = 0;
        dispT = (boxH - dispH) / 2;
        msg = `完整顯示\n寬觸邊 (1080×${Math.round(1080 / cropAspect)})`;
      } else {
        dispH = boxH;
        dispW = boxH * cropAspect;
        dispL = (boxW - dispW) / 2;
        dispT = 0;
        msg = `完整顯示\n高觸邊 (${Math.round(1920 * cropAspect)}×1920)`;
      }
      scale = dispW / w;
      renderFg.style.left = `${dispL}px`;
      renderFg.style.top = `${dispT}px`;
      renderFg.style.width = `${dispW}px`;
      renderFg.style.height = `${dispH}px`;
      renderImg.style.left = `${-x * scale}px`;
      renderImg.style.top = `${-y * scale}px`;
      renderImg.style.width = `${rawW * scale}px`;
      renderImg.style.height = `${rawH * scale}px`;
    } else {
      // cover：將裁切區等比放大填滿整個 9:16 視窗，依水平/垂直焦點裁邊
      if (cropAspect >= canvasAspect) {
        dispH = boxH;
        dispW = boxH * cropAspect;
        const overflowX = dispW - boxW;
        dispL = -overflowX * (fx / 100);
        dispT = 0;
        const cutPct = Math.round((1 - canvasAspect / cropAspect) * 100);
        msg = `滿版裁切\n裁掉左右約 ${cutPct}%`;
      } else {
        dispW = boxW;
        dispH = boxW / cropAspect;
        dispL = 0;
        dispT = -(dispH - boxH) * 0.5;
        const cutPct = Math.round((1 - cropAspect / canvasAspect) * 100);
        msg = `滿版裁切\n裁掉上下約 ${cutPct}%`;
      }
      scale = dispW / w;
      renderFg.style.left = '0px';
      renderFg.style.top = '0px';
      renderFg.style.width = `${boxW}px`;
      renderFg.style.height = `${boxH}px`;
      renderImg.style.left = `${dispL - x * scale}px`;
      renderImg.style.top = `${dispT - y * scale}px`;
      renderImg.style.width = `${rawW * scale}px`;
      renderImg.style.height = `${rawH * scale}px`;
    }
    if (infoEl) infoEl.innerHTML = msg.replace('\n', '<br/>');
  }

  function bindBeatEvents(root) {
    // 試聽爆點對應音訊
    root.querySelectorAll('.btn-play-beat').forEach((btn) => {
      btn.onclick = () => playRange(Number(btn.dataset.s), Number(btn.dataset.e));
    });

    // 展開/收合新增候選表單 + 佔用段落範圍修改
    root.querySelectorAll('.beat-card').forEach((card) => {
      const beatId = card.dataset.beat;
      const btnCollapse = card.querySelector('.btn-collapse-beat');
      if (btnCollapse) {
        btnCollapse.onclick = () => {
          setCardCollapsed(card, !card.classList.contains('beat-collapsed'));
        };
      }
      const selStart = card.querySelector('.sel-beat-start');
      const selEnd = card.querySelector('.sel-beat-end');
      const selSpoiler = card.querySelector('.sel-beat-spoiler');
      const selLayout = card.querySelector('.sel-beat-layout');
      const selFit = card.querySelector('.sel-beat-fit');
      const inpSp = card.querySelector('.inp-sp');
      const inpEp = card.querySelector('.inp-ep');
      const updateBeatSpan = async () => {
        const data = await api(`/api/clips/beat_update?path=${encodeURIComponent(state.specPath)}`, {
          method: 'POST',
          body: JSON.stringify({
            beatId,
            at_seg: selStart.value,
            end_seg: selEnd.value,
            spoiler_class: selSpoiler.value,
            layout: selLayout.value,
            fit_mode: selFit?.value || 'blur_contain',
            start_pct: Number(inpSp.value),
            end_pct: Number(inpEp.value),
          }),
        });
        state.spec = data.spec;
        state.history = data.history;
        renderHistory();
        renderMedia();
        toast(`已更新 ${beatId}：${data.beat.at_seg}→${data.beat.end_seg} (${data.beat.start_pct ?? 0}-${data.beat.end_pct ?? 100}% · ${data.beat.layout || 'single'} · ${data.beat.card?.fit_mode === 'cover' ? 'Cover' : 'Contain'})`);
      };
      if (selStart) selStart.onchange = updateBeatSpan;
      if (selEnd) selEnd.onchange = updateBeatSpan;
      if (selSpoiler) selSpoiler.onchange = updateBeatSpan;
      if (selLayout) selLayout.onchange = updateBeatSpan;
      if (selFit) selFit.onchange = updateBeatSpan;
      if (inpSp) inpSp.onchange = updateBeatSpan;
      if (inpEp) inpEp.onchange = updateBeatSpan;
      const inpNeed = card.querySelector('.inp-beat-need');
      if (inpNeed) {
        inpNeed.onchange = async () => {
          const val = inpNeed.value.trim();
          const data = await api(`/api/clips/beat_update?path=${encodeURIComponent(state.specPath)}`, {
            method: 'POST',
            body: JSON.stringify({ beatId, need: val }),
          });
          state.spec = data.spec;
          state.history = data.history;
          renderHistory();
          toast(`已更新 ${beatId} 備註`);
        };
      }

      const btnSplit = card.querySelector('.btn-split-beat');
      if (btnSplit) {
        btnSplit.onclick = async () => {
          try {
            const data = await api(`/api/clips/beat_split?path=${encodeURIComponent(state.specPath)}`, {
              method: 'POST',
              body: JSON.stringify({ beatId }),
            });
            state.spec = data.spec;
            state.history = data.history;
            renderHistory();
            renderMedia();
            toast(`已將 ${beatId} 拆成前後兩段，新增 ${data.beat.id}！`);
          } catch (err) {
            toast(err.message, 4000);
          }
        };
      }

      const btnSwap = card.querySelector('.btn-swap-split');
      if (btnSwap) {
        btnSwap.onclick = async () => {
          const data = await api(`/api/clips/choose?path=${encodeURIComponent(state.specPath)}`, {
            method: 'POST',
            body: JSON.stringify({ beatId, swap: true }),
          });
          state.spec = data.spec;
          state.history = data.history;
          renderHistory();
          renderMedia();
          toast('已對調並排兩格順序');
        };
      }

      const btnDelBeat = card.querySelector('.btn-del-beat');
      if (btnDelBeat) {
        btnDelBeat.onclick = async () => {
          if (!confirm(`確定刪除爆點 ${beatId}？`)) return;
          const data = await api(`/api/clips/beat_delete?path=${encodeURIComponent(state.specPath)}`, {
            method: 'POST',
            body: JSON.stringify({ beatId }),
          });
          collapsedBeats.delete(beatId);
          saveCollapsedBeats();
          state.spec = data.spec;
          state.history = data.history;
          renderHistory();
          renderMedia();
          toast(`已刪除爆點 ${beatId}`);
        };
      }

      const form = card.querySelector('.add-cand-form');
      card.querySelector('.btn-toggle-add').onclick = () => {
        form.style.display = form.style.display === 'none' ? 'block' : 'none';
      };

      const dropzone = card.querySelector('.upload-dropzone');
      const btnUploadToggle = card.querySelector('.btn-toggle-upload');
      if (btnUploadToggle && dropzone) {
        btnUploadToggle.onclick = () => {
          dropzone.style.display = dropzone.style.display === 'none' ? 'flex' : 'none';
        };
        const inpFile = dropzone.querySelector('.inp-upload-file');
        const inpName = dropzone.querySelector('.inp-upload-name');
        const stEl = dropzone.querySelector('.upload-status');
        const doUpload = async (file) => {
          if (!file) return;
          stEl.textContent = `上傳中：${file.name} (${(file.size / 1024 / 1024).toFixed(1)} MB)…`;
          inpFile.disabled = true;
          try {
            const qs = new URLSearchParams({
              path: state.specPath,
              beatId,
              filename: file.name,
              name: inpName.value.trim(),
            });
            const r = await fetch(apiUrl(`/api/media/upload?${qs.toString()}`), {
              method: 'POST',
              headers: authHeaders({ 'Content-Type': 'application/octet-stream' }),
              body: file,
            });
            const data = await r.json();
            if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
            state.spec = data.spec;
            state.history = data.history;
            renderHistory();
            renderMedia();
            toast(`已上傳並產生接觸表：${data.cand.name}`);
          } catch (err) {
            stEl.textContent = `上傳失敗：${err.message}`;
            toast(`上傳失敗：${err.message}`, 4500);
          } finally {
            inpFile.disabled = false;
            inpFile.value = '';
          }
        };
        inpFile.onchange = () => {
          if (inpFile.files?.[0]) doUpload(inpFile.files[0]);
        };
        dropzone.addEventListener('dragover', (e) => { e.preventDefault(); dropzone.classList.add('dragover'); });
        dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
        dropzone.addEventListener('drop', (e) => {
          e.preventDefault();
          dropzone.classList.remove('dragover');
          const f = e.dataTransfer?.files?.[0];
          if (f) doUpload(f);
        });
      }

      const picker = card.querySelector('.ep-folder-picker');
      if (picker && openPickers.has(beatId)) {
        renderFolderPicker(picker);
      }
      const btnFolder = card.querySelector('.btn-toggle-folder');
      if (btnFolder && picker) {
        btnFolder.onclick = async () => {
          if (picker.style.display === 'none') {
            picker.style.display = 'block';
            picker.innerHTML = '<div class="ep-picker-empty">載入本題素材資料夾中…</div>';
            await ensureEpisodeMedia();
            renderFolderPicker(picker);
          } else {
            openPickers.delete(beatId);
            picker.style.display = 'none';
          }
        };
      }

      // 略過爆點
      card.querySelector('.btn-skip-beat').onclick = async () => {
        const beat = state.spec.beats.find((b) => b.id === beatId);
        const data = await api(`/api/clips/choose?path=${encodeURIComponent(state.specPath)}`, {
          method: 'POST',
          body: JSON.stringify({ beatId, skipped: !beat.skipped }),
        });
        state.spec = data.spec;
        state.history = data.history;
        renderHistory();
        renderMedia();
      };

      // 重用其他爆點已下載素材
      const reuseSel = form.querySelector('.sel-reuse-cand');
      if (reuseSel) {
        reuseSel.onchange = () => {
          if (!reuseSel.value) return;
          const opt = reuseSel.selectedOptions[0];
          form.elements.url.value = '';
          form.elements.localFile.value = reuseSel.value;
          form.elements.name.value = opt.dataset.name || '';
          form.elements.start.value = '';
          form.elements.end.value = '';
        };
      }

      // 點推薦片源填入表單
      form.querySelectorAll('.btn-fill-suggest').forEach((btn) => {
        btn.onclick = () => {
          const beat = state.spec.beats.find((b) => b.id === beatId);
          const su = beat?.suggested_urls?.[Number(btn.dataset.si)];
          if (!su) return;
          form.elements.url.value = su.url || '';
          form.elements.localFile.value = '';
          form.elements.name.value = su.name || '';
          form.elements.start.value = su.start || '';
          form.elements.end.value = su.end || '';
        };
      });

      // 提交 URL 下載或本機匯入
      form.onsubmit = async (e) => {
        e.preventDefault();
        const fd = new FormData(form);
        const statusEl = form.querySelector('.add-status');
        const submitBtn = form.querySelector('button[type="submit"]');
        const url = String(fd.get('url') || '').trim();
        const localFile = String(fd.get('localFile') || '').trim();
        if (!url && !localFile) {
          statusEl.textContent = '請填寫 URL 或本機檔案路徑';
          return;
        }
        submitBtn.disabled = true;
        statusEl.textContent = localFile ? '匯入並產生接觸表中…' : '下載並產生接觸表中…';
        try {
          const data = await api(`/api/clips/add?path=${encodeURIComponent(state.specPath)}`, {
            method: 'POST',
            body: JSON.stringify({
              beatId,
              url: url || null,
              localFile: localFile || null,
              name: fd.get('name'),
              start: fd.get('start'),
              end: fd.get('end'),
              cookiesFile: fd.get('cookiesFile') || null,
            }),
          });
          state.spec = data.spec;
          state.history = data.history;
          renderHistory();
          renderMedia();
          toast(`已加入並建立接觸表：${data.cand.name}`);
        } catch (err) {
          statusEl.textContent = `失敗：${err.message}`;
          toast(err.message, 4500);
        } finally {
          submitBtn.disabled = false;
        }
      };
    });

    // 候選卡事件
    root.querySelectorAll('.cand-card').forEach((cc) => {
      const beatId = cc.dataset.beat;
      const candId = cc.dataset.cand;
      const video = cc.querySelector('video');
      const panel = cc.querySelector('.crop-panel');

      // 放大接觸表
      const sheet = cc.querySelector('.cand-sheet');
      if (sheet) {
        sheet.onclick = () => openLightbox(sheet.src);
      }

      // 揀選候選
      cc.querySelector('.btn-choose').onclick = async () => {
        const data = await api(`/api/clips/choose?path=${encodeURIComponent(state.specPath)}`, {
          method: 'POST',
          body: JSON.stringify({ beatId, candId }),
        });
        state.spec = data.spec;
        state.history = data.history;
        renderHistory();
        renderMedia();
        toast(`已揀選 ${beatId} 素材`);
      };

      // 刪除候選
      cc.querySelector('.btn-del-cand').onclick = async () => {
        if (!confirm('確定刪除此候選素材？')) return;
        const data = await api(`/api/clips/delete?path=${encodeURIComponent(state.specPath)}`, {
          method: 'POST',
          body: JSON.stringify({ beatId, candId }),
        });
        state.spec = data.spec;
        state.history = data.history;
        renderHistory();
        renderMedia();
        toast('已刪除候選');
      };

      // 展開裁切微調
      cc.querySelector('.btn-toggle-crop').onclick = () => {
        const open = panel.style.display === 'none';
        panel.style.display = open ? 'block' : 'none';
        if (open) updateCropRect(panel);
      };

      // 抓取目前播放時間
      panel.querySelectorAll('.btn-set-cur').forEach((b) => {
        b.onclick = () => {
          if (!video) return;
          const beat = state.spec.beats.find((x) => x.id === beatId);
          const cand = beat?.candidates?.find((x) => x.id === candId);
          const baseIn = cand?.in || 0;
          const absT = Number((baseIn + (video.currentTime || 0)).toFixed(2));
          panel.querySelector(b.dataset.target === 'in' ? '.inp-in' : '.inp-out').value = absT;
        };
      });

      // 預設裁切比例
      panel.querySelectorAll('.btn-preset').forEach((b) => {
        b.onclick = () => {
          const W = Number(panel.dataset.raww) || 1280;
          const H = Number(panel.dataset.rawh) || 720;
          let x = 0, y = 0, w = W, h = H;
          const p = b.dataset.preset;
          if (p === 'square') {
            const side = Math.min(W, H);
            x = Math.round((W - side) / 2); y = Math.round((H - side) / 2); w = side; h = side;
          } else if (p === '43') {
            const tw = Math.min(W, Math.round((H * 4) / 3));
            const th = Math.min(H, Math.round((tw * 3) / 4));
            x = Math.round((W - tw) / 2); y = Math.round((H - th) / 2); w = tw; h = th;
          } else if (p === 'notop') {
            y = Math.round(H * 0.12); h = Math.round(H * 0.76);
          } else if (p === 'no_corner') {
            y = Math.round(H * 0.10); h = Math.round(H * 0.84); w = Math.round(W * 0.88);
          }
          panel.querySelector('.inp-cx').value = x;
          panel.querySelector('.inp-cy').value = y;
          panel.querySelector('.inp-cw').value = w;
          panel.querySelector('.inp-ch').value = h;
          updateCropRect(panel);
        };
      });

      ['.inp-cx', '.inp-cy', '.inp-cw', '.inp-ch'].forEach((sel) => {
        panel.querySelector(sel).oninput = () => updateCropRect(panel);
      });
      const selCropFit = panel.querySelector('.sel-crop-fit');
      const inpFocusX = panel.querySelector('.inp-focus-x');
      if (selCropFit) selCropFit.onchange = () => updateCropRect(panel);
      if (inpFocusX) inpFocusX.oninput = () => updateCropRect(panel);

      // 套用裁切與入出點（同時儲存 9:16 顯示模式與水平焦點）
      panel.querySelector('.btn-apply-crop').onclick = async () => {
        const statusEl = panel.querySelector('.crop-status');
        const applyBtn = panel.querySelector('.btn-apply-crop');
        const W = Number(panel.dataset.raww) || 1280;
        const H = Number(panel.dataset.rawh) || 720;
        const cx = Number(panel.querySelector('.inp-cx').value || 0);
        const cy = Number(panel.querySelector('.inp-cy').value || 0);
        const cw = Number(panel.querySelector('.inp-cw').value || W);
        const ch = Number(panel.querySelector('.inp-ch').value || H);
        const isFull = cx === 0 && cy === 0 && cw >= W && ch >= H;
        const inpIn = panel.querySelector('.inp-in');
        const inpOut = panel.querySelector('.inp-out');
        const fitModeVal = selCropFit?.value || 'blur_contain';
        const focusXVal = Number(inpFocusX?.value ?? 50);

        applyBtn.disabled = true;
        statusEl.textContent = '裁切並重建接觸表中…';
        try {
          await api(`/api/clips/beat_update?path=${encodeURIComponent(state.specPath)}`, {
            method: 'POST',
            body: JSON.stringify({
              beatId,
              fit_mode: fitModeVal,
              object_position: `${focusXVal}% center`,
            }),
          });
          const data = await api(`/api/clips/process?path=${encodeURIComponent(state.specPath)}`, {
            method: 'POST',
            body: JSON.stringify({
              beatId,
              candId,
              in: inpIn ? Number(inpIn.value) : null,
              out: inpOut ? Number(inpOut.value) : null,
              crop: isFull ? null : { x: cx, y: cy, w: cw, h: ch },
            }),
          });
          state.spec = data.spec;
          state.history = data.history;
          renderHistory();
          renderMedia();
          toast('已套用裁切並更新 4×2 接觸表！');
        } catch (err) {
          statusEl.textContent = err.message;
          toast(err.message, 4500);
        } finally {
          applyBtn.disabled = false;
        }
      };
    });
  }

  function openLightbox(src) {
    let box = $('sheetLightbox');
    if (!box) {
      box = document.createElement('div');
      box.id = 'sheetLightbox';
      box.className = 'lightbox';
      box.innerHTML = '<img alt="接觸表放大" /><span class="lightbox-hint">點擊任意處關閉</span>';
      box.onclick = () => box.classList.remove('open');
      document.body.appendChild(box);
    }
    box.querySelector('img').src = src;
    box.classList.add('open');
  }

  // 綁定頂部按鈕
  const btnApprove = $('btnApproveMedia');
  if (btnApprove) {
    btnApprove.onclick = async () => {
      try {
        const approved = state.spec.status?.media === 'approved';
        if (approved) {
          const data = await api(`/api/spec/unlock?path=${encodeURIComponent(state.specPath)}`, {
            method: 'POST',
            body: JSON.stringify({ gate: 'media' }),
          });
          state.spec = data.spec;
          state.history = data.history;
          renderBadges();
          renderHistory();
          renderMedia();
          toast('已解鎖素材關（視覺關標記為 stale）');
        } else {
          btnApprove.disabled = true;
          btnApprove.textContent = '整理入庫與清理未揀檔中…';
          const data = await api(`/api/clips/finalize?path=${encodeURIComponent(state.specPath)}`, {
            method: 'POST',
            body: '{}',
          });
          state.spec = data.spec;
          state.history = data.history;
          renderBadges();
          renderHistory();
          renderMedia();
          toast(`② 素材已鎖定！移入 ${data.moved.length} 項到 assets/、清理 ${data.deleted.length} 個未揀檔`);
        }
      } catch (err) {
        toast(err.message, 4500);
      } finally {
        btnApprove.disabled = false;
      }
    };
  }

  const btnCollapseDone = $('btnCollapseDone');
  if (btnCollapseDone) {
    btnCollapseDone.onclick = () => {
      const root = $('mediaGateRoot');
      if (!root || !state.spec) return;
      let count = 0;
      root.querySelectorAll('.beat-card').forEach((card) => {
        const beat = (state.spec.beats || []).find((b) => b.id === card.dataset.beat);
        if (beat && isBeatDone(beat)) {
          setCardCollapsed(card, true);
          count += 1;
        }
      });
      toast(count ? `已摺疊 ${count} 個已完成爆點` : '目前沒有已選定或已略過的爆點');
    };
  }

  const btnExpandAllBeats = $('btnExpandAllBeats');
  if (btnExpandAllBeats) {
    btnExpandAllBeats.onclick = () => {
      const root = $('mediaGateRoot');
      if (!root) return;
      root.querySelectorAll('.beat-card').forEach((card) => setCardCollapsed(card, false));
      toast('已展開全部爆點');
    };
  }

  const btnAddBeat = $('btnAddBeat');
  if (btnAddBeat) {
    btnAddBeat.onclick = async () => {
      const need = prompt('請輸入新爆點視覺需求描述（如：Iron Man 飛上天空）：');
      if (!need) return;
      const segs = state.spec.audio.segments;
      const atSeg = prompt(`對應起始段落 ID（如 ${segs[0]?.id || 's01'}）：`, segs[0]?.id || 's01');
      if (!atSeg) return;
      const data = await api(`/api/clips/beat_add?path=${encodeURIComponent(state.specPath)}`, {
        method: 'POST',
        body: JSON.stringify({ at_seg: atSeg.trim(), end_seg: atSeg.trim(), need: need.trim(), card_dur: 4 }),
      });
      state.spec = data.spec;
      state.history = data.history;
      renderHistory();
      renderMedia();
      toast(`已新增爆點 ${data.beat.id}`);
    };
  }

  return { renderMedia };
}
