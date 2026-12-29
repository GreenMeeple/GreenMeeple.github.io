// 《試掣！》工作台前端模組（P3：③ 視覺組裝＋草稿審片與時間線插旗留言）
export function createVisualGate({ state, $, api, mediaSrc = (u) => u, toast, renderBadges, renderHistory, onAudioRemixed }) {
  const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

  function renderVisual() {
    const vid = $('draftVideo');
    const st = state.spec?.status || {};
    const dv = state.draftVideo;
    const bm = state.buildMeta;

    // 狀態列與草稿影片
    const infoEl = $('visualStatusInfo');
    if (infoEl) {
      if (dv) {
        const mb = (dv.size / 1024 / 1024).toFixed(1);
        infoEl.innerHTML = `草稿已就緒：<b>${bm?.duration ? bm.duration.toFixed(2) + 's' : '--'}</b> · 540×960 (${mb} MB) · SRT ${bm?.srt_count ?? '--'} 句`;
      } else {
        infoEl.textContent = '尚未渲染草稿 — 請按右上「⚡ 草稿渲染 (540×960)」';
      }
    }

    if (vid) {
      if (dv) {
        const url = mediaSrc(`/api/file?file=${encodeURIComponent(dv.file)}&v=${Math.round(dv.mtime)}`);
        if (vid.dataset.loadedUrl !== url) {
          vid.src = url;
          vid.dataset.loadedUrl = url;
          vid.load();
        }
        $('draftEmptyHint').style.display = 'none';
        vid.style.display = 'block';
      } else {
        vid.style.display = 'none';
        $('draftEmptyHint').style.display = 'flex';
      }
    }

    const btnApprove = $('btnApproveVisual');
    const btnFinal = $('btnRenderFinal');
    const qaOk = Boolean(state.qaReport && state.qaReport.ok);
    if (btnFinal) {
      btnFinal.disabled = !qaOk;
      btnFinal.title = qaOk ? 'QA 已通過，可輸出 1080×1920 定稿' : '須先通過自動 QA（0 錯誤）始可定稿渲染';
    }
    if (btnApprove) {
      if (st.visual === 'approved') {
        btnApprove.textContent = '🔓 解鎖視覺定稿';
        btnApprove.className = 'btn danger';
        btnApprove.disabled = false;
      } else {
        btnApprove.textContent = qaOk ? '✓ 批准視覺定稿' : '🔒 QA 未通過（鎖定）';
        btnApprove.className = 'btn approve';
        btnApprove.disabled = !qaOk;
      }
    }

    renderQaPanel();
    renderSnapshotGallery();
    renderReviewPins();
    renderReviewList();
    renderCardJumpList();
    updateDraftTime();
  }

  function findSegmentAtDraftTime(t) {
    const introDur = Number(state.buildMeta?.intro_dur || 0);
    const outroStart = Number(state.buildMeta?.outro_start || 0);
    if (introDur > 0 && t < introDur) return { id: '__intro__', text: 'Intro 循環片頭' };
    if (outroStart > 0 && t >= outroStart) return { id: '__outro__', text: 'Outro 循環片尾' };
    const podT = t - introDur;
    const pls = state.report?.placements || [];
    const pl = pls.find((p) => podT >= p.out_s - 0.02 && podT <= p.out_e + 0.02);
    if (!pl) return null;
    const seg = (state.spec?.audio?.segments || []).find((s) => s.id === pl.id);
    const txt = seg?.sub?.zh || seg?.sub?.en || (seg?.sub?.dual || []).map((d) => d.zh || d.en).join(' / ') || (seg?.type === 'pause' ? 'Pause' : '');
    return { id: pl.id, text: String(txt).replace(/<[^>]+>/g, ' ').trim() };
  }

  function renderSnapshotGallery() {
    const box = $('snapshotGallery');
    const badge = $('snapMetaBadge');
    const btnSheet = $('btnOpenSnapSheet');
    if (!box || !badge) return;
    const sn = state.snapshots;
    if (!sn || !sn.frames?.length) {
      badge.textContent = '尚未截取';
      badge.className = 'badge';
      if (btnSheet) btnSheet.style.display = 'none';
      box.innerHTML = '<div class="cand-empty">按右上「📸 5 秒關鍵幀快檢」即可在約 5 秒內預覽每張字卡排版，不必等 90 秒全片渲染。</div>';
      return;
    }
    const secStr = sn.elapsed_ms ? `${(sn.elapsed_ms / 1000).toFixed(1)}s` : '';
    badge.textContent = `${sn.frames.length} 幀${secStr ? ' · ' + secStr : ''}`;
    badge.className = 'badge approved';
    const v = encodeURIComponent(sn.created_at || '');
    if (btnSheet) {
      btnSheet.style.display = sn.sheet_file ? '' : 'none';
      btnSheet.onclick = () => openLightbox(mediaSrc(`/api/file?file=${encodeURIComponent(sn.sheet_file)}&v=${v}`));
    }
    box.innerHTML = sn.frames.map((fr) => {
      const url = mediaSrc(`/api/file?file=${encodeURIComponent(fr.file)}&v=${v}`);
      return `
        <div class="snap-card">
          <img src="${url}" alt="${esc(fr.label)}" class="snap-img" data-url="${url}" loading="lazy" />
          <div class="snap-foot">
            <button class="btn small mono snap-jump" data-t="${fr.t}">@${Number(fr.t).toFixed(2)}s</button>
            <span class="snap-lbl" title="${esc(fr.label)}">${esc(fr.label)}</span>
          </div>
        </div>
      `;
    }).join('');
    box.querySelectorAll('.snap-img').forEach((img) => {
      img.onclick = () => openLightbox(img.dataset.url);
    });
    box.querySelectorAll('.snap-jump').forEach((b) => {
      b.onclick = () => seekDraft(Number(b.dataset.t));
    });
  }

  function openLightbox(url) {
    const lb = $('lightbox');
    const img = $('lightboxImg');
    if (!lb || !img) return;
    img.src = url;
    lb.classList.add('open');
  }

  function renderQaPanel() {
    const badge = $('qaBadge');
    const list = $('qaList');
    if (!badge || !list) return;
    const qa = state.qaReport;
    if (!qa) {
      badge.textContent = '未檢查';
      badge.className = 'badge';
      list.innerHTML = '<div class="cand-empty">請按右上「🔍 執行 QA 檢查」（0 錯誤始解鎖定稿渲染）。</div>';
      return;
    }
    badge.textContent = qa.ok ? `PASS (${qa.warning_count} 警告)` : `${qa.error_count} 錯誤`;
    badge.className = `badge ${qa.ok ? 'approved' : 'stale'}`;
    if (!qa.issues?.length) {
      list.innerHTML = '<div class="qa-ok">✅ 全部 10 項自動 QA 規則（文字、斷行、安全區、三盒防重複、-14 LUFS、命名與 07_Exports）皆通過！</div>';
      return;
    }
    list.innerHTML = qa.issues.map((it) => `
      <div class="qa-item ${it.severity}">
        <span class="qa-sev">${it.severity === 'error' ? '❌' : '⚠️'} ${esc(it.code)}</span>
        <span class="mono qa-where">${esc(it.where)}</span>
        <div class="qa-msg">${esc(it.message)}</div>
      </div>
    `).join('');
  }

  function renderReviewPins() {
    const bar = $('reviewPinBar');
    if (!bar) return;
    const dur = state.buildMeta?.duration || $('draftVideo')?.duration || 1;
    const revs = state.spec?.reviews || [];
    bar.innerHTML = revs.map((r) => {
      const pct = Math.max(0, Math.min(100, (r.t / dur) * 100));
      const who = r.author ? `[${r.author}] ` : '';
      return `<button class="rev-pin ${r.resolved ? 'resolved' : ''}" style="left:${pct.toFixed(2)}%" data-t="${r.t}" title="${r.t.toFixed(2)}s ${esc(who)}${esc(r.text)}">🚩</button>`;
    }).join('');
    bar.querySelectorAll('.rev-pin').forEach((btn) => {
      btn.onclick = () => seekDraft(Number(btn.dataset.t));
    });
  }

  function renderReviewList() {
    const list = $('reviewList');
    if (!list) return;
    const revs = state.spec?.reviews || [];
    $('reviewCount').textContent = `${revs.filter((r) => !r.resolved).length} 待處理 / 共 ${revs.length}`;
    if (!revs.length) {
      list.innerHTML = '<div class="cand-empty">尚無審片留言 — 播片時隨時按「🚩 在目前秒數插旗留言」。</div>';
      return;
    }
    list.innerHTML = revs.map((r) => `
      <div class="rev-item ${r.resolved ? 'resolved' : ''}" data-id="${esc(r.id)}">
        <button class="btn small mono rev-jump" data-t="${r.t}">@${r.t.toFixed(2)}s</button>
        <div class="rev-text">${r.author ? `<span class="rev-author">${esc(r.author)}</span>` : ''}${esc(r.text)}</div>
        <div class="rev-btns">
          <button class="btn small rev-toggle">${r.resolved ? '重開' : '✓ 已修'}</button>
          <button class="btn small danger rev-del">✕</button>
        </div>
      </div>
    `).join('');

    list.querySelectorAll('.rev-jump').forEach((b) => {
      b.onclick = () => seekDraft(Number(b.dataset.t));
    });
    list.querySelectorAll('.rev-toggle').forEach((b) => {
      b.onclick = async () => {
        const id = b.closest('.rev-item').dataset.id;
        const data = await api(`/api/reviews/toggle?path=${encodeURIComponent(state.specPath)}`, {
          method: 'POST', body: JSON.stringify({ id }),
        });
        state.spec = data.spec;
        state.history = data.history;
        renderHistory();
        renderVisual();
      };
    });
    list.querySelectorAll('.rev-del').forEach((b) => {
      b.onclick = async () => {
        const id = b.closest('.rev-item').dataset.id;
        const data = await api(`/api/reviews/delete?path=${encodeURIComponent(state.specPath)}`, {
          method: 'POST', body: JSON.stringify({ id }),
        });
        state.spec = data.spec;
        state.history = data.history;
        renderHistory();
        renderVisual();
      };
    });
  }

  function renderCardJumpList() {
    const box = $('cardJumpList');
    if (!box) return;
    const mids = state.buildMeta?.card_midpoints || [];
    if (!mids.length) {
      box.innerHTML = '<span class="mono" style="color:var(--muted);font-size:12px">建置後顯示各卡快速跳轉按鈕</span>';
      return;
    }
    box.innerHTML = mids.map((m) => `
      <button class="btn small mono btn-card-jump" data-t="${m.t}">${esc(m.id)} (${m.t.toFixed(1)}s)</button>
    `).join('');
    box.querySelectorAll('.btn-card-jump').forEach((b) => {
      b.onclick = () => seekDraft(Number(b.dataset.t));
    });
  }

  function seekDraft(t) {
    const vid = $('draftVideo');
    if (!vid || !vid.src) return;
    vid.currentTime = Math.max(0, t);
    vid.pause();
    updateDraftTime();
  }

  function updateDraftTime() {
    const vid = $('draftVideo');
    const el = $('draftTimeReadout');
    if (!vid || !el) return;
    const cur = vid.currentTime || 0;
    const dur = vid.duration || state.buildMeta?.duration || 0;
    el.textContent = `${cur.toFixed(2)} / ${dur.toFixed(2)} s`;
    const hint = $('draftSegHint');
    if (hint) {
      const info = findSegmentAtDraftTime(cur);
      hint.textContent = info
        ? `[${info.id}] ${info.text ? info.text.slice(0, 26) : ''}`
        : '播片時自動顯示對應段落…';
    }
  }

  const btnCopyTime = $('btnCopyTime');
  if (btnCopyTime) {
    btnCopyTime.onclick = async () => {
      const cur = $('draftVideo')?.currentTime || 0;
      const info = findSegmentAtDraftTime(cur);
      const tag = info ? `@${cur.toFixed(2)}s [${info.id}]` : `@${cur.toFixed(2)}s`;
      try {
        await navigator.clipboard.writeText(tag);
        toast(`已複製 ${tag} — 可直接貼到對話框語音口述修改！`);
      } catch {
        const inp = $('reviewInput');
        if (inp) {
          inp.value = `${tag} ${inp.value}`.trim();
          inp.focus();
        }
        toast(`已填入時間碼 ${tag}`);
      }
    };
  }

  const btnSnap = $('btnSnapshot');
  if (btnSnap) {
    btnSnap.onclick = async () => {
      btnSnap.disabled = true;
      btnSnap.textContent = '📸 截取中 (~5s)…';
      try {
        const data = await api(`/api/snapshot?path=${encodeURIComponent(state.specPath)}`, {
          method: 'POST', body: '{}',
        });
        if (data.remixed && onAudioRemixed) onAudioRemixed(data);
        state.snapshots = data.snapshots;
        if (data.build_meta) state.buildMeta = data.build_meta;
        renderVisual();
        toast(`⚡ 關鍵幀快檢完成（${(data.snapshots.elapsed_ms / 1000).toFixed(1)}s，共 ${data.snapshots.frames.length} 幀）`, 3500);
      } catch (err) {
        toast(`快檢失敗：${err.message}`, 4500);
      } finally {
        btnSnap.disabled = false;
        btnSnap.textContent = '📸 5 秒關鍵幀快檢';
      }
    };
  }

  // 綁定播放器與操作按鈕
  const vid = $('draftVideo');
  if (vid) {
    vid.ontimeupdate = updateDraftTime;
    vid.onloadedmetadata = () => { updateDraftTime(); renderReviewPins(); };
  }

  const btnStepBack = $('btnDraftBack');
  if (btnStepBack) btnStepBack.onclick = () => seekDraft(($('draftVideo')?.currentTime || 0) - 1);
  const btnStepFwd = $('btnDraftFwd');
  if (btnStepFwd) btnStepFwd.onclick = () => seekDraft(($('draftVideo')?.currentTime || 0) + 1);

  const formRev = $('reviewForm');
  if (formRev) {
    formRev.onsubmit = async (e) => {
      e.preventDefault();
      const inp = $('reviewInput');
      const text = inp.value.trim();
      if (!text) return;
      const t = $('draftVideo')?.currentTime || 0;
      const data = await api(`/api/reviews/add?path=${encodeURIComponent(state.specPath)}`, {
        method: 'POST',
        body: JSON.stringify({ gate: 'visual', t, text }),
      });
      state.spec = data.spec;
      state.history = data.history;
      inp.value = '';
      renderHistory();
      renderVisual();
      toast(`已插旗留言 @${t.toFixed(2)}s`);
    };
  }

  async function triggerRender(quality, btn, idleLabel) {
    btn.disabled = true;
    btn.textContent = quality === 'draft' ? '建置＋草稿渲染中…' : '全解度定稿渲染中…';
    try {
      const data = await api(`/api/render?path=${encodeURIComponent(state.specPath)}&quality=${quality}`, {
        method: 'POST', body: '{}',
      });
      if (data.remixed && onAudioRemixed) onAudioRemixed(data);
      state.buildMeta = data.build_meta;
      state.draftVideo = data.draft_video;
      if (data.qa_report) state.qaReport = data.qa_report;
      renderVisual();
      const remixNote = data.remixed ? '（已自動重混最新音訊）' : '';
      toast(`${quality === 'draft' ? '草稿' : '定稿'}渲染完成${remixNote}（${(data.elapsed_ms / 1000).toFixed(1)}s）→ ${data.video_file}`, 4000);
    } catch (err) {
      toast(`渲染失敗：${err.message}`, 5000);
    } finally {
      btn.disabled = false;
      btn.textContent = idleLabel;
    }
  }

  const btnDraft = $('btnRenderDraft');
  if (btnDraft) btnDraft.onclick = () => triggerRender('draft', btnDraft, '⚡ 草稿渲染 (540×960)');
  const btnFinal = $('btnRenderFinal');
  if (btnFinal) btnFinal.onclick = () => triggerRender('final', btnFinal, '🎬 全解度渲染 (1080×1920)');

  const btnRunQa = $('btnRunQa');
  if (btnRunQa) {
    btnRunQa.onclick = async () => {
      btnRunQa.disabled = true;
      btnRunQa.textContent = '檢查中…';
      try {
        const data = await api(`/api/qa?path=${encodeURIComponent(state.specPath)}`);
        if (data.remixed && onAudioRemixed) onAudioRemixed(data);
        const { qa } = data;
        state.qaReport = qa;
        renderVisual();
        toast(qa.ok ? '✅ QA 通過（0 錯誤），已解鎖定稿渲染！' : `❌ QA 發現 ${qa.error_count} 個錯誤`, 4000);
      } catch (err) {
        toast(`QA 失敗：${err.message}`, 4500);
      } finally {
        btnRunQa.disabled = false;
        btnRunQa.textContent = '🔍 執行 QA 檢查';
      }
    };
  }

  const btnApprove = $('btnApproveVisual');
  if (btnApprove) {
    btnApprove.onclick = async () => {
      const approved = state.spec.status?.visual === 'approved';
      const ep = approved ? '/api/spec/unlock' : '/api/spec/approve';
      const data = await api(`${ep}?path=${encodeURIComponent(state.specPath)}`, {
        method: 'POST', body: JSON.stringify({ gate: 'visual' }),
      });
      state.spec = data.spec;
      state.history = data.history;
      renderBadges();
      renderHistory();
      renderVisual();
      toast(approved ? '已解鎖視覺關' : '③ 視覺關已批准定稿！');
    };
  }

  return { renderVisual };
}
