// 《試掣！》工作台前端（P1 音訊鎖定 + P2 素材選擇 + P3 視覺審片）
import { createMediaGate } from './media_gate.js?v=24633db0b6';
import { createVisualGate } from './visual_gate.js?v=24633db0b6';

const TRACKS = [
  { key: 'ben', label: 'Ben', color: '#0284C7' },
  { key: 'lamling', label: '林靈', color: '#8B5CF6' },
  { key: 'gm', label: 'GM', color: '#1E9E63' },
  { key: 'carson', label: 'Carson', color: '#F54D36' },
];

let state = {
  apiBase: '',
  auth: { authenticated: false, enforced: false, local_bypass: false, user: null },
  clientId: `c_${Math.random().toString(36).slice(2, 10)}`,
  activeGate: 'visual',
  specs: [],
  sfxFiles: [],
  bgmItems: [],
  specPath: null,
  spec: null,
  report: null,
  buildMeta: null,
  draftVideo: null,
  qaReport: null,
  snapshots: null,
  config: null,
  cookies: null,
  rawMeta: null,
  rawIn: 6415,
  rawOut: 6595,
  history: [],
  dirty: false,
  loopSeg: null,
  singleLoopMode: false,
  advMode: false,
  rafId: null,
  rawRafId: null,
};

const $ = (id) => document.getElementById(id);
const mixPlayer = $('mixPlayer');
const soloPlayer = $('soloPlayer');
const rawPlayer = $('rawPlayer');
const canvas = $('waveCanvas');
const ctx = canvas.getContext('2d');
const rawCanvas = $('rawCanvas');
const rawCtx = rawCanvas.getContext('2d');

function toast(msg, ms = 2600) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.remove('show'), ms);
}

const TOKEN_KEY = 'sizai_wb_token';
function getStoredToken() {
  try { return localStorage.getItem(TOKEN_KEY) || sessionStorage.getItem(TOKEN_KEY) || ''; } catch { return ''; }
}
function saveStoredToken(token, remember = true) {
  if (!token) return;
  try {
    localStorage.removeItem(TOKEN_KEY);
    sessionStorage.removeItem(TOKEN_KEY);
    (remember ? localStorage : sessionStorage).setItem(TOKEN_KEY, token);
  } catch {}
}
function clearStoredToken() {
  try {
    localStorage.removeItem(TOKEN_KEY);
    sessionStorage.removeItem(TOKEN_KEY);
  } catch {}
}
function apiUrl(p) {
  if (/^https?:\/\//i.test(p)) return p;
  return state.apiBase ? `${state.apiBase}${p}` : p;
}
function authHeaders(extra = {}) {
  const tok = getStoredToken();
  return tok ? { Authorization: `Bearer ${tok}`, ...extra } : { ...extra };
}
function mediaSrc(p) {
  const full = apiUrl(p);
  if (!state.apiBase) return full;
  const tok = getStoredToken();
  if (!tok) return full;
  return `${full}${full.includes('?') ? '&' : '?'}auth=${encodeURIComponent(tok)}`;
}

function showOfflineOverlay(title, detail) {
  const ov = $('offlineOverlay');
  if (!ov) return;
  if ($('offlineSub') && title) $('offlineSub').textContent = title;
  if ($('offlineMsg') && detail) $('offlineMsg').textContent = detail;
  ov.style.display = 'flex';
  hideLoginOverlay();
}
function hideOfflineOverlay() {
  const ov = $('offlineOverlay');
  if (ov) ov.style.display = 'none';
}

/** 偵測目前是否託管於 GitHub Pages（做法 2）：讀取同目錄 backend.json 取得最新 Tunnel API 網址。 */
async function resolveBackend() {
  const qApi = new URLSearchParams(window.location.search).get('api');
  if (qApi && /^https?:\/\//i.test(qApi)) {
    state.apiBase = qApi.replace(/\/+$/, '');
    hideOfflineOverlay();
    return true;
  }
  const isStaticHost = window.location.hostname.endsWith('.github.io');
  if (!isStaticHost) {
    state.apiBase = '';
    hideOfflineOverlay();
    return true;
  }
  try {
    const r = await fetch(`./backend.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const cfg = await r.json();
    if (cfg.status !== 'online' || !cfg.api_base) {
      const ts = cfg.updated_at ? `（最後狀態更新：${cfg.updated_at}）` : '';
      showOfflineOverlay(
        '○ 主機目前離線',
        `主機工作台尚未啟動線上通道${ts}。請通知管理員執行 ./scripts/start_workbench_online.sh，啟動後約 30–60 秒按下方按鈕即可連線。`,
      );
      return false;
    }
    state.apiBase = String(cfg.api_base).replace(/\/+$/, '');
    hideOfflineOverlay();
    return true;
  } catch (err) {
    showOfflineOverlay('○ 找不到主機通道設定', `無法讀取 backend.json（${err.message}），請稍後重新整理。`);
    return false;
  }
}

let _flushingDirty = false;
async function api(url, opts = {}) {
  const method = (opts.method || 'GET').toUpperCase();
  const isSpecSave = method === 'PUT' && url.startsWith('/api/spec');
  const isRestore = url.startsWith('/api/spec/restore');
  const isMetaCall = url.startsWith('/api/auth') || url.startsWith('/api/presence') || url.startsWith('/api/jobs');
  const needsFlush = !isMetaCall && ((method === 'POST' && !isRestore) || url.startsWith('/api/qa'));
  if (needsFlush && !isSpecSave && state.dirty && state.specPath && !_flushingDirty) {
    _flushingDirty = true;
    try {
      await saveCurrentSpec('操作前自動儲存音訊微調');
    } finally {
      _flushingDirty = false;
    }
  }
  const r = await fetch(apiUrl(url), {
    ...opts,
    headers: authHeaders({ 'Content-Type': 'application/json', ...(opts.headers || {}) }),
  });
  const data = await r.json().catch(() => ({}));
  if (r.status === 401 && !url.startsWith('/api/auth/login')) {
    clearStoredToken();
    showLoginOverlay('登入已過期或需要驗證，請重新登入');
    throw new Error(data.error || '請先登入工作台');
  }
  if (r.status === 409 && data.code === 'SPEC_CONFLICT') {
    toast(data.error || '版本衝突，請重新載入最新版本', 5500);
    if (confirm(`${data.error}\n\n是否立即重新載入主機最新版本？（目前尚未儲存的修改將被取代）`)) {
      loadSpecAt(state.specPath).catch(() => {});
    }
    throw new Error(data.error || '版本衝突 (409)');
  }
  if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
  return data;
}

function showLoginOverlay(msg = '') {
  const ov = $('loginOverlay');
  if (!ov) return;
  const errEl = $('loginError');
  if (errEl) errEl.textContent = msg || '';
  ov.style.display = 'flex';
  setTimeout(() => $('loginUsername')?.focus(), 50);
}

function hideLoginOverlay() {
  const ov = $('loginOverlay');
  if (ov) ov.style.display = 'none';
}

function applyAuthUi() {
  const u = state.auth?.user;
  const isAdmin = u?.role === 'admin';
  const btnAcc = $('btnAccount');
  const accName = $('accountName');
  if (btnAcc && accName) {
    if (u) {
      btnAcc.style.display = '';
      accName.textContent = `${u.name}${isAdmin ? ' · 管理員' : ''}`;
    } else {
      btnAcc.style.display = 'none';
    }
  }
  const btnSet = $('btnOpenSettings');
  if (btnSet) btnSet.style.display = isAdmin ? '' : 'none';
}

function renderRevInfo() {
  const el = $('revInfo');
  if (!el || !state.spec) return;
  const rev = state.spec._rev || 1;
  const by = state.spec._updated_by ? ` · 最後由 ${state.spec._updated_by} 更新` : '';
  el.textContent = `v${rev}${by}`;
  el.title = state.spec._saved_at ? `最後儲存：${new Date(state.spec._saved_at).toLocaleString()}` : '';
}

let _collabTimersStarted = false;
async function pollPresence() {
  if (!state.auth?.authenticated) return;
  try {
    const data = await api('/api/presence', {
      method: 'POST',
      body: JSON.stringify({
        client_id: state.clientId,
        spec_path: state.specPath || '',
        gate: state.activeGate || 'visual',
      }),
    });
    const box = $('presenceBox');
    if (box) {
      const names = [...new Set((data.viewers || []).map((v) => v.name))];
      box.textContent = names.length
        ? `👀 查看此題：${names.join('、')}（全站 ${data.online_count} 在線）`
        : `👀 全站 ${data.online_count} 在線`;
    }
  } catch { /* ignore transient poll errors */ }
}

async function pollJobs() {
  if (!state.auth?.authenticated) return;
  try {
    const data = await api('/api/jobs');
    const el = $('jobsBanner');
    if (!el) return;
    const active = data.active || [];
    const queued = data.queued || [];
    if (!active.length && !queued.length) {
      el.textContent = '✅ 任務佇列空閒';
      el.classList.remove('busy');
      return;
    }
    const parts = active.map((j) => {
      const sec = j.started_at ? Math.max(1, Math.round((Date.now() - j.started_at) / 1000)) : 0;
      const who = j.user ? `${j.user} · ` : '';
      const sp = j.spec_id ? ` [${j.spec_id}]` : '';
      return `⏳ 執行中：${who}${j.label}${sp} (${sec}s)`;
    });
    if (queued.length) parts.push(`排隊 ${queued.length} 件`);
    el.textContent = parts.join(' ｜ ');
    el.classList.add('busy');
  } catch { /* ignore transient poll errors */ }
}

function startCollabLoops() {
  if (_collabTimersStarted) return;
  _collabTimersStarted = true;
  pollPresence();
  pollJobs();
  setInterval(pollPresence, 15000);
  setInterval(pollJobs, 5000);
}

function setDirty(v) {
  state.dirty = v;
  const el = $('saveState');
  el.textContent = v ? '未儲存（改動後請重混）' : '已同步';
  el.classList.toggle('dirty', v);
}

function parseSpecMeta(s) {
  const pathMatch = /^02_Episodes\/([^/]+)\//.exec(String(s.path || ''));
  const idStr = String(s.id || '');
  const epFolder = pathMatch ? pathMatch[1] : idStr.replace(/_Q\d+$/i, '');
  const epNumMatch = /^EP(\d+)/i.exec(epFolder);
  const epNum = epNumMatch ? Number(epNumMatch[1]) : -1;
  const epCode = epNumMatch ? epNumMatch[0].toUpperCase() : epFolder;
  const epTitle = epFolder.replace(/^EP\d+_?/i, '');
  const epDisplay = epTitle ? `${epCode}：${epTitle}` : epCode;
  const qMatch = /_(Q\d+)$/i.exec(idStr);
  const qTag = qMatch ? qMatch[1].toUpperCase() : idStr;
  const qNum = qMatch ? Number(qMatch[1].slice(1)) : 9999;
  const st = s.status || {};
  let stage = '進行中';
  if (st.visual === 'approved') stage = '已定稿';
  else if (st.media === 'approved' || st.visual === 'draft') stage = '🎬 審片中';
  else if (st.audio === 'approved') stage = '🎞️ 待配片';
  else if (st.audio === 'draft') stage = '🎙️ 音訊粗剪';
  return { ...s, epFolder, epNum, epCode, epDisplay, qTag, qNum, stage };
}

function sortSpecList(list) {
  return [...list].sort((a, b) => (b.epNum - a.epNum) || a.epFolder.localeCompare(b.epFolder) || (a.qNum - b.qNum) || a.id.localeCompare(b.id));
}

function renderSpecSelect() {
  const wrap = $('specDropdowns');
  if (!wrap) return;
  const metas = state.specs.map(parseSpecMeta);
  const pending = metas.filter((s) => s.status?.visual !== 'approved');
  const approved = metas.filter((s) => s.status?.visual === 'approved');

  const epMap = new Map();
  for (const s of pending) {
    if (!epMap.has(s.epFolder)) epMap.set(s.epFolder, { epNum: s.epNum, epCode: s.epCode, epDisplay: s.epDisplay, items: [] });
    epMap.get(s.epFolder).items.push(s);
  }
  const epGroups = [...epMap.values()].sort((a, b) => (b.epNum - a.epNum) || a.epDisplay.localeCompare(b.epDisplay));

  const frag = document.createDocumentFragment();

  for (const grp of epGroups) {
    grp.items.sort((a, b) => (a.qNum - b.qNum) || a.id.localeCompare(b.id));
    const sel = document.createElement('select');
    sel.className = 'ep-spec-select';
    sel.title = `${grp.epDisplay}（進行中 ${grp.items.length} 題）`;
    const isActive = grp.items.some((x) => x.path === state.specPath);
    if (isActive) sel.classList.add('active');
    const opts = [
      `<option value="">${esc(grp.epDisplay)}（${grp.items.length}）</option>`,
      ...grp.items.map((x) => `<option value="${esc(x.path)}">${esc(x.epCode)} · ${esc(x.qTag)}（${esc(x.stage)}）</option>`),
    ];
    sel.innerHTML = opts.join('');
    sel.value = isActive ? state.specPath : '';
    sel.onchange = () => {
      if (sel.value && sel.value !== state.specPath) loadSpecAt(sel.value);
    };
    frag.appendChild(sel);
  }

  if (approved.length) {
    const doneMap = new Map();
    for (const s of approved) {
      if (!doneMap.has(s.epFolder)) doneMap.set(s.epFolder, { epNum: s.epNum, epDisplay: s.epDisplay, items: [] });
      doneMap.get(s.epFolder).items.push(s);
    }
    const doneGroups = [...doneMap.values()].sort((a, b) => (b.epNum - a.epNum) || a.epDisplay.localeCompare(b.epDisplay));
    const sel = document.createElement('select');
    sel.className = 'ep-spec-select done-select';
    sel.title = `已完成 Approved（共 ${approved.length} 題）`;
    const isActive = approved.some((x) => x.path === state.specPath);
    if (isActive) sel.classList.add('active');
    let html = `<option value="">✓ 已完成（${approved.length}）</option>`;
    for (const grp of doneGroups) {
      grp.items.sort((a, b) => (a.qNum - b.qNum) || a.id.localeCompare(b.id));
      html += `<optgroup label="${esc(grp.epDisplay)}（${grp.items.length}）">`;
      html += grp.items.map((x) => `<option value="${esc(x.path)}">✓ ${esc(x.epCode)} · ${esc(x.qTag)}</option>`).join('');
      html += '</optgroup>';
    }
    sel.innerHTML = html;
    sel.value = isActive ? state.specPath : '';
    sel.onchange = () => {
      if (sel.value && sel.value !== state.specPath) loadSpecAt(sel.value);
    };
    frag.appendChild(sel);
  }

  if (!epGroups.length && !approved.length) {
    const empty = document.createElement('span');
    empty.className = 'spec-nav-label';
    empty.textContent = '（尚無題目）';
    frag.appendChild(empty);
  }

  wrap.innerHTML = '';
  wrap.appendChild(frag);
}

async function init() {
  const okBackend = await resolveBackend();
  if (!okBackend) return;
  let me;
  try {
    const r = await fetch(apiUrl('/api/auth/me'), { headers: authHeaders() });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    me = await r.json();
  } catch (err) {
    if (state.apiBase) {
      showOfflineOverlay(
        '○ 無法連上主機工作台',
        `目前通道暫時無法回應（${err.message}），可能是主機剛重開或休息中，請稍候按下方重試或通知管理員。`,
      );
      return;
    }
    me = { authenticated: false };
  }
  hideOfflineOverlay();
  state.auth = me;
  applyAuthUi();
  if (!me.authenticated) {
    showLoginOverlay('');
    return;
  }
  hideLoginOverlay();
  const isAdmin = me.user?.role === 'admin';
  const [{ specs }, sfxRes, bgmRes, cfgRes] = await Promise.all([
    api('/api/specs'),
    api('/api/assets/sfx').catch(() => ({ files: [] })),
    api('/api/assets/bgm').catch(() => ({ files: [], items: [] })),
    isAdmin ? api('/api/config').catch(() => ({ config: null, cookies: null })) : Promise.resolve({ config: null, cookies: null }),
  ]);
  state.specs = specs;
  state.sfxFiles = sfxRes.files || [];
  state.bgmItems = bgmRes.items || [];
  state.config = cfgRes.config;
  state.cookies = cfgRes.cookies;
  renderCookieIndicator();
  renderSpecSelect();
  const sortedMetas = sortSpecList(specs.map(parseSpecMeta));
  const firstPending = sortedMetas.find((s) => s.status?.visual !== 'approved');
  const initialSpec = firstPending || sortedMetas[0];
  if (initialSpec) await loadSpecAt(initialSpec.path);
  startCollabLoops();
  maybeShowFirstRunHelp();
}

function renderCookieIndicator() {
  const dot = $('cookieDot');
  const yt = state.cookies?.youtube;
  const bi = state.cookies?.bilibili;
  if (dot) {
    let cls = 'cookie-dot ';
    if (yt?.status === 'valid') cls += 'ok';
    else if (yt?.status === 'expiring_soon') cls += 'warn';
    else cls += 'bad';
    dot.className = cls;
    dot.title = `YouTube: ${yt?.message || '未檢查'} | Bilibili: ${bi?.message || '未設定'}`;
  }
  const ytStat = $('cfgYtStatus');
  if (ytStat && yt) {
    ytStat.textContent = yt.message;
    ytStat.className = `cookie-status ${yt.status}`;
  }
  const biStat = $('cfgBiliStatus');
  if (biStat && bi) {
    biStat.textContent = bi.message;
    biStat.className = `cookie-status ${bi.status}`;
  }
}

async function loadSpecAt(specPath) {
  state.specPath = specPath;
  const data = await api(`/api/spec?path=${encodeURIComponent(specPath)}`);
  state.spec = data.spec;
  state.report = data.report;
  state.buildMeta = data.build_meta || null;
  state.draftVideo = data.draft_video || null;
  state.qaReport = data.qa_report || null;
  state.snapshots = data.snapshots || null;
  state.history = data.history || [];
  const rw = state.spec.sources?.raw_window;
  const speechSegs = (state.spec.audio?.segments || []).filter((x) => (x.type || 'speech') === 'speech');
  const minIn = speechSegs.length ? Math.min(...speechSegs.map((x) => x.src_in)) : 0;
  const maxOut = speechSegs.length ? Math.max(...speechSegs.map((x) => x.src_out)) : 120;
  state.rawIn = rw?.s ?? Math.max(0, Math.floor(minIn - 8));
  state.rawOut = rw?.e ?? Math.ceil(maxOut + 45);
  $('rawRangeLabel').textContent = `${state.rawIn.toFixed(0)}s – ${state.rawOut.toFixed(0)}s`;
  setDirty(false);
  renderSpecSelect();
  renderAll();
  if (state.report?.out_file) attachMixAudio(state.report.out_file);
  loadRawWindow().catch(() => {});
  // v2 預設停留在「🎬 導演審片室」，隨時呈現最新草稿與 5 秒關鍵幀
  visualGate.renderVisual();
}

function attachMixAudio(relPath) {
  const src = mediaSrc(`/api/file?file=${encodeURIComponent(relPath)}&t=${Date.now()}`);
  const wasPlaying = !mixPlayer.paused;
  mixPlayer.src = src;
  mixPlayer.load();
  mixPlayer.playbackRate = Number($('speedSelect').value || 1);
  if (wasPlaying) mixPlayer.play().catch(() => {});
}

function renderAll() {
  renderBadges();
  renderHistory();
  renderRevInfo();
  renderKpis();
  renderSettings();
  renderSegments();
  drawCanvas();
  renderRawGaps();
  drawRawCanvas();
  mediaGate.renderMedia();
  visualGate.renderVisual();
  pollPresence();
}

function playRange(s, e) {
  if (!mixPlayer.src) return toast('尚未載入混音檔');
  mixPlayer.currentTime = Math.max(0, s);
  state.loopSeg = { out_s: s, out_e: e };
  mixPlayer.play().catch(() => {});
}

function onAudioRemixed(data) {
  if (!data?.remixed) return;
  if (data.spec) state.spec = data.spec;
  if (data.report) state.report = data.report;
  if (data.history) state.history = data.history;
  setDirty(false);
  renderHistory();
  renderKpis();
  renderSettings();
  renderSegments();
  updateSfxTimeLabels();
  drawCanvas();
  mediaGate.renderMedia();
  if (data.report?.out_file) attachMixAudio(data.report.out_file);
}

const mediaGate = createMediaGate({ state, $, api, apiUrl, mediaSrc, authHeaders, toast, renderBadges, renderHistory, playRange });
const visualGate = createVisualGate({ state, $, api, mediaSrc, toast, renderBadges, renderHistory, onAudioRemixed });

function renderBadges() {
  const st = state.spec?.status || {};
  for (const g of ['audio', 'media', 'visual']) {
    const b = $(`badge-${g}`);
    const val = st[g] || 'pending';
    b.textContent = val;
    b.className = `badge ${val}`;
  }
  const curSpec = state.specs.find((s) => s.path === state.specPath);
  if (curSpec && state.spec?.status) {
    curSpec.status = { ...state.spec.status };
    renderSpecSelect();
  }
  const btn = $('btnApproveAudio');
  if (st.audio === 'approved') {
    btn.textContent = '🔓 解鎖重改音訊';
    btn.className = 'btn danger';
  } else {
    btn.textContent = '✓ 批准音訊鎖定';
    btn.className = 'btn approve';
  }
}

function renderHistory() {
  const sel = $('historySelect');
  sel.innerHTML = '<option value="">還原版本…</option>' +
    state.history.map((f) => `<option value="${f}">${f.replace('.json', '')}</option>`).join('');
}

function renderKpis() {
  const rep = state.report;
  if (!rep) {
    $('kpiI').textContent = '--'; $('kpiLRA').textContent = '--';
    $('kpiTP').textContent = '--'; $('kpiSil').textContent = '--';
    $('kpiTime').textContent = '未混音';
    return;
  }
  const { I, LRA, TP, target, max_lra } = rep.loudness;
  $('kpiI').textContent = I?.toFixed(2) ?? '--';
  $('kpiI').parentElement.className = `kpi ${Math.abs((I ?? -99) - target) <= 0.5 ? 'ok' : 'bad'}`;

  $('kpiLRA').textContent = LRA?.toFixed(2) ?? '--';
  $('kpiLRA').parentElement.className = `kpi ${(LRA ?? 99) <= max_lra ? 'ok' : 'bad'}`;

  $('kpiTP').textContent = TP?.toFixed(2) ?? '--';
  $('kpiTP').parentElement.className = `kpi ${(TP ?? 0) <= -1.0 ? 'ok' : 'bad'}`;

  const uSil = rep.unexpected_silences?.length ?? 0;
  $('kpiSil').textContent = uSil === 0 ? '0 處' : `${uSil} 處`;
  $('kpiSil').parentElement.className = `kpi ${uSil === 0 ? 'ok' : 'bad'}`;

  $('kpiTime').textContent = `混音 ${(rep.elapsed_ms / 1000).toFixed(1)}s · ${rep.duration.toFixed(2)}s`;
}

function formatSfxTime(fx) {
  const pl = (state.report?.placements || []).find((p) => p.id === fx.at_seg);
  if (!pl) return '未對位';
  const off = Number.isFinite(Number(fx.offset)) ? Number(fx.offset) : 0;
  return `→ ${Math.max(0, pl.out_s + off).toFixed(2)}s`;
}

function updateSfxTimeLabels() {
  const sfx = state.spec?.audio?.sfx || [];
  document.querySelectorAll('#sfxList .sfx-row').forEach((row) => {
    const idx = Number(row.dataset.sfx);
    const lbl = row.querySelector('.sfx-tl');
    if (lbl && sfx[idx]) lbl.textContent = formatSfxTime(sfx[idx]);
  });
}

function renderSettings() {
  const a = state.spec.audio;
  const bgmSel = $('cfgBgmFile');
  const curBgm = a.bgm?.file || '';
  const bgmItems = state.bgmItems || [];
  const bgmOpts = ['<option value="">（無 BGM）</option>']
    .concat(bgmItems.map((it) => `<option value="${esc(it.file)}" ${it.file === curBgm ? 'selected' : ''}>${esc(it.name)}</option>`));
  if (curBgm && !bgmItems.some((it) => it.file === curBgm)) {
    bgmOpts.splice(1, 0, `<option value="${esc(curBgm)}" selected>${esc(curBgm)}（自訂）</option>`);
  }
  bgmSel.innerHTML = bgmOpts.join('');
  bgmSel.value = curBgm;
  bgmSel.onchange = () => {
    a.bgm = a.bgm || {};
    a.bgm.file = bgmSel.value.trim();
    setDirty(true);
  };
  $('cfgBgmOff').value = a.bgm?.start_offset ?? 0;
  if ($('cfgBgmLoopMode')) {
    $('cfgBgmLoopMode').value = a.bgm?.loop_mode === 'mid_cut' ? 'mid_cut' : 'default';
    $('cfgBgmLoopMode').onchange = () => {
      a.bgm = a.bgm || {};
      a.bgm.loop_mode = $('cfgBgmLoopMode').value === 'mid_cut' ? 'mid_cut' : 'default';
      if (a.bgm.loop_mode === 'mid_cut' && Number(a.bgm.start_offset || 0) !== 0) {
        a.bgm.start_offset = 0;
        $('cfgBgmOff').value = 0;
      }
      renderBgmLoopInfo();
      setDirty(true);
    };
  }
  $('cfgBgmDuck').value = a.bgm?.duck_db ?? -37.5;
  $('cfgBgmGap').value = a.bgm?.gap_db ?? -28.5;
  $('cfgRoomDb').value = a.room_tone_db ?? -96;
  $('cfgLufs').value = a.target_lufs ?? -14.0;
  renderBgmLoopInfo();

  const sfxBox = $('sfxList');
  const sfxFiles = state.sfxFiles || [];
  const sfxOptsFor = (curFile) => {
    const opts = sfxFiles.map((f) => `<option value="${esc(f)}" ${f === curFile ? 'selected' : ''}>${esc(f)}</option>`);
    if (curFile && !sfxFiles.includes(curFile)) {
      opts.unshift(`<option value="${esc(curFile)}" selected>${esc(curFile)}（自訂）</option>`);
    }
    return opts.join('');
  };
  const segIds = a.segments.map((s) => s.id);
  const segOptsFor = (curId) => {
    const opts = segIds.map((id) => `<option value="${esc(id)}" ${id === curId ? 'selected' : ''}>${esc(id)}</option>`);
    if (curId && !segIds.includes(curId)) {
      opts.unshift(`<option value="${esc(curId)}" selected>${esc(curId)}（已刪）</option>`);
    }
    return opts.join('');
  };
  sfxBox.innerHTML = (a.sfx || []).map((fx, idx) => `
    <div class="sfx-row" data-sfx="${idx}">
      <button type="button" class="btn small sfx-play" title="試聽此音效原聲">▶</button>
      <select class="sfx-file" style="min-width:240px">${sfxOptsFor(fx.file || '')}</select>
      <label>於段落 <select class="sfx-seg">${segOptsFor(fx.at_seg || segIds[0] || '')}</select></label>
      <label>位移(s) <input class="sfx-off" type="number" step="0.05" value="${Number.isFinite(Number(fx.offset)) ? Number(fx.offset) : 0}" style="width:72px" /></label>
      <label>dB <input class="sfx-db" type="number" step="1" value="${Number.isFinite(Number(fx.gain_db)) ? Number(fx.gain_db) : -6}" style="width:62px" /></label>
      <span class="sfx-tl mono" style="font-size:11px;color:#665e52;min-width:60px">${formatSfxTime(fx)}</span>
      <button type="button" class="btn small danger sfx-del">刪</button>
    </div>
  `).join('');
  sfxBox.querySelectorAll('.sfx-row').forEach((row) => {
    const idx = Number(row.dataset.sfx);
    const fx = a.sfx[idx];
    const fileEl = row.querySelector('.sfx-file');
    const segEl = row.querySelector('.sfx-seg');
    const offEl = row.querySelector('.sfx-off');
    const dbEl = row.querySelector('.sfx-db');
    const syncFile = () => { fx.file = fileEl.value.trim(); setDirty(true); };
    const syncSeg = () => { fx.at_seg = segEl.value; setDirty(true); updateSfxTimeLabels(); };
    const syncOff = () => {
      const v = Number(offEl.value);
      if (offEl.value !== '' && offEl.value !== '-' && Number.isFinite(v)) fx.offset = v;
      setDirty(true);
      updateSfxTimeLabels();
    };
    const syncDb = () => {
      const v = Number(dbEl.value);
      if (dbEl.value !== '' && dbEl.value !== '-' && Number.isFinite(v)) fx.gain_db = v;
      setDirty(true);
    };
    fileEl.oninput = syncFile;
    fileEl.onchange = syncFile;
    segEl.onchange = syncSeg;
    offEl.oninput = syncOff;
    offEl.onchange = syncOff;
    dbEl.oninput = syncDb;
    dbEl.onchange = syncDb;
    row.querySelector('.sfx-play').onclick = () => {
      const f = fileEl.value.trim();
      if (!f) return toast('請先選擇或輸入 SFX 檔名');
      const rel = f.includes('/') ? f : `01_Shared_Assets/02_SFX_Buzzers/${f}`;
      soloPlayer.src = mediaSrc(`/api/file?file=${encodeURIComponent(rel)}&t=${Date.now()}`);
      soloPlayer.play().catch((e) => toast(`無法試聽音效：${e.message}`));
    };
    row.querySelector('.sfx-del').onclick = () => { a.sfx.splice(idx, 1); setDirty(true); renderSettings(); };
  });
}

function renderSegments() {
  const segs = state.spec.audio.segments;
  const placeMap = Object.fromEntries((state.report?.placements || []).map((p) => [p.id, p]));
  $('segCount').textContent = segs.length;

  const list = $('segmentsList');
  list.innerHTML = segs.map((seg, i) => {
    const pl = placeMap[seg.id];
    const isPause = (seg.type || 'speech') === 'pause';
    const sp = seg.sub?.sp || 'ben';
    const mutes = new Set(seg.mute || []);
    const tlLabel = pl ? `${pl.out_s.toFixed(2)}s → ${pl.out_e.toFixed(2)}s (${pl.dur.toFixed(2)}s)` : '未混音';

    return `
      <div class="seg-row ${isPause ? 'pause-seg' : ''}" data-idx="${i}" data-id="${seg.id}">
        <div class="seg-meta">
          <div class="seg-id">
            <button class="btn small play-seg" title="播放終混中的此段">▶</button>
            ${isPause ? '' : '<button class="btn small preview-seg" title="即時試聽目前入/出點與靜音設定（免重混）">⚡試聽</button>'}
            <span>${seg.id}</span>
          </div>
          <div class="seg-tl mono">${tlLabel}</div>
          <div class="seg-order">
            <button class="btn small mv-up" ${i === 0 ? 'disabled' : ''}>↑</button>
            <button class="btn small mv-dn" ${i === segs.length - 1 ? 'disabled' : ''}>↓</button>
            ${isPause ? '' : '<button class="btn small split-seg" title="拆成兩段">✂</button>'}
            <button class="btn small add-after" title="在此段後插入新段">⊕</button>
            <button class="btn small danger del-seg">✕</button>
          </div>
        </div>

        <div class="seg-sub">
          ${isPause ? `
            <div class="sub-top">
              <b>⏸ Pause 急停段（BGM & Room Tone 靜音）</b>
              <label>時長(s) <input class="pause-dur" type="number" step="0.05" value="${seg.dur}" style="width:75px"/></label>
            </div>
          ` : `
            <div class="sub-top">
              <select class="sp-sel sp-${sp}">
                <option value="ben" ${sp === 'ben' ? 'selected' : ''}>Ben</option>
                <option value="lamling" ${sp === 'lamling' ? 'selected' : ''}>林靈</option>
                <option value="gm" ${sp === 'gm' ? 'selected' : ''}>GreenMeeple</option>
                <option value="carson" ${sp === 'carson' ? 'selected' : ''}>Carson</option>
              </select>
              <button class="btn small toggle-dual" title="保留同一段音訊，加上第二位同時講嘢嘅字幕">${seg.sub?.dual ? '− 移除疊聲字幕' : '＋ 疊聲字幕'}</button>
              <label style="font-size:12px" title="只於片尾最後一段勾選：BGM 及環境底噪會在此段自然淡出"><input type="checkbox" class="loop-fade" ${seg.loop_fade ? 'checked' : ''}/> Outro 淡出</label>
              <label style="font-size:12px" title="停用自動拉齊音量（-16.5 dB），保留這段原本細聲或爆聲"><input type="checkbox" class="norm-off" ${seg.norm_off ? 'checked' : ''}/> 停用均化</label>
            </div>
            <input class="sub-input zh" value="${esc(seg.sub?.zh || '')}" placeholder="中文書面語字幕…" />
            <input class="sub-input en" value="${esc(seg.sub?.en || '')}" placeholder="English subtitle…" />
            <input class="sub-input seg-note" value="${esc(seg.note || '')}" placeholder="備註給 agent（例：這句尾字急／補回上句）" style="font-size:11px;background:#fffbeb;border-color:#fde68a" />
            ${seg.sub?.dual ? `
              <div class="dual-box" style="margin-top:4px;padding-top:4px;border-top:1px dashed #d9ceba;display:flex;flex-direction:column;gap:4px">
                <div class="sub-top">
                  <span style="font-size:11px;font-weight:700;color:#665e52">疊聲第 2 人：</span>
                  <select class="sp-sel sp-${seg.sub.dual[1]?.sp || 'carson'} dual-sp">
                    <option value="ben" ${seg.sub.dual[1]?.sp === 'ben' ? 'selected' : ''}>Ben</option>
                    <option value="lamling" ${seg.sub.dual[1]?.sp === 'lamling' ? 'selected' : ''}>林靈</option>
                    <option value="gm" ${seg.sub.dual[1]?.sp === 'gm' ? 'selected' : ''}>GreenMeeple</option>
                    <option value="carson" ${(seg.sub.dual[1]?.sp || 'carson') === 'carson' ? 'selected' : ''}>Carson</option>
                  </select>
                </div>
                <input class="sub-input dual-zh" value="${esc(seg.sub.dual[1]?.zh || '')}" placeholder="第 2 人中文書面語字幕…" />
                <input class="sub-input dual-en" value="${esc(seg.sub.dual[1]?.en || '')}" placeholder="2nd speaker English subtitle…" />
              </div>
            ` : ''}
          `}
        </div>

        <div class="seg-ctrl">
          ${isPause ? '' : `
            <div class="trim-line adv-only" style="display:${state.advMode ? 'flex' : 'none'}">
              <span>入</span>
              <button class="nudge" data-f="src_in" data-d="-0.5">-0.5</button>
              <button class="nudge" data-f="src_in" data-d="-0.05">-0.05</button>
              <input class="in-val" type="number" step="0.05" value="${seg.src_in.toFixed(2)}" />
              <button class="nudge" data-f="src_in" data-d="0.05">+0.05</button>
              <button class="nudge" data-f="src_in" data-d="0.5">+0.5</button>
            </div>
            <div class="trim-line adv-only" style="display:${state.advMode ? 'flex' : 'none'}">
              <span>出</span>
              <button class="nudge" data-f="src_out" data-d="-0.5">-0.5</button>
              <button class="nudge" data-f="src_out" data-d="-0.05">-0.05</button>
              <input class="out-val" type="number" step="0.05" value="${seg.src_out.toFixed(2)}" />
              <button class="nudge" data-f="src_out" data-d="0.05">+0.05</button>
              <button class="nudge" data-f="src_out" data-d="0.5">+0.5</button>
            </div>
            <div class="track-pills">
              ${TRACKS.map((t) => `
                <span class="t-pill ${t.key} ${mutes.has(t.key) ? 'muted' : ''}" data-track="${t.key}" title="點擊靜音/取消靜音">
                  <span class="dot"></span>${t.label}
                  <button class="solo-btn" data-solo="${t.key}" title="單聽 ${t.label} 原聲">🎧</button>
                </span>
              `).join('')}
            </div>
          `}
        </div>
      </div>
    `;
  }).join('');

  list.querySelectorAll('.seg-row').forEach((row) => {
    const i = Number(row.dataset.idx);
    const seg = segs[i];
    row.querySelector('.play-seg').onclick = () => playSegment(seg.id);
    const pvBtn = row.querySelector('.preview-seg');
    if (pvBtn) pvBtn.onclick = () => previewSegNow(seg, 'full');
    row.querySelector('.mv-up').onclick = () => { [segs[i - 1], segs[i]] = [segs[i], segs[i - 1]]; setDirty(true); renderSegments(); };
    row.querySelector('.mv-dn').onclick = () => { [segs[i + 1], segs[i]] = [segs[i], segs[i + 1]]; setDirty(true); renderSegments(); };
    row.querySelector('.del-seg').onclick = () => { segs.splice(i, 1); setDirty(true); renderSegments(); renderSettings(); renderRawGaps(); drawRawCanvas(); };
    row.querySelector('.add-after').onclick = () => insertSpeechAfter(i);
    const spBtn = row.querySelector('.split-seg');
    if (spBtn) spBtn.onclick = () => splitSegment(i);

    if ((seg.type || 'speech') === 'pause') {
      row.querySelector('.pause-dur').oninput = (e) => { seg.dur = Math.max(0.1, Number(e.target.value)); setDirty(true); };
      return;
    }

    row.querySelector('.sp-sel').onchange = (e) => {
      seg.sub = seg.sub || {};
      seg.sub.sp = e.target.value;
      if (seg.sub.dual?.[0]) seg.sub.dual[0].sp = e.target.value;
      e.target.className = `sp-sel sp-${e.target.value}`;
      setDirty(true);
    };
    row.querySelector('.toggle-dual').onclick = () => {
      seg.sub = seg.sub || { sp: 'ben', zh: '', en: '' };
      if (seg.sub.dual) {
        delete seg.sub.dual;
      } else {
        const other = seg.sub.sp === 'carson' ? 'lamling' : 'carson';
        seg.sub.dual = [
          { sp: seg.sub.sp || 'ben', zh: seg.sub.zh || '', en: seg.sub.en || '' },
          { sp: other, zh: '', en: '' },
        ];
      }
      setDirty(true);
      renderSegments();
    };
    row.querySelector('.loop-fade').onchange = (e) => { seg.loop_fade = e.target.checked; setDirty(true); };
    row.querySelector('.norm-off').onchange = (e) => { seg.norm_off = e.target.checked; setDirty(true); };
    row.querySelector('.zh').oninput = (e) => {
      seg.sub = seg.sub || {};
      seg.sub.zh = e.target.value;
      if (seg.sub.dual?.[0]) seg.sub.dual[0].zh = e.target.value;
      setDirty(true);
    };
    row.querySelector('.en').oninput = (e) => {
      seg.sub = seg.sub || {};
      seg.sub.en = e.target.value;
      if (seg.sub.dual?.[0]) seg.sub.dual[0].en = e.target.value;
      setDirty(true);
    };
    const noteEl = row.querySelector('.seg-note');
    if (noteEl) noteEl.oninput = (e) => { seg.note = e.target.value; setDirty(true); };
    const dualSp = row.querySelector('.dual-sp');
    if (dualSp) {
      dualSp.onchange = (e) => { seg.sub.dual[1].sp = e.target.value; e.target.className = `sp-sel sp-${e.target.value} dual-sp`; setDirty(true); };
      row.querySelector('.dual-zh').oninput = (e) => { seg.sub.dual[1].zh = e.target.value; setDirty(true); };
      row.querySelector('.dual-en').oninput = (e) => { seg.sub.dual[1].en = e.target.value; setDirty(true); };
    }

    row.querySelector('.in-val').oninput = (e) => {
      const v = Number(e.target.value);
      if (Number.isFinite(v)) { seg.src_in = v; setDirty(true); renderRawGaps(); drawRawCanvas(); schedulePreview(seg, 'head'); }
    };
    row.querySelector('.out-val').oninput = (e) => {
      const v = Number(e.target.value);
      if (Number.isFinite(v)) { seg.src_out = v; setDirty(true); renderRawGaps(); drawRawCanvas(); schedulePreview(seg, 'tail'); }
    };
    row.querySelectorAll('.nudge').forEach((btn) => {
      btn.onclick = () => {
        const f = btn.dataset.f;
        seg[f] = Number((seg[f] + Number(btn.dataset.d)).toFixed(2));
        if (seg.src_out <= seg.src_in + 0.1) seg.src_out = Number((seg.src_in + 0.1).toFixed(2));
        row.querySelector(f === 'src_in' ? '.in-val' : '.out-val').value = seg[f].toFixed(2);
        setDirty(true);
        renderRawGaps();
        drawRawCanvas();
        schedulePreview(seg, f === 'src_in' ? 'head' : 'tail');
      };
    });

    row.querySelectorAll('.t-pill').forEach((pill) => {
      pill.onclick = (e) => {
        if (e.target.dataset.solo) {
          e.stopPropagation();
          const tr = e.target.dataset.solo;
          soloPlayer.src = mediaSrc(`/api/audio/solo?path=${encodeURIComponent(state.specPath)}&track=${tr}&in=${seg.src_in}&out=${seg.src_out}`);
          soloPlayer.play();
          toast(`正在單聽 ${tr} 原軌 (${seg.id})`);
          return;
        }
        const tr = pill.dataset.track;
        seg.mute = seg.mute || [];
        const ix = seg.mute.indexOf(tr);
        if (ix >= 0) seg.mute.splice(ix, 1); else seg.mute.push(tr);
        pill.classList.toggle('muted');
        drawCanvas();
        setDirty(true);
        schedulePreview(seg, 'full');
      };
    });
  });
}

function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

function playSegment(segId) {
  const pl = (state.report?.placements || []).find((p) => p.id === segId);
  if (!pl) return toast('請先按「重混試聽」產生時間軸');
  mixPlayer.currentTime = pl.out_s;
  state.loopSeg = pl;
  mixPlayer.play();
}

let previewTimer = null;
function schedulePreview(seg, mode = 'full') {
  if (!$('chkAutoPreview')?.checked) return;
  clearTimeout(previewTimer);
  previewTimer = setTimeout(() => previewSegNow(seg, mode), 220);
}

function previewSegNow(seg, mode = 'full') {
  if (!seg || (seg.type || 'speech') !== 'speech' || !(seg.src_out > seg.src_in)) return;
  mixPlayer.pause();
  rawPlayer.pause();
  let ss = seg.src_in;
  let ee = seg.src_out;
  if (mode === 'head' && ee - ss > 3.0) ee = ss + 2.5;
  if (mode === 'tail' && ee - ss > 3.0) ss = ee - 2.5;
  const mute = (seg.mute || []).join(',');
  soloPlayer.src = mediaSrc(`/api/audio/preview_seg?path=${encodeURIComponent(state.specPath)}&in=${ss.toFixed(2)}&out=${ee.toFixed(2)}&mute=${encodeURIComponent(mute)}&t=${Date.now()}`);
  soloPlayer.play().catch(() => {});
  const tag = mode === 'head' ? '開頭' : mode === 'tail' ? '結尾' : '整段';
  toast(`⚡ 即時試聽 ${seg.id} ${tag} (${ss.toFixed(2)}–${ee.toFixed(2)})`, 1800);
}

function drawCanvas() {
  const W = canvas.width;
  const H = canvas.height;
  ctx.clearRect(0, 0, W, H);
  const rep = state.report;
  if (!rep) {
    ctx.fillStyle = '#888';
    ctx.font = '16px sans-serif';
    ctx.fillText('尚未混音 — 請按右上「🎛 重混試聽」產生 4 軌波形與響度圖', 30, 140);
    return;
  }

  const dur = rep.duration || 1;
  // 1. 段落分界線
  ctx.font = '11px monospace';
  for (const pl of rep.placements) {
    const x = (pl.out_s / dur) * W;
    ctx.strokeStyle = 'rgba(20,20,20,0.12)';
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke();
    ctx.fillStyle = 'rgba(20,20,20,0.55)';
    ctx.fillText(pl.id, x + 3, 12);
  }

  // 2. 四軌 LED 波形（依段落實時對齊 out_s..out_e，已靜音軌自動降灰顯示）
  const laneH = 38;
  const bps = rep.peaks?.bins_per_sec || 50;
  const segMuteMap = {};
  for (const s of state.spec?.audio?.segments || []) {
    segMuteMap[s.id] = new Set(s.mute || []);
  }
  const segBinRanges = [];
  let binCursor = 0;
  for (const pl of rep.placements || []) {
    const nBins = pl.type === 'pause'
      ? Math.ceil(pl.dur * bps)
      : Math.ceil(Math.round(pl.dur * 48000) / Math.round(48000 / bps));
    segBinRanges.push({ pl, s0: binCursor, s1: binCursor + nBins });
    binCursor += nBins;
  }

  TRACKS.forEach((tr, idx) => {
    const peaks = rep.peaks?.tracks?.[tr.key] || [];
    const midY = 26 + idx * laneH + laneH / 2;
    if (segBinRanges.length && Math.abs(binCursor - peaks.length) <= 4) {
      for (const { pl, s0, s1 } of segBinRanges) {
        const isMuted = pl.type === 'pause' || Boolean(segMuteMap[pl.id]?.has(tr.key));
        const x0 = (pl.out_s / dur) * W;
        const x1 = (pl.out_e / dur) * W;
        const segW = x1 - x0;
        if (segW <= 0) continue;
        const count = Math.max(1, Math.min(s1, peaks.length) - s0);
        ctx.fillStyle = isMuted ? '#94a3b8' : tr.color;
        ctx.globalAlpha = isMuted ? 0.25 : 0.85;
        // 依實際像素欄位取最大值，嚴禁超出 [x0, x1] 溢位蓋過隔離段落
        const pxStart = Math.floor(x0);
        const pxEnd = Math.max(pxStart + 1, Math.ceil(x1));
        for (let px = pxStart; px < pxEnd; px++) {
          const r0 = Math.max(0, (px - x0) / segW);
          const r1 = Math.min(1, (px + 1 - x0) / segW);
          if (r1 <= r0) continue;
          const b0 = s0 + Math.floor(r0 * count);
          const b1 = Math.min(peaks.length, s0 + Math.max(Math.floor(r0 * count) + 1, Math.ceil(r1 * count)));
          let pk = 0;
          for (let i = b0; i < b1; i++) {
            if (peaks[i] > pk) pk = peaks[i];
          }
          const h = Math.max(1, pk * (laneH * 0.44));
          const drawX = Math.max(x0, px);
          const drawW = Math.min(x1, px + 1) - drawX;
          if (drawW > 0) ctx.fillRect(drawX, midY - h, Math.max(0.5, drawW), h * 2);
        }
      }
    } else {
      ctx.fillStyle = tr.color;
      ctx.globalAlpha = 0.78;
      const step = W / Math.max(1, peaks.length);
      for (let i = 0; i < peaks.length; i++) {
        const h = Math.max(1, peaks[i] * (laneH * 0.44));
        ctx.fillRect(i * step, midY - h, Math.max(0.5, step), h * 2);
      }
    }
    ctx.globalAlpha = 1;
  });

  // 3. 響度曲線區（Y: 185..262，範圍 -45 .. -5 LUFS）
  const topY = 186;
  const botY = 262;
  const dbToY = (db) => {
    const clamped = Math.max(-45, Math.min(-5, db));
    return topY + (( -5 - clamped) / 40) * (botY - topY);
  };
  ctx.fillStyle = '#f3efe4';
  ctx.fillRect(0, topY, W, botY - topY);

  // -14 LUFS 基準線
  const y14 = dbToY(-14);
  ctx.strokeStyle = '#00A3A7';
  ctx.setLineDash([6, 4]);
  ctx.beginPath(); ctx.moveTo(0, y14); ctx.lineTo(W, y14); ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = '#00A3A7';
  ctx.fillText('-14 LUFS', 6, y14 - 4);

  const S = rep.curve?.S || [];
  const dt = rep.curve?.dt || 0.1;
  if (S.length) {
    ctx.strokeStyle = '#141414';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    S.forEach((v, i) => {
      const x = ((i * dt) / dur) * W;
      const y = dbToY(v);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.lineWidth = 1;
  }

  // 4. 非預期數碼真空標紅
  for (const s of rep.unexpected_silences || []) {
    const x0 = (s.s / dur) * W;
    const x1 = ((s.e ?? dur) / dur) * W;
    ctx.fillStyle = 'rgba(245,77,54,0.35)';
    ctx.fillRect(x0, 0, Math.max(3, x1 - x0), H);
  }

  // 5. 播放頭
  const cur = mixPlayer.currentTime || 0;
  const px = (cur / dur) * W;
  ctx.strokeStyle = '#F54D36';
  ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(px, 0); ctx.lineTo(px, H); ctx.stroke();
  ctx.lineWidth = 1;
}

function tick() {
  const dur = state.report?.duration || mixPlayer.duration || 0;
  const cur = mixPlayer.currentTime || 0;
  $('timeReadout').textContent = `${cur.toFixed(2)} / ${dur.toFixed(2)} s`;

  // 高亮目前播放緊邊段
  const activePl = (state.report?.placements || []).find((p) => cur >= p.out_s && cur < p.out_e);
  document.querySelectorAll('.seg-row').forEach((r) => {
    r.classList.toggle('active-seg', activePl && r.dataset.id === activePl.id);
  });

  if (state.loopSeg && cur >= state.loopSeg.out_e) {
    if (state.singleLoopMode) {
      mixPlayer.currentTime = state.loopSeg.out_s;
    } else {
      mixPlayer.pause();
      state.loopSeg = null;
    }
  }
  drawCanvas();
  if (!mixPlayer.paused) state.rafId = requestAnimationFrame(tick);
}

// 綁定控制
function renderBgmLoopInfo() {
  const box = $('bgmLoopInfo');
  if (!box) return;
  const mode = state.spec?.audio?.bgm?.loop_mode;
  const plan = state.report?.bgm_loop_plan;
  if (mode === 'mid_cut' && plan && plan.mode === 'mid_cut') {
    const ed = plan.edit;
    const opTxt = ed
      ? (ed.action === 'extend'
        ? `第 ${ed.loop} 遍中段加長 +${Math.abs(ed.delta_s)}s（原曲 ${ed.from_s}s 跳回 ${ed.to_s}s，位於影片 ${ed.out_at_s}s）`
        : `第 ${ed.loop} 遍中段剪短 -${Math.abs(ed.delta_s)}s（原曲 ${ed.from_s}s 跳至 ${ed.to_s}s，位於影片 ${ed.out_at_s}s）`)
      : '長度吻合，無需中段加減';
    box.style.display = 'block';
    box.textContent = `🔁 頭尾無縫循環（${plan.loops} 遍完整）：Outro ${plan.outro_bgm_start_s}s 起播原曲 0:00 → 片尾 ${plan.target_dur}s 連貫接回 Intro 0:00（原曲 ${plan.wrap_lead_s}s）｜ ${opTxt}`;
  } else if (mode === 'mid_cut') {
    box.style.display = 'block';
    box.textContent = '🔁 已選取「頭尾無縫循環」：按「🎛 重混試聽」會令 Outro→Intro 連續不斷，並以單刀中段加長/裁剪對齊全長。';
  } else {
    box.style.display = 'none';
  }
}

function readSettingsIntoSpec() {
  const a = state.spec.audio;
  a.bgm = a.bgm || {};
  a.bgm.file = $('cfgBgmFile').value.trim();
  a.bgm.start_offset = Number($('cfgBgmOff').value || 0);
  if ($('cfgBgmLoopMode')) {
    const lm = $('cfgBgmLoopMode').value;
    a.bgm.loop_mode = lm === 'mid_cut' ? 'mid_cut' : 'default';
  }
  a.bgm.duck_db = Number($('cfgBgmDuck').value || -37.5);
  a.bgm.gap_db = Number($('cfgBgmGap').value || -28.5);
  const rawRoom = $('cfgRoomDb').value.trim();
  a.room_tone_db = rawRoom === '' ? -96 : Number(rawRoom);
  a.target_lufs = Number($('cfgLufs').value || -14.0);

  // 直接從 DOM 同步所有 SFX 列，確保未失焦或直接按「重混」亦會套用最新修改
  const rows = document.querySelectorAll('#sfxList .sfx-row');
  if (rows.length || Array.isArray(a.sfx)) {
    const nextSfx = [];
    rows.forEach((row) => {
      const file = row.querySelector('.sfx-file')?.value.trim() || '';
      const at_seg = row.querySelector('.sfx-seg')?.value || '';
      const rawOff = row.querySelector('.sfx-off')?.value;
      const rawDb = row.querySelector('.sfx-db')?.value;
      const offNum = Number(rawOff);
      const dbNum = Number(rawDb);
      if (!file) return;
      nextSfx.push({
        file,
        at_seg,
        offset: rawOff !== '' && Number.isFinite(offNum) ? offNum : 0,
        gain_db: rawDb !== '' && Number.isFinite(dbNum) ? dbNum : -6,
      });
    });
    a.sfx = nextSfx;
  }
}

async function saveCurrentSpec(note = '工作台編輯') {
  readSettingsIntoSpec();
  const data = await api(`/api/spec?path=${encodeURIComponent(state.specPath)}`, {
    method: 'PUT',
    body: JSON.stringify({
      spec: state.spec,
      note,
      expected_rev: state.spec?._rev ?? null,
    }),
  });
  state.spec = data.spec;
  state.history = data.history;
  setDirty(false);
  renderHistory();
  renderRevInfo();
}

$('btnToggleAdv').onclick = () => {
  state.advMode = !state.advMode;
  $('btnToggleAdv').textContent = `進階微調：${state.advMode ? '開' : '關'}`;
  $('rawCard').style.display = state.advMode ? 'block' : 'none';
  $('lblAutoPreview').style.display = state.advMode ? 'flex' : 'none';
  document.querySelectorAll('.adv-only').forEach((el) => {
    el.style.display = state.advMode ? (el.classList.contains('trim-line') ? 'flex' : 'inline-block') : 'none';
  });
};

$('btnAutoSnap').onclick = async () => {
  const btn = $('btnAutoSnap');
  btn.disabled = true;
  btn.textContent = '自動貼齊中…';
  try {
    if (state.dirty) await saveCurrentSpec('貼齊前儲存');
    const data = await api(`/api/audio/autosnap?path=${encodeURIComponent(state.specPath)}`, { method: 'POST', body: '{}' });
    state.spec = data.spec;
    state.report = data.report;
    state.history = data.history;
    setDirty(false);
    renderAll();
    attachMixAudio(data.report.out_file);
    toast(`已自動貼齊全部語音邊界並重混（${(data.report.elapsed_ms / 1000).toFixed(1)}s）`);
  } catch (e) {
    toast(`自動貼齊失敗：${e.message}`, 4000);
  } finally {
    btn.disabled = false;
    btn.textContent = '⚡ 自動貼齊語音邊界';
  }
};

$('btnSaveSpec').onclick = () => saveCurrentSpec().then(() => toast('已儲存 Spec')).catch((e) => toast(e.message));

$('btnRemix').onclick = async () => {
  const btn = $('btnRemix');
  btn.disabled = true;
  btn.textContent = '混音中…';
  try {
    await saveCurrentSpec('重混前自動儲存');
    const data = await api(`/api/mix?path=${encodeURIComponent(state.specPath)}`, { method: 'POST', body: '{}' });
    if (data.spec) state.spec = data.spec;
    if (data.history) state.history = data.history;
    state.report = data.report;
    renderHistory();
    renderKpis();
    renderSettings();
    renderSegments();
    updateSfxTimeLabels();
    drawCanvas();
    mediaGate.renderMedia();
    attachMixAudio(data.report.out_file);
    toast(`混音完成（${(data.report.elapsed_ms / 1000).toFixed(1)}s${data.renumbered ? ' · 已重編 s01..' : ''}），I = ${data.report.loudness.I} LUFS`);
  } catch (e) {
    toast(`混音失敗：${e.message}`, 4500);
  } finally {
    btn.disabled = false;
    btn.textContent = '🎛 重混試聽';
  }
};

$('btnApproveAudio').onclick = async () => {
  try {
    if (state.dirty) await saveCurrentSpec('批准前儲存');
    const approved = state.spec.status?.audio === 'approved';
    const ep = approved ? '/api/spec/unlock' : '/api/spec/approve';
    const data = await api(`${ep}?path=${encodeURIComponent(state.specPath)}`, {
      method: 'POST',
      body: JSON.stringify({ gate: 'audio' }),
    });
    state.spec = data.spec;
    state.history = data.history;
    renderBadges();
    renderHistory();
    toast(approved ? '已解鎖音訊（下游標為 stale）' : '① 音訊已鎖定批准！');
  } catch (e) {
    toast(e.message);
  }
};

$('historySelect').onchange = async (e) => {
  if (!e.target.value) return;
  const data = await api(`/api/spec/restore?path=${encodeURIComponent(state.specPath)}`, {
    method: 'POST',
    body: JSON.stringify({ file: e.target.value }),
  });
  state.spec = data.spec;
  state.history = data.history;
  setDirty(false);
  renderSpecSelect();
  renderAll();
  toast('已還原歷史版本（如已改段落請按重混）');
};

function nextSegId() {
  const used = new Set((state.spec?.audio?.segments || []).map((s) => s.id));
  let n = used.size + 1;
  while (used.has(`s${String(n).padStart(2, '0')}`)) n++;
  return `s${String(n).padStart(2, '0')}`;
}

function insertSpeechRange(srcIn, srcOut, { sp = 'ben', zh = '', en = '' } = {}) {
  const segs = state.spec.audio.segments;
  const newSeg = {
    id: nextSegId(),
    type: 'speech',
    src_in: Number(srcIn.toFixed(2)),
    src_out: Number(Math.max(srcIn + 0.2, srcOut).toFixed(2)),
    mute: [],
    gain_db: {},
    sub: { sp, zh, en },
  };
  const idx = segs.findIndex((x) => (x.type || 'speech') === 'speech' && x.src_in > newSeg.src_in);
  if (idx < 0) segs.push(newSeg); else segs.splice(idx, 0, newSeg);
  setDirty(true);
  renderSegments();
  renderSettings();
  renderRawGaps();
  drawRawCanvas();
  toast(`已插入 ${newSeg.id} (${newSeg.src_in.toFixed(2)}–${newSeg.src_out.toFixed(2)})，請按「🎛 重混試聽」`);
}

function insertSpeechAfter(idx) {
  const segs = state.spec.audio.segments;
  const prev = segs[idx];
  const base = (prev?.type || 'speech') === 'speech' ? prev.src_out : state.rawIn;
  const newSeg = {
    id: nextSegId(),
    type: 'speech',
    src_in: Number(base.toFixed(2)),
    src_out: Number((base + 3.0).toFixed(2)),
    mute: [],
    gain_db: {},
    sub: { sp: prev?.sub?.sp || 'ben', zh: '', en: '' },
  };
  segs.splice(idx + 1, 0, newSeg);
  setDirty(true);
  renderSegments();
  renderSettings();
  renderRawGaps();
  drawRawCanvas();
}

function splitSegment(idx) {
  const segs = state.spec.audio.segments;
  const seg = segs[idx];
  if (!seg || (seg.type || 'speech') !== 'speech') return;
  const cur = mixPlayer.currentTime || 0;
  const pl = (state.report?.placements || []).find((p) => p.id === seg.id);
  let cut = (seg.src_in + seg.src_out) / 2;
  if (pl && cur > pl.out_s + 0.2 && cur < pl.out_e - 0.2) {
    cut = seg.src_in + (cur - pl.out_s);
  }
  cut = Number(cut.toFixed(2));
  const second = {
    id: nextSegId(),
    type: 'speech',
    src_in: cut,
    src_out: seg.src_out,
    mute: [...(seg.mute || [])],
    gain_db: { ...(seg.gain_db || {}) },
    sub: { sp: seg.sub?.sp || 'ben', zh: '', en: '' },
  };
  seg.src_out = cut;
  segs.splice(idx + 1, 0, second);
  setDirty(true);
  renderSegments();
  renderSettings();
  drawRawCanvas();
  toast(`已將 ${seg.id} 分拆出 ${second.id}`);
}

async function loadRawWindow() {
  if (!state.specPath) return;
  $('rawRangeLabel').textContent = `${state.rawIn.toFixed(0)}s – ${state.rawOut.toFixed(0)}s（載入中…）`;
  const meta = await api(`/api/audio/raw_window?path=${encodeURIComponent(state.specPath)}&in=${state.rawIn}&out=${state.rawOut}`);
  state.rawMeta = meta;
  $('rawRangeLabel').textContent = `${meta.raw_in.toFixed(1)}s – ${meta.raw_out.toFixed(1)}s`;
  rawPlayer.src = mediaSrc(`/api/file?file=${encodeURIComponent(meta.file)}&t=${Date.now()}`);
  if (!$('rawPickIn').value) $('rawPickIn').value = meta.raw_in.toFixed(2);
  if (!$('rawPickOut').value) $('rawPickOut').value = (meta.raw_in + 4).toFixed(2);
  renderRawGaps();
  drawRawCanvas();
}

function findUncutGaps() {
  const meta = state.rawMeta;
  if (!meta) return [];
  const segs = (state.spec?.audio?.segments || [])
    .filter((s) => (s.type || 'speech') === 'speech')
    .map((s) => [s.src_in, s.src_out])
    .sort((a, b) => a[0] - b[0]);

  // 找在原片視窗內、未被任何段覆蓋且持續 >= 0.4s、且有聲音峰值的區間
  const covered = [];
  for (const [a, b] of segs) {
    if (!covered.length || a > covered[covered.length - 1][1]) covered.push([a, b]);
    else covered[covered.length - 1][1] = Math.max(covered[covered.length - 1][1], b);
  }
  const gaps = [];
  let cur = meta.raw_in;
  for (const [a, b] of covered) {
    if (a > cur + 0.45) gaps.push([cur, Math.min(a, meta.raw_out)]);
    cur = Math.max(cur, b);
  }
  if (meta.raw_out > cur + 0.45) gaps.push([cur, meta.raw_out]);

  const bps = meta.bins_per_sec || 15;
  return gaps.filter(([a, b]) => {
    const i0 = Math.max(0, Math.floor((a - meta.raw_in) * bps));
    const i1 = Math.ceil((b - meta.raw_in) * bps);
    let maxPk = 0;
    for (const t of TRACKS) {
      const pks = meta.tracks?.[t.key] || [];
      for (let i = i0; i < Math.min(pks.length, i1); i++) if (pks[i] > maxPk) maxPk = pks[i];
    }
    return maxPk > 0.04; // 有講話／反應聲才提示
  });
}

function renderRawGaps() {
  const box = $('rawGaps');
  const gaps = findUncutGaps();
  if (!gaps.length) { box.innerHTML = ''; return; }
  box.innerHTML = '<span style="font-size:11px;font-weight:700;color:#9a3412">有聲但未剪入：</span>' +
    gaps.slice(0, 12).map(([a, b]) =>
      `<button class="gap-pill" data-in="${a.toFixed(2)}" data-out="${b.toFixed(2)}">${a.toFixed(1)}–${b.toFixed(1)}s (${(b - a).toFixed(1)}s)</button>`
    ).join('');
  box.querySelectorAll('.gap-pill').forEach((btn) => {
    btn.onclick = () => {
      const a = Number(btn.dataset.in);
      const b = Number(btn.dataset.out);
      $('rawPickIn').value = a.toFixed(2);
      $('rawPickOut').value = b.toFixed(2);
      rawPlayer.currentTime = Math.max(0, a - state.rawMeta.raw_in);
      rawPlayer.play().catch(() => {});
      drawRawCanvas();
    };
  });
}

function drawRawCanvas() {
  const W = rawCanvas.width;
  const H = rawCanvas.height;
  rawCtx.clearRect(0, 0, W, H);
  const meta = state.rawMeta;
  if (!meta) {
    rawCtx.fillStyle = '#888';
    rawCtx.font = '13px sans-serif';
    rawCtx.fillText('按「載入原片波形」即可試聽整段未剪原聲並補剪漏段', 20, 65);
    return;
  }
  const dur = meta.duration || 1;
  const toX = (absSec) => ((absSec - meta.raw_in) / dur) * W;

  // 已剪入區間底色
  for (const s of state.spec?.audio?.segments || []) {
    if ((s.type || 'speech') !== 'speech') continue;
    const x0 = Math.max(0, toX(s.src_in));
    const x1 = Math.min(W, toX(s.src_out));
    if (x1 > x0) {
      rawCtx.fillStyle = 'rgba(0, 163, 167, 0.16)';
      rawCtx.fillRect(x0, 0, x1 - x0, H);
      rawCtx.fillStyle = '#0f766e';
      rawCtx.font = '10px monospace';
      rawCtx.fillText(s.id, x0 + 2, 11);
    }
  }

  // 選取範圍底色
  const pIn = Number($('rawPickIn').value);
  const pOut = Number($('rawPickOut').value);
  if (Number.isFinite(pIn) && Number.isFinite(pOut) && pOut > pIn) {
    const x0 = Math.max(0, toX(pIn));
    const x1 = Math.min(W, toX(pOut));
    rawCtx.fillStyle = 'rgba(245, 77, 54, 0.22)';
    rawCtx.fillRect(x0, 0, Math.max(2, x1 - x0), H);
  }

  // 4 軌原始波形
  const laneH = 26;
  TRACKS.forEach((tr, idx) => {
    const pks = meta.tracks?.[tr.key] || [];
    const midY = 14 + idx * laneH + laneH / 2;
    rawCtx.fillStyle = tr.color;
    rawCtx.globalAlpha = 0.8;
    const step = W / Math.max(1, pks.length);
    for (let i = 0; i < pks.length; i++) {
      const h = Math.max(1, pks[i] * (laneH * 0.44));
      rawCtx.fillRect(i * step, midY - h, Math.max(1, step), h * 2);
    }
    rawCtx.globalAlpha = 1;
  });

  const curAbs = meta.raw_in + (rawPlayer.currentTime || 0);
  const px = toX(curAbs);
  rawCtx.strokeStyle = '#F54D36';
  rawCtx.lineWidth = 2;
  rawCtx.beginPath(); rawCtx.moveTo(px, 0); rawCtx.lineTo(px, H); rawCtx.stroke();
  rawCtx.lineWidth = 1;
}

function rawTick() {
  const curAbs = (state.rawMeta?.raw_in || 0) + (rawPlayer.currentTime || 0);
  $('rawTimeReadout').textContent = `${curAbs.toFixed(2)}s`;
  drawRawCanvas();
  if (!rawPlayer.paused) state.rawRafId = requestAnimationFrame(rawTick);
}

$('btnRawLoad').onclick = () => loadRawWindow().catch((e) => toast(e.message));
$('btnRawPrev').onclick = () => { state.rawIn = Math.max(0, state.rawIn - 30); loadRawWindow().catch((e) => toast(e.message)); };
$('btnRawNext').onclick = () => { state.rawOut = state.rawOut + 30; loadRawWindow().catch((e) => toast(e.message)); };
$('btnRawPlay').onclick = () => { if (rawPlayer.paused) rawPlayer.play(); else rawPlayer.pause(); };
rawPlayer.onplay = () => { $('btnRawPlay').textContent = '⏸ 暫停原片'; rawTick(); };
rawPlayer.onpause = () => { $('btnRawPlay').textContent = '▶ 播原片'; cancelAnimationFrame(state.rawRafId); drawRawCanvas(); };
$('btnSetRawIn').onclick = () => {
  const v = (state.rawMeta?.raw_in || state.rawIn) + (rawPlayer.currentTime || 0);
  $('rawPickIn').value = v.toFixed(2);
  drawRawCanvas();
};
$('btnSetRawOut').onclick = () => {
  const v = (state.rawMeta?.raw_in || state.rawIn) + (rawPlayer.currentTime || 0);
  $('rawPickOut').value = v.toFixed(2);
  drawRawCanvas();
};
$('btnRawAddSeg').onclick = () => {
  const a = Number($('rawPickIn').value);
  const b = Number($('rawPickOut').value);
  if (!Number.isFinite(a) || !(b > a)) return toast('起點必須小於終點');
  insertSpeechRange(a, b);
};
rawCanvas.onclick = (e) => {
  if (!state.rawMeta) return;
  const rect = rawCanvas.getBoundingClientRect();
  const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
  rawPlayer.currentTime = ratio * state.rawMeta.duration;
  rawPlayer.play().catch(() => {});
  drawRawCanvas();
};

$('btnAddSpeech').onclick = () => {
  const segs = state.spec.audio.segments.filter((s) => (s.type || 'speech') === 'speech');
  const lastEnd = segs.length ? segs[segs.length - 1].src_out : state.rawIn;
  insertSpeechRange(lastEnd, lastEnd + 4.0);
};

$('btnAddPause').onclick = () => {
  const segs = state.spec.audio.segments;
  const n = segs.length + 1;
  segs.push({ id: `p${String(n).padStart(2, '0')}`, type: 'pause', dur: 1.5 });
  setDirty(true);
  renderSegments();
  renderSettings();
};

$('btnAddSfx').onclick = () => {
  readSettingsIntoSpec();
  state.spec.audio.sfx = state.spec.audio.sfx || [];
  state.spec.audio.sfx.push({ file: 'sfx_quiz_buzzer_pinpon.wav', at_seg: state.spec.audio.segments[0]?.id || 's01', offset: 0, gain_db: -6 });
  setDirty(true);
  renderSettings();
};

const btnPlayBgm = $('btnPlayBgm');
let bgmPreviewActive = false;
const syncBgmBtn = () => {
  if (btnPlayBgm) btnPlayBgm.textContent = bgmPreviewActive && !soloPlayer.paused ? '■' : '▶';
};
soloPlayer.addEventListener('pause', () => { bgmPreviewActive = false; syncBgmBtn(); });
soloPlayer.addEventListener('ended', () => { bgmPreviewActive = false; syncBgmBtn(); });
if (btnPlayBgm) {
  btnPlayBgm.onclick = () => {
    if (bgmPreviewActive && !soloPlayer.paused) {
      soloPlayer.pause();
      return;
    }
    const f = $('cfgBgmFile').value.trim();
    if (!f) return toast('請先選擇 BGM 檔案');
    const rel = f.includes('/') ? f : `01_Shared_Assets/01_Music_BGM/${f}`;
    mixPlayer.pause();
    rawPlayer.pause();
    bgmPreviewActive = true;
    soloPlayer.src = `/api/file?file=${encodeURIComponent(rel)}&t=${Date.now()}`;
    soloPlayer.play().then(syncBgmBtn).catch((e) => {
      bgmPreviewActive = false;
      syncBgmBtn();
      toast(`無法試聽 BGM：${e.message}`);
    });
  };
}

const btnDownloadBgm = $('btnDownloadBgm');
if (btnDownloadBgm) {
  btnDownloadBgm.onclick = async () => {
    const url = $('bgmDlUrl').value.trim();
    const name = $('bgmDlName').value.trim();
    const start = $('bgmDlStart').value.trim();
    const end = $('bgmDlEnd').value.trim();
    const statusEl = $('bgmDlStatus');
    if (!url) return toast('請貼上 YouTube 或 Bilibili 連結');
    if (!name) return toast('請輸入 BGM 語意檔名（如 bgm_xmas_jazz）');

    btnDownloadBgm.disabled = true;
    btnDownloadBgm.textContent = '下載中…';
    if (statusEl) { statusEl.textContent = '正在透過 yt-dlp 下載並轉為 48kHz WAV…'; statusEl.className = 'bgm-dl-status'; }
    try {
      const data = await api('/api/assets/bgm/download', {
        method: 'POST',
        body: JSON.stringify({ url, name, start: start || null, end: end || null }),
      });
      state.bgmItems = data.items || [];
      if (state.spec?.audio) {
        state.spec.audio.bgm = state.spec.audio.bgm || {};
        state.spec.audio.bgm.file = data.bgm.file;
        state.spec.audio.bgm.start_offset = 0;
        setDirty(true);
        renderSettings();
      }
      $('bgmDlUrl').value = '';
      $('bgmDlName').value = '';
      $('bgmDlStart').value = '';
      $('bgmDlEnd').value = '';
      const durTxt = data.bgm.duration != null ? `${data.bgm.duration}s` : '完成';
      if (statusEl) { statusEl.textContent = `✓ 已存入 ${data.bgm.filename}（${durTxt}）並套用，請按「🎛 重混試聽」`; statusEl.className = 'bgm-dl-status ok'; }
      toast(`已下載並套用 BGM：${data.bgm.filename}（${durTxt}），請按「🎛 重混試聽」`, 4000);
    } catch (e) {
      if (statusEl) { statusEl.textContent = `✗ ${e.message}`; statusEl.className = 'bgm-dl-status bad'; }
      toast(`BGM 下載失敗：${e.message}`, 5000);
    } finally {
      btnDownloadBgm.disabled = false;
      btnDownloadBgm.textContent = '⬇ 下載並套用 BGM';
    }
  };
}

$('btnPlay').onclick = () => {
  state.loopSeg = null;
  if (mixPlayer.paused) mixPlayer.play(); else mixPlayer.pause();
};
$('btnStopSeg').onclick = () => {
  state.singleLoopMode = !state.singleLoopMode;
  $('btnStopSeg').textContent = `單句循環：${state.singleLoopMode ? '開' : '關'}`;
};
$('speedSelect').onchange = (e) => { mixPlayer.playbackRate = Number(e.target.value); };

mixPlayer.onplay = () => { $('btnPlay').textContent = '⏸ 暫停'; tick(); };
mixPlayer.onpause = () => { $('btnPlay').textContent = '▶ 播放'; cancelAnimationFrame(state.rafId); drawCanvas(); };
mixPlayer.onended = () => { $('btnPlay').textContent = '▶ 播放'; state.loopSeg = null; drawCanvas(); };

canvas.onclick = (e) => {
  const rect = canvas.getBoundingClientRect();
  const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
  const dur = state.report?.duration || mixPlayer.duration || 0;
  if (!dur) return;
  state.loopSeg = null;
  mixPlayer.currentTime = ratio * dur;
  drawCanvas();
};

document.querySelectorAll('.gate-tab').forEach((tab) => {
  tab.onclick = () => {
    document.querySelectorAll('.gate-tab').forEach((t) => t.classList.remove('active'));
    document.querySelectorAll('.gate-panel').forEach((p) => p.classList.remove('active'));
    tab.classList.add('active');
    state.activeGate = tab.dataset.gate;
    $(`gate-${tab.dataset.gate}`).classList.add('active');
    if (tab.dataset.gate === 'media') mediaGate.renderMedia();
    if (tab.dataset.gate === 'visual') visualGate.renderVisual();
    pollPresence();
  };
});

if ($('btnReloadLatest')) {
  $('btnReloadLatest').onclick = async () => {
    if (!state.specPath) return;
    if (state.dirty && !confirm('目前有未儲存修改，確定放棄並載入主機最新版本？')) return;
    try {
      await loadSpecAt(state.specPath);
      toast('已重新載入最新版本');
    } catch (e) {
      toast(`載入失敗：${e.message}`, 4000);
    }
  };
}

if ($('btnRetryConnect')) {
  $('btnRetryConnect').onclick = () => init().catch((e) => toast(`連線失敗：${e.message}`, 4000));
}

// 登入表單與帳號／團隊管理彈窗
const loginForm = $('loginForm');
if (loginForm) {
  loginForm.onsubmit = async (e) => {
    e.preventDefault();
    const errEl = $('loginError');
    const btn = $('btnLoginSubmit');
    errEl.textContent = '';
    btn.disabled = true;
    btn.textContent = '驗證中…';
    try {
      const remember = $('loginRemember')?.checked !== false;
      const r = await fetch(apiUrl('/api/auth/login'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: $('loginUsername').value.trim(),
          password: $('loginPassword').value,
          remember,
        }),
      });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
      if (data.token) saveStoredToken(data.token, remember);
      $('loginPassword').value = '';
      await init();
      toast(`歡迎回來，${data.user.name}！`);
    } catch (err) {
      errEl.textContent = err.message;
    } finally {
      btn.disabled = false;
      btn.textContent = '🔐 登入工作台';
    }
  };
}

const accountModal = $('accountModal');
async function renderAdminUsers() {
  const box = $('teamUsersList');
  if (!box) return;
  try {
    const data = await api('/api/auth/users');
    box.innerHTML = (data.users || []).map((u) => `
      <div class="team-user-row ${u.disabled ? 'disabled' : ''}" data-u="${esc(u.username)}">
        <span><b>${esc(u.name)}</b> <span class="mono">(${esc(u.username)})</span> · <span class="badge ${u.role === 'admin' ? 'approved' : 'draft'}">${esc(u.role)}</span>${u.disabled ? ' · 已停用' : ''}</span>
        <span style="display:flex;gap:4px">
          <button type="button" class="btn small btn-reset-u">重設密碼</button>
          <button type="button" class="btn small ${u.disabled ? 'approve' : 'danger'} btn-toggle-u">${u.disabled ? '啟用' : '停用'}</button>
        </span>
      </div>
    `).join('');
    box.querySelectorAll('.btn-reset-u').forEach((btn) => {
      btn.onclick = async () => {
        const username = btn.closest('.team-user-row').dataset.u;
        if (!confirm(`確定重設 ${username} 的密碼？該成員所有舊裝置會立刻登出。`)) return;
        const res = await api('/api/auth/users', { method: 'POST', body: JSON.stringify({ action: 'reset', username }) });
        const rev = $('adminPwdReveal');
        rev.style.display = 'block';
        rev.textContent = `🔑 ${res.user.name} (${res.user.username}) 新密碼：${res.password}（請複製發給對方）`;
        renderAdminUsers();
      };
    });
    box.querySelectorAll('.btn-toggle-u').forEach((btn) => {
      btn.onclick = async () => {
        const row = btn.closest('.team-user-row');
        const username = row.dataset.u;
        const disabled = !row.classList.contains('disabled');
        await api('/api/auth/users', { method: 'POST', body: JSON.stringify({ action: 'toggle_disable', username, disabled }) });
        renderAdminUsers();
      };
    });
  } catch (e) {
    box.textContent = `載入失敗：${e.message}`;
  }
}

if ($('btnAccount') && accountModal) {
  $('btnAccount').onclick = () => {
    const u = state.auth?.user;
    if (!u) return;
    $('accountSummary').innerHTML = `目前登入：<b>${esc(u.name)}</b>（帳號 <code>${esc(u.username)}</code>，角色 <b>${esc(u.role)}</b>）${state.auth.local_bypass ? ' · 本機免登入模式' : ''}`;
    $('changePwdBox').style.display = state.auth.local_bypass ? 'none' : '';
    const isAdmin = u.role === 'admin';
    $('adminTeamBox').style.display = isAdmin ? '' : 'none';
    $('adminPwdReveal').style.display = 'none';
    if (isAdmin) renderAdminUsers();
    accountModal.classList.add('open');
  };
  $('btnCloseAccount').onclick = () => accountModal.classList.remove('open');
  accountModal.onclick = (e) => { if (e.target === accountModal) accountModal.classList.remove('open'); };
}

if ($('btnChangePwd')) {
  $('btnChangePwd').onclick = async () => {
    try {
      const res = await api('/api/auth/password', {
        method: 'POST',
        body: JSON.stringify({
          current_password: $('pwdCurrent').value,
          new_password: $('pwdNext').value,
        }),
      });
      if (res.token) saveStoredToken(res.token, Boolean(localStorage.getItem(TOKEN_KEY)));
      $('pwdCurrent').value = '';
      $('pwdNext').value = '';
      toast('✅ 密碼已更新！');
    } catch (e) {
      toast(`更新失敗：${e.message}`, 4500);
    }
  };
}

if ($('btnAddTeamUser')) {
  $('btnAddTeamUser').onclick = async () => {
    try {
      const res = await api('/api/auth/users', {
        method: 'POST',
        body: JSON.stringify({
          action: 'upsert',
          username: $('newUserUsername').value.trim(),
          name: $('newUserName').value.trim(),
          role: $('newUserRole').value,
        }),
      });
      $('newUserUsername').value = '';
      $('newUserName').value = '';
      const rev = $('adminPwdReveal');
      rev.style.display = 'block';
      rev.textContent = `✅ 已新增 ${res.user.name} (${res.user.username})，初始密碼：${res.password || '（未變更）'}`;
      renderAdminUsers();
    } catch (e) {
      toast(`新增失敗：${e.message}`, 4500);
    }
  };
}

if ($('btnLogout')) {
  $('btnLogout').onclick = async () => {
    await fetch(apiUrl('/api/auth/logout'), { method: 'POST', headers: authHeaders() }).catch(() => {});
    clearStoredToken();
    accountModal?.classList.remove('open');
    state.auth = { authenticated: false, enforced: true, user: null };
    applyAuthUi();
    showLoginOverlay('已安全登出');
  };
}

// 內建操作教學彈窗（首次登入自動顯示一次，並可隨時按右上 ❓ 重開）
const helpModal = $('helpModal');
const helpStorageKey = () => `sizai_wb_help_seen_v1:${state.auth?.user?.username || 'guest'}`;

function openHelpModal(tabName = 'review') {
  if (!helpModal) return;
  helpModal.querySelectorAll('.help-tab').forEach((t) => {
    t.classList.toggle('active', t.dataset.tab === tabName);
  });
  helpModal.querySelectorAll('.help-pane').forEach((p) => {
    p.classList.toggle('active', p.dataset.pane === tabName);
  });
  helpModal.classList.add('open');
}

function closeHelpModal() {
  if (!helpModal) return;
  if ($('chkHelpNoAuto')?.checked) {
    try { localStorage.setItem(helpStorageKey(), '1'); } catch {}
  }
  helpModal.classList.remove('open');
}

function maybeShowFirstRunHelp() {
  if (!helpModal || !state.auth?.authenticated) return;
  try {
    if (localStorage.getItem(helpStorageKey()) === '1') return;
  } catch {
    return;
  }
  openHelpModal('review');
}

if ($('btnOpenHelp')) {
  $('btnOpenHelp').onclick = () => {
    const map = { visual: 'review', media: 'media', audio: 'audio' };
    openHelpModal(map[state.activeGate] || 'review');
  };
}
if ($('btnCloseHelp')) $('btnCloseHelp').onclick = closeHelpModal;
if ($('btnHelpDone')) $('btnHelpDone').onclick = closeHelpModal;
if (helpModal) {
  helpModal.onclick = (e) => { if (e.target === helpModal) closeHelpModal(); };
  helpModal.querySelectorAll('.help-tab').forEach((tab) => {
    tab.onclick = () => openHelpModal(tab.dataset.tab);
  });
}

const btnAdvGates = $('btnAdvGates');
if (btnAdvGates) {
  btnAdvGates.onclick = () => {
    const box = $('advGateTabs');
    const open = box.style.display === 'none';
    box.style.display = open ? 'inline-flex' : 'none';
    btnAdvGates.textContent = open ? '🔧 進階手動微調 ▴' : '🔧 進階手動微調 ▾';
  };
}

const modal = $('settingsModal');
const openSettings = () => {
  if (!modal) return;
  $('cfgYtCookies').value = state.config?.youtube_cookies || '';
  $('cfgBiliCookies').value = state.config?.bilibili_cookies || '';
  $('cfgDefaultBgm').value = state.config?.default_bgm || '';
  renderCookieIndicator();
  modal.classList.add('open');
};
const closeSettings = () => modal?.classList.remove('open');
if ($('btnOpenSettings')) $('btnOpenSettings').onclick = openSettings;
if ($('btnCloseSettings')) $('btnCloseSettings').onclick = closeSettings;
if (modal) modal.onclick = (e) => { if (e.target === modal) closeSettings(); };

if ($('btnSaveSettings')) {
  $('btnSaveSettings').onclick = async () => {
    try {
      const data = await api('/api/config', {
        method: 'PUT',
        body: JSON.stringify({
          youtube_cookies: $('cfgYtCookies').value,
          bilibili_cookies: $('cfgBiliCookies').value,
          default_bgm: $('cfgDefaultBgm').value,
        }),
      });
      state.config = data.config;
      state.cookies = data.cookies;
      renderCookieIndicator();
      toast('⚙ 設定已儲存並完成 Cookie 檢測！');
    } catch (e) {
      toast(`儲存失敗：${e.message}`, 4000);
    }
  };
}

if ($('btnCheckCookies')) {
  $('btnCheckCookies').onclick = async () => {
    try {
      const data = await api('/api/config/check_cookies');
      state.cookies = data.cookies;
      renderCookieIndicator();
      toast(`YouTube: ${data.cookies.youtube.status} | Bilibili: ${data.cookies.bilibili.status}`);
    } catch (e) {
      toast(`檢測失敗：${e.message}`, 4000);
    }
  };
}

window.addEventListener('keydown', (e) => {
  if (e.code === 'Space' && !['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON'].includes(document.activeElement.tagName)) {
    e.preventDefault();
    if ($('gate-visual')?.classList.contains('active')) {
      const dv = $('draftVideo');
      if (dv && dv.src) { if (dv.paused) dv.play(); else dv.pause(); }
    } else if ($('gate-audio')?.classList.contains('active')) {
      $('btnPlay').click();
    }
  }
});

init().catch((e) => toast(`載入失敗：${e.message}`, 5000));
