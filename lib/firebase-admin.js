'use strict';

let cachedApp = null;
let cachedInitError = null;
let testMock = null;

function normalizePrivateKey(raw) {
  if (!raw || typeof raw !== 'string') return '';
  let key = raw.trim();
  if ((key.startsWith('"') && key.endsWith('"')) || (key.startsWith("'") && key.endsWith("'"))) {
    key = key.slice(1, -1);
  }
  key = key.replace(/\\r\\n/g, '\n').replace(/\\n/g, '\n').replace(/\r\n/g, '\n');
  return key.trim();
}

function getEnvPresence() {
  return {
    projectIdConfigured: Boolean((process.env.FIREBASE_PROJECT_ID || '').trim()),
    clientEmailConfigured: Boolean((process.env.FIREBASE_CLIENT_EMAIL || '').trim()),
    privateKeyConfigured: Boolean(normalizePrivateKey(process.env.FIREBASE_PRIVATE_KEY || '')),
    superAdminEmailConfigured: Boolean((process.env.SUPER_ADMIN_EMAIL || '').trim()),
    geminiKeyConfigured: Boolean((process.env.GEMINI_API_KEY || '').trim()),
    groqKeyConfigured: Boolean((process.env.GROQ_API_KEY || '').trim()),
    supadataKeyConfigured: Boolean((process.env.SUPADATA_API_KEY || '').trim())
  };
}

function setAdminMockForTesting(mockObj) {
  if (process.env.NODE_ENV !== 'test') {
    throw new Error('Test mock is only allowed when NODE_ENV=test');
  }
  testMock = mockObj || null;
}

function initFirebaseAdmin() {
  if (testMock) {
    return testMock;
  }
  if (cachedApp) {
    return cachedApp;
  }

  let admin;
  try {
    admin = require('firebase-admin');
  } catch (err) {
    cachedInitError = 'firebase-admin package is not installed on Vercel';
    throw new Error(cachedInitError);
  }

  if (admin.apps && admin.apps.length > 0) {
    cachedApp = {
      admin,
      app: admin.apps[0],
      auth: admin.auth(admin.apps[0]),
      db: admin.firestore(admin.apps[0]),
      FieldValue: admin.firestore.FieldValue,
      Timestamp: admin.firestore.Timestamp
    };
    cachedInitError = null;
    return cachedApp;
  }

  const projectId = (process.env.FIREBASE_PROJECT_ID || '').trim();
  const clientEmail = (process.env.FIREBASE_CLIENT_EMAIL || '').trim();
  const privateKey = normalizePrivateKey(process.env.FIREBASE_PRIVATE_KEY || '');

  const missing = [];
  if (!projectId) missing.push('FIREBASE_PROJECT_ID');
  if (!clientEmail) missing.push('FIREBASE_CLIENT_EMAIL');
  if (!privateKey) missing.push('FIREBASE_PRIVATE_KEY');

  if (missing.length > 0) {
    cachedInitError = 'Missing Vercel environment variable(s): ' + missing.join(', ');
    throw new Error(cachedInitError);
  }

  if (!privateKey.includes('BEGIN PRIVATE KEY') && !privateKey.includes('BEGIN RSA PRIVATE KEY')) {
    cachedInitError = 'FIREBASE_PRIVATE_KEY format is invalid (missing BEGIN PRIVATE KEY header)';
    throw new Error(cachedInitError);
  }

  try {
    const app = admin.initializeApp({
      credential: admin.credential.cert({
        projectId,
        clientEmail,
        privateKey
      }),
      projectId
    });
    cachedApp = {
      admin,
      app,
      auth: admin.auth(app),
      db: admin.firestore(app),
      FieldValue: admin.firestore.FieldValue,
      Timestamp: admin.firestore.Timestamp
    };
    cachedInitError = null;
    return cachedApp;
  } catch (err) {
    cachedInitError = 'Firebase Admin credential initialization failed';
    throw new Error(cachedInitError);
  }
}

function getAdminAuth() {
  return initFirebaseAdmin().auth;
}

function getAdminDb() {
  return initFirebaseAdmin().db;
}

function getFieldValue() {
  return initFirebaseAdmin().FieldValue;
}

function getInitStatus() {
  const env = getEnvPresence();
  try {
    initFirebaseAdmin();
    return {
      initialized: true,
      error: null,
      env
    };
  } catch (err) {
    return {
      initialized: false,
      error: cachedInitError || 'Initialization failed',
      env
    };
  }
}

module.exports = {
  initFirebaseAdmin,
  getAdminAuth,
  getAdminDb,
  getFieldValue,
  getInitStatus,
  getEnvPresence,
  normalizePrivateKey,
  setAdminMockForTesting
};
