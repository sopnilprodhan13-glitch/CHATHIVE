/* ==========================================================================
   ChatHive Real-Time Chat Module
   - Instant Messaging (Firestore + Cross-Tab BroadcastChannel)
   - Live Read Receipts (Sent ✓, Delivered ✓✓, Seen Blue ✓✓)
   - Real-Time Typing Indicator & Online Presence
   - Voice Note Recorder (MediaRecorder API), Reactions, Reply, Edit, Delete, Pin, Forward
   ========================================================================== */

import {
  getBackendServices,
  loadLocalDb,
  saveLocalDb,
  emitLocalSync,
  onLocalSync,
  uid
} from './firebase-config.js';
import { p2pSendChatOp } from './p2p-mesh.js';

export function buildChatId(uidA, uidB) {
  return [uidA, uidB].sort().join('__');
}

export async function ensureChatWithPeer(currentUid, peerUid) {
  const chatId = `chat_${buildChatId(currentUid, peerUid)}`;
  const services = await getBackendServices();

  if (services.mode === 'firebase') {
    const { db, sdk } = services;
    const { doc, getDoc, setDoc } = sdk.fsMod;
    const ref = doc(db, 'chats', chatId);
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        id: chatId,
        participants: [currentUid, peerUid],
        pinnedMessageId: null,
        lastMessage: null,
        unreadBy: { [currentUid]: 0, [peerUid]: 0 },
        updatedAt: Date.now()
      });
    }
    return chatId;
  }

  const db = loadLocalDb();
  if (!db.chats[chatId]) {
    db.chats[chatId] = {
      id: chatId,
      participants: [currentUid, peerUid],
      pinnedMessageId: null,
      unreadBy: { [currentUid]: 0, [peerUid]: 0 },
      messages: [],
      updatedAt: Date.now()
    };
    saveLocalDb(db);
  }
  return chatId;
}

export async function getUserChats(currentUid) {
  const services = await getBackendServices();
  if (services.mode === 'firebase') {
    const { db, sdk } = services;
    const { collection, query, where, getDocs } = sdk.fsMod;
    const q = query(collection(db, 'chats'), where('participants', 'array-contains', currentUid));
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => d.data())
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  const db = loadLocalDb();
  return Object.values(db.chats)
    .filter((c) => c.participants.includes(currentUid))
    .sort((a, b) => {
      const lastA = a.messages[a.messages.length - 1]?.timestamp || a.updatedAt || 0;
      const lastB = b.messages[b.messages.length - 1]?.timestamp || b.updatedAt || 0;
      return lastB - lastA;
    });
}

export async function subscribeUserChats(currentUid, onUpdate) {
  const services = await getBackendServices();
  if (services.mode === 'firebase') {
    const { db, sdk } = services;
    const { collection, query, where, onSnapshot } = sdk.fsMod;
    const q = query(collection(db, 'chats'), where('participants', 'array-contains', currentUid));
    return onSnapshot(q, (snap) => {
      const list = snap.docs
        .map((d) => d.data())
        .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
      onUpdate(list);
    });
  }

  return onLocalSync(async (evt) => {
    if (evt.type === 'db_updated') {
      onUpdate(await getUserChats(currentUid));
    }
  });
}

export async function getChatById(chatId) {
  const services = await getBackendServices();
  if (services.mode === 'firebase') {
    const { db, sdk } = services;
    const { doc, getDoc, collection, getDocs, orderBy, query } = sdk.fsMod;
    const chatSnap = await getDoc(doc(db, 'chats', chatId));
    if (!chatSnap.exists()) return null;
    const msgSnap = await getDocs(
      query(collection(db, 'chats', chatId, 'messages'), orderBy('timestamp', 'asc'))
    );
    return {
      ...chatSnap.data(),
      messages: msgSnap.docs.map((d) => d.data())
    };
  }

  const db = loadLocalDb();
  return db.chats[chatId] || null;
}

export async function subscribeChatMessages(chatId, onUpdate) {
  const services = await getBackendServices();
  if (services.mode === 'firebase') {
    const { db, sdk } = services;
    const { doc, onSnapshot, collection, query, orderBy } = sdk.fsMod;
    let latestMeta = { id: chatId, participants: [], pinnedMessageId: null };
    let latestMsgs = [];

    const unsubMeta = onSnapshot(doc(db, 'chats', chatId), (snap) => {
      if (snap.exists()) latestMeta = snap.data();
      onUpdate({ ...latestMeta, messages: latestMsgs });
    });

    const unsubMsgs = onSnapshot(
      query(collection(db, 'chats', chatId, 'messages'), orderBy('timestamp', 'asc')),
      (snap) => {
        latestMsgs = snap.docs.map((d) => d.data());
        onUpdate({ ...latestMeta, messages: latestMsgs });
      }
    );

    return () => {
      unsubMeta();
      unsubMsgs();
    };
  }

  onUpdate(await getChatById(chatId));
  return onLocalSync(async (evt) => {
    if (evt.type === 'db_updated') {
      onUpdate(await getChatById(chatId));
    }
  });
}

export async function sendMessage(chatId, messagePayload) {
  const msg = {
    id: messagePayload.id || uid('msg'),
    senderId: messagePayload.senderId,
    type: messagePayload.type || 'text',
    text: messagePayload.text || '',
    mediaUrl: messagePayload.mediaUrl || '',
    fileName: messagePayload.fileName || '',
    fileSize: messagePayload.fileSize || 0,
    mimeType: messagePayload.mimeType || '',
    transferId: messagePayload.transferId || '',
    transferMode: messagePayload.transferMode || '',
    progress: messagePayload.progress ?? 100,
    speedBps: messagePayload.speedBps || 0,
    statusText: messagePayload.statusText || '',
    audioUrl: messagePayload.audioUrl || '',
    audioDuration: messagePayload.audioDuration || 0,
    replyTo: messagePayload.replyTo || null,
    forwarded: Boolean(messagePayload.forwarded),
    edited: false,
    deletedForEveryone: false,
    reactions: {},
    status: 'sent',
    timestamp: Date.now()
  };

  const services = await getBackendServices();
  if (services.mode === 'firebase') {
    const { db, sdk } = services;
    const { doc, getDoc, setDoc, updateDoc, increment } = sdk.fsMod;
    await setDoc(doc(db, 'chats', chatId, 'messages', msg.id), msg);

    const chatSnap = await getDoc(doc(db, 'chats', chatId));
    const participants = chatSnap.exists() ? chatSnap.data().participants || [] : [];
    const peerId = participants.find((id) => id !== msg.senderId);
    const metaPatch = {
      updatedAt: msg.timestamp,
      lastMessage: {
        type: msg.type,
        text: msg.text,
        fileName: msg.fileName,
        audioDuration: msg.audioDuration,
        timestamp: msg.timestamp
      }
    };
    if (peerId) metaPatch[`unreadBy.${peerId}`] = increment(1);
    await updateDoc(doc(db, 'chats', chatId), metaPatch);
    return msg;
  }

  const db = loadLocalDb();
  const chat = db.chats[chatId];
  if (!chat) throw new Error('চ্যাট পাওয়া যায়নি');
  chat.messages.push(msg);
  chat.updatedAt = msg.timestamp;
  const peerId = chat.participants.find((id) => id !== msg.senderId);
  if (peerId) {
    chat.unreadBy = chat.unreadBy || {};
    chat.unreadBy[peerId] = (chat.unreadBy[peerId] || 0) + 1;
  }
  saveLocalDb(db);
  if (peerId) {
    p2pSendChatOp(peerId, {
      op: 'message',
      chatId,
      participants: chat.participants,
      message: msg
    });
  }
  return msg;
}

export async function updateMessageFields(chatId, messageId, fields) {
  const services = await getBackendServices();
  if (services.mode === 'firebase') {
    const { db, sdk } = services;
    await sdk.fsMod.updateDoc(sdk.fsMod.doc(db, 'chats', chatId, 'messages', messageId), fields);
    return;
  }

  const db = loadLocalDb();
  const chat = db.chats[chatId];
  if (!chat) return;
  const target = chat.messages.find((m) => m.id === messageId);
  if (target) {
    Object.assign(target, fields);
    saveLocalDb(db);
    chat.participants
      .filter((id) => id !== target.senderId)
      .forEach((peerId) => {
        p2pSendChatOp(peerId, { op: 'patch', chatId, messageId, fields });
      });
  }
}

export async function markMessagesSeen(chatId, currentUid) {
  const services = await getBackendServices();
  if (services.mode === 'firebase') {
    const { db, sdk } = services;
    const { doc, updateDoc, collection, query, orderBy, limit, getDocs, writeBatch } = sdk.fsMod;
    await updateDoc(doc(db, 'chats', chatId), { [`unreadBy.${currentUid}`]: 0 }).catch(() => {});
    const q = query(
      collection(db, 'chats', chatId, 'messages'),
      orderBy('timestamp', 'desc'),
      limit(50)
    );
    const snap = await getDocs(q);
    if (!snap.empty) {
      const batch = writeBatch(db);
      let count = 0;
      snap.docs.forEach((d) => {
        const data = d.data();
        if (data.senderId !== currentUid && data.status !== 'seen') {
          batch.update(d.ref, { status: 'seen' });
          count += 1;
        }
      });
      if (count > 0) await batch.commit();
    }
    return;
  }

  const db = loadLocalDb();
  const chat = db.chats[chatId];
  if (!chat) return;
  let changed = false;
  if (chat.unreadBy && chat.unreadBy[currentUid]) {
    chat.unreadBy[currentUid] = 0;
    changed = true;
  }
  for (const m of chat.messages) {
    if (m.senderId !== currentUid && m.status !== 'seen') {
      m.status = 'seen';
      changed = true;
    }
  }
  if (changed) {
    saveLocalDb(db);
    const peerId = chat.participants.find((id) => id !== currentUid);
    if (peerId) p2pSendChatOp(peerId, { op: 'seen', chatId });
  }
}

/* ==========================================================================
   Real-Time Typing Indicator & Online Presence
   ========================================================================== */

export async function setTypingStatus(chatId, userId, isTyping) {
  const services = await getBackendServices();
  if (services.mode === 'firebase') {
    const { rtdb, sdk } = services;
    const { ref, set } = sdk.rtdbMod;
    await set(ref(rtdb, `typing/${chatId}/${userId}`), isTyping ? Date.now() : null).catch(() => {});
    return;
  }
  emitLocalSync({ type: 'typing', chatId, userId, isTyping });
}

export async function subscribeTypingStatus(chatId, peerId, onTyping) {
  const services = await getBackendServices();
  if (services.mode === 'firebase') {
    const { rtdb, sdk } = services;
    const { ref, onValue } = sdk.rtdbMod;
    const tRef = ref(rtdb, `typing/${chatId}/${peerId}`);
    return onValue(tRef, (snap) => {
      const val = snap.val();
      const active = Boolean(val && Date.now() - val < 8000);
      onTyping(active);
    });
  }

  return onLocalSync((evt) => {
    if (evt.type === 'typing' && evt.chatId === chatId && evt.userId === peerId) {
      onTyping(Boolean(evt.isTyping));
    }
  });
}

export async function subscribePeerPresence(peerId, onPresence) {
  const services = await getBackendServices();
  if (services.mode === 'firebase') {
    const { rtdb, sdk } = services;
    const { ref, onValue } = sdk.rtdbMod;
    return onValue(ref(rtdb, `presence/${peerId}`), (snap) => {
      if (snap.exists()) onPresence(snap.val());
    });
  }

  return onLocalSync((evt) => {
    if (evt.type === 'db_updated') {
      const db = loadLocalDb();
      const peer = db.users[peerId];
      if (peer) onPresence({ online: peer.online, lastSeen: peer.lastSeen });
    }
  });
}

/* ==========================================================================
   Reactions, Edit, Delete, Pin & Artifact Extraction
   ========================================================================== */

export async function toggleReaction(chatId, messageId, emoji, userId) {
  const services = await getBackendServices();
  if (services.mode === 'firebase') {
    const { db, sdk } = services;
    const ref = sdk.fsMod.doc(db, 'chats', chatId, 'messages', messageId);
    const snap = await sdk.fsMod.getDoc(ref);
    if (!snap.exists()) return;
    const reactions = { ...(snap.data().reactions || {}) };
    const list = new Set(reactions[emoji] || []);
    if (list.has(userId)) list.delete(userId);
    else list.add(userId);
    reactions[emoji] = Array.from(list);
    if (!reactions[emoji].length) delete reactions[emoji];
    await sdk.fsMod.updateDoc(ref, { reactions });
    return;
  }

  const db = loadLocalDb();
  const chat = db.chats[chatId];
  const msg = chat?.messages.find((m) => m.id === messageId);
  if (!msg) return;
  msg.reactions = msg.reactions || {};
  const set = new Set(msg.reactions[emoji] || []);
  if (set.has(userId)) set.delete(userId);
  else set.add(userId);
  if (set.size === 0) delete msg.reactions[emoji];
  else msg.reactions[emoji] = Array.from(set);
  saveLocalDb(db);
  const peerId = chat.participants.find((id) => id !== userId);
  if (peerId) {
    p2pSendChatOp(peerId, { op: 'react', chatId, messageId, emoji, actorId: userId });
  }
}

export async function editMessageText(chatId, messageId, newText) {
  await updateMessageFields(chatId, messageId, {
    text: String(newText || '').trim(),
    edited: true
  });
}

export async function deleteMessageForEveryone(chatId, messageId) {
  await updateMessageFields(chatId, messageId, {
    text: 'এই মেসেজটি ডিলিট করা হয়েছে',
    mediaUrl: '',
    audioUrl: '',
    deletedForEveryone: true
  });
}

export async function setPinnedMessage(chatId, messageId) {
  const services = await getBackendServices();
  if (services.mode === 'firebase') {
    const { db, sdk } = services;
    await sdk.fsMod.updateDoc(sdk.fsMod.doc(db, 'chats', chatId), { pinnedMessageId: messageId });
    return;
  }

  const db = loadLocalDb();
  if (db.chats[chatId]) {
    db.chats[chatId].pinnedMessageId = messageId;
    saveLocalDb(db);
    db.chats[chatId].participants.forEach((pid) => {
      p2pSendChatOp(pid, { op: 'pin', chatId, messageId });
    });
  }
}

export function extractSharedArtifacts(messages = []) {
  const media = [];
  const files = [];
  const links = [];
  const urlRegex = /(https?:\/\/[^\s]+)/gi;

  for (const m of messages) {
    if (m.deletedForEveryone) continue;
    if (m.type === 'image' || m.type === 'video') media.push(m);
    if (m.type === 'file') files.push(m);
    if (m.text) {
      const matches = m.text.match(urlRegex);
      if (matches) {
        for (const url of matches) links.push({ url, timestamp: m.timestamp, id: m.id });
      }
    }
  }

  return {
    media: media.reverse(),
    files: files.reverse(),
    links: links.reverse()
  };
}

/* ==========================================================================
   Voice Note Recorder (Real MediaRecorder API)
   ========================================================================== */

export class VoiceRecorderController {
  constructor() {
    this.mediaRecorder = null;
    this.chunks = [];
    this.stream = null;
    this.startedAt = 0;
  }

  async start() {
    this.chunks = [];
    this.startedAt = Date.now();

    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      throw new Error('এই ব্রাউজারে অডিও রেকর্ডিং সাপোর্টেড নয়');
    }

    this.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    this.mediaRecorder = new MediaRecorder(this.stream);
    this.mediaRecorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) this.chunks.push(e.data);
    };
    this.mediaRecorder.start();
  }

  async stop(cancel = false) {
    const durationSec = Math.max(1, Math.round((Date.now() - this.startedAt) / 1000));

    if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
      const stopped = new Promise((resolve) => {
        this.mediaRecorder.onstop = () => resolve();
      });
      this.mediaRecorder.stop();
      await stopped;
    }

    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }

    if (cancel || this.chunks.length === 0) return null;

    const blob = new Blob(this.chunks, { type: this.mediaRecorder?.mimeType || 'audio/webm' });
    const audioUrl = await blobToDataUrl(blob);
    return { audioUrl, durationSec };
  }
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('অডিও এনকোড করা যায়নি'));
    reader.onloadend = () => resolve(reader.result);
    reader.readAsDataURL(blob);
  });
}
