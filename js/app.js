/* ==========================================================================
   ChatHive Main Application Controller (Full Production App)
   - Routing, Theme Toggle, PWA Registration, Responsive 3-Column Layout
   - Real-Time Chat, Friends, Typing, Presence, Voice Notes, 4GB+ WebRTC/R2, Calls
   - In-App Cloud Backend Configuration (Firebase v10+ & Cloudflare R2)
   ========================================================================== */

import {
  getActiveFirebaseConfig,
  getActivePushServerConfig,
  getActiveR2Config,
  getBackendServices,
  saveCloudOverrides,
  escapeHtml,
  formatBytes,
  formatDuration,
  formatTime,
  renderAvatarHtml,
  showToast
} from './firebase-config.js';
import {
  dispatchPushNotification,
  initAudioUnlockListeners,
  playMessageChime,
  registerPushSubscription,
  requestNotificationPermission,
  showSystemNotification,
  unlockAudioEngine,
  unregisterPushSubscription
} from './push-client.js';
import {
  checkUsernameAvailability,
  loginUser,
  loginWithSocialProvider,
  logoutUser,
  processProfileImage,
  requestPasswordReset,
  restoreSession,
  signUpUser,
  updateCurrentUserProfile
} from './auth.js';
import {
  acceptFriendRequest,
  blockUser,
  getFriendRelations,
  getRelationStatus,
  getUserById,
  rejectOrCancelRequest,
  searchUsers,
  sendFriendRequest,
  subscribeFriendRelations,
  unblockUser,
  unfriendUser
} from './friends.js';
import {
  VoiceRecorderController,
  deleteMessageForEveryone,
  editMessageText,
  ensureChatWithPeer,
  extractSharedArtifacts,
  getChatById,
  getUserChats,
  markMessagesSeen,
  sendMessage,
  setPinnedMessage,
  setTypingStatus,
  subscribeChatMessages,
  subscribePeerPresence,
  subscribeTypingStatus,
  subscribeUserChats,
  toggleReaction
} from './chat.js';
import {
  cancelTransfer,
  downloadTransferredFile,
  getAllTransfers,
  getLocalFileHandle,
  listenIncomingFileTransfers,
  startFileTransfer,
  togglePauseTransfer
} from './file-transfer.js';
import { CallController } from './webrtc-call.js';
import { getP2PStatus, startP2PMesh, stopP2PMesh } from './p2p-mesh.js';

const EMOJIS = [
  '😀', '😂', '😍', '🥳', '🔥', '👍', '❤️', '🙏',
  '🎉', '🚀', '💯', '😎', '🤔', '😢', '👏', '✨',
  '📦', '🎥', '🎧', '📁', '⚡', '💬', '📞', '✅'
];

const appState = {
  mode: 'local',
  currentUser: null,
  activeNav: 'chats',
  friendsTab: 'all',
  infoTab: 'media',
  searchQuery: '',
  inChatQuery: '',
  activeChatId: null,
  activePeer: null,
  activeChatData: null,
  replyingTo: null,
  peerTyping: false,
  typingTimer: null,
  unsubChat: null,
  unsubTyping: null,
  unsubPresence: null,
  unsubGlobal: [],
  signupPhotoDataUrl: '',
  usernameCheckTimer: null,
  voiceTimer: null,
  voiceSec: 0,
  deferredInstallPrompt: null,
  activeAudio: null,
  seenNotifMsgIds: new Set()
};

const voiceRecorder = new VoiceRecorderController();
let callController = null;

/* ==========================================================================
   DOM References
   ========================================================================== */

const dom = {
  authScreen: document.getElementById('auth-screen'),
  appShell: document.getElementById('app-shell'),
  tabLogin: document.getElementById('tab-login'),
  tabSignup: document.getElementById('tab-signup'),
  loginForm: document.getElementById('login-form'),
  signupForm: document.getElementById('signup-form'),
  signupPhotoInput: document.getElementById('signup-photo-input'),
  signupAvatarPreview: document.getElementById('signup-avatar-preview'),
  signupUsername: document.getElementById('signup-username'),
  usernameStatus: document.getElementById('username-status'),
  authCloudSetupBtn: document.getElementById('auth-cloud-setup-btn'),
  forgotPasswordBtn: document.getElementById('forgot-password-btn'),
  btnLoginFacebook: document.getElementById('btn-login-facebook'),
  btnLoginGoogle: document.getElementById('btn-login-google'),
  btnContinueEmail: document.getElementById('btn-continue-email'),
  authBackWelcomeBtn: document.getElementById('auth-back-welcome-btn'),
  gotoSignupLink: document.getElementById('goto-signup-link'),
  gotoLoginLink: document.getElementById('goto-login-link'),

  modeIndicator: document.getElementById('mode-indicator'),
  sidebarTitle: document.getElementById('sidebar-title'),
  globalSearchInput: document.getElementById('global-search-input'),
  globalSearchClear: document.getElementById('global-search-clear'),
  sidebarSubtabs: document.getElementById('sidebar-subtabs'),
  sidebarList: document.getElementById('sidebar-list'),
  btnEnableNotifications: document.getElementById('btn-enable-notifications'),
  notifBellIcon: document.getElementById('notif-bell-icon'),
  quickAddFriendBtn: document.getElementById('quick-add-friend-btn'),
  pwaInstallBtn: document.getElementById('pwa-install-btn'),
  railLogoutBtn: document.getElementById('rail-logout-btn'),

  mobileBackBtn: document.getElementById('mobile-back-btn'),
  headerPeerAvatar: document.getElementById('header-peer-avatar'),
  headerPeerDot: document.getElementById('header-peer-dot'),
  headerPeerName: document.getElementById('header-peer-name'),
  headerPeerStatus: document.getElementById('header-peer-status'),
  btnAudioCall: document.getElementById('btn-audio-call'),
  btnVideoCall: document.getElementById('btn-video-call'),
  btnChatSearch: document.getElementById('btn-chat-search'),
  btnToggleInfo: document.getElementById('btn-toggle-info'),
  btnCloseInfo: document.getElementById('btn-close-info'),

  pinnedBanner: document.getElementById('pinned-banner'),
  pinnedText: document.getElementById('pinned-text'),
  pinnedJumpBtn: document.getElementById('pinned-jump-btn'),
  pinnedUnpinBtn: document.getElementById('pinned-unpin-btn'),

  inchatSearchBar: document.getElementById('inchat-search-bar'),
  inchatSearchInput: document.getElementById('inchat-search-input'),
  inchatSearchCount: document.getElementById('inchat-search-count'),
  inchatSearchClose: document.getElementById('inchat-search-close'),

  messagesScroll: document.getElementById('messages-scroll'),
  chatStage: document.getElementById('chat-stage'),
  dropOverlay: document.getElementById('drop-overlay'),

  composerWrap: document.getElementById('composer-wrap'),
  replyPreviewBar: document.getElementById('reply-preview-bar'),
  replyPreviewAuthor: document.getElementById('reply-preview-author'),
  replyPreviewText: document.getElementById('reply-preview-text'),
  replyCancelBtn: document.getElementById('reply-cancel-btn'),
  emojiPopover: document.getElementById('emoji-popover'),
  emojiGrid: document.getElementById('emoji-grid'),
  filePickerInput: document.getElementById('file-picker-input'),
  btnAttachFile: document.getElementById('btn-attach-file'),
  btnEmojiToggle: document.getElementById('btn-emoji-toggle'),
  composerInput: document.getElementById('composer-input'),
  voiceRecordingBar: document.getElementById('voice-recording-bar'),
  voiceRecTimer: document.getElementById('voice-rec-timer'),
  voiceCancelBtn: document.getElementById('voice-cancel-btn'),
  voiceSendBtn: document.getElementById('voice-send-btn'),
  btnVoiceRecord: document.getElementById('btn-voice-record'),
  btnSendMsg: document.getElementById('btn-send-msg'),

  infoScroll: document.getElementById('info-scroll'),

  genericModal: document.getElementById('generic-modal'),
  genericModalTitle: document.getElementById('generic-modal-title'),
  genericModalBody: document.getElementById('generic-modal-body'),
  genericModalClose: document.getElementById('generic-modal-close'),

  mediaLightbox: document.getElementById('media-lightbox'),
  lightboxCaption: document.getElementById('lightbox-caption'),
  lightboxStage: document.getElementById('lightbox-stage'),
  lightboxCloseBtn: document.getElementById('lightbox-close-btn')
};

/* ==========================================================================
   Initialization
   ========================================================================== */

async function init() {
  initAudioUnlockListeners();
  initTheme();
  registerPWA();
  renderEmojiPicker();
  bindAuthEvents();
  bindDashboardEvents();

  callController = new CallController({
    onCallLogged: () => {
      if (appState.activeNav === 'calls') renderSidebar();
    }
  });

  const services = await getBackendServices();
  appState.mode = services.mode;
  updateModeBadge();

  // Save ?add=<username> invite parameter across login/signup flow
  const urlAdd = new URLSearchParams(window.location.search).get('add');
  if (urlAdd) {
    sessionStorage.setItem('chathive_pending_invite', urlAdd);
    window.history.replaceState({}, '', './index.html');
  }

  const existingUser = await restoreSession();
  if (existingUser) {
    await enterWorkspace(existingUser);
  }
}

function updateModeBadge() {
  if (!dom.modeIndicator) return;
  dom.modeIndicator.textContent =
    appState.mode === 'firebase' ? 'Firebase Cloud Live' : 'P2P Live (Cross-Device)';
  dom.modeIndicator.className = `pill-badge ${appState.mode === 'firebase' ? 'online' : 'blue'}`;
}

/* ==========================================================================
   Theme & PWA
   ========================================================================== */

function initTheme() {
  const saved = localStorage.getItem('chathive_theme') || 'light';
  applyTheme(saved);
  document.querySelectorAll('.theme-toggle-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
      applyTheme(next);
      localStorage.setItem('chathive_theme', next);
    });
  });
}

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  document.querySelectorAll('.theme-icon').forEach((icon) => {
    icon.textContent = theme === 'dark' ? '☀️' : '🌙';
  });
}

function registerPWA() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker
      .register('./sw.js')
      .then((reg) => reg.update().catch(() => {}))
      .catch(() => {});

    navigator.serviceWorker.addEventListener('message', async (event) => {
      if (event.data?.type === 'NOTIFICATION_ACTION') {
        await handleNotificationDeepLink(event.data.data, event.data.action);
      }
    });
  }
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    appState.deferredInstallPrompt = e;
    dom.pwaInstallBtn?.classList.remove('hidden');
  });
  dom.pwaInstallBtn?.addEventListener('click', triggerPwaInstall);
}

async function triggerPwaInstall() {
  if (appState.deferredInstallPrompt) {
    appState.deferredInstallPrompt.prompt();
    const res = await appState.deferredInstallPrompt.userChoice;
    if (res.outcome === 'accepted') {
      showToast('ChatHive অ্যাপ ইনস্টল হয়েছে!', 'success');
    }
    appState.deferredInstallPrompt = null;
    dom.pwaInstallBtn?.classList.add('hidden');
    return;
  }

  openGenericModal(
    '📲 Install ChatHive App (Mobile & PC)',
    `<div style="display:flex;flex-direction:column;gap:10px;font-size:0.9rem;">
      <p class="bn-text"><strong>Android Chrome:</strong> ব্রাউজারের ডান-উপরের মেনু (<strong>⋮</strong>) → <strong>"Install app"</strong> বা <strong>"Add to Home screen"</strong> চাপুন।</p>
      <p class="bn-text"><strong>Desktop Chrome / Edge:</strong> অ্যাড্রেস বারের ডানে <strong>Install (⊕)</strong> আইকনে ক্লিক করুন।</p>
      <p class="bn-text"><strong>iPhone Safari:</strong> Share (<strong>↑</strong>) → <strong>"Add to Home Screen"</strong> চাপুন।</p>
    </div>`
  );
}

async function handleNotificationDeepLink(data, action = 'open') {
  if (!appState.currentUser || !data) return;
  if (data.type === 'call') {
    if (action === 'accept') await callController?.acceptIncoming();
    else if (action === 'decline') await callController?.declineIncoming();
    return;
  }
  if (data.senderId) {
    const peer = await getUserById(data.senderId);
    if (peer) await openChatWithUser(peer, { openMobileStage: true });
  }
}

/* ==========================================================================
   Auth Screen Events
   ========================================================================== */

function bindAuthEvents() {
  const switchAuthTab = (mode) => {
    const isLogin = mode === 'login';
    dom.tabLogin.classList.toggle('active', isLogin);
    dom.tabSignup.classList.toggle('active', !isLogin);
    dom.tabLogin.setAttribute('aria-selected', String(isLogin));
    dom.tabSignup.setAttribute('aria-selected', String(!isLogin));
    dom.loginForm.classList.toggle('hidden', !isLogin);
    dom.signupForm.classList.toggle('hidden', isLogin);
  };

  dom.tabLogin.addEventListener('click', () => switchAuthTab('login'));
  dom.tabSignup.addEventListener('click', () => switchAuthTab('signup'));

  document.querySelectorAll('[data-toggle-pass]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const input = document.getElementById(btn.dataset.togglePass);
      if (!input) return;
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      btn.textContent = show ? '🙈' : '👁️';
    });
  });

  dom.btnContinueEmail?.addEventListener('click', () => {
    dom.authScreen.classList.add('show-email');
    switchAuthTab('login');
    document.getElementById('login-identifier')?.focus();
  });

  dom.authBackWelcomeBtn?.addEventListener('click', () => {
    dom.authScreen.classList.remove('show-email');
  });

  dom.gotoSignupLink?.addEventListener('click', () => {
    dom.authScreen.classList.add('show-email');
    switchAuthTab('signup');
  });

  dom.gotoLoginLink?.addEventListener('click', () => {
    dom.authScreen.classList.add('show-email');
    switchAuthTab('login');
  });

  const handleSocialLogin = async (provider) => {
    try {
      const user = await loginWithSocialProvider(provider);
      const label = provider === 'facebook' ? 'Facebook' : 'Google';
      showToast(`${label} দিয়ে লগইন সফল হয়েছে!`, 'success');
      await enterWorkspace(user);
    } catch (err) {
      if (err.code === 'CLOUD_CONFIG_REQUIRED') {
        const label = provider === 'facebook' ? 'Facebook' : 'Google';
        openGenericModal(
          `${label} Login`,
          `<div style="display:flex;flex-direction:column;gap:12px;">
            <p class="bn-text">আপনি চাইলে কোনো Firebase সেটআপ ছাড়াই নিচের <strong>Continue with Email</strong> বাটনে ক্লিক করে ৩০ সেকেন্ডে ফ্রি অ্যাকাউন্ট খুলে চ্যাট ও কল শুরু করতে পারেন।</p>
            <p class="field-hint bn-text">অথবা ${label} OAuth ব্যবহার করতে চাইলে আপনার Firebase Config যুক্ত করুন।</p>
            <button type="button" id="social-fallback-email-btn" class="btn btn-primary" style="width:100%;">✉ Continue with Email (ফ্রি অ্যাকাউন্ট)</button>
            <button type="button" id="social-fallback-cloud-btn" class="btn btn-soft" style="width:100%;">☁️ Firebase Config যুক্ত করুন</button>
          </div>`,
          () => {
            document.getElementById('social-fallback-email-btn')?.addEventListener('click', () => {
              closeGenericModal();
              dom.authScreen.classList.add('show-email');
              switchAuthTab('signup');
            });
            document.getElementById('social-fallback-cloud-btn')?.addEventListener('click', () => {
              closeGenericModal();
              openCloudConfigModal();
            });
          }
        );
      } else {
        showToast(err.message || 'সোশ্যাল লগইন সম্পন্ন হয়নি', 'error');
      }
    }
  };

  dom.btnLoginFacebook?.addEventListener('click', () => handleSocialLogin('facebook'));
  dom.btnLoginGoogle?.addEventListener('click', () => handleSocialLogin('google'));
  dom.authCloudSetupBtn?.addEventListener('click', openCloudConfigModal);

  dom.signupPhotoInput.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const dataUrl = await processProfileImage(file);
      appState.signupPhotoDataUrl = dataUrl;
      dom.signupAvatarPreview.innerHTML = `<img src="${escapeHtml(dataUrl)}" alt="Profile" />`;
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  dom.signupUsername.addEventListener('input', () => {
    clearTimeout(appState.usernameCheckTimer);
    const val = dom.signupUsername.value;
    appState.usernameCheckTimer = setTimeout(async () => {
      const res = await checkUsernameAvailability(val);
      dom.usernameStatus.textContent = res.message;
      dom.usernameStatus.className = `field-hint ${res.available ? 'ok' : 'err'}`;
    }, 280);
  });

  dom.loginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const user = await loginUser({
        identifier: document.getElementById('login-identifier').value,
        password: document.getElementById('login-password').value,
        remember: document.getElementById('login-remember').checked
      });
      showToast(`স্বাগতম, ${user.fullName}!`, 'success');
      await enterWorkspace(user);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  dom.signupForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const user = await signUpUser({
        fullName: document.getElementById('signup-fullname').value,
        username: dom.signupUsername.value,
        phone: document.getElementById('signup-phone').value,
        address: document.getElementById('signup-address').value,
        email: document.getElementById('signup-email').value,
        password: document.getElementById('signup-password').value,
        confirmPassword: document.getElementById('signup-confirm').value,
        photoURL: appState.signupPhotoDataUrl,
        remember: true
      });
      showToast('অ্যাকাউন্ট তৈরি সফল হয়েছে!', 'success');
      await enterWorkspace(user);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  dom.forgotPasswordBtn.addEventListener('click', () => {
    const isFirebase = appState.mode === 'firebase';
    openGenericModal(
      'পাসওয়ার্ড রিসেট',
      `<div class="field-group">
        <label class="field-label" for="reset-email-input">আপনার রেজিস্টার্ড ইমেইল দিন</label>
        <input id="reset-email-input" type="email" class="soft-input" placeholder="you@example.com" />
      </div>
      ${
        !isFirebase
          ? `<div class="field-group" style="margin-top:10px;">
              <label class="field-label" for="reset-newpass-input">নতুন পাসওয়ার্ড দিন (কমপক্ষে ৬ অক্ষর)</label>
              <input id="reset-newpass-input" type="password" class="soft-input" placeholder="••••••••" />
             </div>`
          : ''
      }
      <button type="button" id="reset-submit-btn" class="btn btn-primary" style="margin-top:14px;width:100%;">
        ${isFirebase ? 'রিসেট লিংক পাঠান' : 'পাসওয়ার্ড আপডেট করুন'}
      </button>`,
      () => {
        document.getElementById('reset-submit-btn')?.addEventListener('click', async () => {
          try {
            const email = document.getElementById('reset-email-input').value;
            const newPass = document.getElementById('reset-newpass-input')?.value || '';
            const msg = await requestPasswordReset(email, newPass);
            showToast(msg, 'success', 5000);
            closeGenericModal();
          } catch (err) {
            showToast(err.message, 'error');
          }
        });
      }
    );
  });
}

/* ==========================================================================
   Cloud Config Modal (Firebase + Cloudflare R2)
   ========================================================================== */

function openCloudConfigModal() {
  const fb = getActiveFirebaseConfig();
  const r2 = getActiveR2Config();
  const pushCfg = getActivePushServerConfig();
  const valOrBlank = (v) => (v && !String(v).startsWith('YOUR_') ? String(v) : '');

  openGenericModal(
    '☁️ Firebase, Push Server & Cloudflare R2 Setup',
    `<div style="display:flex;flex-direction:column;gap:10px;">
      <p class="field-hint bn-text">ক্রস-ডিভাইস চ্যাট, পুশ নোটিফিকেশন, Google/Facebook লগইন ও কলিংয়ের জন্য কনফিগ দিন:</p>
      <div class="field-group">
        <label class="field-label" for="cfg-push-url">Push Notification Server URL (Node VAPID)</label>
        <input id="cfg-push-url" class="soft-input" value="${escapeHtml(pushCfg.serverUrl || '')}" placeholder="https://chathive-push.onrender.com (or http://127.0.0.1:4000)" />
      </div>
      <div class="field-group">
        <label class="field-label" for="cfg-fb-apikey">Firebase API Key</label>
        <input id="cfg-fb-apikey" class="soft-input" value="${escapeHtml(valOrBlank(fb.apiKey))}" placeholder="AIzaSy..." />
      </div>
      <div class="form-grid-2">
        <div class="field-group">
          <label class="field-label" for="cfg-fb-project">Project ID</label>
          <input id="cfg-fb-project" class="soft-input" value="${escapeHtml(valOrBlank(fb.projectId))}" placeholder="chathive-prod" />
        </div>
        <div class="field-group">
          <label class="field-label" for="cfg-fb-authdomain">Auth Domain</label>
          <input id="cfg-fb-authdomain" class="soft-input" value="${escapeHtml(valOrBlank(fb.authDomain))}" placeholder="chathive-prod.firebaseapp.com" />
        </div>
      </div>
      <div class="field-group">
        <label class="field-label" for="cfg-fb-dburl">Realtime Database URL</label>
        <input id="cfg-fb-dburl" class="soft-input" value="${escapeHtml(valOrBlank(fb.databaseURL))}" placeholder="https://chathive-prod-default-rtdb.firebaseio.com" />
      </div>
      <div class="form-grid-2">
        <div class="field-group">
          <label class="field-label" for="cfg-fb-sender">Messaging Sender ID</label>
          <input id="cfg-fb-sender" class="soft-input" value="${escapeHtml(valOrBlank(fb.messagingSenderId))}" placeholder="1234567890" />
        </div>
        <div class="field-group">
          <label class="field-label" for="cfg-fb-appid">App ID</label>
          <input id="cfg-fb-appid" class="soft-input" value="${escapeHtml(valOrBlank(fb.appId))}" placeholder="1:123:web:abc" />
        </div>
      </div>

      <hr style="border:none;border-top:1px solid var(--border-subtle);margin:4px 0;" />
      <label class="checkbox-label">
        <input type="checkbox" id="cfg-r2-enabled" ${r2.enabled ? 'checked' : ''} />
        <span>Enable Cloudflare R2 (Offline 4GB+ Multipart Upload)</span>
      </label>
      <div class="field-group">
        <label class="field-label" for="cfg-r2-worker">Cloudflare Worker Base URL</label>
        <input id="cfg-r2-worker" class="soft-input" value="${escapeHtml(r2.workerBaseUrl)}" placeholder="https://chathive-r2.workers.dev" />
      </div>

      <button type="button" id="cfg-save-btn" class="btn btn-primary" style="margin-top:6px;width:100%;">
        Save &amp; Connect Cloud Backend
      </button>
    </div>`,
    () => {
      document.getElementById('cfg-save-btn')?.addEventListener('click', () => {
        const pushUrl = document.getElementById('cfg-push-url').value.trim();
        const apiKey = document.getElementById('cfg-fb-apikey').value.trim();
        const projectId = document.getElementById('cfg-fb-project').value.trim();
        const authDomain = document.getElementById('cfg-fb-authdomain').value.trim();
        const databaseURL = document.getElementById('cfg-fb-dburl').value.trim();
        const messagingSenderId = document.getElementById('cfg-fb-sender').value.trim();
        const appId = document.getElementById('cfg-fb-appid').value.trim();
        const r2Enabled = document.getElementById('cfg-r2-enabled').checked;
        const workerBaseUrl = document.getElementById('cfg-r2-worker').value.trim();

        saveCloudOverrides({
          push: { enabled: Boolean(pushUrl), serverUrl: pushUrl },
          firebase: apiKey && projectId
            ? {
                apiKey,
                projectId,
                authDomain: authDomain || `${projectId}.firebaseapp.com`,
                databaseURL: databaseURL || `https://${projectId}-default-rtdb.firebaseio.com`,
                storageBucket: `${projectId}.appspot.com`,
                messagingSenderId,
                appId
              }
            : {},
          r2: { enabled: r2Enabled, workerBaseUrl }
        });

        showToast('Cloud & Push কনফিগারেশন সেভ হয়েছে! রিলোড হচ্ছে...', 'success');
        setTimeout(() => window.location.reload(), 650);
      });
    }
  );
}

/* ==========================================================================
   Workspace Entry, Real-Time Subscriptions & Navigation
   ========================================================================== */

async function enterWorkspace(user) {
  appState.currentUser = user;
  dom.authScreen.classList.add('hidden');
  dom.appShell.classList.remove('hidden');

  cleanupGlobalSubscriptions();
  updateBellStatus();

  if (appState.mode !== 'firebase') {
    startP2PMesh(user);
  }

  // Seed seenNotifMsgIds with existing messages so old history doesn't chime on boot
  const existingChats = await getUserChats(user.uid);
  existingChats.forEach((c) => {
    const last = c.lastMessage || c.messages?.[c.messages.length - 1];
    if (last?.id) appState.seenNotifMsgIds.add(last.id);
    if (last?.timestamp) appState.seenNotifMsgIds.add(`${c.id}_${last.timestamp}`);
  });

  if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
    registerPushSubscription(user).then((res) => {
      if (res.ok) updateBellStatus();
    });
  }

  const unsubChats = await subscribeUserChats(user.uid, async (chatsList) => {
    await handleIncomingChatNotifications(chatsList);
    await refreshBadges();
    if (appState.activeNav === 'chats') await renderSidebar();
  });
  const unsubFriends = await subscribeFriendRelations(user.uid, async () => {
    await refreshBadges();
    if (appState.activeNav === 'friends') await renderSidebar();
  });
  const unsubFiles = await listenIncomingFileTransfers(user.uid, {
    onProgress: () => {
      renderActiveMessages();
      if (appState.activeNav === 'transfers') renderTransfersPanel();
    },
    onComplete: (_txId, meta) => {
      showToast(`ফাইল রিসিভ সম্পন্ন হয়েছে: ${meta?.name || 'File'}`, 'success');
      refreshActiveChat();
      if (appState.activeNav === 'transfers') renderTransfersPanel();
    }
  });

  appState.unsubGlobal.push(unsubChats, unsubFriends, unsubFiles);
  await callController.startListeningIncoming(user);

  await refreshBadges();
  const params = new URLSearchParams(window.location.search);
  const deepPeerId = params.get('peerId');
  if (deepPeerId) {
    window.history.replaceState({}, '', './index.html');
    const deepPeer = await getUserById(deepPeerId);
    if (deepPeer) {
      await openChatWithUser(deepPeer, { openMobileStage: true });
      await renderSidebar();
      return;
    }
  }

  const pendingInvite = sessionStorage.getItem('chathive_pending_invite');
  if (pendingInvite) {
    sessionStorage.removeItem('chathive_pending_invite');
    appState.activeNav = 'friends';
    appState.searchQuery = `@${pendingInvite.replace(/^@+/, '')}`;
    dom.globalSearchInput.value = appState.searchQuery;
    dom.globalSearchClear.classList.remove('hidden');
    document.querySelectorAll('[data-nav]').forEach((el) => {
      el.classList.toggle('active', el.dataset.nav === 'friends');
    });
    await renderSidebar();
    showToast(`@${pendingInvite.replace(/^@+/, '')} কে খোঁজা হচ্ছে — Add Friend বাটনে ট্যাপ করুন`, 'info', 4500);
    return;
  }

  const chats = await getUserChats(user.uid);
  if (chats.length > 0) {
    const firstChat = chats[0];
    const peerId = firstChat.participants.find((id) => id !== user.uid);
    const peer = await getUserById(peerId);
    if (peer) {
      await openChatWithUser(peer, { openMobileStage: false });
    }
  } else {
    setHeaderChatControlsEnabled(false);
    renderEmptyChatState();
  }
  await renderSidebar();
}

function cleanupGlobalSubscriptions() {
  appState.unsubGlobal.forEach((fn) => fn?.());
  appState.unsubGlobal = [];
  appState.unsubChat?.();
  appState.unsubTyping?.();
  appState.unsubPresence?.();
  appState.unsubChat = null;
  appState.unsubTyping = null;
  appState.unsubPresence = null;
}

function bindDashboardEvents() {
  document.querySelectorAll('[data-nav]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      appState.activeNav = btn.dataset.nav;
      document.querySelectorAll('[data-nav]').forEach((el) => {
        el.classList.toggle('active', el.dataset.nav === appState.activeNav);
      });
      if (window.innerWidth <= 768) {
        dom.appShell.classList.remove('mobile-chat-open');
      }
      await renderSidebar();
    });
  });

  dom.quickAddFriendBtn.addEventListener('click', async () => {
    appState.activeNav = 'friends';
    document.querySelectorAll('[data-nav]').forEach((el) => {
      el.classList.toggle('active', el.dataset.nav === 'friends');
    });
    await renderSidebar();
    dom.globalSearchInput.focus();
  });

  dom.btnEnableNotifications?.addEventListener('click', enableNotificationsAndSound);

  dom.globalSearchInput.addEventListener('input', async () => {
    appState.searchQuery = dom.globalSearchInput.value.trim();
    dom.globalSearchClear.classList.toggle('hidden', !appState.searchQuery);
    await renderSidebar();
  });

  dom.globalSearchClear.addEventListener('click', async () => {
    dom.globalSearchInput.value = '';
    appState.searchQuery = '';
    dom.globalSearchClear.classList.add('hidden');
    await renderSidebar();
  });

  dom.mobileBackBtn.addEventListener('click', () => {
    dom.appShell.classList.remove('mobile-chat-open');
  });

  dom.railLogoutBtn.addEventListener('click', handleLogout);

  dom.btnAudioCall.addEventListener('click', () => {
    callController.startOutgoingCall({
      currentUser: appState.currentUser,
      peer: appState.activePeer,
      type: 'audio'
    });
  });

  dom.btnVideoCall.addEventListener('click', () => {
    callController.startOutgoingCall({
      currentUser: appState.currentUser,
      peer: appState.activePeer,
      type: 'video'
    });
  });

  dom.btnToggleInfo.addEventListener('click', () => {
    if (window.innerWidth <= 1180) {
      dom.appShell.classList.toggle('info-open-drawer');
    } else {
      dom.appShell.classList.toggle('info-collapsed');
    }
  });

  dom.btnCloseInfo.addEventListener('click', () => {
    dom.appShell.classList.remove('info-open-drawer');
    if (window.innerWidth > 1180) dom.appShell.classList.add('info-collapsed');
  });

  dom.btnChatSearch.addEventListener('click', () => {
    dom.inchatSearchBar.classList.toggle('hidden');
    if (!dom.inchatSearchBar.classList.contains('hidden')) {
      dom.inchatSearchInput.focus();
    } else {
      appState.inChatQuery = '';
      dom.inchatSearchInput.value = '';
      renderActiveMessages();
    }
  });

  dom.inchatSearchInput.addEventListener('input', () => {
    appState.inChatQuery = dom.inchatSearchInput.value.trim().toLowerCase();
    renderActiveMessages();
  });

  dom.inchatSearchClose.addEventListener('click', () => {
    dom.inchatSearchBar.classList.add('hidden');
    appState.inChatQuery = '';
    dom.inchatSearchInput.value = '';
    renderActiveMessages();
  });

  dom.pinnedJumpBtn.addEventListener('click', () => {
    const pinnedId = appState.activeChatData?.pinnedMessageId;
    if (!pinnedId) return;
    const row = dom.messagesScroll.querySelector(`[data-msg-id="${pinnedId}"]`);
    row?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    row?.classList.add('highlight');
    setTimeout(() => row?.classList.remove('highlight'), 1800);
  });

  dom.pinnedUnpinBtn.addEventListener('click', async () => {
    if (!appState.activeChatId) return;
    await setPinnedMessage(appState.activeChatId, null);
    await refreshActiveChat();
  });

  dom.composerInput.addEventListener('input', () => {
    dom.composerInput.style.height = 'auto';
    dom.composerInput.style.height = `${Math.min(dom.composerInput.scrollHeight, 120)}px`;

    if (appState.activeChatId && appState.currentUser) {
      setTypingStatus(appState.activeChatId, appState.currentUser.uid, true);
      clearTimeout(appState.typingTimer);
      appState.typingTimer = setTimeout(() => {
        setTypingStatus(appState.activeChatId, appState.currentUser.uid, false);
      }, 2200);
    }
  });

  dom.composerInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSendTextMessage();
    }
  });

  dom.btnSendMsg.addEventListener('click', handleSendTextMessage);

  dom.replyCancelBtn.addEventListener('click', () => {
    appState.replyingTo = null;
    dom.replyPreviewBar.classList.add('hidden');
  });

  dom.btnEmojiToggle.addEventListener('click', (e) => {
    e.stopPropagation();
    dom.emojiPopover.classList.toggle('hidden');
  });

  document.addEventListener('click', (e) => {
    if (!dom.emojiPopover.contains(e.target) && e.target !== dom.btnEmojiToggle) {
      dom.emojiPopover.classList.add('hidden');
    }
  });

  dom.btnAttachFile.addEventListener('click', () => {
    if (!appState.activeChatId) {
      showToast('ফাইল পাঠাতে প্রথমে একটি চ্যাট খুলুন', 'info');
      return;
    }
    dom.filePickerInput.click();
  });

  dom.filePickerInput.addEventListener('change', (e) => {
    const files = Array.from(e.target.files || []);
    files.forEach((file) => dispatchFileTransfer(file));
    dom.filePickerInput.value = '';
  });

  let dragDepth = 0;
  dom.chatStage.addEventListener('dragenter', (e) => {
    e.preventDefault();
    if (!appState.activeChatId) return;
    dragDepth += 1;
    dom.dropOverlay.classList.remove('hidden');
  });

  dom.chatStage.addEventListener('dragover', (e) => e.preventDefault());

  dom.chatStage.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) dom.dropOverlay.classList.add('hidden');
  });

  dom.chatStage.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    dom.dropOverlay.classList.add('hidden');
    if (!appState.activeChatId) {
      showToast('প্রথমে একটি চ্যাট সিলেক্ট করুন', 'info');
      return;
    }
    const files = Array.from(e.dataTransfer?.files || []);
    files.forEach((file) => dispatchFileTransfer(file));
  });

  dom.btnVoiceRecord.addEventListener('click', async () => {
    if (!appState.activeChatId) {
      showToast('ভয়েস পাঠাতে প্রথমে একটি চ্যাট খুলুন', 'info');
      return;
    }
    try {
      await voiceRecorder.start();
    } catch (err) {
      showToast(err.message || 'মাইক্রোফোন পারমিশন পাওয়া যায়নি', 'error');
      return;
    }

    appState.voiceSec = 0;
    dom.voiceRecTimer.textContent = '00:00';
    dom.composerInput.classList.add('hidden');
    dom.btnVoiceRecord.classList.add('hidden');
    dom.btnSendMsg.classList.add('hidden');
    dom.voiceRecordingBar.classList.remove('hidden');

    clearInterval(appState.voiceTimer);
    appState.voiceTimer = setInterval(() => {
      appState.voiceSec += 1;
      dom.voiceRecTimer.textContent = formatDuration(appState.voiceSec);
    }, 1000);
  });

  dom.voiceCancelBtn.addEventListener('click', async () => {
    clearInterval(appState.voiceTimer);
    await voiceRecorder.stop(true);
    restoreComposerAfterVoice();
  });

  dom.voiceSendBtn.addEventListener('click', async () => {
    clearInterval(appState.voiceTimer);
    try {
      const clip = await voiceRecorder.stop(false);
      restoreComposerAfterVoice();
      if (clip && appState.activeChatId) {
        await sendMessage(appState.activeChatId, {
          senderId: appState.currentUser.uid,
          type: 'voice',
          audioUrl: clip.audioUrl,
          audioDuration: clip.durationSec
        });
        if (appState.activePeer) {
          dispatchPushNotification({
            toUserId: appState.activePeer.uid,
            type: 'voice',
            title: appState.currentUser.fullName,
            body: `🎤 ভয়েস মেসেজ পাঠিয়েছেন (${formatDuration(clip.durationSec)})`,
            chatId: appState.activeChatId,
            senderId: appState.currentUser.uid,
            senderName: appState.currentUser.fullName
          });
        }
        await refreshActiveChat();
        await renderSidebar();
      }
    } catch (err) {
      restoreComposerAfterVoice();
      showToast(err.message, 'error');
    }
  });

  dom.genericModalClose.addEventListener('click', closeGenericModal);
  dom.genericModal.addEventListener('click', (e) => {
    if (e.target === dom.genericModal) closeGenericModal();
  });

  dom.lightboxCloseBtn.addEventListener('click', closeLightbox);
  dom.mediaLightbox.addEventListener('click', (e) => {
    if (e.target === dom.mediaLightbox) closeLightbox();
  });
}

function restoreComposerAfterVoice() {
  dom.voiceRecordingBar.classList.add('hidden');
  dom.composerInput.classList.remove('hidden');
  dom.btnVoiceRecord.classList.remove('hidden');
  dom.btnSendMsg.classList.remove('hidden');
}

/* ==========================================================================
   Sidebar Rendering (Chats, User Search, Friends, Calls, Transfers, Profile)
   ========================================================================== */

async function renderSidebar() {
  const nav = appState.activeNav;
  const titles = {
    chats: 'Chats',
    friends: 'Friends & Search',
    calls: 'Calls',
    transfers: '4GB+ Transfers',
    profile: 'My Profile'
  };
  dom.sidebarTitle.textContent = titles[nav] || 'ChatHive';
  dom.sidebarSubtabs.classList.add('hidden');
  dom.sidebarSubtabs.innerHTML = '';

  if (appState.searchQuery && (nav === 'chats' || nav === 'friends')) {
    await renderGlobalUserSearch();
    return;
  }

  if (nav === 'chats') await renderChatsList();
  else if (nav === 'friends') await renderFriendsPanel();
  else if (nav === 'calls') await renderCallsPanel();
  else if (nav === 'transfers') await renderTransfersPanel();
  else if (nav === 'profile') renderProfilePanel();
}

async function renderGlobalUserSearch() {
  const results = await searchUsers(appState.currentUser.uid, appState.searchQuery);
  const { bucket } = await getFriendRelations(appState.currentUser.uid);

  if (!results.length) {
    dom.sidebarList.innerHTML = `
      <div class="user-result-card" style="text-align:center;">
        <p class="field-hint bn-text">"${escapeHtml(appState.searchQuery)}" নামে কোনো রেজিস্টার্ড ইউজার পাওয়া যায়নি।</p>
      </div>`;
    return;
  }

  dom.sidebarList.innerHTML = results
    .map((user) => renderUserCardHtml(user, getRelationStatus(bucket, user.uid)))
    .join('');
  bindUserCardActions(results);
}

function renderUserCardHtml(user, relStatus) {
  let actionHtml = '';
  if (relStatus === 'accepted') {
    actionHtml = `
      <button type="button" class="btn btn-primary btn-sm" data-act="message" data-uid="${user.uid}">Message</button>
      <button type="button" class="btn btn-ghost btn-sm" data-act="unfriend" data-uid="${user.uid}">Unfriend</button>
      <button type="button" class="btn btn-danger btn-sm" data-act="block" data-uid="${user.uid}">Block</button>`;
  } else if (relStatus === 'incoming') {
    actionHtml = `
      <button type="button" class="btn btn-primary btn-sm" data-act="accept" data-uid="${user.uid}">Accept</button>
      <button type="button" class="btn btn-ghost btn-sm" data-act="reject" data-uid="${user.uid}">Reject</button>`;
  } else if (relStatus === 'sent') {
    actionHtml = `
      <span class="pill-badge orange">Request Sent</span>
      <button type="button" class="btn btn-ghost btn-sm" data-act="cancel" data-uid="${user.uid}">Cancel</button>`;
  } else if (relStatus === 'blocked') {
    actionHtml = `<button type="button" class="btn btn-ghost btn-sm" data-act="unblock" data-uid="${user.uid}">Unblock</button>`;
  } else {
    actionHtml = `<button type="button" class="btn btn-blue btn-sm" data-act="add" data-uid="${user.uid}">+ Add Friend</button>`;
  }

  return `
    <article class="user-result-card">
      <div class="user-result-top">
        <div class="avatar-wrap">
          ${renderAvatarHtml(user)}
          <span class="status-dot ${user.online ? '' : 'offline'}"></span>
        </div>
        <div class="user-result-meta">
          <h4>${escapeHtml(user.fullName)}</h4>
          <p>@${escapeHtml(user.username)} • ${escapeHtml(user.phone || '')}</p>
          <p>📍 ${escapeHtml(user.address || '—')}</p>
        </div>
      </div>
      <div class="user-result-actions">${actionHtml}</div>
    </article>`;
}

function bindUserCardActions(usersList) {
  const userMap = new Map(usersList.map((u) => [u.uid, u]));
  dom.sidebarList.querySelectorAll('[data-act]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const act = btn.dataset.act;
      const targetUid = btn.dataset.uid;
      const targetUser = userMap.get(targetUid) || (await getUserById(targetUid));
      try {
        if (act === 'add') {
          await sendFriendRequest(appState.currentUser.uid, targetUid);
          showToast(`@${targetUser?.username} কে ফ্রেন্ড রিকোয়েস্ট পাঠানো হয়েছে`, 'success');
        } else if (act === 'accept') {
          await acceptFriendRequest(appState.currentUser.uid, targetUid);
          showToast(`${targetUser?.fullName} এখন আপনার বন্ধু!`, 'success');
        } else if (act === 'reject' || act === 'cancel') {
          await rejectOrCancelRequest(appState.currentUser.uid, targetUid);
          showToast('রিকোয়েস্ট সরানো হয়েছে', 'info');
        } else if (act === 'unfriend') {
          await unfriendUser(appState.currentUser.uid, targetUid);
          showToast('আনফ্রেন্ড করা হয়েছে', 'info');
        } else if (act === 'block') {
          await blockUser(appState.currentUser.uid, targetUid);
          showToast('ইউজার ব্লক করা হয়েছে', 'info');
        } else if (act === 'unblock') {
          await unblockUser(appState.currentUser.uid, targetUid);
          showToast('আনব্লক করা হয়েছে', 'success');
        } else if (act === 'message' && targetUser) {
          await openChatWithUser(targetUser, { openMobileStage: true });
          return;
        }
        await refreshBadges();
        await renderSidebar();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });
}

async function renderChatsList() {
  const chats = await getUserChats(appState.currentUser.uid);
  if (!chats.length) {
    dom.sidebarList.innerHTML = `
      <div class="user-result-card" style="text-align:center;">
        <p class="bn-text">এখনো কোনো চ্যাট নেই। উপরে <strong>@username</strong> বা ফোন নাম্বার দিয়ে বন্ধু খুঁজুন!</p>
      </div>`;
    return;
  }

  const rows = await Promise.all(
    chats.map(async (chat) => {
      const peerId = chat.participants.find((id) => id !== appState.currentUser.uid);
      const peer = await getUserById(peerId);
      if (!peer) return null;
      const lastMsg = chat.lastMessage || chat.messages?.[chat.messages.length - 1];
      const unread = chat.unreadBy?.[appState.currentUser.uid] || 0;
      const previewText = lastMsg
        ? lastMsg.type === 'file'
          ? `📦 ${lastMsg.fileName}`
          : lastMsg.type === 'voice'
          ? `🎤 ভয়েস মেসেজ (${formatDuration(lastMsg.audioDuration)})`
          : lastMsg.type === 'image'
          ? '🖼️ ছবি পাঠিয়েছেন'
          : lastMsg.text
        : 'নতুন কথোপকথন শুরু করুন';

      return { chat, peer, lastMsg, unread, previewText };
    })
  );

  const valid = rows.filter(Boolean);
  dom.sidebarList.innerHTML = valid
    .map(
      ({ chat, peer, lastMsg, unread, previewText }) => `
      <button type="button" class="list-card ${chat.id === appState.activeChatId ? 'active' : ''}" data-chat-peer="${peer.uid}">
        <div class="avatar-wrap">
          ${renderAvatarHtml(peer)}
          <span class="status-dot ${peer.online ? '' : 'offline'}"></span>
        </div>
        <div class="list-card-body">
          <div class="list-card-top">
            <span class="list-card-name">${escapeHtml(peer.fullName)}</span>
            <span class="list-card-time">${lastMsg ? formatTime(lastMsg.timestamp) : ''}</span>
          </div>
          <div class="list-card-bottom">
            <span class="list-card-preview">${escapeHtml(previewText)}</span>
            ${unread > 0 ? `<span class="unread-pill">${unread}</span>` : ''}
          </div>
        </div>
      </button>`
    )
    .join('');

  dom.sidebarList.querySelectorAll('[data-chat-peer]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const peer = await getUserById(btn.dataset.chatPeer);
      if (peer) await openChatWithUser(peer, { openMobileStage: true });
    });
  });
}

async function renderFriendsPanel() {
  const { bucket, profiles } = await getFriendRelations(appState.currentUser.uid);
  const tabs = [
    { id: 'all', label: `All (${bucket.accepted.length})` },
    { id: 'incoming', label: `Incoming (${bucket.incoming.length})` },
    { id: 'sent', label: `Sent (${bucket.sent.length})` },
    { id: 'blocked', label: `Blocked (${bucket.blocked.length})` }
  ];

  dom.sidebarSubtabs.classList.remove('hidden');
  dom.sidebarSubtabs.innerHTML = tabs
    .map(
      (t) =>
        `<button type="button" class="pill-tab ${appState.friendsTab === t.id ? 'active' : ''}" data-ftab="${t.id}">${t.label}</button>`
    )
    .join('');

  dom.sidebarSubtabs.querySelectorAll('[data-ftab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      appState.friendsTab = btn.dataset.ftab;
      renderFriendsPanel();
    });
  });

  const ids =
    appState.friendsTab === 'all'
      ? bucket.accepted
      : appState.friendsTab === 'incoming'
      ? bucket.incoming
      : appState.friendsTab === 'sent'
      ? bucket.sent
      : bucket.blocked;

  const statusMap = {
    all: 'accepted',
    incoming: 'incoming',
    sent: 'sent',
    blocked: 'blocked'
  };

  const list = ids.map((id) => profiles[id]).filter(Boolean);
  if (!list.length) {
    dom.sidebarList.innerHTML = `
      <div class="user-result-card" style="text-align:center;">
        <p class="field-hint bn-text">এই তালিকায় কোনো ইউজার নেই। সার্চ বারে @username বা ফোন নাম্বার লিখে বন্ধু খুঁজুন অথবা আপনার ইনভাইট লিংক শেয়ার করুন।</p>
        <button type="button" id="friends-share-invite-btn" class="btn btn-soft btn-sm" style="margin-top:6px;">🔗 Share My Invite Link</button>
      </div>`;
    document.getElementById('friends-share-invite-btn')?.addEventListener('click', shareMyInviteLink);
    return;
  }

  dom.sidebarList.innerHTML = list
    .map((u) => renderUserCardHtml(u, statusMap[appState.friendsTab]))
    .join('');
  bindUserCardActions(list);
}

async function renderCallsPanel() {
  const logs = callController.getCallHistory();
  if (!logs.length) {
    dom.sidebarList.innerHTML = `<div class="user-result-card" style="text-align:center;"><p class="field-hint bn-text">এখনো কোনো কল হিস্ট্রি নেই।</p></div>`;
    return;
  }

  const cards = await Promise.all(
    logs.map(async (log) => {
      const peer = await getUserById(log.peerId);
      if (!peer) return '';
      const dirIcon = log.direction === 'incoming' ? '↙️' : '↗️';
      const typeIcon = log.type === 'video' ? '🎥' : '📞';
      return `
        <div class="user-result-card">
          <div class="user-result-top" style="justify-content:space-between;">
            <div style="display:flex;align-items:center;gap:10px;">
              ${renderAvatarHtml(peer)}
              <div class="user-result-meta">
                <h4>${escapeHtml(peer.fullName)}</h4>
                <p>${dirIcon} ${typeIcon} ${escapeHtml(log.status)} • ${formatDuration(log.durationSec)}</p>
              </div>
            </div>
            <div style="display:flex;gap:6px;">
              <button type="button" class="icon-btn blue-accent" data-recall="${peer.uid}" data-type="audio" title="Audio Call">📞</button>
              <button type="button" class="icon-btn blue-accent" data-recall="${peer.uid}" data-type="video" title="Video Call">🎥</button>
            </div>
          </div>
          <div class="field-hint">${formatTime(log.timestamp)}</div>
        </div>`;
    })
  );

  dom.sidebarList.innerHTML = cards.join('');
  dom.sidebarList.querySelectorAll('[data-recall]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const peer = await getUserById(btn.dataset.recall);
      if (peer) {
        callController.startOutgoingCall({
          currentUser: appState.currentUser,
          peer,
          type: btn.dataset.type
        });
      }
    });
  });
}

async function renderTransfersPanel() {
  const transfers = getAllTransfers(appState.currentUser.uid);
  const r2 = getActiveR2Config();
  const headerCard = `
    <div class="transfer-summary-banner">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
        <strong style="font-size:0.9rem;">⚡ 4GB+ File Transfer Engine</strong>
        <span class="pill-badge blue">${r2.enabled ? 'P2P + R2 Active' : 'WebRTC P2P'}</span>
      </div>
      <p class="field-hint bn-text">যেকোনো চ্যাটে ফাইল ড্র্যাগ করে অথবা 📎 Attach চেপে সরাসরি ৪ জিবি+ ফাইল পাঠান।</p>
    </div>`;

  if (!transfers.length) {
    dom.sidebarList.innerHTML =
      headerCard +
      `<div class="user-result-card" style="text-align:center;"><p class="field-hint bn-text">এখনো কোনো ফাইল ট্রান্সফার হয়নি।</p></div>`;
    return;
  }

  const cardsHtml = transfers
    .map(
      (tx) => `
      <div class="file-transfer-card" style="width:100%;">
        <div class="file-card-top">
          <div class="file-type-badge">${escapeHtml((tx.fileName.split('.').pop() || 'FILE').slice(0, 4).toUpperCase())}</div>
          <div class="file-card-info">
            <div class="file-card-name">${escapeHtml(tx.fileName)}</div>
            <div class="file-card-stats">
              <span>${formatBytes(tx.fileSize)}</span>
              <span>• ${escapeHtml(tx.mode)}</span>
            </div>
          </div>
        </div>
        <div class="progress-track">
          <div class="progress-fill ${tx.progress >= 100 ? 'done' : ''}" style="width:${tx.progress || 0}%"></div>
        </div>
        <div class="file-card-footer">
          <span class="field-hint">${tx.progress >= 100 ? 'Completed ✓' : tx.state === 'failed' ? 'Failed / Offline' : `${tx.progress}% • ${formatBytes(tx.speedBps)}/s`}</span>
          <div class="file-card-actions">
            ${
              tx.state === 'transferring' || tx.state === 'paused'
                ? `<button type="button" class="btn btn-ghost btn-sm" data-tx-pause="${tx.id}">${tx.state === 'paused' ? 'Resume' : 'Pause'}</button>
                   <button type="button" class="btn btn-danger btn-sm" data-tx-cancel="${tx.id}">Cancel</button>`
                : tx.progress >= 100
                ? `<button type="button" class="btn btn-soft btn-sm" data-tx-dl="${tx.id}" data-tx-name="${escapeHtml(tx.fileName)}" data-tx-url="${escapeHtml(tx.downloadUrl || '')}">Download</button>`
                : ''
            }
          </div>
        </div>
      </div>`
    )
    .join('');

  dom.sidebarList.innerHTML = headerCard + cardsHtml;
  bindTransferButtons(dom.sidebarList);
}

function renderProfilePanel() {
  const u = appState.currentUser;
  const r2 = getActiveR2Config();
  const pushCfg = getActivePushServerConfig();
  const perm = typeof Notification !== 'undefined' ? Notification.permission : 'unsupported';
  dom.sidebarList.innerHTML = `
    <div class="profile-drawer-card">
      <div style="display:flex;align-items:center;gap:14px;">
        ${renderAvatarHtml(u, 'avatar-lg')}
        <div>
          <h3 style="font-size:1.05rem;">${escapeHtml(u.fullName)}</h3>
          <p class="field-hint">@${escapeHtml(u.username)}</p>
          <span class="pill-badge online" style="margin-top:4px;"><span class="status-dot"></span> Online</span>
        </div>
      </div>

      <div class="field-group">
        <label class="field-label" for="prof-name-input">পুরো নাম</label>
        <input id="prof-name-input" class="soft-input" value="${escapeHtml(u.fullName)}" />
      </div>

      <div class="field-group">
        <label class="field-label" for="prof-addr-input">ঠিকানা</label>
        <input id="prof-addr-input" class="soft-input" value="${escapeHtml(u.address || '')}" />
      </div>

      <button type="button" id="prof-save-btn" class="btn btn-primary btn-sm">প্রোফাইল আপডেট করুন</button>
    </div>

    <div class="profile-drawer-card">
      <strong style="font-size:0.9rem;">🤝 Invite Friends &amp; Notifications</strong>
      <p class="field-hint">Permission: <strong>${escapeHtml(perm)}</strong> • P2P Peers: <strong>${getP2PStatus().connectedCount}</strong></p>
      <button type="button" id="prof-share-btn" class="btn btn-primary btn-sm">🔗 Share My Invite Link</button>
      <button type="button" id="prof-notif-btn" class="btn btn-blue btn-sm">🔔 Enable Push &amp; Ringtone Sound</button>
      <button type="button" id="prof-install-btn" class="btn btn-soft btn-sm">📲 Install App (Phone / Chrome)</button>
    </div>

    <div class="profile-drawer-card">
      <strong style="font-size:0.9rem;">☁️ Cloud &amp; Storage Setup</strong>
      <p class="field-hint">Backend: <strong>${appState.mode === 'firebase' ? 'Firebase Cloud Live' : 'P2P Live (Zero-Server)'}</strong></p>
      <p class="field-hint">Push Server: <strong>${pushCfg.serverUrl ? 'Connected' : 'Browser Native'}</strong> • R2: <strong>${r2.enabled ? 'Connected' : 'P2P 4GB+'}</strong></p>
      <button type="button" id="prof-cloud-btn" class="btn btn-soft btn-sm">Configure Firebase, Push &amp; R2</button>
      <button type="button" id="prof-logout-btn" class="btn btn-danger btn-sm">লগআউট (Logout)</button>
    </div>`;

  document.getElementById('prof-save-btn')?.addEventListener('click', async () => {
    const fullName = document.getElementById('prof-name-input').value.trim();
    const address = document.getElementById('prof-addr-input').value.trim();
    if (!fullName) return;
    appState.currentUser = await updateCurrentUserProfile(u.uid, { fullName, address });
    showToast('প্রোফাইল আপডেট হয়েছে!', 'success');
    renderProfilePanel();
  });

  document.getElementById('prof-share-btn')?.addEventListener('click', shareMyInviteLink);
  document.getElementById('prof-notif-btn')?.addEventListener('click', enableNotificationsAndSound);
  document.getElementById('prof-install-btn')?.addEventListener('click', triggerPwaInstall);
  document.getElementById('prof-cloud-btn')?.addEventListener('click', openCloudConfigModal);
  document.getElementById('prof-logout-btn')?.addEventListener('click', handleLogout);
}

/* ==========================================================================
   Active Chat Stage & Message Actions
   ========================================================================== */

async function openChatWithUser(peer, { openMobileStage = true } = {}) {
  appState.activePeer = peer;
  appState.activeChatId = await ensureChatWithPeer(appState.currentUser.uid, peer.uid);
  appState.replyingTo = null;
  appState.peerTyping = false;
  dom.replyPreviewBar.classList.add('hidden');
  setHeaderChatControlsEnabled(true);

  if (openMobileStage && window.innerWidth <= 768) {
    dom.appShell.classList.add('mobile-chat-open');
  }

  dom.headerPeerAvatar.innerHTML = renderAvatarHtml(peer);
  dom.headerPeerDot.className = `status-dot ${peer.online ? '' : 'offline'}`;
  dom.headerPeerName.textContent = peer.fullName;
  updatePeerStatusLine();

  await markMessagesSeen(appState.activeChatId, appState.currentUser.uid);

  appState.unsubChat?.();
  appState.unsubTyping?.();
  appState.unsubPresence?.();

  appState.unsubChat = await subscribeChatMessages(appState.activeChatId, async (chatData) => {
    appState.activeChatData = chatData;
    renderPinnedBanner();
    renderActiveMessages();
    renderInfoPanel();
    if (chatData?.messages?.some((m) => m.senderId !== appState.currentUser.uid && m.status !== 'seen')) {
      await markMessagesSeen(appState.activeChatId, appState.currentUser.uid);
    }
  });

  appState.unsubTyping = await subscribeTypingStatus(appState.activeChatId, peer.uid, (isTyping) => {
    appState.peerTyping = isTyping;
    updatePeerStatusLine();
  });

  appState.unsubPresence = await subscribePeerPresence(peer.uid, (pres) => {
    if (appState.activePeer?.uid === peer.uid) {
      appState.activePeer = { ...appState.activePeer, ...pres };
      dom.headerPeerDot.className = `status-dot ${pres.online ? '' : 'offline'}`;
      updatePeerStatusLine();
      renderInfoPanel();
    }
  });

  await refreshBadges();
  if (appState.activeNav === 'chats') await renderSidebar();
}

function updatePeerStatusLine() {
  const peer = appState.activePeer;
  if (!peer) return;
  if (appState.peerTyping) {
    dom.headerPeerStatus.textContent = 'Typing...';
    dom.headerPeerStatus.classList.add('typing');
    return;
  }
  dom.headerPeerStatus.classList.remove('typing');
  dom.headerPeerStatus.textContent = peer.online
    ? `Online • @${peer.username}`
    : `Last seen ${formatTime(peer.lastSeen)} • @${peer.username}`;
}

async function refreshActiveChat() {
  if (!appState.activeChatId) return;
  appState.activeChatData = await getChatById(appState.activeChatId);
  renderPinnedBanner();
  renderActiveMessages();
  renderInfoPanel();
}

function setHeaderChatControlsEnabled(enabled) {
  [dom.btnAudioCall, dom.btnVideoCall, dom.btnChatSearch, dom.btnToggleInfo].forEach((btn) => {
    if (btn) btn.disabled = !enabled;
  });
}

function renderEmptyChatState() {
  dom.messagesScroll.innerHTML = `
    <div class="empty-chat-state">
      <div class="empty-chat-icon">💬</div>
      <h3 class="bn-text">ChatHive-এ স্বাগতম!</h3>
      <p class="field-hint bn-text" style="margin-top:8px;">
        বাম পাশের সার্চ বারে <strong>@username</strong> বা ফোন নাম্বার লিখে বন্ধু খুঁজুন এবং রিয়েল-টাইম চ্যাট ও ৪ জিবি+ ফাইল শেয়ারিং শুরু করুন।
      </p>
      <button type="button" id="empty-find-friends-btn" class="btn btn-primary btn-sm" style="margin-top:16px;">
        🔍 বন্ধু খুঁজুন (@username)
      </button>
    </div>`;

  document.getElementById('empty-find-friends-btn')?.addEventListener('click', async () => {
    appState.activeNav = 'friends';
    document.querySelectorAll('[data-nav]').forEach((el) => {
      el.classList.toggle('active', el.dataset.nav === 'friends');
    });
    if (window.innerWidth <= 768) dom.appShell.classList.remove('mobile-chat-open');
    await renderSidebar();
    dom.globalSearchInput.focus();
  });
}

function renderPinnedBanner() {
  const pinnedId = appState.activeChatData?.pinnedMessageId;
  const pinnedMsg = appState.activeChatData?.messages?.find((m) => m.id === pinnedId);
  if (!pinnedMsg) {
    dom.pinnedBanner.classList.add('hidden');
    return;
  }
  dom.pinnedBanner.classList.remove('hidden');
  dom.pinnedText.textContent = pinnedMsg.fileName || pinnedMsg.text || 'Media / Voice';
}

function renderActiveMessages() {
  const chat = appState.activeChatData;
  if (!chat) {
    renderEmptyChatState();
    return;
  }

  const query = appState.inChatQuery;
  let searchMatches = 0;

  const html = chat.messages
    .map((msg, index) => {
      const prev = chat.messages[index - 1];
      const showDate =
        !prev || new Date(prev.timestamp).toDateString() !== new Date(msg.timestamp).toDateString();
      const datePill = showDate
        ? `<div class="date-divider">${new Date(msg.timestamp).toLocaleDateString()}</div>`
        : '';

      const isMe = msg.senderId === appState.currentUser.uid;
      const isMatch =
        query &&
        ((msg.text || '').toLowerCase().includes(query) ||
          (msg.fileName || '').toLowerCase().includes(query));
      if (isMatch) searchMatches += 1;

      const ticks = isMe
        ? msg.status === 'seen'
          ? '<span class="msg-ticks seen" title="Seen">✓✓</span>'
          : msg.status === 'delivered'
          ? '<span class="msg-ticks" title="Delivered">✓✓</span>'
          : '<span class="msg-ticks" title="Sent">✓</span>'
        : '';

      const reactionsHtml = renderReactionsHtml(msg);

      return `${datePill}
        <div class="msg-row ${isMe ? 'me' : 'peer'} ${isMatch ? 'highlight' : ''}" data-msg-id="${msg.id}">
          ${!isMe ? renderAvatarHtml(appState.activePeer, 'avatar-sm') : ''}
          <div class="msg-bubble-wrap">
            <div style="display:flex;align-items:center;gap:6px;flex-direction:${isMe ? 'row-reverse' : 'row'};">
              ${renderMessageContentHtml(msg)}
              ${
                !msg.deletedForEveryone
                  ? `<div class="msg-hover-bar">
                      <button type="button" class="msg-action-mini" data-mact="react" data-mid="${msg.id}" title="React">😊</button>
                      <button type="button" class="msg-action-mini" data-mact="reply" data-mid="${msg.id}" title="Reply">↩️</button>
                      ${isMe && msg.type === 'text' ? `<button type="button" class="msg-action-mini" data-mact="edit" data-mid="${msg.id}" title="Edit">✏️</button>` : ''}
                      <button type="button" class="msg-action-mini" data-mact="pin" data-mid="${msg.id}" title="Pin">📌</button>
                      <button type="button" class="msg-action-mini" data-mact="forward" data-mid="${msg.id}" title="Forward">↪️</button>
                      ${isMe ? `<button type="button" class="msg-action-mini" data-mact="delete" data-mid="${msg.id}" title="Delete for Everyone">🗑️</button>` : ''}
                    </div>`
                  : ''
              }
            </div>
            ${reactionsHtml}
            <div class="msg-meta">
              ${msg.forwarded ? '<span>Forwarded •</span>' : ''}
              ${msg.edited ? '<span>Edited •</span>' : ''}
              <span>${formatTime(msg.timestamp)}</span>
              ${ticks}
            </div>
          </div>
        </div>`;
    })
    .join('');

  const prevScrollTop = dom.messagesScroll.scrollTop;
  const wasNearBottom =
    dom.messagesScroll.scrollHeight - prevScrollTop - dom.messagesScroll.clientHeight < 110;

  dom.messagesScroll.innerHTML = html || `<div class="date-divider bn-text">কথোপকথন শুরু করুন 👋</div>`;
  if (query) dom.inchatSearchCount.textContent = `${searchMatches} টি পাওয়া গেছে`;

  bindMessageItemEvents();
  bindTransferButtons(dom.messagesScroll);
  if (!query && wasNearBottom) {
    dom.messagesScroll.scrollTop = dom.messagesScroll.scrollHeight;
  } else {
    dom.messagesScroll.scrollTop = prevScrollTop;
  }
}

function renderMessageContentHtml(msg) {
  if (msg.deletedForEveryone) {
    return `<div class="msg-bubble deleted">${escapeHtml(msg.text)}</div>`;
  }

  const replyBlock = msg.replyTo
    ? `<div class="msg-reply-quote" data-jump-id="${escapeHtml(msg.replyTo.id)}">
         <strong>${escapeHtml(msg.replyTo.senderName)}</strong>
         <div>${escapeHtml(msg.replyTo.text)}</div>
       </div>`
    : '';

  if (msg.type === 'file') {
    const ext = (msg.fileName?.split('.').pop() || 'FILE').slice(0, 4).toUpperCase();
    const isDone = (msg.progress || 0) >= 100;
    const isVideo = (msg.mimeType || '').startsWith('video/');
    const isStopped = msg.statusText === 'Cancelled' || (msg.statusText || '').includes('Offline') || (msg.statusText || '').includes('Failed') || (msg.statusText || '').includes('unreachable');

    return `
      <div class="file-transfer-card">
        ${replyBlock}
        <div class="file-card-top">
          <div class="file-type-badge ${isDone ? '' : 'blue'}">${escapeHtml(ext)}</div>
          <div class="file-card-info">
            <div class="file-card-name" title="${escapeHtml(msg.fileName)}">${escapeHtml(msg.fileName)}</div>
            <div class="file-card-stats">
              <span>${formatBytes(msg.fileSize)}</span>
              <span>• ${escapeHtml(msg.transferMode || 'WebRTC P2P')}</span>
            </div>
          </div>
        </div>
        <div class="progress-track">
          <div class="progress-fill ${isDone ? 'done' : ''}" style="width:${msg.progress || 0}%"></div>
        </div>
        <div class="file-card-footer">
          <span class="field-hint">${isDone ? 'Completed ✓' : escapeHtml(msg.statusText || `${msg.progress || 0}%`)}</span>
          <div class="file-card-actions">
            ${
              !isDone && !isStopped
                ? `<button type="button" class="btn btn-ghost btn-sm" data-tx-pause="${msg.transferId}">⏯</button>
                   <button type="button" class="btn btn-danger btn-sm" data-tx-cancel="${msg.transferId}">✕</button>`
                : isDone
                ? `${isVideo ? `<button type="button" class="btn btn-soft btn-sm" data-tx-play="${msg.transferId}" data-tx-name="${escapeHtml(msg.fileName)}" data-tx-url="${escapeHtml(msg.mediaUrl || '')}">▶ Play</button>` : ''}
                   <button type="button" class="btn btn-primary btn-sm" data-tx-dl="${msg.transferId}" data-tx-name="${escapeHtml(msg.fileName)}" data-tx-url="${escapeHtml(msg.mediaUrl || '')}">Download</button>`
                : ''
            }
          </div>
        </div>
      </div>`;
  }

  if (msg.type === 'image' || msg.type === 'video') {
    const mediaTag =
      msg.type === 'image'
        ? `<img src="${escapeHtml(msg.mediaUrl)}" alt="${escapeHtml(msg.fileName || 'Image')}" />`
        : `<video src="${escapeHtml(msg.mediaUrl)}" controls></video>`;
    return `
      <div class="msg-bubble">
        ${replyBlock}
        <div class="msg-media-thumb" data-lightbox-type="${msg.type}" data-lightbox-src="${escapeHtml(msg.mediaUrl)}" data-lightbox-title="${escapeHtml(msg.fileName || 'Media')}">
          ${mediaTag}
        </div>
        ${msg.text ? `<div>${linkifyText(msg.text)}</div>` : ''}
      </div>`;
  }

  if (msg.type === 'voice') {
    const bars = Array.from({ length: 16 }, (_, i) => {
      const h = 35 + ((i * 29) % 60);
      return `<span style="height:${h}%"></span>`;
    }).join('');
    return `
      <div class="msg-bubble">
        ${replyBlock}
        <div class="voice-note-card">
          <button type="button" class="voice-play-btn" data-voice-src="${escapeHtml(msg.audioUrl)}" data-mid="${msg.id}">▶</button>
          <div class="voice-bars" id="vbars-${msg.id}">${bars}</div>
          <span style="font-size:0.78rem;font-variant-numeric:tabular-nums;">${formatDuration(msg.audioDuration)}</span>
        </div>
      </div>`;
  }

  return `
    <div class="msg-bubble">
      ${replyBlock}
      <div>${linkifyText(msg.text)}</div>
    </div>`;
}

function renderReactionsHtml(msg) {
  const entries = Object.entries(msg.reactions || {});
  if (!entries.length) return '';
  return `<div class="msg-reactions">
    ${entries
      .map(([emoji, users]) => {
        const mine = users.includes(appState.currentUser.uid);
        return `<button type="button" class="reaction-chip ${mine ? 'mine' : ''}" data-react-chip="${msg.id}" data-emoji="${emoji}">
          <span>${emoji}</span><span>${users.length}</span>
        </button>`;
      })
      .join('')}
  </div>`;
}

function linkifyText(text = '') {
  const safe = escapeHtml(text);
  return safe.replace(/(https?:\/\/[^\s]+)/g, '<a href="$1" target="_blank" rel="noopener noreferrer">$1</a>');
}

function bindMessageItemEvents() {
  dom.messagesScroll.querySelectorAll('[data-jump-id]').forEach((el) => {
    el.addEventListener('click', () => {
      const row = dom.messagesScroll.querySelector(`[data-msg-id="${el.dataset.jumpId}"]`);
      row?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  });

  // Tap message bubble to reveal action bar on mobile/touch devices
  dom.messagesScroll.querySelectorAll('.msg-row').forEach((row) => {
    row.addEventListener('click', (e) => {
      if (e.target.closest('button, a, video, [data-lightbox-src], [data-jump-id]')) return;
      const alreadyOpen = row.classList.contains('actions-open');
      dom.messagesScroll.querySelectorAll('.msg-row.actions-open').forEach((r) => r.classList.remove('actions-open'));
      if (!alreadyOpen) row.classList.add('actions-open');
    });
  });

  dom.messagesScroll.querySelectorAll('[data-react-chip]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await toggleReaction(appState.activeChatId, btn.dataset.reactChip, btn.dataset.emoji, appState.currentUser.uid);
      await refreshActiveChat();
    });
  });

  dom.messagesScroll.querySelectorAll('[data-lightbox-src]').forEach((el) => {
    el.addEventListener('click', () => {
      openLightbox(el.dataset.lightboxType, el.dataset.lightboxSrc, el.dataset.lightboxTitle);
    });
  });

  dom.messagesScroll.querySelectorAll('[data-voice-src]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const bars = document.getElementById(`vbars-${btn.dataset.mid}`);
      if (appState.activeAudio) {
        appState.activeAudio.pause();
        document.querySelectorAll('.voice-bars.playing').forEach((b) => b.classList.remove('playing'));
        if (appState.activeAudio._btn === btn) {
          btn.textContent = '▶';
          appState.activeAudio = null;
          return;
        }
        appState.activeAudio._btn.textContent = '▶';
      }
      const audio = new Audio(btn.dataset.voiceSrc);
      audio._btn = btn;
      appState.activeAudio = audio;
      btn.textContent = '⏸';
      bars?.classList.add('playing');
      audio.onended = () => {
        btn.textContent = '▶';
        bars?.classList.remove('playing');
        appState.activeAudio = null;
      };
      audio.play().catch(() => {});
    });
  });

  dom.messagesScroll.querySelectorAll('[data-mact]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const act = btn.dataset.mact;
      const msgId = btn.dataset.mid;
      const msg = appState.activeChatData?.messages.find((m) => m.id === msgId);
      if (!msg) return;

      if (act === 'react') {
        openQuickReactionModal(msgId);
      } else if (act === 'reply') {
        appState.replyingTo = {
          id: msg.id,
          senderName: msg.senderId === appState.currentUser.uid ? 'You' : appState.activePeer?.fullName || 'Peer',
          text: msg.fileName || msg.text || 'Media'
        };
        dom.replyPreviewAuthor.textContent = `Replying to ${appState.replyingTo.senderName}`;
        dom.replyPreviewText.textContent = appState.replyingTo.text;
        dom.replyPreviewBar.classList.remove('hidden');
        dom.composerInput.focus();
      } else if (act === 'edit') {
        openGenericModal(
          'মেসেজ এডিট করুন',
          `<textarea id="edit-msg-textarea" class="soft-input" rows="3">${escapeHtml(msg.text)}</textarea>
           <button type="button" id="edit-msg-save" class="btn btn-primary" style="margin-top:12px;width:100%;">আপডেট করুন</button>`,
          () => {
            document.getElementById('edit-msg-save')?.addEventListener('click', async () => {
              const newVal = document.getElementById('edit-msg-textarea').value.trim();
              if (!newVal) return;
              await editMessageText(appState.activeChatId, msgId, newVal);
              closeGenericModal();
              await refreshActiveChat();
            });
          }
        );
      } else if (act === 'pin') {
        await setPinnedMessage(appState.activeChatId, msgId);
        showToast('মেসেজ পিন করা হয়েছে', 'success');
        await refreshActiveChat();
      } else if (act === 'delete') {
        await deleteMessageForEveryone(appState.activeChatId, msgId);
        showToast('মেসেজ সবার জন্য ডিলিট করা হয়েছে', 'info');
        await refreshActiveChat();
      } else if (act === 'forward') {
        await openForwardModal(msg);
      }
    });
  });
}

function bindTransferButtons(container) {
  container.querySelectorAll('[data-tx-pause]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await togglePauseTransfer(btn.dataset.txPause);
      await refreshActiveChat();
      if (appState.activeNav === 'transfers') renderTransfersPanel();
    });
  });

  container.querySelectorAll('[data-tx-cancel]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await cancelTransfer(btn.dataset.txCancel);
      showToast('ট্রান্সফার বাতিল করা হয়েছে', 'info');
      await refreshActiveChat();
      if (appState.activeNav === 'transfers') renderTransfersPanel();
    });
  });

  container.querySelectorAll('[data-tx-play]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const handle = getLocalFileHandle(btn.dataset.txPlay);
      const src = handle instanceof Blob ? URL.createObjectURL(handle) : btn.dataset.txUrl;
      if (!src) {
        showToast('ভিডিও প্রিভিউ পাওয়া যায়নি', 'info');
        return;
      }
      openLightbox('video', src, btn.dataset.txName || 'Video');
    });
  });

  container.querySelectorAll('[data-tx-dl]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        const res = await downloadTransferredFile(
          btn.dataset.txDl,
          btn.dataset.txName,
          btn.dataset.txUrl
        );
        if (res.method !== 'aborted') {
          showToast(`ডাউনলোড শুরু হয়েছে: ${res.fileName}`, 'success');
        }
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });
}

async function handleSendTextMessage() {
  const text = dom.composerInput.value.trim();
  if (!text) return;
  if (!appState.activeChatId) {
    showToast('মেসেজ পাঠাতে প্রথমে একজন বন্ধুর চ্যাট ওপেন করুন', 'info');
    return;
  }

  dom.composerInput.value = '';
  dom.composerInput.style.height = 'auto';
  setTypingStatus(appState.activeChatId, appState.currentUser.uid, false);

  const replyTo = appState.replyingTo;
  appState.replyingTo = null;
  dom.replyPreviewBar.classList.add('hidden');

  await sendMessage(appState.activeChatId, {
    senderId: appState.currentUser.uid,
    type: 'text',
    text,
    replyTo
  });

  if (appState.activePeer) {
    dispatchPushNotification({
      toUserId: appState.activePeer.uid,
      type: 'message',
      title: appState.currentUser.fullName,
      body: text,
      chatId: appState.activeChatId,
      senderId: appState.currentUser.uid,
      senderName: appState.currentUser.fullName
    });
  }

  await refreshActiveChat();
  await renderSidebar();
}

async function dispatchFileTransfer(file) {
  if (!appState.activeChatId || !appState.activePeer) return;
  const targetPeer = appState.activePeer;
  const activeChatId = appState.activeChatId;
  const isVideo = (file.type || '').startsWith('video/');
  const isImage = (file.type || '').startsWith('image/');

  showToast(`ফাইল পাঠানো শুরু হয়েছে: ${file.name} (${formatBytes(file.size)})`, 'info');
  await startFileTransfer({
    chatId: activeChatId,
    senderId: appState.currentUser.uid,
    peer: targetPeer,
    file,
    onProgress: () => {
      renderActiveMessages();
      if (appState.activeNav === 'transfers') renderTransfersPanel();
    },
    onComplete: () => {
      showToast(`সফলভাবে পাঠানো হয়েছে: ${file.name}`, 'success');
      dispatchPushNotification({
        toUserId: targetPeer.uid,
        type: isVideo ? 'video' : isImage ? 'image' : 'file',
        title: appState.currentUser.fullName,
        body: isVideo
          ? `🎥 একটি ভিডিও পাঠিয়েছেন: ${file.name} (${formatBytes(file.size)})`
          : isImage
          ? `🖼️ একটি ছবি পাঠিয়েছেন: ${file.name}`
          : `📦 ফাইল পাঠিয়েছেন: ${file.name} (${formatBytes(file.size)})`,
        chatId: activeChatId,
        senderId: appState.currentUser.uid,
        senderName: appState.currentUser.fullName,
        fileName: file.name
      });
      refreshActiveChat();
      renderSidebar();
    },
    onError: (msg) => {
      showToast(msg, 'error', 5000);
      refreshActiveChat();
      renderSidebar();
    }
  });
  await refreshActiveChat();
  await renderSidebar();
}

/* ==========================================================================
   Right Info Panel (Contact Details & Shared Media / Large Files / Links)
   ========================================================================== */

function renderInfoPanel() {
  const peer = appState.activePeer;
  if (!peer) {
    dom.infoScroll.innerHTML = `<p class="field-hint bn-text">চ্যাট ইনফো দেখতে একটি কনভার্সেশন সিলেক্ট করুন।</p>`;
    return;
  }

  const artifacts = extractSharedArtifacts(appState.activeChatData?.messages || []);
  const tabs = [
    { id: 'media', label: `Media (${artifacts.media.length})` },
    { id: 'files', label: `Files (${artifacts.files.length})` },
    { id: 'links', label: `Links (${artifacts.links.length})` }
  ];

  let tabBodyHtml = '';
  if (appState.infoTab === 'media') {
    tabBodyHtml = artifacts.media.length
      ? `<div class="media-grid">
          ${artifacts.media
            .map(
              (m) => `
            <div class="media-tile" data-info-lb="${m.type}" data-src="${escapeHtml(m.mediaUrl)}" data-title="${escapeHtml(m.fileName || 'Media')}">
              ${m.type === 'image' ? `<img src="${escapeHtml(m.mediaUrl)}" alt="" />` : `<video src="${escapeHtml(m.mediaUrl)}"></video>`}
            </div>`
            )
            .join('')}
        </div>`
      : `<p class="field-hint bn-text">শেয়ার করা কোনো ছবি বা ভিডিও নেই।</p>`;
  } else if (appState.infoTab === 'files') {
    tabBodyHtml = artifacts.files.length
      ? artifacts.files
          .map(
            (f) => `
          <div class="info-meta-row">
            <div style="min-width:0;">
              <div style="font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(f.fileName)}</div>
              <div class="field-hint">${formatBytes(f.fileSize)}</div>
            </div>
            <button type="button" class="btn btn-soft btn-sm" data-tx-dl="${f.transferId}" data-tx-name="${escapeHtml(f.fileName)}" data-tx-url="${escapeHtml(f.mediaUrl || '')}">Save</button>
          </div>`
          )
          .join('')
      : `<p class="field-hint bn-text">কোনো ৪জিবি+ বা ডকুমেন্ট ফাইল নেই।</p>`;
  } else {
    tabBodyHtml = artifacts.links.length
      ? artifacts.links
          .map(
            (l) => `
          <div class="info-meta-row">
            <a href="${escapeHtml(l.url)}" target="_blank" rel="noopener noreferrer" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(l.url)}</a>
          </div>`
          )
          .join('')
      : `<p class="field-hint bn-text">কোনো লিংক শেয়ার করা হয়নি।</p>`;
  }

  dom.infoScroll.innerHTML = `
    <div class="info-profile-card">
      ${renderAvatarHtml(peer, 'avatar-lg')}
      <h4 style="font-size:1.05rem;font-weight:800;">${escapeHtml(peer.fullName)}</h4>
      <p class="field-hint">@${escapeHtml(peer.username)}</p>
      <span class="pill-badge ${peer.online ? 'online' : 'muted'}">${peer.online ? '● Online' : 'Offline'}</span>
      <div class="info-quick-actions">
        <button type="button" id="info-audio-btn" class="icon-btn blue-accent" title="Audio Call">📞</button>
        <button type="button" id="info-video-btn" class="icon-btn blue-accent" title="Video Call">🎥</button>
        <button type="button" id="info-block-btn" class="icon-btn" title="Block User">🚫</button>
      </div>
    </div>

    <div class="info-meta-list">
      <div class="info-meta-row"><span>Phone</span><strong>${escapeHtml(peer.phone || '—')}</strong></div>
      <div class="info-meta-row"><span>Address</span><strong>${escapeHtml(peer.address || '—')}</strong></div>
    </div>

    <div class="pill-tabs">
      ${tabs
        .map(
          (t) =>
            `<button type="button" class="pill-tab ${appState.infoTab === t.id ? 'active' : ''}" data-infotab="${t.id}">${t.label}</button>`
        )
        .join('')}
    </div>

    <div style="display:flex;flex-direction:column;gap:8px;">
      ${tabBodyHtml}
    </div>`;

  dom.infoScroll.querySelectorAll('[data-infotab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      appState.infoTab = btn.dataset.infotab;
      renderInfoPanel();
    });
  });

  dom.infoScroll.querySelectorAll('[data-info-lb]').forEach((tile) => {
    tile.addEventListener('click', () => {
      openLightbox(tile.dataset.infoLb, tile.dataset.src, tile.dataset.title);
    });
  });

  document.getElementById('info-audio-btn')?.addEventListener('click', () => {
    callController.startOutgoingCall({ currentUser: appState.currentUser, peer, type: 'audio' });
  });
  document.getElementById('info-video-btn')?.addEventListener('click', () => {
    callController.startOutgoingCall({ currentUser: appState.currentUser, peer, type: 'video' });
  });
  document.getElementById('info-block-btn')?.addEventListener('click', async () => {
    await blockUser(appState.currentUser.uid, peer.uid);
    showToast(`${peer.fullName} কে ব্লক করা হয়েছে`, 'info');
    await refreshBadges();
    await renderSidebar();
  });

  bindTransferButtons(dom.infoScroll);
}

/* ==========================================================================
   Helpers: Emoji Picker, Modals, Lightbox, Badges, Logout
   ========================================================================== */

function renderEmojiPicker() {
  dom.emojiGrid.innerHTML = EMOJIS.map(
    (e) => `<button type="button" class="emoji-btn" data-emoji-char="${e}">${e}</button>`
  ).join('');

  dom.emojiGrid.querySelectorAll('[data-emoji-char]').forEach((btn) => {
    btn.addEventListener('click', () => {
      dom.composerInput.value += btn.dataset.emojiChar;
      dom.composerInput.focus();
      dom.emojiPopover.classList.add('hidden');
    });
  });
}

function openQuickReactionModal(messageId) {
  openGenericModal(
    'রিয়েক্ট করুন',
    `<div style="display:flex;flex-wrap:wrap;gap:10px;justify-content:center;">
      ${['❤️', '🔥', '👍', '😂', '😮', '😢', '👏', '🎉']
        .map((e) => `<button type="button" class="btn btn-ghost" style="font-size:1.4rem;" data-pick-react="${e}">${e}</button>`)
        .join('')}
    </div>`,
    () => {
      dom.genericModalBody.querySelectorAll('[data-pick-react]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          await toggleReaction(appState.activeChatId, messageId, btn.dataset.pickReact, appState.currentUser.uid);
          closeGenericModal();
          await refreshActiveChat();
        });
      });
    }
  );
}

async function openForwardModal(msg) {
  const { bucket, profiles } = await getFriendRelations(appState.currentUser.uid);
  const friends = bucket.accepted.map((id) => profiles[id]).filter(Boolean);
  if (!friends.length) {
    showToast('ফরোয়ার্ড করার জন্য কোনো বন্ধু নেই', 'info');
    return;
  }

  openGenericModal(
    'মেসেজ ফরোয়ার্ড করুন',
    `<div style="display:flex;flex-direction:column;gap:8px;">
      ${friends
        .map(
          (f) => `
        <button type="button" class="list-card" data-fwd-uid="${f.uid}">
          ${renderAvatarHtml(f)}
          <div class="list-card-body">
            <div class="list-card-name">${escapeHtml(f.fullName)}</div>
            <div class="list-card-preview">@${escapeHtml(f.username)}</div>
          </div>
          <span class="btn btn-soft btn-sm">Send</span>
        </button>`
        )
        .join('')}
    </div>`,
    () => {
      dom.genericModalBody.querySelectorAll('[data-fwd-uid]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const targetChatId = await ensureChatWithPeer(appState.currentUser.uid, btn.dataset.fwdUid);
          await sendMessage(targetChatId, {
            senderId: appState.currentUser.uid,
            type: msg.type,
            text: msg.text,
            mediaUrl: msg.mediaUrl,
            fileName: msg.fileName,
            fileSize: msg.fileSize,
            mimeType: msg.mimeType,
            forwarded: true
          });
          closeGenericModal();
          showToast('মেসেজ ফরোয়ার্ড করা হয়েছে', 'success');
          await renderSidebar();
        });
      });
    }
  );
}

function openGenericModal(title, bodyHtml, onReady) {
  dom.genericModalTitle.textContent = title;
  dom.genericModalBody.innerHTML = bodyHtml;
  dom.genericModal.classList.remove('hidden');
  onReady?.();
}

function closeGenericModal() {
  dom.genericModal.classList.add('hidden');
}

let activeLightboxBlobUrl = '';

function openLightbox(type, src, title = 'Preview') {
  if (activeLightboxBlobUrl && activeLightboxBlobUrl !== src) {
    URL.revokeObjectURL(activeLightboxBlobUrl);
    activeLightboxBlobUrl = '';
  }
  if (src.startsWith('blob:')) activeLightboxBlobUrl = src;
  dom.lightboxCaption.textContent = title;
  dom.lightboxStage.innerHTML =
    type === 'video'
      ? `<video src="${escapeHtml(src)}" controls autoplay></video>`
      : `<img src="${escapeHtml(src)}" alt="${escapeHtml(title)}" />`;
  dom.mediaLightbox.classList.remove('hidden');
}

function closeLightbox() {
  dom.mediaLightbox.classList.add('hidden');
  dom.lightboxStage.innerHTML = '';
  if (activeLightboxBlobUrl) {
    URL.revokeObjectURL(activeLightboxBlobUrl);
    activeLightboxBlobUrl = '';
  }
}

async function refreshBadges() {
  if (!appState.currentUser) return;
  const chats = await getUserChats(appState.currentUser.uid);
  const unreadTotal = chats.reduce((acc, c) => acc + (c.unreadBy?.[appState.currentUser.uid] || 0), 0);
  const { bucket } = await getFriendRelations(appState.currentUser.uid);
  const incomingCount = bucket.incoming.length;

  setBadge('badge-chats', unreadTotal);
  setBadge('mbadge-chats', unreadTotal);
  setBadge('badge-friends', incomingCount);
  setBadge('mbadge-friends', incomingCount);
}

function setBadge(id, count) {
  const el = document.getElementById(id);
  if (!el) return;
  el.textContent = String(count);
  el.classList.toggle('hidden', count <= 0);
}

async function enableNotificationsAndSound() {
  unlockAudioEngine();
  playMessageChime();
  const perm = await requestNotificationPermission();
  if (perm === 'granted') {
    const subRes = await registerPushSubscription(appState.currentUser);
    updateBellStatus();
    if (subRes.ok) {
      showToast('পুশ নোটিফিকেশন ও রিংটোন সাউন্ড চালু হয়েছে!', 'success');
    } else {
      showToast('রিংটোন ও লোকাল নোটিফিকেশন চালু হয়েছে (Push Server লিংক করতে Cloud Setup দেখুন)', 'info', 4500);
    }
  } else if (perm === 'denied') {
    showToast('ব্রাউজার থেকে নোটিফিকেশন ব্লক করা আছে — সাইট পারমিশন থেকে Allow করুন।', 'error');
  } else {
    showToast('সাউন্ড আনলক করা হয়েছে', 'info');
  }
  if (appState.activeNav === 'profile') renderProfilePanel();
}

function updateBellStatus() {
  if (!dom.btnEnableNotifications) return;
  const granted = typeof Notification !== 'undefined' && Notification.permission === 'granted';
  dom.btnEnableNotifications.classList.toggle('blue-accent', granted);
  if (dom.notifBellIcon) dom.notifBellIcon.textContent = granted ? '🔔' : '🔕';
}

async function handleIncomingChatNotifications(chatsList = []) {
  if (!appState.currentUser) return;
  for (const chat of chatsList) {
    const last = chat.lastMessage || chat.messages?.[chat.messages.length - 1];
    if (!last || last.senderId === appState.currentUser.uid) continue;
    const dedupeKey = last.id || `${chat.id}_${last.timestamp}`;
    if (appState.seenNotifMsgIds.has(dedupeKey)) continue;
    appState.seenNotifMsgIds.add(dedupeKey);

    const isFocusedHere =
      document.visibilityState === 'visible' && appState.activeChatId === chat.id;
    playMessageChime();

    if (!isFocusedHere) {
      const sender = await getUserById(last.senderId);
      const title = sender?.fullName || 'ChatHive';
      const body =
        last.type === 'video' || (last.mimeType || '').startsWith('video/')
          ? `🎥 একটি ভিডিও পাঠিয়েছেন: ${last.fileName || 'Video'}`
          : last.type === 'image'
          ? `🖼️ একটি ছবি পাঠিয়েছেন`
          : last.type === 'voice'
          ? `🎤 একটি ভয়েস মেসেজ পাঠিয়েছেন`
          : last.type === 'file'
          ? `📦 ফাইল পাঠিয়েছেন: ${last.fileName}`
          : last.text || 'নতুন মেসেজ';

      await showSystemNotification({
        title,
        body,
        tag: `chathive-chat-${chat.id}`,
        image: last.type === 'image' ? last.mediaUrl : '',
        data: { type: last.type || 'message', chatId: chat.id, senderId: last.senderId }
      });
    }
  }
}

async function shareMyInviteLink() {
  if (!appState.currentUser?.username) return;
  const base = `${window.location.origin}${window.location.pathname}`;
  const link = `${base}?add=${encodeURIComponent(appState.currentUser.username)}`;
  if (navigator.share) {
    try {
      await navigator.share({
        title: `Add ${appState.currentUser.fullName} on ChatHive`,
        text: `ChatHive-এ আমাকে (@${appState.currentUser.username}) বন্ধু হিসেবে যুক্ত করুন!`,
        url: link
      });
      return;
    } catch {
      // fallback to clipboard
    }
  }
  try {
    await navigator.clipboard.writeText(link);
    showToast('আপনার ইনভাইট লিংক কপি হয়েছে! বন্ধুকে পাঠিয়ে দিন', 'success');
  } catch {
    openGenericModal(
      '🔗 আপনার ইনভাইট লিংক',
      `<input class="soft-input" value="${escapeHtml(link)}" readonly onclick="this.select()" />`
    );
  }
}

async function handleLogout() {
  stopP2PMesh();
  cleanupGlobalSubscriptions();
  callController?.stopListeningIncoming();
  await unregisterPushSubscription(appState.currentUser?.uid);
  await logoutUser(appState.currentUser?.uid);
  appState.currentUser = null;
  appState.activeChatId = null;
  appState.activePeer = null;
  appState.activeChatData = null;
  appState.searchQuery = '';
  appState.inChatQuery = '';
  appState.signupPhotoDataUrl = '';
  appState.seenNotifMsgIds.clear();
  setHeaderChatControlsEnabled(false);
  dom.globalSearchInput.value = '';
  dom.globalSearchClear.classList.add('hidden');
  dom.headerPeerAvatar.textContent = 'CH';
  dom.headerPeerDot.className = 'status-dot offline';
  dom.headerPeerName.textContent = 'একটি চ্যাট নির্বাচন করুন';
  dom.headerPeerStatus.textContent = 'রিয়েল-টাইম মেসেজিং ও ৪জিবি+ শেয়ার';
  dom.pinnedBanner.classList.add('hidden');
  dom.infoScroll.innerHTML = '';
  dom.loginForm.reset();
  dom.signupForm.reset();
  dom.signupAvatarPreview.textContent = 'CH';
  dom.usernameStatus.textContent = '@handle';
  dom.usernameStatus.className = 'field-hint';
  dom.appShell.classList.add('hidden');
  dom.appShell.classList.remove('mobile-chat-open');
  dom.authScreen.classList.remove('hidden', 'show-email');
  dom.tabLogin.click();
  showToast('সফলভাবে লগআউট হয়েছেন', 'info');
}

init();
