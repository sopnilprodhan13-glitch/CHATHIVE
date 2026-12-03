/* ==========================================================================
   ChatHive Friends & Global User Search Module
   - Search by @username, Phone Number, or Name
   - Friend Requests (Accept / Reject / Cancel), Unfriend & Block/Unblock
   - Real-time Firestore & BroadcastChannel Sync
   ========================================================================== */

import {
  getBackendServices,
  loadLocalDb,
  saveLocalDb,
  onLocalSync,
  normalizeUsername,
  normalizePhone
} from './firebase-config.js';
import { p2pLookupUsername, p2pSendFriendOp } from './p2p-mesh.js';

function ensureFriendBucket(db, userId) {
  if (!db.friends[userId]) {
    db.friends[userId] = { accepted: [], incoming: [], sent: [], blocked: [] };
  }
  return db.friends[userId];
}

export async function getUserById(userId) {
  if (!userId) return null;
  const services = await getBackendServices();
  if (services.mode === 'firebase') {
    const { db, sdk } = services;
    const snap = await sdk.fsMod.getDoc(sdk.fsMod.doc(db, 'users', userId));
    return snap.exists() ? snap.data() : null;
  }
  const db = loadLocalDb();
  const user = db.users[userId];
  if (!user) return null;
  const { passwordHash, ...safe } = user;
  return safe;
}

export async function getFriendRelations(currentUid) {
  const services = await getBackendServices();
  if (services.mode === 'firebase') {
    const { db, sdk } = services;
    const { collection, getDocs } = sdk.fsMod;
    const snap = await getDocs(collection(db, 'users', currentUid, 'relations'));
    const bucket = { accepted: [], incoming: [], sent: [], blocked: [] };
    const profiles = {};
    for (const d of snap.docs) {
      const data = d.data();
      if (bucket[data.status]) bucket[data.status].push(d.id);
    }
    const allIds = [...bucket.accepted, ...bucket.incoming, ...bucket.sent, ...bucket.blocked];
    await Promise.all(
      allIds.map(async (id) => {
        profiles[id] = await getUserById(id);
      })
    );
    return { bucket, profiles };
  }

  const db = loadLocalDb();
  const bucket = ensureFriendBucket(db, currentUid);
  const profiles = {};
  for (const id of Object.keys(db.users)) {
    if (id !== currentUid) {
      const { passwordHash, ...safe } = db.users[id];
      profiles[id] = safe;
    }
  }
  return { bucket, profiles };
}

export async function subscribeFriendRelations(currentUid, onUpdate) {
  const services = await getBackendServices();
  if (services.mode === 'firebase') {
    const { db, sdk } = services;
    const { collection, onSnapshot } = sdk.fsMod;
    return onSnapshot(collection(db, 'users', currentUid, 'relations'), async () => {
      onUpdate(await getFriendRelations(currentUid));
    });
  }

  return onLocalSync(async (evt) => {
    if (evt.type === 'db_updated') {
      onUpdate(await getFriendRelations(currentUid));
    }
  });
}

/**
 * Global search by @username, phone number, or display name
 */
export async function searchUsers(currentUid, queryText) {
  const raw = String(queryText || '').trim();
  if (!raw) return [];

  const handleQuery = normalizeUsername(raw);
  const phoneDigits = raw.replace(/\D/g, '');
  const normalizedPhoneQuery = normalizePhone(raw);
  const lower = raw.toLowerCase();

  const matchesUser = (u) => {
    if (!u || u.uid === currentUid) return false;
    const matchHandle = handleQuery && (u.username || '').includes(handleQuery);
    const matchPhone =
      phoneDigits && ((u.phone || '').includes(phoneDigits) || u.phone === normalizedPhoneQuery);
    const matchName = (u.fullName || '').toLowerCase().includes(lower);
    return matchHandle || matchPhone || matchName;
  };

  const services = await getBackendServices();
  if (services.mode === 'firebase') {
    const { db, sdk } = services;
    const { collection, getDocs, limit, query } = sdk.fsMod;
    const snap = await getDocs(query(collection(db, 'users'), limit(150)));
    return snap.docs.map((d) => d.data()).filter(matchesUser);
  }

  const db = loadLocalDb();
  let results = Object.values(db.users)
    .filter(matchesUser)
    .map(({ passwordHash, ...safe }) => safe);

  // If searching by @username and not cached yet, query across P2P mesh
  if (handleQuery.length >= 3 && !results.some((u) => u.username === handleQuery)) {
    const remoteUser = await p2pLookupUsername(handleQuery);
    if (remoteUser && matchesUser(remoteUser)) {
      results = [remoteUser, ...results.filter((u) => u.uid !== remoteUser.uid)];
    }
  }
  return results;
}

export function getRelationStatus(bucket, targetUid) {
  if (!bucket) return 'none';
  if (bucket.blocked.includes(targetUid)) return 'blocked';
  if (bucket.accepted.includes(targetUid)) return 'accepted';
  if (bucket.incoming.includes(targetUid)) return 'incoming';
  if (bucket.sent.includes(targetUid)) return 'sent';
  return 'none';
}

export async function sendFriendRequest(currentUid, targetUid) {
  if (currentUid === targetUid) return;
  const services = await getBackendServices();

  if (services.mode === 'firebase') {
    const { db, sdk } = services;
    const { doc, getDoc, setDoc } = sdk.fsMod;
    const peerRel = await getDoc(doc(db, 'users', targetUid, 'relations', currentUid));
    if (peerRel.exists() && peerRel.data().status === 'blocked') {
      throw new Error('এই ইউজারকে রিকোয়েস্ট পাঠানো যাচ্ছে না');
    }
    await setDoc(doc(db, 'users', currentUid, 'relations', targetUid), {
      status: 'sent',
      updatedAt: Date.now()
    });
    await setDoc(doc(db, 'users', targetUid, 'relations', currentUid), {
      status: 'incoming',
      updatedAt: Date.now()
    });
    return;
  }

  const db = loadLocalDb();
  const me = ensureFriendBucket(db, currentUid);
  const peer = ensureFriendBucket(db, targetUid);

  if (me.blocked.includes(targetUid)) throw new Error('ইউজারটি ব্লক লিস্টে আছে');
  if (peer.blocked.includes(currentUid)) throw new Error('এই ইউজারকে রিকোয়েস্ট পাঠানো যাচ্ছে না');

  if (!me.accepted.includes(targetUid) && !me.sent.includes(targetUid)) {
    me.sent.push(targetUid);
  }
  if (!peer.accepted.includes(currentUid) && !peer.incoming.includes(currentUid)) {
    peer.incoming.push(currentUid);
  }
  saveLocalDb(db);
  const selfUser = db.users[currentUid];
  if (selfUser) p2pSendFriendOp(targetUid, 'request', selfUser);
}

export async function acceptFriendRequest(currentUid, targetUid) {
  const services = await getBackendServices();
  if (services.mode === 'firebase') {
    const { db, sdk } = services;
    const { doc, setDoc } = sdk.fsMod;
    await setDoc(doc(db, 'users', currentUid, 'relations', targetUid), {
      status: 'accepted',
      updatedAt: Date.now()
    });
    await setDoc(doc(db, 'users', targetUid, 'relations', currentUid), {
      status: 'accepted',
      updatedAt: Date.now()
    });
    return;
  }

  const db = loadLocalDb();
  const me = ensureFriendBucket(db, currentUid);
  const peer = ensureFriendBucket(db, targetUid);

  me.incoming = me.incoming.filter((id) => id !== targetUid);
  me.sent = me.sent.filter((id) => id !== targetUid);
  if (!me.accepted.includes(targetUid)) me.accepted.push(targetUid);

  peer.sent = peer.sent.filter((id) => id !== currentUid);
  peer.incoming = peer.incoming.filter((id) => id !== currentUid);
  if (!peer.accepted.includes(currentUid)) peer.accepted.push(currentUid);

  saveLocalDb(db);
  const selfUser = db.users[currentUid];
  if (selfUser) p2pSendFriendOp(targetUid, 'accept', selfUser);
}

export async function rejectOrCancelRequest(currentUid, targetUid) {
  const services = await getBackendServices();
  if (services.mode === 'firebase') {
    const { db, sdk } = services;
    const { doc, deleteDoc } = sdk.fsMod;
    await deleteDoc(doc(db, 'users', currentUid, 'relations', targetUid));
    await deleteDoc(doc(db, 'users', targetUid, 'relations', currentUid));
    return;
  }

  const db = loadLocalDb();
  const me = ensureFriendBucket(db, currentUid);
  const peer = ensureFriendBucket(db, targetUid);

  me.incoming = me.incoming.filter((id) => id !== targetUid);
  me.sent = me.sent.filter((id) => id !== targetUid);
  peer.incoming = peer.incoming.filter((id) => id !== currentUid);
  peer.sent = peer.sent.filter((id) => id !== currentUid);

  saveLocalDb(db);
  const selfUser = db.users[currentUid];
  if (selfUser) p2pSendFriendOp(targetUid, 'reject', selfUser);
}

export async function unfriendUser(currentUid, targetUid) {
  const services = await getBackendServices();
  if (services.mode === 'firebase') {
    const { db, sdk } = services;
    const { doc, deleteDoc } = sdk.fsMod;
    await deleteDoc(doc(db, 'users', currentUid, 'relations', targetUid));
    await deleteDoc(doc(db, 'users', targetUid, 'relations', currentUid));
    return;
  }

  const db = loadLocalDb();
  const me = ensureFriendBucket(db, currentUid);
  const peer = ensureFriendBucket(db, targetUid);
  me.accepted = me.accepted.filter((id) => id !== targetUid);
  peer.accepted = peer.accepted.filter((id) => id !== currentUid);
  saveLocalDb(db);
  const selfUser = db.users[currentUid];
  if (selfUser) p2pSendFriendOp(targetUid, 'unfriend', selfUser);
}

export async function blockUser(currentUid, targetUid) {
  const services = await getBackendServices();
  if (services.mode === 'firebase') {
    const { db, sdk } = services;
    const { doc, setDoc } = sdk.fsMod;
    await setDoc(doc(db, 'users', currentUid, 'relations', targetUid), {
      status: 'blocked',
      updatedAt: Date.now()
    });
    return;
  }

  const db = loadLocalDb();
  const me = ensureFriendBucket(db, currentUid);
  me.accepted = me.accepted.filter((id) => id !== targetUid);
  me.incoming = me.incoming.filter((id) => id !== targetUid);
  me.sent = me.sent.filter((id) => id !== targetUid);
  if (!me.blocked.includes(targetUid)) me.blocked.push(targetUid);
  saveLocalDb(db);
  const selfUser = db.users[currentUid];
  if (selfUser) p2pSendFriendOp(targetUid, 'block', selfUser);
}

export async function unblockUser(currentUid, targetUid) {
  const services = await getBackendServices();
  if (services.mode === 'firebase') {
    const { db, sdk } = services;
    const { doc, deleteDoc } = sdk.fsMod;
    await deleteDoc(doc(db, 'users', currentUid, 'relations', targetUid));
    return;
  }

  const db = loadLocalDb();
  const me = ensureFriendBucket(db, currentUid);
  me.blocked = me.blocked.filter((id) => id !== targetUid);
  saveLocalDb(db);
}
