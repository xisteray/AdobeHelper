/**
 * drive-api.js
 * Pure client-side Google Identity Services (OAuth 2.0) + Google Drive REST API v3 client.
 * - Zero backend servers, zero external storage, direct browser <-> user's own Google Drive.
 * - Reads & writes the exact same AdobeHelperVault structure used by the Windows desktop app:
 *   effects.json, my_works/, my_works_meta.json, textures/, references/, references_meta.json
 */
(function (global) {
  const DRIVE_API = 'https://www.googleapis.com/drive/v3';
  const UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3';

  let accessToken = null;
  let tokenExpiresAt = 0;
  let gisLoaded = false;

  const folderCache = {
    vaultId: null,
    subfolders: {}
  };

  function loadGisScript() {
    if (gisLoaded && global.google?.accounts?.oauth2) return Promise.resolve();
    return new Promise((resolve, reject) => {
      if (global.google?.accounts?.oauth2) {
        gisLoaded = true;
        resolve();
        return;
      }
      const script = document.createElement('script');
      script.src = 'https://accounts.google.com/gsi/client';
      script.async = true;
      script.defer = true;
      script.onload = () => {
        gisLoaded = true;
        resolve();
      };
      script.onerror = () => reject(new Error('無法載入 Google 登入服務（請確認目前有網路連線）'));
      document.head.appendChild(script);
    });
  }

  function isSignedIn() {
    return Boolean(accessToken && Date.now() < tokenExpiresAt - 15000);
  }

  function signOut() {
    if (accessToken && global.google?.accounts?.oauth2?.revoke) {
      try {
        global.google.accounts.oauth2.revoke(accessToken, () => {});
      } catch {
        // ignore
      }
    }
    accessToken = null;
    tokenExpiresAt = 0;
    folderCache.vaultId = null;
    folderCache.subfolders = {};
  }

  async function signIn(clientId, scopeMode = 'drive') {
    if (!clientId || !clientId.trim()) {
      throw new Error('請先在「設定」分頁填入您的 Google OAuth Client ID');
    }
    await loadGisScript();

    const scope =
      scopeMode === 'drive.file'
        ? 'https://www.googleapis.com/auth/drive.file'
        : 'https://www.googleapis.com/auth/drive';

    return new Promise((resolve, reject) => {
      const tokenClient = global.google.accounts.oauth2.initTokenClient({
        client_id: clientId.trim(),
        scope,
        callback: (resp) => {
          if (resp.error) {
            reject(new Error(resp.error_description || resp.error));
            return;
          }
          accessToken = resp.access_token;
          tokenExpiresAt = Date.now() + (Number(resp.expires_in) || 3500) * 1000;
          resolve(accessToken);
        }
      });
      tokenClient.requestAccessToken({ prompt: isSignedIn() ? '' : 'consent' });
    });
  }

  async function driveFetch(url, options = {}) {
    if (!isSignedIn()) {
      throw new Error('尚未登入 Google Drive 或登入已過期，請重新登入');
    }
    const headers = {
      ...(options.headers || {}),
      Authorization: `Bearer ${accessToken}`
    };
    const resp = await fetch(url, { ...options, headers });
    if (!resp.ok) {
      const txt = await resp.text().catch(() => '');
      throw new Error(`Google Drive API 錯誤 (${resp.status}): ${txt.slice(0, 140)}`);
    }
    return resp;
  }

  async function findFileByName(name, parentId = null, mimeType = null) {
    const safeName = String(name).replace(/'/g, "\\'");
    const clauses = [`name = '${safeName}'`, 'trashed = false'];
    if (parentId) clauses.push(`'${parentId}' in parents`);
    if (mimeType) clauses.push(`mimeType = '${mimeType}'`);
    const q = encodeURIComponent(clauses.join(' and '));
    const url = `${DRIVE_API}/files?q=${q}&fields=files(id,name,mimeType,modifiedTime,size)&pageSize=10`;
    const resp = await driveFetch(url);
    const data = await resp.json();
    return (data.files && data.files[0]) || null;
  }

  async function createFolder(name, parentId = null) {
    const metadata = {
      name,
      mimeType: 'application/vnd.google-apps.folder',
      ...(parentId ? { parents: [parentId] } : {})
    };
    const resp = await driveFetch(`${DRIVE_API}/files?fields=id,name`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(metadata)
    });
    return resp.json();
  }

  async function ensureVaultFolders(vaultFolderName = 'AdobeHelperVault') {
    if (!folderCache.vaultId) {
      let vault = await findFileByName(
        vaultFolderName,
        null,
        'application/vnd.google-apps.folder'
      );
      if (!vault) {
        vault = await createFolder(vaultFolderName, null);
      }
      folderCache.vaultId = vault.id;
    }

    const needed = ['my_works', 'textures', 'references'];
    for (const sub of needed) {
      if (!folderCache.subfolders[sub]) {
        let f = await findFileByName(
          sub,
          folderCache.vaultId,
          'application/vnd.google-apps.folder'
        );
        if (!f) {
          f = await createFolder(sub, folderCache.vaultId);
        }
        folderCache.subfolders[sub] = f.id;
      }
    }

    return {
      vaultId: folderCache.vaultId,
      ...folderCache.subfolders
    };
  }

  async function listFolderMedia(folderId) {
    const q = encodeURIComponent(`'${folderId}' in parents and trashed = false and mimeType != 'application/vnd.google-apps.folder'`);
    const url = `${DRIVE_API}/files?q=${q}&fields=files(id,name,mimeType,modifiedTime,createdTime,size)&orderBy=modifiedTime desc&pageSize=200`;
    const resp = await driveFetch(url);
    const data = await resp.json();
    return (data.files || []).filter((f) => {
      const n = (f.name || '').toLowerCase();
      return /\.(png|jpe?g|webp|gif|bmp|mp4|webm|mov)$/.test(n);
    });
  }

  async function readJsonFile(filename, parentId, fallback) {
    const file = await findFileByName(filename, parentId);
    if (!file) return { fileId: null, data: fallback };
    const resp = await driveFetch(`${DRIVE_API}/files/${file.id}?alt=media`);
    try {
      const data = await resp.json();
      return { fileId: file.id, data };
    } catch {
      return { fileId: file.id, data: fallback };
    }
  }

  async function writeJsonFile(filename, parentId, jsonObj, existingFileId = null) {
    const content = JSON.stringify(jsonObj, null, 2);
    if (existingFileId) {
      const resp = await driveFetch(`${UPLOAD_API}/files/${existingFileId}?uploadType=media`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json; charset=UTF-8' },
        body: content
      });
      return resp.json();
    }

    const found = await findFileByName(filename, parentId);
    if (found) {
      const resp = await driveFetch(`${UPLOAD_API}/files/${found.id}?uploadType=media`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json; charset=UTF-8' },
        body: content
      });
      return resp.json();
    }

    const blob = new Blob([content], { type: 'application/json' });
    return uploadBlobFile(filename, blob, parentId, 'application/json');
  }

  async function uploadBlobFile(filename, blob, parentId, mimeType) {
    const metadata = {
      name: filename,
      parents: [parentId]
    };
    const form = new FormData();
    form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
    form.append('file', blob, filename);

    const resp = await driveFetch(
      `${UPLOAD_API}/files?uploadType=multipart&fields=id,name,mimeType,modifiedTime,size`,
      {
        method: 'POST',
        body: form
      }
    );
    return resp.json();
  }

  async function downloadMediaBlob(fileId) {
    const resp = await driveFetch(`${DRIVE_API}/files/${fileId}?alt=media`);
    return resp.blob();
  }

  global.DriveVaultAPI = {
    isSignedIn,
    signIn,
    signOut,
    ensureVaultFolders,
    listFolderMedia,
    readJsonFile,
    writeJsonFile,
    uploadBlobFile,
    downloadMediaBlob
  };
})(window);
