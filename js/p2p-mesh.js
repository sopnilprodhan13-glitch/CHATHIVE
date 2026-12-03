/* ==========================================================================
   ChatHive Zero-Config Cross-Device P2P Mesh (PeerJS Cloud Signaling)
   - Enables Phone <-> Phone & PC <-> Phone chat, friends, 4GB+ files, & calls
     on pure static hosting (GitHub Pages) WITHOUT requiring any backend setup.
   - Maintains deterministic PeerJS IDs (`chathive_v1_<username>`) + outbox queue.
   ========================================================================== */

import {
  emitLocalSync,
  loadLocalDb,
  normalizeUsername,
  saveLocalDb,
  setRemoteSyncForwarder,
  WEBRTC_ICE_CONFIG
} from './firebase-config.js';

const OUTBOX_STORAGE_KEY = 'chathive_p2p_outbox_v1';

let peerInstance = null;
let selfUser = null;
let reconnectTimer = null;
let presenceTimer = null;
const connections = new Map(); // username -> DataConnection
const pendingLookups = new Map(); // username -> Array<{resolve}>

export function toP2PPeerId(username = '') {
  const clean = normalizeUsername(username);
  return clean ? `chathive_v1_${clean}` : '';
}

function getSafePublicProfile(u) {
  if (!u) return null;
  return {
    uid: u.uid,
    fullName: u.fullName || u.username || 'ChatHive User',
    username: normalizeUsername(u.username || ''),
    phone: u.phone || '',
    address: u.address || '',
    photoURL: u.photoURL || '',
    online: true,
    lastSeen: Date.now()
  };
}

function loadOutbox() {
  try {
    return JSON.parse(localStorage.getItem(OUTBOX_STORAGE_KEY) || '{}') || {};
  } catch {
    return {};
  }
}

function saveOutbox(map) {
  try {
    localStorage.setItem(OUTBOX_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage quota errors
  }
}

function queueOutbox(targetUsername, packet) {
  const clean = normalizeUsername(targetUsername);
  if (!clean) return;
  const box = loadOutbox();
  box[clean] = box[clean] || [];
  box[clean].push({ ...packet, queuedAt: Date.now() });
  if (box[clean].length > 120) box[clean] = box[clean].slice(-120);
  saveOutbox(box);
}

function flushOutbox(targetUsername) {
  const clean = normalizeUsername(targetUsername);
  const conn = connections.get(clean);
  if (!clean || !conn || !conn.open) return;
  const box = loadOutbox();
  const list = box[clean];
  if (!list?.length) return;
  delete box[clean];
  saveOutbox(box);
  for (const pkt of list) {
    try {
      conn.send(pkt);
    } catch {
      queueOutbox(clean, pkt);
      break;
    }
  }
}

function upsertCachedUser(userObj) {
  if (!userObj?.uid || !userObj?.username) return;
  const db = loadLocalDb();
  const existing = db.users[userObj.uid] || {};
  db.users[userObj.uid] = {
    ...existing,
    ...userObj,
    username: normalizeUsername(userObj.username),
    online: Boolean(userObj.online),
    lastSeen: userObj.lastSeen || Date.now()
  };
  saveLocalDb(db, true);
}

function findUsernameByUid(uid) {
  if (!uid) return '';
  const db = loadLocalDb();
  return normalizeUsername(db.users[uid]?.username || '');
}

function ensureBucket(db, uid) {
  if (!db.friends[uid]) {
    db.friends[uid] = { accepted: [], incoming: [], sent: [], blocked: [] };
  }
  return db.friends[uid];
}

function handleIncomingPacket(conn, data) {
  if (!data || typeof data !== 'object') return;
  const remoteUname = normalizeUsername(
    data.fromUser?.username || data.user?.username || conn._remoteUsername || ''
  );
  if (remoteUname) {
    conn._remoteUsername = remoteUname;
    connections.set(remoteUname, conn);
  }

  if (data.kind === 'who-is') {
    if (selfUser) {
      conn.send({ kind: 'profile-reply', user: getSafePublicProfile(selfUser) });
    }
    return;
  }

  if (data.kind === 'profile-reply' || data.kind === 'hello') {
    const profile = data.user;
    if (profile?.uid && profile?.username) {
      upsertCachedUser({ ...profile, online: true, lastSeen: Date.now() });
      const uname = normalizeUsername(profile.username);
      conn._remoteUsername = uname;
      connections.set(uname, conn);
      resolvePendingLookup(uname, profile);
      flushOutbox(uname);
    }
    return;
  }

  if (data.kind === 'friend-op') {
    if (!selfUser || !data.fromUser?.uid) return;
    upsertCachedUser({ ...data.fromUser, online: true });
    const db = loadLocalDb();
    const me = ensureBucket(db, selfUser.uid);
    const fromUid = data.fromUser.uid;
    const peer = ensureBucket(db, fromUid);

    if (data.op === 'request') {
      if (!me.blocked.includes(fromUid) && !me.accepted.includes(fromUid) && !me.incoming.includes(fromUid)) {
        me.incoming.push(fromUid);
      }
      if (!peer.accepted.includes(selfUser.uid) && !peer.sent.includes(selfUser.uid)) {
        peer.sent.push(selfUser.uid);
      }
    } else if (data.op === 'accept') {
      me.sent = me.sent.filter((id) => id !== fromUid);
      me.incoming = me.incoming.filter((id) => id !== fromUid);
      if (!me.accepted.includes(fromUid)) me.accepted.push(fromUid);

      peer.incoming = peer.incoming.filter((id) => id !== selfUser.uid);
      peer.sent = peer.sent.filter((id) => id !== selfUser.uid);
      if (!peer.accepted.includes(selfUser.uid)) peer.accepted.push(selfUser.uid);
    } else if (data.op === 'reject') {
      me.sent = me.sent.filter((id) => id !== fromUid);
      me.incoming = me.incoming.filter((id) => id !== fromUid);
      peer.sent = peer.sent.filter((id) => id !== selfUser.uid);
      peer.incoming = peer.incoming.filter((id) => id !== selfUser.uid);
    } else if (data.op === 'unfriend') {
      me.accepted = me.accepted.filter((id) => id !== fromUid);
      peer.accepted = peer.accepted.filter((id) => id !== selfUser.uid);
    } else if (data.op === 'block') {
      peer.accepted = peer.accepted.filter((id) => id !== selfUser.uid);
      me.accepted = me.accepted.filter((id) => id !== fromUid);
    }
    saveLocalDb(db, true);
    return;
  }

  if (data.kind === 'chat-op') {
    if (!selfUser) return;
    if (data.senderProfile?.uid) {
      upsertCachedUser({ ...data.senderProfile, online: true });
    }
    const db = loadLocalDb();
    const chatId = data.chatId;
    if (!chatId) return;

    if (!db.chats[chatId]) {
      db.chats[chatId] = {
        id: chatId,
        participants: data.participants || [selfUser.uid, data.senderId].filter(Boolean),
        pinnedMessageId: null,
        unreadBy: { [selfUser.uid]: 0 },
        messages: [],
        updatedAt: Date.now()
      };
    }
    const chat = db.chats[chatId];

    if (data.op === 'message' && data.message) {
      const exists = chat.messages.some((m) => m.id === data.message.id);
      if (!exists) {
        chat.messages.push({ ...data.message, status: 'delivered' });
        chat.updatedAt = data.message.timestamp || Date.now();
        chat.unreadBy = chat.unreadBy || {};
        chat.unreadBy[selfUser.uid] = (chat.unreadBy[selfUser.uid] || 0) + 1;
        // Send delivery acknowledgment back
        if (remoteUname) {
          sendPacketToUsername(remoteUname, {
            kind: 'chat-op',
            op: 'delivered',
            chatId,
            messageId: data.message.id
          }, false);
        }
      }
    } else if (data.op === 'delivered' && data.messageId) {
      const m = chat.messages.find((x) => x.id === data.messageId);
      if (m && m.status === 'sent') m.status = 'delivered';
    } else if (data.op === 'patch' && data.messageId && data.fields) {
      const m = chat.messages.find((x) => x.id === data.messageId);
      if (m) Object.assign(m, data.fields);
    } else if (data.op === 'seen') {
      for (const m of chat.messages) {
        if (m.senderId === selfUser.uid && m.status !== 'seen') {
          m.status = 'seen';
        }
      }
    } else if (data.op === 'pin') {
      chat.pinnedMessageId = data.messageId || null;
    } else if (data.op === 'react' && data.messageId && data.emoji && data.actorId) {
      const m = chat.messages.find((x) => x.id === data.messageId);
      if (m) {
        m.reactions = m.reactions || {};
        const set = new Set(m.reactions[data.emoji] || []);
        if (set.has(data.actorId)) set.delete(data.actorId);
        else set.add(data.actorId);
        if (set.size === 0) delete m.reactions[data.emoji];
        else m.reactions[data.emoji] = Array.from(set);
      }
    }

    saveLocalDb(db, true);
    return;
  }

  if (data.kind === 'relay-sync' && data.evt) {
    emitLocalSync(data.evt, false);
  }
}

function attachConnection(conn, expectedUsername = '') {
  const uname = normalizeUsername(expectedUsername || conn._remoteUsername || '');
  if (uname) {
    conn._remoteUsername = uname;
    connections.set(uname, conn);
  }

  conn.on('open', () => {
    if (selfUser) {
      conn.send({ kind: 'hello', user: getSafePublicProfile(selfUser) });
    }
    if (conn._remoteUsername) {
      flushOutbox(conn._remoteUsername);
    }
  });

  conn.on('data', (data) => handleIncomingPacket(conn, data));

  conn.on('close', () => {
    const key = conn._remoteUsername;
    if (key && connections.get(key) === conn) {
      connections.delete(key);
    }
    if (key) {
      const db = loadLocalDb();
      const target = Object.values(db.users).find((u) => normalizeUsername(u.username) === key);
      if (target) {
        target.online = false;
        target.lastSeen = Date.now();
        saveLocalDb(db, true);
      }
    }
  });

  conn.on('error', () => {
    const key = conn._remoteUsername;
    if (key && connections.get(key) === conn) connections.delete(key);
  });
}

function resolvePendingLookup(username, profile) {
  const clean = normalizeUsername(username);
  const waiters = pendingLookups.get(clean);
  if (waiters?.length) {
    pendingLookups.delete(clean);
    waiters.forEach((w) => w.resolve(profile));
  }
}

function ensureConnectionToUsername(targetUsername) {
  const clean = normalizeUsername(targetUsername);
  if (!clean || !peerInstance || peerInstance.destroyed || !selfUser) return null;
  if (clean === normalizeUsername(selfUser.username)) return null;

  const existing = connections.get(clean);
  if (existing && existing.open) return existing;

  const targetPeerId = toP2PPeerId(clean);
  try {
    const conn = peerInstance.connect(targetPeerId, { reliable: true });
    attachConnection(conn, clean);
    return conn;
  } catch {
    return null;
  }
}

function sendPacketToUsername(targetUsername, packet, allowQueue = true) {
  const clean = normalizeUsername(targetUsername);
  if (!clean) return false;
  const conn = connections.get(clean);
  if (conn && conn.open) {
    try {
      conn.send(packet);
      return true;
    } catch {
      // fall through to queue
    }
  }
  const newConn = ensureConnectionToUsername(clean);
  if (allowQueue) {
    queueOutbox(clean, packet);
  }
  return Boolean(newConn);
}

/* ==========================================================================
   Public Lifecycle & Sync API
   ========================================================================== */

export function startP2PMesh(user) {
  if (!user?.username || typeof window === 'undefined' || typeof window.Peer !== 'function') {
    return;
  }

  if (peerInstance && selfUser?.uid === user.uid && !peerInstance.destroyed) {
    return;
  }

  stopP2PMesh();
  selfUser = user;

  const myPeerId = toP2PPeerId(user.username);
  const createPeer = (idToUse) => {
    const p = new window.Peer(idToUse || undefined, {
      debug: 0,
      config: WEBRTC_ICE_CONFIG
    });

    p.on('open', () => {
      connectKnownPeers();
    });

    p.on('connection', (conn) => attachConnection(conn));

    p.on('disconnected', () => {
      if (!p.destroyed) {
        clearTimeout(reconnectTimer);
        reconnectTimer = setTimeout(() => {
          try { p.reconnect(); } catch {}
        }, 3000);
      }
    });

    p.on('error', (err) => {
      if (err?.type === 'unavailable-id' && idToUse) {
        // Another tab of same user owns the deterministic handle; use ephemeral client ID for outbound
        try { p.destroy(); } catch {}
        peerInstance = createPeer(undefined);
      } else if (err?.type === 'peer-unavailable') {
        const msg = String(err.message || '');
        const match = msg.match(/chathive_v1_([a-z0-9_]+)/i);
        if (match?.[1]) resolvePendingLookup(match[1], null);
      }
    });

    return p;
  };

  peerInstance = createPeer(myPeerId);

  setRemoteSyncForwarder((evt) => {
    p2pRelaySyncEvent(evt);
  });

  clearInterval(presenceTimer);
  presenceTimer = setInterval(connectKnownPeers, 25000);
}

export function stopP2PMesh() {
  clearTimeout(reconnectTimer);
  clearInterval(presenceTimer);
  setRemoteSyncForwarder(null);
  connections.forEach((c) => {
    try { c.close(); } catch {}
  });
  connections.clear();
  if (peerInstance) {
    try { peerInstance.destroy(); } catch {}
    peerInstance = null;
  }
  selfUser = null;
}

function connectKnownPeers() {
  if (!selfUser || !peerInstance || peerInstance.destroyed) return;
  const db = loadLocalDb();
  const rel = db.friends[selfUser.uid];
  const uidSet = new Set([
    ...(rel?.accepted || []),
    ...(rel?.incoming || []),
    ...(rel?.sent || [])
  ]);

  // Also include anyone with queued outbox packets
  const outbox = loadOutbox();
  Object.keys(outbox).forEach((uname) => ensureConnectionToUsername(uname));

  uidSet.forEach((uid) => {
    const uname = findUsernameByUid(uid);
    if (uname) ensureConnectionToUsername(uname);
  });
}

export async function p2pLookupUsername(rawUsername, timeoutMs = 3500) {
  const clean = normalizeUsername(rawUsername);
  if (!clean || !peerInstance || peerInstance.destroyed || !selfUser) return null;
  if (clean === normalizeUsername(selfUser.username)) return null;

  const existing = connections.get(clean);
  if (existing && existing.open) {
    existing.send({ kind: 'who-is' });
  } else {
    const conn = ensureConnectionToUsername(clean);
    if (conn) {
      conn.on('open', () => conn.send({ kind: 'who-is' }));
    }
  }

  return new Promise((resolve) => {
    const list = pendingLookups.get(clean) || [];
    const timer = setTimeout(() => {
      const cur = (pendingLookups.get(clean) || []).filter((x) => x.resolve !== wrappedResolve);
      if (cur.length) pendingLookups.set(clean, cur);
      else pendingLookups.delete(clean);
      resolve(null);
    }, timeoutMs);

    const wrappedResolve = (profile) => {
      clearTimeout(timer);
      resolve(profile);
    };
    list.push({ resolve: wrappedResolve });
    pendingLookups.set(clean, list);
  });
}

export function p2pSendFriendOp(targetUid, op, fromUser) {
  const targetUsername = findUsernameByUid(targetUid);
  if (!targetUsername || !fromUser) return;
  sendPacketToUsername(targetUsername, {
    kind: 'friend-op',
    op,
    toUid: targetUid,
    fromUser: getSafePublicProfile(fromUser)
  });
}

export function p2pSendChatOp(targetUid, payload) {
  const targetUsername = findUsernameByUid(targetUid);
  if (!targetUsername) return;
  sendPacketToUsername(targetUsername, {
    kind: 'chat-op',
    senderId: selfUser?.uid,
    senderProfile: getSafePublicProfile(selfUser),
    ...payload
  });
}

export function p2pRelaySyncEvent(evt) {
  if (!evt || !selfUser || !peerInstance || peerInstance.destroyed) return;
  if (!['typing', 'call-signal', 'file-signal'].includes(evt.type)) return;

  let targetUid = evt.to;
  if (!targetUid && evt.chatId) {
    const db = loadLocalDb();
    const chat = db.chats[evt.chatId];
    targetUid = chat?.participants?.find((id) => id !== selfUser.uid);
  }
  if (!targetUid) return;

  const targetUsername = findUsernameByUid(targetUid);
  if (!targetUsername) return;

  sendPacketToUsername(
    targetUsername,
    { kind: 'relay-sync', evt },
    evt.type === 'call-signal' && evt.kind === 'offer'
  );
}

export function getP2PStatus() {
  return {
    active: Boolean(peerInstance && !peerInstance.destroyed && peerInstance.open),
    peerId: peerInstance?.id || '',
    connectedCount: Array.from(connections.values()).filter((c) => c.open).length
  };
}
