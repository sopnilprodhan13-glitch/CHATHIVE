/* ==========================================================================
   ChatHive Backend & Live Sync Configuration
   - Firebase v10+ Modular CDN (Auth, Firestore, Realtime Database)
   - Cloudflare R2 Multipart Upload Config
   - WebRTC STUN / TURN Config
   - Cross-Tab BroadcastChannel + Local Persistence (when Firebase not yet linked)
   ========================================================================== */

const CLOUD_OVERRIDE_KEY = 'chathive_cloud_config_v1';
const LOCAL_DB_KEY = 'chathive_local_db_v2';

export const DEFAULT_FIREBASE_CONFIG = {
  apiKey: 'YOUR_FIREBASE_API_KEY',
  authDomain: 'YOUR_PROJECT_ID.firebaseapp.com',
  databaseURL: 'https://YOUR_PROJECT_ID-default-rtdb.firebaseio.com',
  projectId: 'YOUR_PROJECT_ID',
  storageBucket: 'YOUR_PROJECT_ID.appspot.com',
  messagingSenderId: 'YOUR_SENDER_ID',
  appId: 'YOUR_APP_ID'
};

export const DEFAULT_R2_CONFIG = {
  enabled: false,
  workerBaseUrl: 'https://chathive-r2-worker.your-subdomain.workers.dev',
  publicBucketUrl: 'https://files.yourdomain.com',
  multipartChunkSize: 5 * 1024 * 1024
};

export const DEFAULT_PUSH_SERVER_CONFIG = {
  enabled: true,
  serverUrl:
    typeof window !== 'undefined' &&
    (window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost')
      ? 'http://127.0.0.1:4000'
      : ''
};

export const WEBRTC_ICE_CONFIG = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' }
  ]
};

export function getCloudOverrides() {
  try {
    const raw = localStorage.getItem(CLOUD_OVERRIDE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

export function saveCloudOverrides(overrides) {
  localStorage.setItem(CLOUD_OVERRIDE_KEY, JSON.stringify(overrides));
  cachedServices = null;
}

export function getActiveFirebaseConfig() {
  const overrides = getCloudOverrides();
  return { ...DEFAULT_FIREBASE_CONFIG, ...(overrides.firebase || {}) };
}

export function getActiveR2Config() {
  const overrides = getCloudOverrides();
  return { ...DEFAULT_R2_CONFIG, ...(overrides.r2 || {}) };
}

export function getActivePushServerConfig() {
  const overrides = getCloudOverrides();
  return { ...DEFAULT_PUSH_SERVER_CONFIG, ...(overrides.push || {}) };
}

export function isFirebaseConfigured() {
  const cfg = getActiveFirebaseConfig();
  return (
    Boolean(cfg.apiKey) &&
    !cfg.apiKey.startsWith('YOUR_') &&
    Boolean(cfg.projectId) &&
    !cfg.projectId.startsWith('YOUR_')
  );
}

let cachedServices = null;

/**
 * Loads Firebase v10+ Modular SDK when valid credentials are present,
 * otherwise uses Local Live Sync (localStorage + BroadcastChannel).
 */
export async function getBackendServices() {
  if (cachedServices) return cachedServices;

  if (!isFirebaseConfigured()) {
    cachedServices = { mode: 'local', app: null, auth: null, db: null, rtdb: null, sdk: null };
    return cachedServices;
  }

  const cfg = getActiveFirebaseConfig();
  const base = 'https://www.gstatic.com/firebasejs/10.12.5';
  const [appMod, authMod, fsMod, rtdbMod] = await Promise.all([
    import(`${base}/firebase-app.js`),
    import(`${base}/firebase-auth.js`),
    import(`${base}/firebase-firestore.js`),
    import(`${base}/firebase-database.js`)
  ]);

  const app = appMod.initializeApp(cfg);
  const auth = authMod.getAuth(app);
  const db = fsMod.getFirestore(app);
  const rtdb = rtdbMod.getDatabase(app);

  cachedServices = {
    mode: 'firebase',
    app,
    auth,
    db,
    rtdb,
    sdk: { authMod, fsMod, rtdbMod }
  };

  return cachedServices;
}

/* ==========================================================================
   Cross-Tab Real-Time Sync Bus (BroadcastChannel + Storage Event)
   ========================================================================== */

const syncChannel =
  typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('chathive_live_sync') : null;

const syncListeners = new Set();
let remoteSyncForwarder = null;

export function setRemoteSyncForwarder(fn) {
  remoteSyncForwarder = typeof fn === 'function' ? fn : null;
}

if (syncChannel) {
  syncChannel.onmessage = (event) => {
    if (event.data) {
      syncListeners.forEach((fn) => fn(event.data));
    }
  };
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key === LOCAL_DB_KEY) {
      syncListeners.forEach((fn) => fn({ type: 'db_updated', at: Date.now() }));
    }
  });
}

export function emitLocalSync(payload, remoteForward = true) {
  try {
    syncChannel?.postMessage(payload);
  } catch {
    // ignore serialization issues
  }
  if (!remoteForward) {
    // Re-dispatch remote-received packet to local listeners (this tab + sibling tabs)
    syncListeners.forEach((fn) => fn(payload));
  } else if (remoteSyncForwarder) {
    try {
      remoteSyncForwarder(payload);
    } catch {
      // ignore remote relay errors
    }
  }
}

export function onLocalSync(listener) {
  syncListeners.add(listener);
  return () => syncListeners.delete(listener);
}

/* ==========================================================================
   Local Persistent Store (Zero Fake/Demo Seed Data)
   ========================================================================== */

function createEmptyLocalDb() {
  return {
    users: {},
    chats: {},
    friends: {},
    calls: [],
    transfers: []
  };
}

export function loadLocalDb() {
  try {
    const raw = localStorage.getItem(LOCAL_DB_KEY);
    if (!raw) {
      const empty = createEmptyLocalDb();
      saveLocalDb(empty, false);
      return empty;
    }
    const parsed = JSON.parse(raw);
    return {
      users: parsed.users || {},
      chats: parsed.chats || {},
      friends: parsed.friends || {},
      calls: parsed.calls || [],
      transfers: parsed.transfers || []
    };
  } catch {
    const empty = createEmptyLocalDb();
    saveLocalDb(empty, false);
    return empty;
  }
}

export function saveLocalDb(db, broadcast = true) {
  try {
    localStorage.setItem(LOCAL_DB_KEY, JSON.stringify(db));
    if (broadcast) emitLocalSync({ type: 'db_updated', at: Date.now() });
  } catch (err) {
    console.warn('Local storage quota notice:', err);
  }
}

/* ==========================================================================
   Shared Formatting & UI Utilities
   ========================================================================== */

export function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function getInitials(name = 'CH') {
  const parts = String(name).trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return 'CH';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export function renderAvatarHtml(user, extraClass = '') {
  if (user?.photoURL) {
    return `<div class="avatar ${extraClass}"><img src="${escapeHtml(user.photoURL)}" alt="${escapeHtml(user.fullName || 'User')}" /></div>`;
  }
  return `<div class="avatar ${extraClass}">${escapeHtml(getInitials(user?.fullName || user?.username || 'CH'))}</div>`;
}

export function formatBytes(bytes = 0) {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / Math.pow(1024, i);
  return `${value >= 100 || i === 0 ? value.toFixed(0) : value.toFixed(2)} ${units[i]}`;
}

export function formatTime(ts) {
  if (!ts) return '';
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function formatDuration(totalSeconds = 0) {
  const s = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return hrs > 0 ? `${pad(hrs)}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
}

export function normalizeUsername(raw = '') {
  return String(raw).trim().replace(/^@+/, '').toLowerCase().replace(/[^a-z0-9_]/g, '');
}

export function normalizePhone(raw = '') {
  const digits = String(raw).replace(/\D/g, '');
  if (digits.startsWith('880')) return `+${digits}`;
  if (digits.startsWith('0')) return `+880${digits.slice(1)}`;
  if (digits.length === 10) return `+880${digits}`;
  return digits ? `+${digits}` : '';
}

export function showToast(message, type = 'info', duration = 3600) {
  const stack = document.getElementById('toast-stack');
  if (!stack) return;
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.innerHTML = `<span>${escapeHtml(message)}</span><button type="button" aria-label="Close" style="opacity:0.65;font-weight:700;">✕</button>`;
  el.querySelector('button').addEventListener('click', () => el.remove());
  stack.appendChild(el);
  if (duration > 0) setTimeout(() => el.remove(), duration);
}

export function uid(prefix = 'id') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}
