/* ==========================================================================
   ChatHive Push Notification & Sound/Ringtone Client Engine
   - VAPID Web Push Subscription to Push Server (/api/subscribe)
   - Push Dispatch for Text ("হাই"), Video, Audio, File & Call Notifications
   - OS / PWA Notification Display via ServiceWorkerRegistration.showNotification
   - Unlocked Web Audio Engine (Incoming Ringtone, Outgoing Ringback, Message Chime)
   ========================================================================== */

import { getActivePushServerConfig } from './firebase-config.js';

let sharedAudioCtx = null;
let ringtoneInterval = null;
let ringbackInterval = null;
let audioUnlocked = false;

/* ==========================================================================
   Unlocked Audio & Ringtone Engine (Works on Mobile & Desktop Browsers)
   ========================================================================== */

export function initAudioUnlockListeners() {
  const unlock = () => {
    unlockAudioEngine();
    window.removeEventListener('pointerdown', unlock);
    window.removeEventListener('keydown', unlock);
  };
  window.addEventListener('pointerdown', unlock, { passive: true });
  window.addEventListener('keydown', unlock, { passive: true });
}

export function unlockAudioEngine() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
      sharedAudioCtx = new AudioCtx();
    }
    if (sharedAudioCtx.state === 'suspended') {
      sharedAudioCtx.resume().catch(() => {});
    }
    audioUnlocked = true;
    return sharedAudioCtx;
  } catch {
    return null;
  }
}

export function playMessageChime() {
  const ctx = unlockAudioEngine();
  if (!ctx) return;
  try {
    const now = ctx.currentTime;
    const playNote = (freq, startOffset, dur) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + startOffset);
      gain.gain.setValueAtTime(0.001, now + startOffset);
      gain.gain.linearRampToValueAtTime(0.09, now + startOffset + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + startOffset + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + startOffset);
      osc.stop(now + startOffset + dur);
    };
    playNote(659.25, 0, 0.14);
    playNote(880.0, 0.11, 0.22);
  } catch {
    // ignore audio playback restriction
  }
}

export function startIncomingRingtone() {
  stopIncomingRingtone();
  const ctx = unlockAudioEngine();

  const playPattern = () => {
    if (navigator.vibrate) {
      navigator.vibrate([400, 200, 400, 200]);
    }
    if (!ctx) return;
    try {
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
      const now = ctx.currentTime;
      [0, 0.36].forEach((offset) => {
        const osc1 = ctx.createOscillator();
        const osc2 = ctx.createOscillator();
        const gain = ctx.createGain();
        osc1.type = 'sine';
        osc2.type = 'sine';
        osc1.frequency.setValueAtTime(523.25, now + offset);
        osc2.frequency.setValueAtTime(659.25, now + offset);
        gain.gain.setValueAtTime(0.001, now + offset);
        gain.gain.linearRampToValueAtTime(0.11, now + offset + 0.03);
        gain.gain.exponentialRampToValueAtTime(0.001, now + offset + 0.32);
        osc1.connect(gain);
        osc2.connect(gain);
        gain.connect(ctx.destination);
        osc1.start(now + offset);
        osc2.start(now + offset);
        osc1.stop(now + offset + 0.33);
        osc2.stop(now + offset + 0.33);
      });
    } catch {
      // ignore autoplay block
    }
  };

  playPattern();
  ringtoneInterval = setInterval(playPattern, 1800);
}

export function stopIncomingRingtone() {
  clearInterval(ringtoneInterval);
  ringtoneInterval = null;
  if (navigator.vibrate) navigator.vibrate(0);
}

export function startOutgoingRingback() {
  stopOutgoingRingback();
  const ctx = unlockAudioEngine();
  if (!ctx) return;

  const playBeep = () => {
    try {
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(440, now);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.05, now + 0.04);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.75);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.76);
    } catch {
      // ignore
    }
  };

  playBeep();
  ringbackInterval = setInterval(playBeep, 2400);
}

export function stopOutgoingRingback() {
  clearInterval(ringbackInterval);
  ringbackInterval = null;
}

export function isAudioEngineReady() {
  return audioUnlocked;
}

/* ==========================================================================
   Web Push Subscription & Push Server API
   ========================================================================== */

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export async function requestNotificationPermission() {
  if (typeof Notification === 'undefined') return 'unsupported';
  if (Notification.permission === 'granted') return 'granted';
  if (Notification.permission === 'denied') return 'denied';
  return await Notification.requestPermission();
}

export async function registerPushSubscription(user) {
  if (!user?.uid) return { ok: false, reason: 'no_user' };
  const perm = typeof Notification !== 'undefined' ? Notification.permission : 'unsupported';
  if (perm !== 'granted') return { ok: false, reason: `permission_${perm}` };

  const cfg = getActivePushServerConfig();
  if (!cfg.enabled || !cfg.serverUrl) {
    return { ok: false, reason: 'push_server_unconfigured' };
  }

  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    return { ok: false, reason: 'push_unsupported' };
  }

  try {
    const reg = await navigator.serviceWorker.ready;
    const keyRes = await fetch(`${cfg.serverUrl.replace(/\/$/, '')}/api/vapid-public-key`);
    if (!keyRes.ok) return { ok: false, reason: 'push_server_unreachable' };
    const { publicKey } = await keyRes.json();

    let subscription = await reg.pushManager.getSubscription();
    if (!subscription) {
      subscription = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(publicKey)
      });
    }

    const subRes = await fetch(`${cfg.serverUrl.replace(/\/$/, '')}/api/subscribe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        userId: user.uid,
        subscription: subscription.toJSON(),
        deviceLabel: navigator.userAgent.includes('Mobile') ? 'Mobile PWA' : 'Desktop Browser'
      })
    });
    if (!subRes.ok) return { ok: false, reason: 'subscribe_failed' };
    return { ok: true, serverUrl: cfg.serverUrl };
  } catch (err) {
    return { ok: false, reason: err.message || 'push_server_error' };
  }
}

export async function unregisterPushSubscription(userId) {
  const cfg = getActivePushServerConfig();
  if (!userId || !cfg.serverUrl || !('serviceWorker' in navigator)) return;
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub) {
      await fetch(`${cfg.serverUrl.replace(/\/$/, '')}/api/unsubscribe`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId, endpoint: sub.endpoint })
      }).catch(() => {});
    }
  } catch {
    // ignore cleanup errors
  }
}

export async function dispatchPushNotification({
  toUserId,
  type = 'message',
  title,
  body,
  chatId = '',
  senderId = '',
  senderName = '',
  fileName = '',
  mediaUrl = '',
  image = '',
  callId = '',
  callType = ''
}) {
  const cfg = getActivePushServerConfig();
  if (!cfg.enabled || !cfg.serverUrl || !toUserId) return { ok: false, skipped: true };

  try {
    const res = await fetch(`${cfg.serverUrl.replace(/\/$/, '')}/api/notify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        toUserId,
        type,
        title,
        body,
        chatId,
        senderId,
        senderName,
        fileName,
        mediaUrl,
        image,
        callId,
        callType
      })
    });
    if (!res.ok) return { ok: false };
    return await res.json();
  } catch {
    return { ok: false };
  }
}

/**
 * Show OS/PWA Notification immediately via Service Worker (for live foreground/background tabs)
 */
export async function showSystemNotification({
  title,
  body,
  tag = 'chathive-msg',
  data = {},
  requireInteraction = false,
  image = '',
  actions = []
}) {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;

  const options = {
    body,
    icon: './assets/icon-192.png',
    badge: './assets/icon-192.png',
    tag,
    renotify: true,
    requireInteraction,
    vibrate: requireInteraction ? [350, 150, 350, 150, 350] : [180, 80, 180],
    data
  };
  if (image) options.image = image;
  if (actions.length) options.actions = actions;

  if ('serviceWorker' in navigator) {
    try {
      const reg = await navigator.serviceWorker.ready;
      await reg.showNotification(title, options);
      return;
    } catch {
      // fallback below
    }
  }

  try {
    new Notification(title, options);
  } catch {
    // ignore unsupported context
  }
}
