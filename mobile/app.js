/**
 * app.js — AdobeHelper Mobile PWA Controller
 * Pure frontend, 100% private Google Drive sync + IndexedDB offline cache.
 */
(function () {
  const DB = window.MobileDB;
  const Drive = window.DriveVaultAPI;
  const Tex = window.MobileTextureProcessor;

  const DEFAULT_REF_CATS = [
    '未分類', '人物與姿勢', '海報與排版', '字體設計',
    '配色參考', '光影氛圍', '背景與建築', '插畫與筆觸', '產品與咖啡'
  ];

  const state = {
    page: 'works',
    folders: null,
    jsonFileIds: {
      effects: null,
      worksMeta: null,
      refsMeta: null
    },
    effects: [],
    works: [],
    worksMeta: { categories: [], items: {} },
    textures: [],
    refs: [],
    refsMeta: { categories: [], items: {} },

    filters: {
      worksQuery: '',
      worksCat: 'All',
      refsCat: 'All',
      effectsQuery: '',
      effectsSw: 'All'
    },

    // Active texture camera photo
    texImg: null,
    texProcessedCanvas: null,

    // Active reference upload file
    pendingRefFile: null,

    // In-memory ObjectURL cache for blobs
    objectUrls: new Map()
  };

  function $(id) {
    return document.getElementById(id);
  }

  function escapeHtml(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 2600);
  }

  function openModal(id) {
    $(id).classList.remove('hidden');
  }

  function closeModal(id) {
    if (id === 'modal-viewer') {
      const v = $('viewer-video');
      try { v.pause(); } catch {}
    }
    $(id).classList.add('hidden');
  }

  function isVideoName(name) {
    return /\.(mp4|webm|mov)$/i.test(name || '');
  }

  function isGifName(name) {
    return /\.gif$/i.test(name || '');
  }

  function formatDateYMD(isoOrMs) {
    const d = new Date(isoOrMs || Date.now());
    if (isNaN(d.getTime())) return '';
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function formatMonthLabel(ymd) {
    const m = String(ymd || '').match(/^(\d{4})-(\d{2})/);
    return m ? `${m[1]} 年 ${parseInt(m[2], 10)} 月` : '未記錄日期';
  }

  /* ==================== SETTINGS STORAGE ==================== */

  const DEFAULT_CLIENT_ID = '493269724170-r8n41qttdbspb8o1ugrdnvipio7rsqjj.apps.googleusercontent.com';

  function loadSettings() {
    $('cfg-client-id').value = localStorage.getItem('ah_client_id') || DEFAULT_CLIENT_ID;
    $('cfg-vault-name').value = localStorage.getItem('ah_vault_name') || 'AdobeHelperVault';
    $('cfg-scope').value = localStorage.getItem('ah_scope') || 'drive';
  }

  function saveSettings() {
    localStorage.setItem('ah_client_id', $('cfg-client-id').value.trim());
    localStorage.setItem('ah_vault_name', $('cfg-vault-name').value.trim() || 'AdobeHelperVault');
    localStorage.setItem('ah_scope', $('cfg-scope').value);
  }

  function setSyncStatus(text, online = false) {
    const el = $('sync-status');
    el.textContent = text;
    el.classList.toggle('online', online);
  }

  /* ==================== OFFLINE CACHE & BLOB LOADING ==================== */

  async function loadCachedState() {
    state.effects = (await DB.getKV('effects', [])) || [];
    state.works = (await DB.getKV('works_list', [])) || [];
    state.worksMeta = (await DB.getKV('works_meta', { categories: [], items: {} })) || { categories: [], items: {} };
    state.textures = (await DB.getKV('textures_list', [])) || [];
    state.refs = (await DB.getKV('refs_list', [])) || [];
    state.refsMeta = (await DB.getKV('refs_meta', { categories: [], items: {} })) || { categories: [], items: {} };

    const lastSync = await DB.getKV('last_sync', '');
    if (lastSync) {
      setSyncStatus(`離線快取（上次同步：${lastSync}）`, false);
    }

    renderAll();
    updateCacheStatsUI();
  }

  async function updateCacheStatsUI() {
    const stats = await DB.getCacheStats();
    $('cache-stats').textContent = `目前本機已離線快取 ${stats.count} 個媒體檔案（約 ${stats.totalMB} MB）`;
  }

  async function resolveMediaUrl(fileId) {
    if (state.objectUrls.has(fileId)) {
      return state.objectUrls.get(fileId);
    }
    let blob = await DB.getBlob(fileId);
    if (!blob && Drive.isSignedIn()) {
      try {
        blob = await Drive.downloadMediaBlob(fileId);
        await DB.setBlob(fileId, blob);
        updateCacheStatsUI();
      } catch {
        return null;
      }
    }
    if (!blob) return null;
    const url = URL.createObjectURL(blob);
    state.objectUrls.set(fileId, url);
    return url;
  }

  /* ==================== GOOGLE DRIVE FULL SYNC ==================== */

  async function syncFromGoogleDrive() {
    if (!Drive.isSignedIn()) {
      showToast('請先在「設定」登入 Google Drive');
      switchPage('settings');
      return;
    }

    const vaultName = $('cfg-vault-name').value.trim() || 'AdobeHelperVault';
    setSyncStatus('正在同步 Google Drive...', false);

    try {
      const folders = await Drive.ensureVaultFolders(vaultName);
      state.folders = folders;

      const [efRes, wmRes, rmRes, worksFiles, texFiles, refFiles] = await Promise.all([
        Drive.readJsonFile('effects.json', folders.vaultId, []),
        Drive.readJsonFile('my_works_meta.json', folders.vaultId, { categories: [], items: {} }),
        Drive.readJsonFile('references_meta.json', folders.vaultId, { categories: [], items: {} }),
        Drive.listFolderMedia(folders.my_works),
        Drive.listFolderMedia(folders.textures),
        Drive.listFolderMedia(folders.references)
      ]);

      state.jsonFileIds.effects = efRes.fileId;
      state.jsonFileIds.worksMeta = wmRes.fileId;
      state.jsonFileIds.refsMeta = rmRes.fileId;

      state.effects = Array.isArray(efRes.data) ? efRes.data : [];
      state.worksMeta = wmRes.data || { categories: [], items: {} };
      state.refsMeta = rmRes.data || { categories: [], items: {} };
      state.works = worksFiles;
      state.textures = texFiles;
      state.refs = refFiles;

      const nowStr = new Date().toLocaleTimeString('zh-Hant', { hour: '2-digit', minute: '2-digit' });
      await Promise.all([
        DB.setKV('effects', state.effects),
        DB.setKV('works_meta', state.worksMeta),
        DB.setKV('refs_meta', state.refsMeta),
        DB.setKV('works_list', state.works),
        DB.setKV('textures_list', state.textures),
        DB.setKV('refs_list', state.refs),
        DB.setKV('last_sync', nowStr)
      ]);

      setSyncStatus(`已同步 ${vaultName}（${nowStr}）`, true);
      $('btn-google-logout').classList.remove('hidden');
      renderAll();
      showToast('同步完成！');
    } catch (err) {
      setSyncStatus('同步失敗（使用離線快取）', false);
      showToast(err.message);
    }
  }

  /* ==================== TAB RENDERERS ==================== */

  function renderAll() {
    renderWorks();
    renderTextures();
    renderReferences();
    renderEffects();
  }

  function hydrateMediaThumb(container, fileId, filename) {
    const isVid = isVideoName(filename);
    resolveMediaUrl(fileId).then((url) => {
      if (!url) return;
      container.innerHTML = isVid
        ? `<video muted loop playsinline preload="metadata" src="${url}#t=0.1"></video><span class="badge-tl">VIDEO</span>`
        : `<img src="${url}" alt="${escapeHtml(filename)}" loading="lazy" />${isGifName(filename) ? '<span class="badge-tl">GIF</span>' : ''}`;
    });
  }

  /* ---- TAB 1: MY WORKS ---- */
  function renderWorks() {
    const chipsWrap = $('works-cat-chips');
    const itemsMeta = state.worksMeta.items || {};
    const enriched = state.works.map((f) => {
      const m = itemsMeta[f.name] || {};
      return {
        ...f,
        title: m.title || f.name.replace(/\.[^.]+$/, ''),
        createdDate: m.createdDate || formatDateYMD(f.createdTime || f.modifiedTime),
        category: m.category || '未分類',
        notes: m.notes || ''
      };
    });

    const catSet = new Set(['未分類', ...(state.worksMeta.categories || []).map((c) => c.name)]);
    enriched.forEach((w) => catSet.add(w.category));

    chipsWrap.innerHTML = '';
    const allChip = document.createElement('button');
    allChip.className = 'chip' + (state.filters.worksCat === 'All' ? ' active' : '');
    allChip.textContent = `全部 (${enriched.length})`;
    allChip.addEventListener('click', () => {
      state.filters.worksCat = 'All';
      renderWorks();
    });
    chipsWrap.appendChild(allChip);

    for (const c of catSet) {
      const cnt = enriched.filter((x) => x.category === c).length;
      if (cnt === 0 && c !== '未分類') continue;
      const btn = document.createElement('button');
      btn.className = 'chip' + (state.filters.worksCat === c ? ' active' : '');
      btn.textContent = `${c} (${cnt})`;
      btn.addEventListener('click', () => {
        state.filters.worksCat = c;
        renderWorks();
      });
      chipsWrap.appendChild(btn);
    }

    const q = state.filters.worksQuery.trim().toLowerCase();
    const filtered = enriched
      .filter((w) => {
        if (state.filters.worksCat !== 'All' && w.category !== state.filters.worksCat) return false;
        if (q) {
          const hay = [w.title, w.name, w.category, w.notes, w.createdDate].join(' ').toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => (b.createdDate || '').localeCompare(a.createdDate || ''));

    const container = $('works-container');
    if (!filtered.length) {
      container.innerHTML = `
        <div class="empty-box">
          尚無作品資料<br/>請到「⚙ 設定」登入您的 Google Drive 同步 <code>AdobeHelperVault/my_works</code>
        </div>
      `;
      return;
    }

    // Group by Year / Month timeline
    const groups = new Map();
    for (const w of filtered) {
      const label = formatMonthLabel(w.createdDate);
      if (!groups.has(label)) groups.set(label, []);
      groups.get(label).push(w);
    }

    container.innerHTML = '';
    for (const [monthLabel, list] of groups.entries()) {
      const sec = document.createElement('div');
      sec.className = 'month-group';
      sec.innerHTML = `
        <div class="month-title">
          <span>${escapeHtml(monthLabel)}</span>
          <span>${list.length} 件</span>
        </div>
        <div class="media-grid"></div>
      `;
      const grid = sec.querySelector('.media-grid');
      for (const w of list) {
        const card = document.createElement('div');
        card.className = 'media-card';
        card.innerHTML = `
          <div class="media-thumb-wrap"><span class="media-placeholder">載入中...</span></div>
          <div class="media-info">
            <div class="media-title">${escapeHtml(w.title)}</div>
            <div class="media-meta">
              <span>${escapeHtml(w.category)}</span>
              <span>${escapeHtml(w.createdDate)}</span>
            </div>
          </div>
        `;
        hydrateMediaThumb(card.querySelector('.media-thumb-wrap'), w.id, w.name);
        card.addEventListener('click', () =>
          openFullscreenViewer({
            fileId: w.id,
            filename: w.name,
            title: w.title,
            sub: `${w.category} ｜ ${w.createdDate}`,
            notes: w.notes
          })
        );
        grid.appendChild(card);
      }
      container.appendChild(sec);
    }
  }

  /* ---- TAB 2: TEXTURES ---- */
  function renderTextures() {
    const grid = $('textures-grid');
    if (!state.textures.length) {
      grid.innerHTML = `
        <div class="empty-box" style="grid-column: 1 / -1;">
          尚無雲端紋理<br/>點擊上方「📷 拍照新增紋理」，拍下紙張或牆面即可馬上轉無縫紋理！
        </div>
      `;
      return;
    }
    grid.innerHTML = '';
    for (const t of state.textures) {
      const card = document.createElement('div');
      card.className = 'media-card';
      card.innerHTML = `
        <div class="media-thumb-wrap"><span class="media-placeholder">載入中...</span></div>
        <div class="media-info">
          <div class="media-title">${escapeHtml(t.name.replace(/\.[^.]+$/, ''))}</div>
        </div>
      `;
      hydrateMediaThumb(card.querySelector('.media-thumb-wrap'), t.id, t.name);
      card.addEventListener('click', () =>
        openFullscreenViewer({
          fileId: t.id,
          filename: t.name,
          title: t.name,
          sub: 'textures/',
          notes: ''
        })
      );
      grid.appendChild(card);
    }
  }

  /* ---- TAB 3: REFERENCES ---- */
  function renderReferences() {
    const chipsWrap = $('refs-cat-chips');
    const itemsMeta = state.refsMeta.items || {};
    const enriched = state.refs.map((f) => {
      const m = itemsMeta[f.name] || {};
      return {
        ...f,
        category: m.category || '未分類',
        author: m.author || '',
        notes: m.notes || ''
      };
    });

    const catNames = (state.refsMeta.categories || []).length
      ? state.refsMeta.categories.map((c) => c.name)
      : DEFAULT_REF_CATS;

    // Populate upload category dropdown
    const upSel = $('ref-up-cat');
    upSel.innerHTML = '';
    for (const c of catNames) {
      const opt = document.createElement('option');
      opt.value = c;
      opt.textContent = c;
      upSel.appendChild(opt);
    }

    chipsWrap.innerHTML = '';
    const allBtn = document.createElement('button');
    allBtn.className = 'chip' + (state.filters.refsCat === 'All' ? ' active' : '');
    allBtn.textContent = `全部 (${enriched.length})`;
    allBtn.addEventListener('click', () => {
      state.filters.refsCat = 'All';
      renderReferences();
    });
    chipsWrap.appendChild(allBtn);

    for (const c of catNames) {
      const cnt = enriched.filter((x) => x.category === c).length;
      if (cnt === 0 && c !== '未分類') continue;
      const btn = document.createElement('button');
      btn.className = 'chip' + (state.filters.refsCat === c ? ' active' : '');
      btn.textContent = `${c} (${cnt})`;
      btn.addEventListener('click', () => {
        state.filters.refsCat = c;
        renderReferences();
      });
      chipsWrap.appendChild(btn);
    }

    const filtered = enriched.filter(
      (r) => state.filters.refsCat === 'All' || r.category === state.filters.refsCat
    );

    const grid = $('refs-grid');
    if (!filtered.length) {
      grid.innerHTML = `
        <div class="empty-box" style="grid-column: 1 / -1;">
          此分類尚無參考圖<br/>可點擊上方「📷 拍照新增參考圖」隨時收集靈感
        </div>
      `;
      return;
    }

    grid.innerHTML = '';
    for (const r of filtered) {
      const card = document.createElement('div');
      card.className = 'media-card';
      card.innerHTML = `
        <div class="media-thumb-wrap">
          <span class="media-placeholder">載入中...</span>
          ${r.author ? `<span class="badge-br">© ${escapeHtml(r.author)}</span>` : ''}
        </div>
        <div class="media-info">
          <div class="media-title">${escapeHtml(r.name.replace(/\.[^.]+$/, ''))}</div>
          <div class="media-meta"><span>${escapeHtml(r.category)}</span></div>
        </div>
      `;
      hydrateMediaThumb(card.querySelector('.media-thumb-wrap'), r.id, r.name);
      card.addEventListener('click', () =>
        openFullscreenViewer({
          fileId: r.id,
          filename: r.name,
          title: r.name,
          sub: `${r.category}${r.author ? ` ｜ © ${r.author}` : ''}`,
          notes: r.notes
        })
      );
      grid.appendChild(card);
    }
  }

  /* ---- TAB 4: EFFECTS LITE ---- */
  function renderEffects() {
    const list = $('effects-list');
    const q = state.filters.effectsQuery.trim().toLowerCase();
    const sw = state.filters.effectsSw;

    const filtered = state.effects.filter((ef) => {
      if (sw !== 'All') {
        const s = (ef.software || '').toLowerCase();
        if (sw === '實用網站') {
          if (!s.includes('網站')) return false;
        } else if (!s.includes(sw.toLowerCase()) && s !== 'both') {
          return false;
        }
      }
      if (q) {
        const hay = [ef.name, ef.category, ef.path, ef.settings, ef.params, ef.tips]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (!filtered.length) {
      list.innerHTML = `
        <div class="empty-box">
          尚無效果清單<br/>請至「⚙ 設定」同步 Google Drive 內的 <code>effects.json</code>，或點右上角「+ 靈感」新增
        </div>
      `;
      return;
    }

    list.innerHTML = '';
    for (const ef of filtered) {
      const s = (ef.software || '').toLowerCase();
      const swClass = s.includes('網站') ? 'sw-web' : s.includes('illustrator') ? 'sw-ai' : 'sw-ps';
      const swLabel = s.includes('網站') ? '網站' : s.includes('illustrator') ? 'AI' : 'PS';
      const settingsText = ef.settings || ef.params || '';

      const card = document.createElement('article');
      card.className = 'effect-card';
      card.innerHTML = `
        <div class="ef-head">
          <span class="sw-pill ${swClass}">${swLabel}</span>
          <span class="ef-name">${escapeHtml(ef.name)}</span>
        </div>
        ${ef.path ? `<div class="ef-path">${escapeHtml(ef.path)}</div>` : ''}
        ${settingsText ? `<div class="ef-settings">${escapeHtml(settingsText)}</div>` : ''}
        ${ef.tips ? `<div class="ef-tips">${escapeHtml(ef.tips)}</div>` : ''}
      `;
      list.appendChild(card);
    }
  }

  /* ==================== FULLSCREEN VIEWER ==================== */

  async function openFullscreenViewer({ fileId, filename, title, sub, notes }) {
    $('viewer-title').textContent = title || filename;
    $('viewer-sub').textContent = sub || '';
    const notesEl = $('viewer-notes');
    if (notes) {
      notesEl.textContent = notes;
      notesEl.classList.remove('hidden');
    } else {
      notesEl.classList.add('hidden');
    }

    const img = $('viewer-img');
    const vid = $('viewer-video');
    img.classList.add('hidden');
    vid.classList.add('hidden');
    openModal('modal-viewer');

    const url = await resolveMediaUrl(fileId);
    if (!url) {
      showToast('此檔案尚未下載快取，請連線同步後檢視');
      return;
    }

    if (isVideoName(filename)) {
      vid.src = url;
      vid.classList.remove('hidden');
    } else {
      img.src = url;
      img.classList.remove('hidden');
    }
  }

  /* ==================== CAMERA TO TEXTURE FLOW ==================== */

  function handleTextureFilePicked(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        state.texImg = img;
        const d = formatDateYMD(Date.now()).replace(/-/g, '');
        $('mob-tex-name').value = `tex_${d}_${Math.floor(Math.random() * 90 + 10)}`;
        openModal('modal-texture');
        updateMobileTexturePreview();
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  }

  function getMobileTexOptions() {
    return {
      grayscale: $('mob-opt-gray').checked,
      contrast: 50,
      evenLight: $('mob-opt-light').checked,
      seamless: $('mob-opt-seamless').checked
    };
  }

  function updateMobileTexturePreview() {
    if (!state.texImg) return;
    const processed = Tex.processMobileTexture(state.texImg, getMobileTexOptions(), 420);
    state.texProcessedCanvas = processed;
    Tex.renderPreview(processed, $('mob-tex-canvas'), $('mob-opt-tile2x2').checked);
  }

  /* ==================== CAMERA TO REFERENCE FLOW ==================== */

  function handleRefFilePicked(file) {
    if (!file) return;
    state.pendingRefFile = file;
    const url = URL.createObjectURL(file);
    $('ref-upload-preview').src = url;
    $('ref-up-author').value = '';
    $('ref-up-note').value = '';
    openModal('modal-ref-upload');
  }

  /* ==================== NAVIGATION & EVENT BINDINGS ==================== */

  function switchPage(pageName) {
    state.page = pageName;
    document.querySelectorAll('.page').forEach((p) => p.classList.toggle('active', p.id === `page-${pageName}`));
    document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.page === pageName));
  }

  function bindEvents() {
    // Bottom nav
    document.querySelectorAll('.nav-btn').forEach((btn) => {
      btn.addEventListener('click', () => switchPage(btn.dataset.page));
    });

    // Modal closes
    document.querySelectorAll('[data-close]').forEach((btn) => {
      btn.addEventListener('click', () => closeModal(btn.dataset.close));
    });

    // Top sync button
    $('btn-top-sync').addEventListener('click', syncFromGoogleDrive);

    // Works search
    $('works-search').addEventListener('input', (e) => {
      state.filters.worksQuery = e.target.value;
      renderWorks();
    });

    // Texture camera & album inputs
    $('input-tex-camera').addEventListener('change', (e) => {
      handleTextureFilePicked(e.target.files[0]);
      e.target.value = '';
    });
    $('input-tex-album').addEventListener('change', (e) => {
      handleTextureFilePicked(e.target.files[0]);
      e.target.value = '';
    });

    ['mob-opt-gray', 'mob-opt-light', 'mob-opt-seamless', 'mob-opt-tile2x2'].forEach((id) => {
      $(id).addEventListener('change', updateMobileTexturePreview);
    });

    $('btn-mob-tex-download').addEventListener('click', () => {
      if (!state.texImg) return;
      const full = Tex.processMobileTexture(state.texImg, getMobileTexOptions(), 1600);
      const a = document.createElement('a');
      a.href = full.toDataURL('image/png');
      a.download = `${$('mob-tex-name').value.trim() || 'texture'}.png`;
      a.click();
      showToast('已儲存紋理圖至手機');
    });

    $('btn-mob-tex-upload').addEventListener('click', async () => {
      if (!state.texImg) return;
      if (!Drive.isSignedIn() || !state.folders) {
        showToast('請先到「設定」登入 Google Drive');
        return;
      }
      const btn = $('btn-mob-tex-upload');
      btn.disabled = true;
      btn.textContent = '處理並上傳中...';
      try {
        const full = Tex.processMobileTexture(state.texImg, getMobileTexOptions(), 1600);
        const blob = await new Promise((res) => full.toBlob(res, 'image/png'));
        const filename = `${$('mob-tex-name').value.trim() || 'texture'}.png`;
        await Drive.uploadBlobFile(filename, blob, state.folders.textures, 'image/png');
        closeModal('modal-texture');
        showToast(`已上傳至 textures/${filename}`);
        await syncFromGoogleDrive();
      } catch (err) {
        showToast(`上傳失敗：${err.message}`);
      } finally {
        btn.disabled = false;
        btn.textContent = '上傳至 textures/';
      }
    });

    // Reference camera & album inputs
    $('input-ref-camera').addEventListener('change', (e) => {
      handleRefFilePicked(e.target.files[0]);
      e.target.value = '';
    });
    $('input-ref-album').addEventListener('change', (e) => {
      handleRefFilePicked(e.target.files[0]);
      e.target.value = '';
    });

    $('btn-ref-upload-submit').addEventListener('click', async () => {
      const file = state.pendingRefFile;
      if (!file) return;
      if (!Drive.isSignedIn() || !state.folders) {
        showToast('請先到「設定」登入 Google Drive');
        return;
      }
      const btn = $('btn-ref-upload-submit');
      btn.disabled = true;
      btn.textContent = '上傳中...';
      try {
        const extMatch = (file.name || '').match(/(\.[^.]+)$/);
        const ext = extMatch ? extMatch[1].toLowerCase() : '.jpg';
        const filename = `mobile_ref_${Date.now()}${ext}`;
        await Drive.uploadBlobFile(filename, file, state.folders.references, file.type || 'image/jpeg');

        // Update references_meta.json
        const nextMeta = {
          autoClassify: Boolean(state.refsMeta.autoClassify),
          categories: state.refsMeta.categories?.length
            ? state.refsMeta.categories
            : DEFAULT_REF_CATS.map((name) => ({ name, system: name === '未分類' })),
          items: { ...(state.refsMeta.items || {}) }
        };
        nextMeta.items[filename] = {
          category: $('ref-up-cat').value || '未分類',
          author: $('ref-up-author').value.trim(),
          notes: $('ref-up-note').value.trim(),
          tags: [],
          classifiedBy: 'manual'
        };
        await Drive.writeJsonFile(
          'references_meta.json',
          state.folders.vaultId,
          nextMeta,
          state.jsonFileIds.refsMeta
        );

        closeModal('modal-ref-upload');
        showToast('已上傳參考圖並同步分類！');
        await syncFromGoogleDrive();
      } catch (err) {
        showToast(`上傳失敗：${err.message}`);
      } finally {
        btn.disabled = false;
        btn.textContent = '上傳至 references/ 並同步';
      }
    });

    // Effects search, filter & add idea
    $('effects-search').addEventListener('input', (e) => {
      state.filters.effectsQuery = e.target.value;
      renderEffects();
    });

    $('effects-sw-chips').addEventListener('click', (e) => {
      const btn = e.target.closest('.chip');
      if (!btn) return;
      state.filters.effectsSw = btn.dataset.sw;
      document.querySelectorAll('#effects-sw-chips .chip').forEach((c) => c.classList.toggle('active', c === btn));
      renderEffects();
    });

    $('btn-add-effect-mobile').addEventListener('click', () => {
      $('form-add-effect').reset();
      openModal('modal-add-effect');
    });

    $('form-add-effect').addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = $('me-name').value.trim();
      if (!name) return;
      const newItem = {
        id: `mob-${Date.now().toString(36)}`,
        software: $('me-sw').value,
        category: '手機靈感筆記',
        name,
        path: $('me-path').value.trim(),
        settings: $('me-settings').value.trim(),
        blendMode: '正常 (Normal)',
        tips: $('me-tips').value.trim()
      };

      state.effects.unshift(newItem);
      await DB.setKV('effects', state.effects);
      renderEffects();
      closeModal('modal-add-effect');

      if (Drive.isSignedIn() && state.folders) {
        try {
          await Drive.writeJsonFile('effects.json', state.folders.vaultId, state.effects, state.jsonFileIds.effects);
          showToast('已儲存並同步至 Google Drive effects.json');
        } catch (err) {
          showToast(`已存本機，雲端同步失敗：${err.message}`);
        }
      } else {
        showToast('已儲存至本機快取（登入 Google Drive 後可同步回電腦）');
      }
    });

    // Settings: Google Login / Logout / Cache
    $('btn-google-login').addEventListener('click', async () => {
      saveSettings();
      const clientId = $('cfg-client-id').value.trim();
      const scopeMode = $('cfg-scope').value;
      try {
        await Drive.signIn(clientId, scopeMode);
        await syncFromGoogleDrive();
      } catch (err) {
        showToast(err.message);
      }
    });

    $('btn-google-logout').addEventListener('click', () => {
      Drive.signOut();
      $('btn-google-logout').classList.add('hidden');
      setSyncStatus('已登出（可繼續離線瀏覽快取）', false);
      showToast('已登出 Google 帳號');
    });

    $('btn-cache-works').addEventListener('click', async () => {
      if (!Drive.isSignedIn()) {
        showToast('請先登入 Google Drive 再下載離線快取');
        return;
      }
      if (!state.works.length) {
        showToast('作品集目前為空');
        return;
      }
      showToast(`開始下載 ${state.works.length} 件作品供離線展示...`);
      let ok = 0;
      for (const w of state.works) {
        const url = await resolveMediaUrl(w.id);
        if (url) ok += 1;
      }
      await updateCacheStatsUI();
      showToast(`已完成 ${ok} 件作品離線快取！`);
    });

    $('btn-clear-cache').addEventListener('click', async () => {
      if (!confirm('確定要清除手機本機的圖片離線快取嗎？（不會影響 Google Drive 上的檔案）')) return;
      await DB.clearBlobs();
      state.objectUrls.forEach((u) => URL.revokeObjectURL(u));
      state.objectUrls.clear();
      await updateCacheStatsUI();
      showToast('已清除離線快取');
    });
  }

  async function init() {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
    loadSettings();
    bindEvents();
    await loadCachedState();
  }

  document.addEventListener('DOMContentLoaded', init);
})();
