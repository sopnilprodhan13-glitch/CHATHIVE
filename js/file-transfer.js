/* ==========================================================================
   ChatHive 4GB+ Real Two-Way File Transfer Engine
   - Live P2P Mode: WebRTC DataChannel (64KB Chunking + Backpressure Control)
     working over Firebase RTDB Signaling AND Cross-Tab BroadcastChannel
   - Disk Streaming: File System Access API (showSaveFilePicker) + Blob Fallback
   - Offline Cloud Mode: Cloudflare R2 Presigned Multipart Resumable Upload
   ========================================================================== */

import {
  WEBRTC_ICE_CONFIG,
  getActiveR2Config,
  getBackendServices,
  loadLocalDb,
  saveLocalDb,
  emitLocalSync,
  onLocalSync,
  uid
} from './firebase-config.js';
import { sendMessage, updateMessageFields } from './chat.js';

export const CHUNK_SIZE = 64 * 1024; // 64 KB
const MAX_BUFFERED_AMOUNT = 4 * 1024 * 1024; // 4 MB
const LOW_BUFFER_THRESHOLD = 512 * 1024;

const transferTasks = new Map();
const localFileHandles = new Map();
const activeIncomingPcs = new Map();

export function registerLocalFile(transferId, fileOrBlob) {
  if (transferId && fileOrBlob) localFileHandles.set(transferId, fileOrBlob);
}

export function getLocalFileHandle(transferId) {
  return localFileHandles.get(transferId) || null;
}

export function getAllTransfers(currentUid) {
  const db = loadLocalDb();
  const list = [...(db.transfers || [])];
  return list
    .map((tx) => {
      const live = transferTasks.get(tx.id);
      return live ? { ...tx, ...live.snapshot } : tx;
    })
    .filter((tx) => !currentUid || tx.senderId === currentUid || tx.peerId === currentUid)
    .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
}

function upsertTransferRecord(record) {
  const db = loadLocalDb();
  db.transfers = db.transfers || [];
  const idx = db.transfers.findIndex((t) => t.id === record.id);
  if (idx >= 0) db.transfers[idx] = { ...db.transfers[idx], ...record };
  else db.transfers.unshift(record);
  saveLocalDb(db);
}

/**
 * Send any file (images <= 512KB inline; larger files via WebRTC P2P or Cloudflare R2)
 */
export async function startFileTransfer({
  chatId,
  senderId,
  peer,
  file,
  onProgress,
  onComplete,
  onError
}) {
  const transferId = uid('tx');
  registerLocalFile(transferId, file);

  const mime = (file.type || '').toLowerCase();
  const r2 = getActiveR2Config();

  // Inline lightweight image (< 512 KB) works directly across Firestore/local without R2
  if (mime.startsWith('image/') && file.size <= 512 * 1024) {
    const dataUrl = await fileToDataUrl(file);
    const msg = await sendMessage(chatId, {
      senderId,
      type: 'image',
      mediaUrl: dataUrl,
      fileName: file.name,
      fileSize: file.size,
      mimeType: file.type,
      transferId,
      progress: 100
    });
    upsertTransferRecord({
      id: transferId,
      chatId,
      senderId,
      peerId: peer.uid,
      fileName: file.name,
      fileSize: file.size,
      transferredBytes: file.size,
      progress: 100,
      speedBps: file.size,
      etaSec: 0,
      mode: 'Direct Inline Image',
      state: 'completed',
      direction: 'outgoing',
      timestamp: Date.now()
    });
    onComplete?.(transferId, msg);
    return transferId;
  }

  const useCloudR2 = Boolean(r2.enabled && r2.workerBaseUrl && !r2.workerBaseUrl.includes('your-subdomain'));
  const sendViaP2P = Boolean(peer?.online);

  if (!sendViaP2P && !useCloudR2) {
    const msg = await sendMessage(chatId, {
      senderId,
      type: 'file',
      fileName: file.name,
      fileSize: file.size,
      mimeType: file.type || 'application/octet-stream',
      transferId,
      transferMode: 'P2P Requires Peer Online',
      progress: 0,
      speedBps: 0,
      statusText: 'Peer Offline • Enable R2 for offline upload'
    });
    upsertTransferRecord({
      id: transferId,
      chatId,
      senderId,
      peerId: peer.uid,
      fileName: file.name,
      fileSize: file.size,
      transferredBytes: 0,
      progress: 0,
      speedBps: 0,
      etaSec: 0,
      mode: 'Waiting (Peer Offline)',
      state: 'failed',
      direction: 'outgoing',
      timestamp: Date.now()
    });
    onError?.('রিসিভার অফলাইনে আছেন। অফলাইন ৪জিবি+ ফাইল পাঠাতে Profile → Cloud Config থেকে Cloudflare R2 চালু করুন।');
    return transferId;
  }

  const modeLabel = sendViaP2P ? 'WebRTC P2P (64KB Chunk)' : 'Cloudflare R2 (5MB Multipart)';

  const msg = await sendMessage(chatId, {
    senderId,
    type: 'file',
    fileName: file.name,
    fileSize: file.size,
    mimeType: file.type || 'application/octet-stream',
    transferId,
    transferMode: modeLabel,
    progress: 0,
    speedBps: 0,
    statusText: sendViaP2P ? 'Connecting P2P...' : 'Starting R2 Upload...'
  });

  const controller = {
    id: transferId,
    chatId,
    messageId: msg.id,
    paused: false,
    cancelled: false,
    snapshot: {
      id: transferId,
      chatId,
      senderId,
      peerId: peer.uid,
      fileName: file.name,
      fileSize: file.size,
      transferredBytes: 0,
      progress: 0,
      speedBps: 0,
      etaSec: 0,
      mode: modeLabel,
      state: 'transferring',
      direction: 'outgoing',
      timestamp: Date.now()
    }
  };

  transferTasks.set(transferId, controller);
  upsertTransferRecord(controller.snapshot);

  if (sendViaP2P) {
    runWebRTCP2PSend(controller, file, peer.uid, onProgress, onComplete, onError);
  } else {
    runCloudflareR2MultipartUpload(r2, controller, file, onProgress, onComplete, onError);
  }

  return transferId;
}

export async function togglePauseTransfer(transferId) {
  const task = transferTasks.get(transferId);
  if (!task) return;
  task.paused = !task.paused;
  task.snapshot.state = task.paused ? 'paused' : 'transferring';
  const statusText = task.paused ? 'Paused' : 'Resuming...';
  upsertTransferRecord(task.snapshot);
  await updateMessageFields(task.chatId, task.messageId, { statusText });
  return task.paused;
}

export async function cancelTransfer(transferId) {
  const task = transferTasks.get(transferId);
  if (!task) return;
  task.cancelled = true;
  task.snapshot.state = 'cancelled';
  upsertTransferRecord(task.snapshot);
  await updateMessageFields(task.chatId, task.messageId, {
    statusText: 'Cancelled',
    speedBps: 0
  });
}

/**
 * Download received/local file using File System Access API (disk streaming) or Blob download
 */
export async function downloadTransferredFile(transferId, fallbackName = 'chathive-file.bin', cloudUrl = '') {
  if (cloudUrl && cloudUrl.startsWith('http')) {
    const a = document.createElement('a');
    a.href = cloudUrl;
    a.download = fallbackName;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    document.body.appendChild(a);
    a.click();
    a.remove();
    return { method: 'cloud-url', fileName: fallbackName };
  }

  const handle = getLocalFileHandle(transferId);
  if (!(handle instanceof Blob)) {
    throw new Error('ফাইলটি এখনো রিসিভ হয়নি অথবা সেশন রিলোড হয়েছে');
  }

  const fileName = handle.name || fallbackName;
  if (typeof window.showSaveFilePicker === 'function') {
    try {
      const fileHandle = await window.showSaveFilePicker({ suggestedName: fileName });
      const writable = await fileHandle.createWritable();
      if (handle.stream) {
        await handle.stream().pipeTo(writable);
      } else {
        await writable.write(handle);
        await writable.close();
      }
      return { method: 'fs-access', fileName };
    } catch (err) {
      if (err?.name === 'AbortError') return { method: 'aborted', fileName };
    }
  }

  const url = URL.createObjectURL(handle);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  return { method: 'blob', fileName };
}

/* ==========================================================================
   WebRTC DataChannel Sender (64KB Chunking + Backpressure)
   ========================================================================== */

async function runWebRTCP2PSend(controller, file, peerUid, onProgress, onComplete, onError) {
  const services = await getBackendServices();
  const pc = new RTCPeerConnection(WEBRTC_ICE_CONFIG);
  const channel = pc.createDataChannel('chathive-file-stream', { ordered: true });
  channel.binaryType = 'arraybuffer';
  channel.bufferedAmountLowThreshold = LOW_BUFFER_THRESHOLD;

  const sendSignal = async (kind, payload) => {
    if (services.mode === 'firebase') {
      const { rtdb, sdk } = services;
      const { ref, set, push } = sdk.rtdbMod;
      if (kind === 'offer') {
        await set(ref(rtdb, `fileSignals/${controller.id}`), payload);
      } else if (kind === 'callerIce') {
        await push(ref(rtdb, `fileSignals/${controller.id}/callerIce`), payload);
      }
    } else {
      emitLocalSync({
        type: 'file-signal',
        transferId: controller.id,
        kind,
        to: peerUid,
        from: controller.snapshot.senderId,
        payload
      });
    }
  };

  pc.onicecandidate = (e) => {
    if (e.candidate) sendSignal('callerIce', e.candidate.toJSON());
  };

  let unsubReceiver = null;
  const pendingIce = [];
  const addOrQueueSenderIce = async (cand) => {
    if (!cand) return;
    if (!pc.currentRemoteDescription) {
      pendingIce.push(cand);
      return;
    }
    await pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
  };
  const flushSenderIce = async () => {
    while (pendingIce.length) {
      const c = pendingIce.shift();
      await pc.addIceCandidate(new RTCIceCandidate(c)).catch(() => {});
    }
  };
  const cleanupSignal = () => {
    unsubReceiver?.();
    unsubReceiver = null;
  };

  if (services.mode === 'firebase') {
    const { rtdb, sdk } = services;
    const { ref, onValue, onChildAdded, off } = sdk.rtdbMod;
    const ansRef = ref(rtdb, `fileSignals/${controller.id}/answer`);
    const iceRef = ref(rtdb, `fileSignals/${controller.id}/calleeIce`);

    onValue(ansRef, async (snap) => {
      const ans = snap.val();
      if (ans && !pc.currentRemoteDescription) {
        await pc.setRemoteDescription(new RTCSessionDescription(ans));
        await flushSenderIce();
      }
    });
    onChildAdded(iceRef, async (snap) => {
      await addOrQueueSenderIce(snap.val());
    });
    unsubReceiver = () => {
      off(ansRef);
      off(iceRef);
    };
  } else {
    unsubReceiver = onLocalSync(async (evt) => {
      if (evt.type !== 'file-signal' || evt.transferId !== controller.id) return;
      if (evt.kind === 'answer' && !pc.currentRemoteDescription) {
        await pc.setRemoteDescription(new RTCSessionDescription(evt.payload));
        await flushSenderIce();
      } else if (evt.kind === 'calleeIce') {
        await addOrQueueSenderIce(evt.payload);
      }
    });
  }

  let sentBytes = 0;
  let lastUiUpdate = 0;
  const startTime = Date.now();

  channel.onopen = async () => {
    channel.send(
      JSON.stringify({
        type: 'meta',
        transferId: controller.id,
        chatId: controller.chatId,
        messageId: controller.messageId,
        name: file.name,
        size: file.size,
        mimeType: file.type || 'application/octet-stream'
      })
    );

    let offset = 0;
    while (offset < file.size) {
      if (controller.cancelled) {
        channel.close();
        pc.close();
        cleanupSignal();
        return;
      }
      while (controller.paused) {
        await sleep(200);
        if (controller.cancelled) return;
      }

      if (channel.bufferedAmount > MAX_BUFFERED_AMOUNT) {
        await new Promise((resolve) => {
          channel.onbufferedamountlow = () => {
            channel.onbufferedamountlow = null;
            resolve();
          };
        });
      }

      const slice = file.slice(offset, offset + CHUNK_SIZE);
      const buffer = await slice.arrayBuffer();
      channel.send(buffer);
      offset += buffer.byteLength;
      sentBytes = offset;

      const now = Date.now();
      if (now - lastUiUpdate > 160 || offset >= file.size) {
        lastUiUpdate = now;
        const elapsedSec = Math.max(0.2, (now - startTime) / 1000);
        const speedBps = sentBytes / elapsedSec;
        const progress = Math.min(100, Math.round((sentBytes / file.size) * 100));
        const etaSec = speedBps > 0 ? Math.ceil((file.size - sentBytes) / speedBps) : 0;

        controller.snapshot.transferredBytes = sentBytes;
        controller.snapshot.progress = progress;
        controller.snapshot.speedBps = speedBps;
        controller.snapshot.etaSec = etaSec;
        onProgress?.(controller.snapshot);
      }
    }

    channel.send(JSON.stringify({ type: 'eof', transferId: controller.id }));
    controller.snapshot.state = 'completed';
    controller.snapshot.progress = 100;
    upsertTransferRecord(controller.snapshot);
    await updateMessageFields(controller.chatId, controller.messageId, {
      progress: 100,
      statusText: 'Completed',
      speedBps: controller.snapshot.speedBps
    });
    onComplete?.(controller.id);
    setTimeout(() => {
      pc.close();
      cleanupSignal();
    }, 1500);
  };

  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  await sendSignal('offer', {
    transferId: controller.id,
    chatId: controller.chatId,
    messageId: controller.messageId,
    from: controller.snapshot.senderId,
    to: peerUid,
    offer: { type: offer.type, sdp: offer.sdp },
    createdAt: Date.now()
  });

  // Timeout if peer does not answer WebRTC handshake within 20s
  setTimeout(async () => {
    if (channel.readyState !== 'open' && !controller.cancelled && controller.snapshot.progress === 0) {
      pc.close();
      cleanupSignal();
      controller.snapshot.state = 'failed';
      upsertTransferRecord(controller.snapshot);
      await updateMessageFields(controller.chatId, controller.messageId, {
        statusText: 'Peer unreachable (Retry or enable R2)'
      });
      onError?.('পিয়ারের সাথে P2P সংযোগ হয়নি। রিসিভার অনলাইনে আছে কিনা দেখুন।');
    }
  }, 20000);
}

/* ==========================================================================
   WebRTC DataChannel Receiver (Two-Way Incoming 4GB+ Listener)
   ========================================================================== */

export async function listenIncomingFileTransfers(currentUid, { onProgress, onComplete } = {}) {
  const services = await getBackendServices();

  const handleOffer = async (signalData) => {
    const { transferId, chatId, messageId, from, to, offer, createdAt } = signalData || {};
    if (!transferId || to !== currentUid || !offer || activeIncomingPcs.has(transferId)) return;
    if (createdAt && Date.now() - createdAt > 60000) return;

    const pc = new RTCPeerConnection(WEBRTC_ICE_CONFIG);
    const pendingReceiverIce = [];
    pc._addOrQueueIce = async (cand) => {
      if (!cand) return;
      if (!pc.currentRemoteDescription) {
        pendingReceiverIce.push(cand);
        return;
      }
      await pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
    };
    activeIncomingPcs.set(transferId, pc);

    const sendReplySignal = async (kind, payload) => {
      if (services.mode === 'firebase') {
        const { rtdb, sdk } = services;
        const { ref, set, push } = sdk.rtdbMod;
        if (kind === 'answer') {
          await set(ref(rtdb, `fileSignals/${transferId}/answer`), payload);
        } else if (kind === 'calleeIce') {
          await push(ref(rtdb, `fileSignals/${transferId}/calleeIce`), payload);
        }
      } else {
        emitLocalSync({
          type: 'file-signal',
          transferId,
          kind,
          to: from,
          from: currentUid,
          payload
        });
      }
    };

    pc.onicecandidate = (e) => {
      if (e.candidate) sendReplySignal('calleeIce', e.candidate.toJSON());
    };

    let meta = null;
    const receivedChunks = [];
    let receivedBytes = 0;
    const startTime = Date.now();
    let lastUi = 0;

    pc.ondatachannel = (event) => {
      const ch = event.channel;
      ch.binaryType = 'arraybuffer';

      ch.onmessage = async (msgEvt) => {
        if (typeof msgEvt.data === 'string') {
          const ctrl = JSON.parse(msgEvt.data);
          if (ctrl.type === 'meta') {
            meta = ctrl;
            upsertTransferRecord({
              id: transferId,
              chatId: ctrl.chatId || chatId,
              senderId: from,
              peerId: currentUid,
              fileName: ctrl.name,
              fileSize: ctrl.size,
              transferredBytes: 0,
              progress: 0,
              speedBps: 0,
              etaSec: 0,
              mode: 'WebRTC P2P (64KB Chunk)',
              state: 'transferring',
              direction: 'incoming',
              timestamp: Date.now()
            });
          } else if (ctrl.type === 'eof' && meta) {
            const blob = new Blob(receivedChunks, { type: meta.mimeType || 'application/octet-stream' });
            Object.defineProperty(blob, 'name', { value: meta.name });
            registerLocalFile(transferId, blob);

            upsertTransferRecord({
              id: transferId,
              transferredBytes: receivedBytes,
              progress: 100,
              state: 'completed',
              etaSec: 0
            });
            await updateMessageFields(meta.chatId || chatId, meta.messageId || messageId, {
              progress: 100,
              statusText: 'Completed'
            });
            onComplete?.(transferId, meta);
            setTimeout(() => {
              pc.close();
              activeIncomingPcs.delete(transferId);
            }, 1000);
          }
          return;
        }

        // Binary 64KB chunk
        receivedChunks.push(msgEvt.data);
        receivedBytes += msgEvt.data.byteLength;

        const now = Date.now();
        if (meta && (now - lastUi > 180 || receivedBytes >= meta.size)) {
          lastUi = now;
          const elapsed = Math.max(0.2, (now - startTime) / 1000);
          const speedBps = receivedBytes / elapsed;
          const progress = Math.min(100, Math.round((receivedBytes / meta.size) * 100));
          const etaSec = speedBps > 0 ? Math.ceil((meta.size - receivedBytes) / speedBps) : 0;

          upsertTransferRecord({
            id: transferId,
            transferredBytes: receivedBytes,
            progress,
            speedBps,
            etaSec
          });
          onProgress?.({ id: transferId, progress, speedBps, etaSec });
        }
      };
    };

    await pc.setRemoteDescription(new RTCSessionDescription(offer));
    while (pendingReceiverIce.length) {
      await pc.addIceCandidate(new RTCIceCandidate(pendingReceiverIce.shift())).catch(() => {});
    }
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    await sendReplySignal('answer', { type: answer.type, sdp: answer.sdp });

    if (services.mode === 'firebase') {
      const { rtdb, sdk } = services;
      const { ref, onChildAdded } = sdk.rtdbMod;
      onChildAdded(ref(rtdb, `fileSignals/${transferId}/callerIce`), async (snap) => {
        await pc._addOrQueueIce(snap.val());
      });
    }
  };

  if (services.mode === 'firebase') {
    const { rtdb, sdk } = services;
    const { ref, onChildAdded, off } = sdk.rtdbMod;
    const sigRoot = ref(rtdb, 'fileSignals');
    onChildAdded(sigRoot, (snap) => {
      handleOffer(snap.val());
    });
    return () => off(sigRoot);
  }

  return onLocalSync(async (evt) => {
    if (evt.type !== 'file-signal' || evt.to !== currentUid) return;
    if (evt.kind === 'offer') {
      await handleOffer(evt.payload);
    } else if (evt.kind === 'callerIce') {
      const pc = activeIncomingPcs.get(evt.transferId);
      if (pc?._addOrQueueIce) await pc._addOrQueueIce(evt.payload);
    }
  });
}

/* ==========================================================================
   Cloudflare R2 Presigned Multipart Resumable Upload
   ========================================================================== */

async function runCloudflareR2MultipartUpload(r2, controller, file, onProgress, onComplete, onError) {
  const { workerBaseUrl, multipartChunkSize } = r2;
  const startTime = Date.now();

  try {
    const initRes = await fetch(`${workerBaseUrl}/multipart/create`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileName: file.name, contentType: file.type, fileSize: file.size })
    });
    if (!initRes.ok) throw new Error('R2 Multipart init failed');
    const { uploadId, key } = await initRes.json();

    const totalParts = Math.max(1, Math.ceil(file.size / multipartChunkSize));
    const parts = [];
    let uploadedBytes = 0;

    for (let partNumber = 1; partNumber <= totalParts; partNumber++) {
      if (controller.cancelled) return;
      while (controller.paused) {
        await sleep(200);
        if (controller.cancelled) return;
      }

      const start = (partNumber - 1) * multipartChunkSize;
      const end = Math.min(file.size, start + multipartChunkSize);
      const chunk = file.slice(start, end);

      const signRes = await fetch(`${workerBaseUrl}/multipart/sign-part`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key, uploadId, partNumber })
      });
      if (!signRes.ok) throw new Error(`Sign part ${partNumber} failed`);
      const { url } = await signRes.json();

      const putRes = await fetch(url, { method: 'PUT', body: chunk });
      if (!putRes.ok) throw new Error(`Part ${partNumber} upload failed`);

      const etag = putRes.headers.get('ETag') || `"part-${partNumber}"`;
      parts.push({ PartNumber: partNumber, ETag: etag });
      uploadedBytes += chunk.size;

      const elapsedSec = Math.max(0.2, (Date.now() - startTime) / 1000);
      const speedBps = uploadedBytes / elapsedSec;
      const progress = Math.min(100, Math.round((uploadedBytes / file.size) * 100));
      const etaSec = speedBps > 0 ? Math.ceil((file.size - uploadedBytes) / speedBps) : 0;

      controller.snapshot.transferredBytes = uploadedBytes;
      controller.snapshot.progress = progress;
      controller.snapshot.speedBps = speedBps;
      controller.snapshot.etaSec = etaSec;
      onProgress?.(controller.snapshot);
    }

    const completeRes = await fetch(`${workerBaseUrl}/multipart/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key, uploadId, parts })
    });
    if (!completeRes.ok) throw new Error('R2 Multipart complete failed');
    const { downloadUrl } = await completeRes.json();

    controller.snapshot.state = 'completed';
    controller.snapshot.progress = 100;
    controller.snapshot.downloadUrl = downloadUrl;
    upsertTransferRecord(controller.snapshot);

    await updateMessageFields(controller.chatId, controller.messageId, {
      progress: 100,
      statusText: 'Uploaded to Cloudflare R2',
      mediaUrl: downloadUrl
    });
    onComplete?.(controller.id);
  } catch (err) {
    controller.snapshot.state = 'failed';
    upsertTransferRecord(controller.snapshot);
    await updateMessageFields(controller.chatId, controller.messageId, {
      statusText: 'R2 Upload Failed'
    });
    onError?.(err.message || 'Cloudflare R2 আপলোড ব্যর্থ হয়েছে');
  }
}

function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('ফাইল পড়া যায়নি'));
    reader.onloadend = () => resolve(reader.result);
    reader.readAsDataURL(file);
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
