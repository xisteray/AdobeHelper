/**
 * db.js
 * Pure local IndexedDB offline cache for AdobeHelper Mobile PWA.
 * Caches effects.json, works/references metadata, and downloaded media Blobs
 * so users can browse their portfolio and effects offline anytime.
 */
(function (global) {
  const DB_NAME = 'AdobeHelperMobileDB';
  const DB_VERSION = 1;
  let dbPromise = null;

  function openDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('kv')) {
          db.createObjectStore('kv');
        }
        if (!db.objectStoreNames.contains('blobs')) {
          db.createObjectStore('blobs');
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return dbPromise;
  }

  async function setKV(key, value) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('kv', 'readwrite');
      tx.objectStore('kv').put(value, key);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error);
    });
  }

  async function getKV(key, fallback = null) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('kv', 'readonly');
      const req = tx.objectStore('kv').get(key);
      req.onsuccess = () => resolve(req.result !== undefined ? req.result : fallback);
      req.onerror = () => reject(req.error);
    });
  }

  async function setBlob(fileId, blob) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('blobs', 'readwrite');
      tx.objectStore('blobs').put(blob, fileId);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error);
    });
  }

  async function getBlob(fileId) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('blobs', 'readonly');
      const req = tx.objectStore('blobs').get(fileId);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  }

  async function getCacheStats() {
    const db = await openDb();
    return new Promise((resolve) => {
      const tx = db.transaction('blobs', 'readonly');
      const req = tx.objectStore('blobs').getAll();
      req.onsuccess = () => {
        const blobs = req.result || [];
        const totalBytes = blobs.reduce((acc, b) => acc + (b?.size || 0), 0);
        resolve({ count: blobs.length, totalMB: +(totalBytes / (1024 * 1024)).toFixed(1) });
      };
      req.onerror = () => resolve({ count: 0, totalMB: 0 });
    });
  }

  async function clearBlobs() {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('blobs', 'readwrite');
      tx.objectStore('blobs').clear();
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error);
    });
  }

  global.MobileDB = {
    setKV,
    getKV,
    setBlob,
    getBlob,
    getCacheStats,
    clearBlobs
  };
})(window);
