/* ==========================================================================
   ChatHive Authentication & Profile Module
   - Firebase Auth (Email/Password, Google, Facebook, Password Reset)
   - Local Multi-Account Store (WebCrypto SHA-256 Password Hash + Session Guard)
   ========================================================================== */

import {
  getBackendServices,
  loadLocalDb,
  saveLocalDb,
  normalizeUsername,
  normalizePhone,
  uid
} from './firebase-config.js';

const SESSION_KEY = 'chathive_session_uid';

async function hashPassword(password) {
  if (crypto?.subtle) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(password));
    return Array.from(new Uint8Array(buf))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  return btoa(unescape(encodeURIComponent(password)));
}

/**
 * Compress & resize profile image into a lightweight WebP DataURL
 */
export async function processProfileImage(file) {
  if (!file) return '';
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('ছবি পড়া যায়নি'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('সঠিক ইমেজ ফাইল নয়'));
      img.onload = () => {
        const size = 192;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        const minSide = Math.min(img.width, img.height);
        const sx = (img.width - minSide) / 2;
        const sy = (img.height - minSide) / 2;
        ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);
        resolve(canvas.toDataURL('image/webp', 0.82));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

/**
 * Real-time username availability check
 */
export async function checkUsernameAvailability(rawUsername) {
  const clean = normalizeUsername(rawUsername);
  if (clean.length < 3) {
    return { valid: false, available: false, clean, message: 'কমপক্ষে ৩ অক্ষর দিন (a-z, 0-9, _)' };
  }

  const services = await getBackendServices();
  if (services.mode === 'firebase') {
    const { db, sdk } = services;
    const { collection, query, where, getDocs } = sdk.fsMod;
    const q = query(collection(db, 'users'), where('username', '==', clean));
    const snap = await getDocs(q);
    const available = snap.empty;
    return {
      valid: true,
      available,
      clean,
      message: available ? `@${clean} অ্যাভেইলেবল!` : `@${clean} ইতিমধ্যেই ব্যবহৃত`
    };
  }

  const db = loadLocalDb();
  const exists = Object.values(db.users).some((u) => u.username === clean);
  return {
    valid: true,
    available: !exists,
    clean,
    message: exists ? `@${clean} ইতিমধ্যেই নেওয়া হয়েছে` : `@${clean} অ্যাভেইলেবল!`
  };
}

/**
 * Create Account with Full Name, @username, Phone, Address, Email, Password, Photo
 */
export async function signUpUser(payload) {
  const fullName = String(payload.fullName || '').trim();
  const username = normalizeUsername(payload.username);
  const phone = normalizePhone(payload.phone);
  const address = String(payload.address || '').trim();
  const email = String(payload.email || '').trim().toLowerCase();
  const password = String(payload.password || '');
  const confirmPassword = String(payload.confirmPassword || '');
  const photoURL = payload.photoURL || '';
  const remember = payload.remember !== false;

  if (fullName.length < 2) throw new Error('সঠিক পুরো নাম দিন');
  if (username.length < 3) throw new Error('ইউনিক ইউজারনেম কমপক্ষে ৩ অক্ষরের হতে হবে');
  if (phone.length < 11) throw new Error('সঠিক ফোন নাম্বার দিন (+880...)');
  if (address.length < 2) throw new Error('আপনার ঠিকানা লিখুন');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('সঠিক ইমেইল অ্যাড্রেস দিন');
  if (password.length < 6) throw new Error('পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের হতে হবে');
  if (password !== confirmPassword) throw new Error('পাসওয়ার্ড ও কনফার্ম পাসওয়ার্ড মেলেনি');

  const services = await getBackendServices();
  if (services.mode === 'firebase') {
    const { auth, db, rtdb, sdk } = services;
    const { createUserWithEmailAndPassword, updateProfile } = sdk.authMod;
    const { doc, setDoc, collection, query, where, getDocs } = sdk.fsMod;
    const { ref, set, onDisconnect } = sdk.rtdbMod;

    const uq = query(collection(db, 'users'), where('username', '==', username));
    const uSnap = await getDocs(uq);
    if (!uSnap.empty) throw new Error(`@${username} ইতিমধ্যেই ব্যবহৃত হচ্ছে`);

    const cred = await createUserWithEmailAndPassword(auth, email, password);
    await updateProfile(cred.user, { displayName: fullName });

    const profile = {
      uid: cred.user.uid,
      fullName,
      username,
      phone,
      address,
      email,
      photoURL,
      online: true,
      lastSeen: Date.now(),
      createdAt: Date.now()
    };

    await setDoc(doc(db, 'users', cred.user.uid), profile);
    const presRef = ref(rtdb, `presence/${cred.user.uid}`);
    await set(presRef, { online: true, lastSeen: Date.now() });
    onDisconnect(presRef).set({ online: false, lastSeen: Date.now() });
    return profile;
  }

  // Local Live Store
  const db = loadLocalDb();
  if (Object.values(db.users).some((u) => u.username === username)) {
    throw new Error(`@${username} ইতিমধ্যেই ব্যবহৃত হচ্ছে`);
  }
  if (Object.values(db.users).some((u) => u.email === email)) {
    throw new Error('এই ইমেইলে ইতিমধ্যেই অ্যাকাউন্ট আছে');
  }

  const newUid = uid('user');
  const passwordHash = await hashPassword(password);
  const userProfile = {
    uid: newUid,
    fullName,
    username,
    phone,
    address,
    email,
    passwordHash,
    photoURL,
    online: true,
    lastSeen: Date.now(),
    createdAt: Date.now()
  };

  db.users[newUid] = userProfile;
  db.friends[newUid] = { accepted: [], incoming: [], sent: [], blocked: [] };
  saveLocalDb(db);
  persistSessionUid(newUid, remember);

  return sanitizeUser(userProfile);
}

/**
 * Login via Email or @username + Password
 */
export async function loginUser({ identifier, password, remember = true }) {
  const idRaw = String(identifier || '').trim().toLowerCase();
  const pass = String(password || '');
  if (!idRaw || !pass) throw new Error('ইমেইল/ইউজারনেম এবং পাসওয়ার্ড দিন');

  const services = await getBackendServices();
  if (services.mode === 'firebase') {
    const { auth, db, rtdb, sdk } = services;
    const {
      signInWithEmailAndPassword,
      setPersistence,
      browserLocalPersistence,
      browserSessionPersistence
    } = sdk.authMod;
    const { doc, getDoc, collection, query, where, getDocs, updateDoc } = sdk.fsMod;
    const { ref, set, onDisconnect } = sdk.rtdbMod;

    await setPersistence(auth, remember ? browserLocalPersistence : browserSessionPersistence);

    let emailToUse = idRaw;
    if (!idRaw.includes('@') || idRaw.startsWith('@')) {
      const uname = normalizeUsername(idRaw);
      const q = query(collection(db, 'users'), where('username', '==', uname));
      const snap = await getDocs(q);
      if (snap.empty) throw new Error('এই ইউজারনেমের কোনো অ্যাকাউন্ট পাওয়া যায়নি');
      emailToUse = snap.docs[0].data().email;
    }

    const cred = await signInWithEmailAndPassword(auth, emailToUse, pass);
    const userRef = doc(db, 'users', cred.user.uid);
    const userDoc = await getDoc(userRef);
    await updateDoc(userRef, { online: true, lastSeen: Date.now() });
    const presRef = ref(rtdb, `presence/${cred.user.uid}`);
    await set(presRef, { online: true, lastSeen: Date.now() });
    onDisconnect(presRef).set({ online: false, lastSeen: Date.now() });
    return userDoc.exists()
      ? userDoc.data()
      : { uid: cred.user.uid, email: cred.user.email, fullName: cred.user.displayName || 'User' };
  }

  // Local Live Store
  const db = loadLocalDb();
  const cleanHandle = normalizeUsername(idRaw);
  const found = Object.values(db.users).find(
    (u) => u.email === idRaw || u.username === cleanHandle
  );

  if (!found) throw new Error('অ্যাকাউন্ট পাওয়া যায়নি। প্রথমে Signup now থেকে নতুন অ্যাকাউন্ট তৈরি করুন।');
  const hash = await hashPassword(pass);
  if (found.passwordHash !== hash) throw new Error('ভুল পাসওয়ার্ড দিয়েছেন');

  found.online = true;
  found.lastSeen = Date.now();
  saveLocalDb(db);
  persistSessionUid(found.uid, remember);
  return sanitizeUser(found);
}

/**
 * Social Login (Google / Facebook OAuth via Firebase Auth)
 */
export async function loginWithSocialProvider(providerName = 'google') {
  const services = await getBackendServices();
  if (services.mode !== 'firebase') {
    const label = providerName === 'facebook' ? 'Facebook' : 'Google';
    const err = new Error(`${label} OAuth চালু করতে আপনার Firebase Config যুক্ত করুন।`);
    err.code = 'CLOUD_CONFIG_REQUIRED';
    throw err;
  }

  const { auth, db, rtdb, sdk } = services;
  const { GoogleAuthProvider, FacebookAuthProvider, signInWithPopup } = sdk.authMod;
  const { doc, getDoc, setDoc, updateDoc } = sdk.fsMod;
  const { ref, set, onDisconnect } = sdk.rtdbMod;

  const provider =
    providerName === 'facebook' ? new FacebookAuthProvider() : new GoogleAuthProvider();
  const cred = await signInWithPopup(auth, provider);
  const fbUser = cred.user;
  const userRef = doc(db, 'users', fbUser.uid);
  const snap = await getDoc(userRef);

  let profile;
  if (!snap.exists()) {
    const baseHandle = normalizeUsername(
      fbUser.displayName || fbUser.email?.split('@')[0] || 'chathive_user'
    );
    profile = {
      uid: fbUser.uid,
      fullName: fbUser.displayName || 'ChatHive User',
      username: `${baseHandle}_${fbUser.uid.slice(0, 4)}`.toLowerCase(),
      phone: fbUser.phoneNumber || '',
      address: '',
      email: fbUser.email || '',
      photoURL: fbUser.photoURL || '',
      online: true,
      lastSeen: Date.now(),
      createdAt: Date.now()
    };
    await setDoc(userRef, profile);
  } else {
    profile = { ...snap.data(), online: true, lastSeen: Date.now() };
    await updateDoc(userRef, { online: true, lastSeen: Date.now() });
  }

  const presRef = ref(rtdb, `presence/${fbUser.uid}`);
  await set(presRef, { online: true, lastSeen: Date.now() });
  onDisconnect(presRef).set({ online: false, lastSeen: Date.now() });
  return profile;
}

/**
 * Password Reset (Firebase email reset or local password update)
 */
export async function requestPasswordReset(email, newPassword = '') {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    throw new Error('সঠিক ইমেইল অ্যাড্রেস লিখুন');
  }

  const services = await getBackendServices();
  if (services.mode === 'firebase') {
    const { auth, sdk } = services;
    await sdk.authMod.sendPasswordResetEmail(auth, cleanEmail);
    return 'আপনার ইমেইলে পাসওয়ার্ড রিসেট লিংক পাঠানো হয়েছে।';
  }

  const db = loadLocalDb();
  const user = Object.values(db.users).find((u) => u.email === cleanEmail);
  if (!user) throw new Error('এই ইমেইলের কোনো অ্যাকাউন্ট পাওয়া যায়নি');
  if (!newPassword || newPassword.length < 6) {
    throw new Error('নতুন পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের দিন');
  }
  user.passwordHash = await hashPassword(newPassword);
  saveLocalDb(db);
  return 'পাসওয়ার্ড সফলভাবে আপডেট করা হয়েছে। এখন নতুন পাসওয়ার্ড দিয়ে লগইন করুন।';
}

/**
 * Restore Active Session (Route Guard)
 */
export async function restoreSession() {
  const services = await getBackendServices();
  if (services.mode === 'firebase') {
    const { auth, db, rtdb, sdk } = services;
    const { onAuthStateChanged } = sdk.authMod;
    const { doc, getDoc, updateDoc } = sdk.fsMod;
    const { ref, set, onDisconnect } = sdk.rtdbMod;

    return new Promise((resolve) => {
      const unsub = onAuthStateChanged(auth, async (fbUser) => {
        unsub();
        if (!fbUser) return resolve(null);
        const userRef = doc(db, 'users', fbUser.uid);
        const snap = await getDoc(userRef);
        await updateDoc(userRef, { online: true, lastSeen: Date.now() }).catch(() => {});
        const presRef = ref(rtdb, `presence/${fbUser.uid}`);
        set(presRef, { online: true, lastSeen: Date.now() }).catch(() => {});
        onDisconnect(presRef).set({ online: false, lastSeen: Date.now() }).catch(() => {});
        resolve(
          snap.exists()
            ? snap.data()
            : { uid: fbUser.uid, email: fbUser.email, fullName: fbUser.displayName || 'User' }
        );
      });
    });
  }

  const savedUid = sessionStorage.getItem(SESSION_KEY) || localStorage.getItem(SESSION_KEY);
  if (!savedUid) return null;
  const db = loadLocalDb();
  const user = db.users[savedUid];
  if (!user) return null;
  user.online = true;
  user.lastSeen = Date.now();
  saveLocalDb(db);
  return sanitizeUser(user);
}

/**
 * Update Current User Profile
 */
export async function updateCurrentUserProfile(currentUid, updates) {
  const services = await getBackendServices();
  if (services.mode === 'firebase') {
    const { db, sdk } = services;
    const { doc, updateDoc, getDoc } = sdk.fsMod;
    await updateDoc(doc(db, 'users', currentUid), updates);
    const snap = await getDoc(doc(db, 'users', currentUid));
    return snap.data();
  }

  const db = loadLocalDb();
  if (!db.users[currentUid]) throw new Error('ইউজার পাওয়া যায়নি');
  db.users[currentUid] = { ...db.users[currentUid], ...updates };
  saveLocalDb(db);
  return sanitizeUser(db.users[currentUid]);
}

/**
 * Logout
 */
export async function logoutUser(currentUid) {
  const services = await getBackendServices();
  if (services.mode === 'firebase') {
    const { auth, db, rtdb, sdk } = services;
    if (currentUid) {
      try {
        await sdk.fsMod.updateDoc(sdk.fsMod.doc(db, 'users', currentUid), {
          online: false,
          lastSeen: Date.now()
        });
        await sdk.rtdbMod.set(sdk.rtdbMod.ref(rtdb, `presence/${currentUid}`), {
          online: false,
          lastSeen: Date.now()
        });
      } catch {
        // ignore offline cleanup
      }
    }
    await sdk.authMod.signOut(auth);
    return;
  }

  const db = loadLocalDb();
  if (currentUid && db.users[currentUid]) {
    db.users[currentUid].online = false;
    db.users[currentUid].lastSeen = Date.now();
    saveLocalDb(db);
  }
  sessionStorage.removeItem(SESSION_KEY);
  localStorage.removeItem(SESSION_KEY);
}

function persistSessionUid(userId, remember) {
  if (remember) {
    localStorage.setItem(SESSION_KEY, userId);
    sessionStorage.setItem(SESSION_KEY, userId);
  } else {
    sessionStorage.setItem(SESSION_KEY, userId);
    localStorage.removeItem(SESSION_KEY);
  }
}

function sanitizeUser(u) {
  if (!u) return null;
  const { passwordHash, ...safe } = u;
  return safe;
}
