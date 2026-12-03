/* ==========================================================================
   ChatHive Two-Way WebRTC Audio & Video Calling Module
   - Real RTCPeerConnection Signaling (Firebase RTDB + Cross-Tab BroadcastChannel)
   - Incoming Call Listener, Accept / Decline + Web Audio Ringtone
   - Fullscreen & PiP Mini Window, Mic Mute, Camera Toggle, Switch Camera, Screen Share
   ========================================================================== */

import {
  WEBRTC_ICE_CONFIG,
  getBackendServices,
  loadLocalDb,
  saveLocalDb,
  emitLocalSync,
  onLocalSync,
  formatDuration,
  renderAvatarHtml,
  showToast,
  uid
} from './firebase-config.js';
import { getUserById } from './friends.js';
import {
  dispatchPushNotification,
  showSystemNotification,
  startIncomingRingtone,
  startOutgoingRingback,
  stopIncomingRingtone,
  stopOutgoingRingback
} from './push-client.js';

export class CallController {
  constructor({ onCallLogged }) {
    this.onCallLogged = onCallLogged;
    this.pc = null;
    this.localStream = null;
    this.screenStream = null;
    this.remoteStream = null;
    this.activeCall = null;
    this.pendingIncoming = null;
    this.timerHandle = null;
    this.seconds = 0;
    this.micMuted = false;
    this.camOff = false;
    this.facingMode = 'user';
    this.isScreenSharing = false;
    this.ringtoneTimer = null;
    this.audioCtx = null;
    this.unsubCallSignals = null;
    this.unsubActiveCall = null;
    this.handledCallIds = new Set();
    this.pendingIceQueue = [];

    this.els = {
      incomingModal: document.getElementById('incoming-call-modal'),
      incomingAvatar: document.getElementById('incoming-caller-avatar'),
      incomingName: document.getElementById('incoming-caller-name'),
      incomingBadge: document.getElementById('incoming-call-type-badge'),
      incomingAccept: document.getElementById('incoming-accept-btn'),
      incomingDecline: document.getElementById('incoming-decline-btn'),

      overlay: document.getElementById('active-call-overlay'),
      pipToggle: document.getElementById('call-pip-toggle'),
      timer: document.getElementById('call-duration-timer'),
      remoteVideo: document.getElementById('remote-video-el'),
      localVideo: document.getElementById('local-video-el'),
      avatarStage: document.getElementById('call-avatar-stage'),
      peerAvatar: document.getElementById('call-peer-avatar'),
      peerName: document.getElementById('call-peer-name'),
      statusText: document.getElementById('call-status-text'),

      muteBtn: document.getElementById('call-mute-btn'),
      camBtn: document.getElementById('call-cam-btn'),
      switchCamBtn: document.getElementById('call-switch-cam-btn'),
      screenBtn: document.getElementById('call-screen-btn'),
      endBtn: document.getElementById('call-end-btn')
    };

    this.bindUI();
  }

  bindUI() {
    this.els.pipToggle?.addEventListener('click', () => {
      this.els.overlay.classList.toggle('pip-mode');
    });

    this.els.muteBtn?.addEventListener('click', () => this.toggleMic());
    this.els.camBtn?.addEventListener('click', () => this.toggleCamera());
    this.els.switchCamBtn?.addEventListener('click', () => this.switchCamera());
    this.els.screenBtn?.addEventListener('click', () => this.toggleScreenShare());
    this.els.endBtn?.addEventListener('click', () => this.endCall('completed', true));

    this.els.incomingDecline?.addEventListener('click', () => this.declineIncoming());
    this.els.incomingAccept?.addEventListener('click', () => this.acceptIncoming());
  }

  /**
   * Listen for real incoming WebRTC calls (Firebase RTDB & Cross-Tab BroadcastChannel)
   */
  async startListeningIncoming(currentUser) {
    this.stopListeningIncoming();
    if (!currentUser?.uid) return;

    const services = await getBackendServices();

    const handleIncomingOffer = async (callData) => {
      if (!callData || callData.calleeId !== currentUser.uid || callData.status !== 'ringing') return;
      if (this.handledCallIds.has(callData.id) || this.activeCall || this.pendingIncoming) return;
      // Ignore stale calls older than 45s
      if (Date.now() - (callData.createdAt || 0) > 45000) return;

      this.handledCallIds.add(callData.id);
      const caller = await getUserById(callData.callerId);
      if (!caller) return;

      this.pendingIncoming = {
        id: callData.id,
        currentUser,
        peer: caller,
        type: callData.type || 'video',
        direction: 'incoming',
        offer: callData.offer,
        startedAt: Date.now()
      };

      this.els.incomingAvatar.innerHTML = renderAvatarHtml(caller, 'avatar-lg');
      this.els.incomingName.textContent = caller.fullName || caller.username;
      this.els.incomingBadge.textContent =
        callData.type === 'video' ? 'HD Video Call' : 'HD Audio Call';
      this.els.incomingModal.classList.remove('hidden');
      startIncomingRingtone();

      if (document.visibilityState !== 'visible') {
        showSystemNotification({
          title: `${caller.fullName || caller.username} কল দিচ্ছেন...`,
          body: callData.type === 'video' ? '🎥 ইনকামিং ভিডিও কল — রিসিভ করতে ট্যাপ করুন' : '📞 ইনকামিং অডিও কল — রিসিভ করতে ট্যাপ করুন',
          tag: `chathive-call-${callData.id}`,
          requireInteraction: true,
          data: { type: 'call', callId: callData.id, senderId: caller.uid },
          actions: [
            { action: 'accept', title: 'Accept Call' },
            { action: 'decline', title: 'Decline' }
          ]
        });
      }
    };

    if (services.mode === 'firebase') {
      const { rtdb, sdk } = services;
      const { ref, onChildAdded, onChildChanged, off } = sdk.rtdbMod;
      const callsRoot = ref(rtdb, 'calls');
      onChildAdded(callsRoot, (snap) => {
        handleIncomingOffer({ id: snap.key, ...snap.val() });
      });
      onChildChanged(callsRoot, (snap) => {
        const val = snap.val();
        if (this.pendingIncoming?.id === snap.key && (val?.status === 'ended' || val?.status === 'cancelled')) {
          stopIncomingRingtone();
          this.els.incomingModal.classList.add('hidden');
          this.pendingIncoming = null;
          showToast('কলটি কেটে দেওয়া হয়েছে', 'info');
        }
      });
      this.unsubCallSignals = () => off(callsRoot);
      return;
    }

    this.unsubCallSignals = onLocalSync(async (evt) => {
      if (evt.type !== 'call-signal') return;
      if (evt.kind === 'offer' && evt.to === currentUser.uid) {
        await handleIncomingOffer(evt.payload);
      } else if (evt.kind === 'status' && this.pendingIncoming?.id === evt.callId) {
        if (evt.status === 'ended' || evt.status === 'cancelled') {
          stopIncomingRingtone();
          this.els.incomingModal.classList.add('hidden');
          this.pendingIncoming = null;
          showToast('কলটি কেটে দেওয়া হয়েছে', 'info');
        }
      }
    });
  }

  stopListeningIncoming() {
    this.unsubCallSignals?.();
    this.unsubCallSignals = null;
  }

  async startOutgoingCall({ currentUser, peer, type = 'video' }) {
    if (!peer) {
      showToast('কল করার জন্য একজন বন্ধু সিলেক্ট করুন', 'error');
      return;
    }
    if (this.activeCall) {
      showToast('ইতিমধ্যেই একটি কল চলছে', 'info');
      return;
    }

    const callId = uid('call');
    this.activeCall = {
      id: callId,
      currentUser,
      peer,
      type,
      direction: 'outgoing',
      startedAt: Date.now(),
      connected: false
    };

    this.openCallOverlay(peer, type, 'Ringing...');
    startOutgoingRingback();
    await this.setupLocalMedia(type);
    this.setupPeerConnection(callId, 'outgoing', peer.uid);

    // Send Web Push notification so the peer's phone/PC rings even in background
    dispatchPushNotification({
      toUserId: peer.uid,
      type: 'call',
      title: `${currentUser.fullName || currentUser.username} কল দিচ্ছেন...`,
      body: type === 'video' ? '🎥 ইনকামিং ভিডিও কল — রিসিভ করতে ট্যাপ করুন' : '📞 ইনকামিং অডিও কল — রিসিভ করতে ট্যাপ করুন',
      senderId: currentUser.uid,
      senderName: currentUser.fullName || currentUser.username,
      callId,
      callType: type
    });

    const services = await getBackendServices();
    const offer = await this.pc.createOffer({
      offerToReceiveAudio: true,
      offerToReceiveVideo: type === 'video'
    });
    await this.pc.setLocalDescription(offer);

    // Auto-end unanswered outgoing ring after 45 seconds
    setTimeout(() => {
      if (this.activeCall?.id === callId && !this.activeCall.connected) {
        showToast('কোনো সাড়া পাওয়া যায়নি (No Answer)', 'info');
        this.endCall('missed', true);
      }
    }, 45000);

    const callPayload = {
      id: callId,
      callerId: currentUser.uid,
      calleeId: peer.uid,
      type,
      offer: { type: offer.type, sdp: offer.sdp },
      status: 'ringing',
      createdAt: Date.now()
    };

    if (services.mode === 'firebase') {
      const { rtdb, sdk } = services;
      const { ref, set, onValue, onChildAdded, off } = sdk.rtdbMod;
      await set(ref(rtdb, `calls/${callId}`), callPayload);

      const callRef = ref(rtdb, `calls/${callId}`);
      const calleeIceRef = ref(rtdb, `calls/${callId}/calleeCandidates`);

      onValue(callRef, async (snap) => {
        const val = snap.val();
        if (!val || !this.activeCall) return;
        if (val.answer && this.pc && !this.pc.currentRemoteDescription) {
          await this.pc.setRemoteDescription(new RTCSessionDescription(val.answer));
          await this.flushPendingIce();
          this.onCallConnected();
        }
        if (val.status === 'declined') {
          showToast('কল রিসিভ করা হয়নি (Declined)', 'info');
          this.endCall('declined', false);
        } else if (val.status === 'ended') {
          this.endCall('completed', false);
        }
      });

      onChildAdded(calleeIceRef, async (snap) => {
        const cand = snap.val();
        if (cand) await this.addOrQueueIce(cand);
      });

      this.unsubActiveCall = () => {
        off(callRef);
        off(calleeIceRef);
      };
    } else {
      emitLocalSync({ type: 'call-signal', kind: 'offer', callId, to: peer.uid, payload: callPayload });
      this.unsubActiveCall = onLocalSync(async (evt) => {
        if (evt.type !== 'call-signal' || evt.callId !== callId) return;
        if (evt.kind === 'answer' && this.pc && !this.pc.currentRemoteDescription) {
          await this.pc.setRemoteDescription(new RTCSessionDescription(evt.payload));
          await this.flushPendingIce();
          this.onCallConnected();
        } else if (evt.kind === 'calleeIce') {
          await this.addOrQueueIce(evt.payload);
        } else if (evt.kind === 'status') {
          if (evt.status === 'declined') {
            showToast('কল রিসিভ করা হয়নি (Declined)', 'info');
            this.endCall('declined', false);
          } else if (evt.status === 'ended') {
            this.endCall('completed', false);
          }
        }
      });
    }
  }

  async acceptIncoming() {
    stopIncomingRingtone();
    this.els.incomingModal.classList.add('hidden');
    if (!this.pendingIncoming) return;

    const incoming = this.pendingIncoming;
    this.pendingIncoming = null;
    this.activeCall = { ...incoming, connected: false };

    this.openCallOverlay(incoming.peer, incoming.type, 'সংযোগ স্থাপন হচ্ছে...');
    await this.setupLocalMedia(incoming.type);
    this.setupPeerConnection(incoming.id, 'incoming', incoming.peer.uid);

    await this.pc.setRemoteDescription(new RTCSessionDescription(incoming.offer));
    await this.flushPendingIce();
    const answer = await this.pc.createAnswer();
    await this.pc.setLocalDescription(answer);

    const services = await getBackendServices();
    if (services.mode === 'firebase') {
      const { rtdb, sdk } = services;
      const { ref, update, onChildAdded, onValue, off } = sdk.rtdbMod;
      await update(ref(rtdb, `calls/${incoming.id}`), {
        answer: { type: answer.type, sdp: answer.sdp },
        status: 'accepted'
      });

      const callerIceRef = ref(rtdb, `calls/${incoming.id}/callerCandidates`);
      const statusRef = ref(rtdb, `calls/${incoming.id}/status`);

      onChildAdded(callerIceRef, async (snap) => {
        const cand = snap.val();
        if (cand) await this.addOrQueueIce(cand);
      });

      onValue(statusRef, (snap) => {
        if (snap.val() === 'ended' && this.activeCall) {
          this.endCall('completed', false);
        }
      });

      this.unsubActiveCall = () => {
        off(callerIceRef);
        off(statusRef);
      };
    } else {
      emitLocalSync({
        type: 'call-signal',
        kind: 'answer',
        callId: incoming.id,
        to: incoming.peer.uid,
        payload: { type: answer.type, sdp: answer.sdp }
      });

      this.unsubActiveCall = onLocalSync(async (evt) => {
        if (evt.type !== 'call-signal' || evt.callId !== incoming.id) return;
        if (evt.kind === 'callerIce') {
          await this.addOrQueueIce(evt.payload);
        } else if (evt.kind === 'status' && evt.status === 'ended') {
          this.endCall('completed', false);
        }
      });
    }

    this.onCallConnected();
  }

  async declineIncoming() {
    stopIncomingRingtone();
    this.els.incomingModal.classList.add('hidden');
    if (!this.pendingIncoming) return;

    const declined = this.pendingIncoming;
    this.pendingIncoming = null;

    const services = await getBackendServices();
    if (services.mode === 'firebase') {
      const { rtdb, sdk } = services;
      await sdk.rtdbMod.update(sdk.rtdbMod.ref(rtdb, `calls/${declined.id}`), { status: 'declined' });
    } else {
      emitLocalSync({
        type: 'call-signal',
        kind: 'status',
        callId: declined.id,
        status: 'declined'
      });
    }

    this.logCall({
      peerId: declined.peer.uid,
      type: declined.type,
      direction: 'incoming',
      status: 'declined',
      durationSec: 0
    });
    showToast('কল ডিক্লাইন করা হয়েছে', 'info');
  }

  async addOrQueueIce(candidateInit) {
    if (!candidateInit) return;
    if (!this.pc || !this.pc.currentRemoteDescription) {
      this.pendingIceQueue.push(candidateInit);
      return;
    }
    await this.pc.addIceCandidate(new RTCIceCandidate(candidateInit)).catch(() => {});
  }

  async flushPendingIce() {
    if (!this.pc || !this.pc.currentRemoteDescription || !this.pendingIceQueue.length) return;
    const queue = this.pendingIceQueue.splice(0);
    for (const cand of queue) {
      await this.pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
    }
  }

  setupPeerConnection(callId, role, peerUid) {
    this.pendingIceQueue = [];
    this.pc = new RTCPeerConnection(WEBRTC_ICE_CONFIG);

    if (this.localStream) {
      this.localStream.getTracks().forEach((track) => this.pc.addTrack(track, this.localStream));
    }

    this.remoteStream = new MediaStream();
    this.pc.ontrack = (event) => {
      const stream = event.streams?.[0];
      if (stream) {
        stream.getTracks().forEach((t) => this.remoteStream.addTrack(t));
      } else if (event.track) {
        this.remoteStream.addTrack(event.track);
      }
      this.els.remoteVideo.srcObject = this.remoteStream;
      if (this.remoteStream.getVideoTracks().length > 0) {
        this.els.remoteVideo.classList.remove('hidden');
        this.els.avatarStage.classList.add('hidden');
      }
    };

    this.pc.onicecandidate = async (event) => {
      if (!event.candidate) return;
      const candJson = event.candidate.toJSON();
      const services = await getBackendServices();
      const bucket = role === 'outgoing' ? 'callerCandidates' : 'calleeCandidates';

      if (services.mode === 'firebase') {
        const { rtdb, sdk } = services;
        await sdk.rtdbMod.push(sdk.rtdbMod.ref(rtdb, `calls/${callId}/${bucket}`), candJson);
      } else {
        emitLocalSync({
          type: 'call-signal',
          kind: role === 'outgoing' ? 'callerIce' : 'calleeIce',
          callId,
          to: peerUid,
          payload: candJson
        });
      }
    };
  }

  openCallOverlay(peer, type, statusLabel) {
    this.seconds = 0;
    this.micMuted = false;
    this.camOff = type === 'audio';
    this.isScreenSharing = false;

    this.els.overlay.classList.remove('hidden', 'pip-mode');
    this.els.timer.textContent = '00:00';
    this.els.peerAvatar.innerHTML = renderAvatarHtml(peer, 'avatar-lg');
    this.els.peerName.textContent = peer.fullName || peer.username;
    this.els.statusText.textContent = statusLabel;
    this.els.avatarStage.classList.remove('hidden');
    this.els.remoteVideo.classList.add('hidden');
    this.els.localVideo.classList.add('hidden');
    this.updateControlButtons();
  }

  async setupLocalMedia(type) {
    if (!navigator.mediaDevices?.getUserMedia) {
      showToast('এই ব্রাউজারটি WebRTC মিডিয়া সাপোর্ট করে না', 'error');
      return;
    }
    try {
      this.localStream = await navigator.mediaDevices.getUserMedia({
        audio: true,
        video: type === 'video' ? { facingMode: this.facingMode } : false
      });
      if (type === 'video' && this.localStream.getVideoTracks().length > 0) {
        this.els.localVideo.srcObject = this.localStream;
        this.els.localVideo.classList.remove('hidden');
      }
    } catch {
      showToast('মাইক বা ক্যামেরা পারমিশন পাওয়া যায়নি', 'error');
    }
  }

  onCallConnected() {
    if (!this.activeCall || this.activeCall.connected) return;
    stopOutgoingRingback();
    stopIncomingRingtone();
    this.activeCall.connected = true;
    this.els.statusText.textContent =
      this.activeCall.type === 'video' ? 'Connected • HD Video' : 'Connected • HD Audio';

    clearInterval(this.timerHandle);
    this.timerHandle = setInterval(() => {
      this.seconds += 1;
      this.els.timer.textContent = formatDuration(this.seconds);
    }, 1000);
  }

  toggleMic() {
    this.micMuted = !this.micMuted;
    this.localStream?.getAudioTracks().forEach((t) => {
      t.enabled = !this.micMuted;
    });
    this.updateControlButtons();
  }

  async toggleCamera() {
    this.camOff = !this.camOff;
    if (this.localStream && this.localStream.getVideoTracks().length > 0) {
      this.localStream.getVideoTracks().forEach((t) => {
        t.enabled = !this.camOff;
      });
    } else if (!this.camOff && navigator.mediaDevices?.getUserMedia) {
      try {
        const camStream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: this.facingMode }
        });
        const track = camStream.getVideoTracks()[0];
        if (!this.localStream) this.localStream = new MediaStream();
        this.localStream.addTrack(track);
        this.pc?.addTrack(track, this.localStream);
        this.els.localVideo.srcObject = this.localStream;
        this.els.localVideo.classList.remove('hidden');
      } catch {
        this.camOff = true;
      }
    }
    this.updateControlButtons();
  }

  async switchCamera() {
    this.facingMode = this.facingMode === 'user' ? 'environment' : 'user';
    if (!navigator.mediaDevices?.getUserMedia || this.camOff) {
      showToast(`ক্যামেরা মোড: ${this.facingMode === 'user' ? 'Front' : 'Back'}`, 'info');
      return;
    }
    try {
      this.localStream?.getVideoTracks().forEach((t) => t.stop());
      const newStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: this.facingMode },
        audio: false
      });
      const newTrack = newStream.getVideoTracks()[0];
      if (!this.localStream) this.localStream = new MediaStream();
      this.localStream.getVideoTracks().forEach((t) => this.localStream.removeTrack(t));
      this.localStream.addTrack(newTrack);
      this.els.localVideo.srcObject = this.localStream;

      const sender = this.pc?.getSenders().find((s) => s.track?.kind === 'video');
      if (sender) await sender.replaceTrack(newTrack);

      showToast(`ক্যামেরা সুইচ হয়েছে (${this.facingMode})`, 'success');
    } catch {
      showToast('অন্য ক্যামেরা পাওয়া যায়নি', 'info');
    }
  }

  async toggleScreenShare() {
    if (this.isScreenSharing) {
      this.screenStream?.getTracks().forEach((t) => t.stop());
      this.screenStream = null;
      this.isScreenSharing = false;
      const camTrack = this.localStream?.getVideoTracks()[0] || null;
      const sender = this.pc?.getSenders().find((s) => s.track?.kind === 'video');
      if (sender && camTrack) await sender.replaceTrack(camTrack);
      this.updateControlButtons();
      return;
    }

    if (!navigator.mediaDevices?.getDisplayMedia) {
      showToast('এই ব্রাউজারে স্ক্রিন শেয়ারিং সাপোর্টেড নয়', 'error');
      return;
    }

    try {
      this.screenStream = await navigator.mediaDevices.getDisplayMedia({ video: true });
      const screenTrack = this.screenStream.getVideoTracks()[0];
      screenTrack.onended = () => {
        if (this.isScreenSharing) this.toggleScreenShare();
      };
      const sender = this.pc?.getSenders().find((s) => s.track?.kind === 'video');
      if (sender) {
        await sender.replaceTrack(screenTrack);
      } else if (this.pc) {
        this.pc.addTrack(screenTrack, this.screenStream);
      }
      this.isScreenSharing = true;
      this.updateControlButtons();
      showToast('স্ক্রিন শেয়ারিং চালু হয়েছে', 'success');
    } catch {
      showToast('স্ক্রিন শেয়ার বাতিল করা হয়েছে', 'info');
    }
  }

  updateControlButtons() {
    this.els.muteBtn.classList.toggle('active-off', this.micMuted);
    this.els.muteBtn.textContent = this.micMuted ? '🔇' : '🎤';
    this.els.camBtn.classList.toggle('active-off', this.camOff);
    this.els.camBtn.textContent = this.camOff ? '🚫' : '📷';
    this.els.screenBtn.classList.toggle('active-off', this.isScreenSharing);
  }

  async endCall(status = 'completed', notifyPeer = true) {
    clearInterval(this.timerHandle);
    stopIncomingRingtone();
    stopOutgoingRingback();
    this.unsubActiveCall?.();
    this.unsubActiveCall = null;

    const finished = this.activeCall;
    this.activeCall = null;

    this.localStream?.getTracks().forEach((t) => t.stop());
    this.screenStream?.getTracks().forEach((t) => t.stop());
    this.pc?.close();

    this.localStream = null;
    this.screenStream = null;
    this.pc = null;

    this.els.overlay.classList.add('hidden', 'pip-mode');
    this.els.remoteVideo.srcObject = null;
    this.els.localVideo.srcObject = null;

    if (finished && notifyPeer) {
      const services = await getBackendServices();
      if (services.mode === 'firebase') {
        const { rtdb, sdk } = services;
        await sdk.rtdbMod
          .update(sdk.rtdbMod.ref(rtdb, `calls/${finished.id}`), { status: 'ended' })
          .catch(() => {});
      } else {
        emitLocalSync({
          type: 'call-signal',
          kind: 'status',
          callId: finished.id,
          status: 'ended'
        });
      }
    }

    if (finished) {
      this.logCall({
        peerId: finished.peer.uid,
        type: finished.type,
        direction: finished.direction,
        status: finished.connected ? status : 'missed',
        durationSec: this.seconds
      });
    }
  }

  logCall(entry) {
    const db = loadLocalDb();
    db.calls = db.calls || [];
    db.calls.unshift({
      id: uid('call'),
      ...entry,
      timestamp: Date.now()
    });
    saveLocalDb(db);
    this.onCallLogged?.();
  }

  getCallHistory() {
    const db = loadLocalDb();
    return db.calls || [];
  }

  startRingtone() {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      this.audioCtx = new AudioCtx();
      const playTone = () => {
        if (!this.audioCtx) return;
        const osc = this.audioCtx.createOscillator();
        const gain = this.audioCtx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(523.25, this.audioCtx.currentTime);
        gain.gain.setValueAtTime(0.08, this.audioCtx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, this.audioCtx.currentTime + 0.45);
        osc.connect(gain);
        gain.connect(this.audioCtx.destination);
        osc.start();
        osc.stop(this.audioCtx.currentTime + 0.45);
      };
      playTone();
      this.ringtoneTimer = setInterval(playTone, 1400);
    } catch {
      // ignore autoplay restriction
    }
  }

  stopRingtone() {
    clearInterval(this.ringtoneTimer);
    this.ringtoneTimer = null;
    if (this.audioCtx) {
      this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
  }
}
