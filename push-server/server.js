/* ==========================================================================
   ChatHive Web Push Notification Server (VAPID)
   Delivers real-time push notifications to Android, iOS PWA & Desktop Chrome
   for Text Messages ("হাই"), Videos, Files, and Incoming Audio/Video Calls.
   ========================================================================== */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import webpush from 'web-push';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(__dirname, 'data');
const STORE_PATH = path.join(DATA_DIR, 'store.json');

const PORT = Number(process.env.PORT || 4000);
const VAPID_SUBJECT = process.env.VAPID_SUBJECT || 'mailto:admin@chathive.app';

function loadStore() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(STORE_PATH)) {
    const generated = webpush.generateVAPIDKeys();
    const initial = { vapidKeys: generated, subscriptions: {} };
    fs.writeFileSync(STORE_PATH, JSON.stringify(initial, null, 2));
    return initial;
  }
  const parsed = JSON.parse(fs.readFileSync(STORE_PATH, 'utf8'));
  return {
    vapidKeys: parsed.vapidKeys || webpush.generateVAPIDKeys(),
    subscriptions: parsed.subscriptions || {}
  };
}

function saveStore(store) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(STORE_PATH, JSON.stringify(store, null, 2));
}

const store = loadStore();

const PUBLIC_KEY = process.env.VAPID_PUBLIC_KEY || store.vapidKeys.publicKey;
const PRIVATE_KEY = process.env.VAPID_PRIVATE_KEY || store.vapidKeys.privateKey;

webpush.setVapidDetails(VAPID_SUBJECT, PUBLIC_KEY, PRIVATE_KEY);

function setCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
}

function sendJson(res, status, data) {
  setCorsHeaders(res);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 1024 * 1024) reject(new Error('Payload too large'));
    });
    req.on('end', () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    setCorsHeaders(res);
    res.writeHead(204);
    res.end();
    return;
  }

  const reqUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

  try {
    if (req.method === 'GET' && reqUrl.pathname === '/api/health') {
      const totalDevices = Object.values(store.subscriptions).reduce(
        (acc, list) => acc + list.length,
        0
      );
      return sendJson(res, 200, {
        ok: true,
        service: 'ChatHive Push Server',
        usersSubscribed: Object.keys(store.subscriptions).length,
        devicesSubscribed: totalDevices,
        vapidPublicKey: PUBLIC_KEY
      });
    }

    if (req.method === 'GET' && reqUrl.pathname === '/api/vapid-public-key') {
      return sendJson(res, 200, { publicKey: PUBLIC_KEY });
    }

    if (req.method === 'POST' && reqUrl.pathname === '/api/subscribe') {
      const { userId, subscription, deviceLabel } = await readJsonBody(req);
      if (!userId || !subscription?.endpoint) {
        return sendJson(res, 400, { error: 'userId and valid push subscription required' });
      }

      const list = store.subscriptions[userId] || [];
      const existingIdx = list.findIndex((s) => s.endpoint === subscription.endpoint);
      const record = { ...subscription, deviceLabel: deviceLabel || 'Web Device', updatedAt: Date.now() };
      if (existingIdx >= 0) list[existingIdx] = record;
      else list.push(record);

      store.subscriptions[userId] = list;
      saveStore(store);
      return sendJson(res, 200, { ok: true, devices: list.length });
    }

    if (req.method === 'POST' && reqUrl.pathname === '/api/unsubscribe') {
      const { userId, endpoint } = await readJsonBody(req);
      if (userId && store.subscriptions[userId]) {
        store.subscriptions[userId] = store.subscriptions[userId].filter(
          (s) => s.endpoint !== endpoint
        );
        saveStore(store);
      }
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === 'POST' && reqUrl.pathname === '/api/notify') {
      const {
        toUserId,
        type = 'message',
        title = 'ChatHive',
        body = '',
        chatId = '',
        senderId = '',
        senderName = '',
        fileName = '',
        mediaUrl = '',
        image = '',
        callId = '',
        callType = ''
      } = await readJsonBody(req);

      if (!toUserId) return sendJson(res, 400, { error: 'toUserId is required' });

      const subs = store.subscriptions[toUserId] || [];
      if (!subs.length) {
        return sendJson(res, 200, { ok: true, delivered: 0, reason: 'no_subscriptions' });
      }

      const payload = JSON.stringify({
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
        callType,
        timestamp: Date.now()
      });

      const options = {
        TTL: type === 'call' ? 45 : 86400,
        urgency: type === 'call' || type === 'video' ? 'high' : 'normal'
      };

      const aliveSubs = [];
      let delivered = 0;

      await Promise.all(
        subs.map(async (sub) => {
          try {
            await webpush.sendNotification(sub, payload, options);
            aliveSubs.push(sub);
            delivered += 1;
          } catch (err) {
            // Drop expired subscriptions (404 / 410); keep transient errors
            if (err.statusCode !== 404 && err.statusCode !== 410) {
              aliveSubs.push(sub);
            }
          }
        })
      );

      store.subscriptions[toUserId] = aliveSubs;
      saveStore(store);
      return sendJson(res, 200, { ok: true, delivered, remainingDevices: aliveSubs.length });
    }

    return sendJson(res, 404, { error: 'Not found' });
  } catch (err) {
    const status = err.message === 'Invalid JSON' || err.message === 'Payload too large' ? 400 : 500;
    return sendJson(res, status, { error: err.message || 'Internal server error' });
  }
});

server.listen(PORT, () => {
  console.log(`ChatHive Push Server running on http://127.0.0.1:${PORT}`);
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    server.close(() => process.exit(0));
  });
}
