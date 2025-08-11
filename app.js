// Secret Calculator Chat - Frontend Logic
// Uses Firebase Auth + Firestore (compat SDK for simplicity in static hosting)

// EXPECTS: window.firebaseConfig defined in firebase-config.js
const app = firebase.initializeApp(window.firebaseConfig);
const auth = firebase.auth();
const db = firebase.firestore();

// Firestore collections
const usersCol = db.collection('users');
const chatsCol = db.collection('chats');

// UI Elements
const authBtn = document.getElementById('authBtn');
const logoutBtn = document.getElementById('logoutBtn');
const authModal = document.getElementById('authModal');
const authError = document.getElementById('authError');
const loginBtn = document.getElementById('loginBtn');
const registerBtn = document.getElementById('registerBtn');
const closeAuth = document.getElementById('closeAuth');
const profileBtn = document.getElementById('profileBtn');
const profileModal = document.getElementById('profileModal');
const saveProfileBtn = document.getElementById('saveProfileBtn');
const profUsername = document.getElementById('profUsername');
const profPhotoUrl = document.getElementById('profPhotoUrl');
const profileError = document.getElementById('profileError');

const loginEmail = document.getElementById('loginEmail');
const loginPassword = document.getElementById('loginPassword');
const regUsername = document.getElementById('regUsername');
const regEmail = document.getElementById('regEmail');
const regPassword = document.getElementById('regPassword');
const regPasscode = document.getElementById('regPasscode');

const calculatorScreen = document.getElementById('calculatorScreen');
const calcDisplay = document.getElementById('calcDisplay');
const calcHint = document.getElementById('calcHint');

const chatUI = document.getElementById('chatUI');
const meName = document.getElementById('meName');
const meEmail = document.getElementById('meEmail');
const meAvatar = document.getElementById('meAvatar');
const userSearch = document.getElementById('userSearch');
const userList = document.getElementById('userList');
const messagesEl = document.getElementById('messages');
const messageForm = document.getElementById('messageForm');
const messageInput = document.getElementById('messageInput');
const peerName = document.getElementById('peerName');
const peerStatus = document.getElementById('peerStatus');
const typingIndicator = document.getElementById('typingIndicator');
const backBtn = document.getElementById('backBtn');

// Tabs in modal
const tabs = document.querySelectorAll('.tab');
const loginTab = document.getElementById('loginTab');
const registerTab = document.getElementById('registerTab');

let currentUser = null;
let currentUserDoc = null;
let selectedPeer = null; // { uid, username, isOnline, lastActive }

function displayName(u) {
  if (!u) return 'Unknown';
  if (u.username && u.username.trim()) return u.username;
  if (u.email) return (u.email.split('@')[0] || u.email);
  return u.uid?.slice(0,6) || 'User';
}
let messagesUnsub = null;
let usersUnsub = null;
let chatsUnsub = null; // unused now
let presenceInterval = null;
let peerUserUnsub = null;
let chatDocUnsub = null;
let peerStatusTimer = null;
let lastPeerSnapshot = null;
let typingThrottle = null;

// Utils
function byId(id) { return document.getElementById(id); }
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

async function sha256Hex(text) {
  const enc = new TextEncoder();
  const data = enc.encode(text);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  const bytes = Array.from(new Uint8Array(hashBuffer));
  return bytes.map(b => b.toString(16).padStart(2, '0')).join('');
}

function formatLastActive(ts) {
  if (!ts) return '—';
  const ms = Date.now() - ts.toDate().getTime();
  const mins = Math.floor(ms / 60000);
  if (mins < 1) return 'Active now';
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs} hr${hrs>1?'s':''} ago`;
  const days = Math.floor(hrs / 24);
  return `${days} day${days>1?'s':''} ago`;
}

function getChatId(a, b) {
  return [a, b].sort().join('_');
}

function ensureTikTokScript() {
  if (!document.querySelector('script[data-tiktok-embed]')) {
    const s = document.createElement('script');
    s.src = 'https://www.tiktok.com/embed.js';
    s.async = true;
    s.setAttribute('data-tiktok-embed', 'true');
    document.body.appendChild(s);
  } else {
    // Reprocess to render new embeds
    if (window.tiktokEmbed) {
      try { window.tiktokEmbed.load(); } catch(e){}
    }
  }
}

function isTikTokUrl(text) {
  try {
    const u = new URL(text);
    return (
      ['www.tiktok.com','tiktok.com','vm.tiktok.com','vt.tiktok.com'].includes(u.hostname)
    );
  } catch(e) { return false; }
}

// Auth modal logic
function openAuth() { authModal.showModal(); }
function closeAuthModal() { authModal.close(); }
function openProfile() { profileModal.showModal(); }
function closeProfile() { profileModal.close(); }

function setAuthError(msg) { authError.textContent = msg || ''; }

function switchTab(which) {
  tabs.forEach(t => t.classList.remove('active'));
  document.querySelector(`.tab[data-tab="${which}"]`).classList.add('active');
  if (which === 'login') {
    loginTab.classList.remove('hidden');
    registerTab.classList.add('hidden');
  } else {
    registerTab.classList.remove('hidden');
    loginTab.classList.add('hidden');
  }
}

tabs.forEach(t => t.addEventListener('click', () => switchTab(t.dataset.tab)));

authBtn.addEventListener('click', openAuth);
closeAuth.addEventListener('click', () => { setAuthError(''); });
if (profileBtn) {
  profileBtn.addEventListener('click', () => {
    if (!currentUserDoc) { return; }
    if (profileError) profileError.textContent = '';
    if (profUsername) profUsername.value = currentUserDoc.username || '';
    if (profPhotoUrl) profPhotoUrl.value = currentUserDoc.photoURL || '';
    if (profileModal && profileModal.showModal) profileModal.showModal();
  });
}

// Typing state: throttle writes
let lastTypingSent = 0;
function sendTyping(){
  if (!currentUser || !selectedPeer) return;
  const chatId = getChatId(currentUser.uid, selectedPeer.uid);
  const now = Date.now();
  if (now - lastTypingSent < 1500) return; // throttle 1.5s
  lastTypingSent = now;
  chatsCol.doc(chatId).set({
    typing: {
      uid: currentUser.uid,
      at: firebase.firestore.FieldValue.serverTimestamp(),
    }
  }, { merge: true }).catch(()=>{});
}

if (messageInput) {
  messageInput.addEventListener('input', () => {
    sendTyping();
    // Light activity ping (throttled)
    if (!currentUser) return;
    const now = Date.now();
    if (!window.__lastPresencePing || now - window.__lastPresencePing > 30000) {
      window.__lastPresencePing = now;
      usersCol.doc(currentUser.uid).set({
        isOnline: true,
        lastActive: firebase.firestore.FieldValue.serverTimestamp(),
      }, { merge: true }).catch(()=>{});
    }
  });
}
if (saveProfileBtn) {
  saveProfileBtn.addEventListener('click', async () => {
    if (!currentUser) return;
    try {
      if (profileError) profileError.textContent = '';
      const data = {
        username: (profUsername ? profUsername.value.trim() : currentUserDoc?.username || ''),
        photoURL: (profPhotoUrl ? (profPhotoUrl.value.trim() || '') : (currentUserDoc?.photoURL || ''))
      };
      await usersCol.doc(currentUser.uid).set(data, { merge: true });
      const snap = await usersCol.doc(currentUser.uid).get();
      currentUserDoc = snap.data();
      meName.textContent = currentUserDoc.username || '(no username)';
      if (meAvatar) meAvatar.src = currentUserDoc.photoURL || '';
      if (profileModal && profileModal.close) profileModal.close();
      subscribeUsers(); // refresh list
    } catch(e) {
      if (profileError) profileError.textContent = e.message;
    }
  });
}

loginBtn.addEventListener('click', async () => {
  setAuthError('');
  try {
    await auth.signInWithEmailAndPassword(loginEmail.value.trim(), loginPassword.value);
    closeAuthModal();
  } catch (e) {
    setAuthError(e.message);
  }
});

registerBtn.addEventListener('click', async () => {
  setAuthError('');
  const username = regUsername.value.trim();
  const email = regEmail.value.trim();
  const password = regPassword.value;
  const passcode = regPasscode.value.trim();
  if (!/^\d+$/.test(passcode)) { setAuthError('Passcode must be digits only.'); return; }
  try {
    const passcodeHash = await sha256Hex(passcode);
    if (auth.currentUser) {
      // Complete profile for existing account
      await usersCol.doc(auth.currentUser.uid).set({
        uid: auth.currentUser.uid,
        email: auth.currentUser.email || email || '',
        username,
        passcodeHash,
        isOnline: true,
        lastActive: firebase.firestore.FieldValue.serverTimestamp(),
        createdAt: firebase.firestore.FieldValue.serverTimestamp()
      }, { merge: true });
      // Refresh in-memory profile
      const snap = await usersCol.doc(auth.currentUser.uid).get();
      currentUserDoc = snap.data();
      meName.textContent = currentUserDoc.username || '(no username)';
      closeAuthModal();
    } else {
      // New account registration
      const cred = await auth.createUserWithEmailAndPassword(email, password);
      await usersCol.doc(cred.user.uid).set({
        uid: cred.user.uid,
        email,
        username,
        passcodeHash,
        isOnline: true,
        lastActive: firebase.firestore.FieldValue.serverTimestamp(),
        createdAt: firebase.firestore.FieldValue.serverTimestamp()
      }, { merge: true });
      closeAuthModal();
    }
  } catch (e) {
    setAuthError(e.message);
  }
});

logoutBtn.addEventListener('click', async () => {
  if (currentUser) {
    await usersCol.doc(currentUser.uid).set({
      isOnline: false,
      lastActive: firebase.firestore.FieldValue.serverTimestamp(),
    }, { merge: true });
  }
  await auth.signOut();
});

// Presence handling
function startPresence() {
  stopPresence();
  presenceInterval = setInterval(async () => {
    if (!currentUser) return;
    await usersCol.doc(currentUser.uid).set({
      isOnline: true,
      lastActive: firebase.firestore.FieldValue.serverTimestamp(),
    }, { merge: true });
  }, 10_000);
  document.addEventListener('visibilitychange', async () => {
    if (!currentUser) return;
    try {
      await usersCol.doc(currentUser.uid).set({
        isOnline: !document.hidden,
        lastActive: firebase.firestore.FieldValue.serverTimestamp(),
      }, { merge: true });
    } catch(e){}
  });
  window.addEventListener('focus', async () => {
    if (!currentUser) return;
    try {
      await usersCol.doc(currentUser.uid).set({
        isOnline: true,
        lastActive: firebase.firestore.FieldValue.serverTimestamp(),
      }, { merge: true });
    } catch(e){}
  });
  window.addEventListener('keydown', async () => {
    if (!currentUser) return;
    try {
      await usersCol.doc(currentUser.uid).set({
        isOnline: true,
        lastActive: firebase.firestore.FieldValue.serverTimestamp(),
      }, { merge: true });
    } catch(e){}
  });
  window.addEventListener('beforeunload', async () => {
    if (!currentUser) return;
    try {
      await usersCol.doc(currentUser.uid).set({
        isOnline: false,
        lastActive: firebase.firestore.FieldValue.serverTimestamp(),
      }, { merge: true });
    } catch(e) {}
  });
}

function stopPresence() {
  if (presenceInterval) clearInterval(presenceInterval);
  presenceInterval = null;
}

// Calculator logic (simple expression evaluation + passcode check on '=')
(function initCalculator(){
  const grid = document.querySelector('.calc-grid');
  let expr = '';
  function render(){ calcDisplay.value = expr || '0'; }
  function press(key){
    if (key === 'C') { expr=''; render(); return; }
    if (key === 'DEL') { expr = expr.slice(0,-1); render(); return; }
    if (key === '=') { onEqual(); return; }
    if ('0123456789.+-*/'.includes(key)) { expr += key; render(); }
  }
  async function onEqual(){
    if (!currentUserDoc || !currentUserDoc.passcodeHash) {
      calcHint.textContent = 'Sign in and set a passcode first.';
      calculatorScreen.classList.add('shake');
      setTimeout(()=>calculatorScreen.classList.remove('shake'), 400);
      return;
    }
    // Remove non-digits to ensure numeric passcode check
    const digitsOnly = (expr.match(/\d+/g) || []).join('');
    if (!digitsOnly) { calculatorScreen.classList.add('shake'); setTimeout(()=>calculatorScreen.classList.remove('shake'), 400); return; }
    const enteredHash = await sha256Hex(digitsOnly);
    if (enteredHash === currentUserDoc.passcodeHash) {
      calcHint.textContent = 'Unlocked!';
      showChat();
    } else {
      calcHint.textContent = 'Wrong passcode';
      calculatorScreen.classList.add('shake');
      setTimeout(()=>calculatorScreen.classList.remove('shake'), 400);
    }
  }
  grid.addEventListener('click', (e)=>{
    const btn = e.target.closest('button[data-key]');
    if (!btn) return;
    press(btn.dataset.key);
  });
  // Keyboard support
  window.addEventListener('keydown', (e) => {
    // Only handle keys when calculator is visible and focus is not on an input/textarea/contentEditable
    if (calculatorScreen.classList.contains('hidden')) return;
    const t = e.target;
    const isTypingField = t && ((t.tagName === 'INPUT') || (t.tagName === 'TEXTAREA') || (t.isContentEditable));
    if (isTypingField) return;
    const k = e.key;
    if (/^[0-9]$/.test(k)) { press(k); return; }
    if (['+','-','*','/','.'].includes(k)) { press(k); return; }
    if (k === 'Enter' || k === '=') { e.preventDefault(); press('='); return; }
    if (k === 'Backspace') { e.preventDefault(); press('DEL'); return; }
    if (k === 'Escape') { e.preventDefault(); press('C'); return; }
  });
  render();
})();

function showChat(){
  calculatorScreen.classList.add('hidden');
  chatUI.classList.remove('hidden');
  // Ensure presence flips to active immediately when entering main UI
  if (currentUser) {
    usersCol.doc(currentUser.uid).set({
      isOnline: true,
      lastActive: firebase.firestore.FieldValue.serverTimestamp(),
    }, { merge: true }).catch(()=>{});
  }
}

function hideChat(){
  chatUI.classList.add('hidden');
  calculatorScreen.classList.remove('hidden');
}

// User list
// All users list (exclude self), with displayName fallback
function subscribeUsers(){
  if (usersUnsub) usersUnsub();
  usersUnsub = usersCol.onSnapshot(snap => {
    const term = userSearch.value.trim().toLowerCase();
    const items = [];
    snap.forEach(doc => {
      const u = doc.data();
      if (!u) return;
      // Exclude self by document ID for robustness
      if (currentUser && doc.id === currentUser.uid) return;
      // Ensure we have uid on the object for later
      if (!u.uid) u.uid = doc.id;
      const name = displayName(u);
      if (term && !name.toLowerCase().includes(term)) return;
      items.push(u);
    });
    // Sort by online first then name
    items.sort((a,b)=>{
      const ao = a.isOnline ? 0 : 1;
      const bo = b.isOnline ? 0 : 1;
      if (ao !== bo) return ao - bo;
      return displayName(a).localeCompare(displayName(b));
    });
    userList.innerHTML = '';
    items.forEach(u => {
      const li = document.createElement('li');
      li.className = 'user-item';
      li.dataset.uid = u.uid;
      const dot = document.createElement('span');
      dot.className = 'dot';
      dot.style.opacity = u.isOnline ? '1' : '0.35';
      const info = document.createElement('div');
      const nameEl = document.createElement('div');
      nameEl.textContent = displayName(u);
      const st = document.createElement('div');
      st.className = 'status-text';
      st.textContent = u.isOnline ? 'Active now' : formatLastActive(u.lastActive);
      info.appendChild(nameEl); info.appendChild(st);
      li.appendChild(dot); li.appendChild(info);
      li.addEventListener('click', () => selectPeer(u));
      userList.appendChild(li);
    });
  });
}

userSearch.addEventListener('input', subscribeUsers);

async function selectPeer(u){
  selectedPeer = u;
  peerName.textContent = displayName(u);
  peerStatus.textContent = u.isOnline ? 'Active now' : formatLastActive(u.lastActive);
  messagesEl.innerHTML = '';
  if (messagesUnsub) messagesUnsub();
  if (peerUserUnsub) peerUserUnsub();
  if (chatDocUnsub) chatDocUnsub();
  if (peerStatusTimer) { clearInterval(peerStatusTimer); peerStatusTimer = null; }
  const chatId = getChatId(currentUser.uid, u.uid);
  const msgsRef = chatsCol.doc(chatId).collection('messages').orderBy('createdAt');
  messagesUnsub = msgsRef.onSnapshot(snap => {
    messagesEl.innerHTML = '';
    snap.forEach(doc => renderMessage(doc.data()));
    messagesEl.scrollTop = messagesEl.scrollHeight;
    ensureTikTokScript();
  });
  // Listen to peer user doc for live presence
  peerUserUnsub = usersCol.doc(u.uid).onSnapshot(doc => {
    const data = doc.data();
    lastPeerSnapshot = data;
    peerStatus.textContent = data?.isOnline ? 'Active now' : formatLastActive(data?.lastActive);
  });
  // Refresh time-ago every 30s without Firestore changes
  peerStatusTimer = setInterval(() => {
    if (!lastPeerSnapshot) return;
    peerStatus.textContent = lastPeerSnapshot.isOnline ? 'Active now' : formatLastActive(lastPeerSnapshot.lastActive);
  }, 30_000);
  // Listen to typing state on chat doc
  chatDocUnsub = chatsCol.doc(chatId).onSnapshot(doc => {
    const d = doc.data();
    if (d && d.typing && d.typing.uid && d.typing.at && d.typing.at.toDate) {
      // Show only if the OTHER user is typing
      if (currentUser && d.typing.uid === currentUser.uid) {
        typingIndicator.classList.add('hidden');
        return;
      }
      const t = Date.now() - d.typing.at.toDate().getTime();
      typingIndicator.classList.toggle('hidden', t > 6000);
      // Failsafe: auto-hide after 6s
      if (t <= 6000) {
        typingIndicator.classList.remove('hidden');
        if (window.__typingHideTimer) clearTimeout(window.__typingHideTimer);
        window.__typingHideTimer = setTimeout(()=>{
          typingIndicator.classList.add('hidden');
        }, 6500);
      }
    } else {
      typingIndicator.classList.add('hidden');
    }
  });
  // Mobile: open chat view like Messenger
  if (window.innerWidth <= 900) {
    document.body.classList.add('chat-open');
  }
}

function renderMessage(m){
  const wrap = document.createElement('div');
  wrap.className = 'message' + (m.from === currentUser.uid ? ' out' : ' in');
  if (m.type === 'text') {
    wrap.textContent = m.text;
  } else if (m.type === 'tiktok' && m.url) {
    // TikTok official embed via blockquote + script
    const bq = document.createElement('blockquote');
    bq.className = 'tiktok-embed';
    bq.setAttribute('cite', m.url);
    bq.style.margin = '0';
    bq.style.maxWidth = '320px';
    bq.innerHTML = `<section>Loading TikTok...</section>`;
    wrap.appendChild(bq);
  }
  const time = document.createElement('div');
  time.className = 'time';
  if (m.createdAt && m.createdAt.toDate) {
    const d = m.createdAt.toDate();
    time.textContent = d.toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'});
  } else { time.textContent = ''; }
  wrap.appendChild(time);
  messagesEl.appendChild(wrap);
}

messageForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!selectedPeer) return;
  const text = messageInput.value.trim();
  if (!text) return;
  const chatId = getChatId(currentUser.uid, selectedPeer.uid);
  const msg = {
    from: currentUser.uid,
    to: selectedPeer.uid,
    createdAt: firebase.firestore.FieldValue.serverTimestamp(),
  };
  if (isTikTokUrl(text)) {
    msg.type = 'tiktok';
    msg.url = text;
  } else {
    msg.type = 'text';
    msg.text = text;
  }
  messageInput.value = '';
  await chatsCol.doc(chatId).set({
    users: [currentUser.uid, selectedPeer.uid],
    updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
  }, { merge: true });
  await chatsCol.doc(chatId).collection('messages').add(msg);
  // clear typing on send
  await chatsCol.doc(chatId).set({ typing: {} }, { merge: true });
  // Presence ping on send
  if (currentUser) {
    usersCol.doc(currentUser.uid).set({
      isOnline: true,
      lastActive: firebase.firestore.FieldValue.serverTimestamp(),
    }, { merge: true }).catch(()=>{});
  }
});

// Typing indicator: throttle updates to reduce writes
messageInput.addEventListener('input', async () => {
  if (!selectedPeer) return;
  const chatId = getChatId(currentUser.uid, selectedPeer.uid);
  const send = async () => {
    try {
      await chatsCol.doc(chatId).set({
        typing: { uid: currentUser.uid, at: firebase.firestore.FieldValue.serverTimestamp() }
      }, { merge: true });
    } catch(e){}
  };
  if (!typingThrottle) {
    send();
    typingThrottle = setTimeout(() => { typingThrottle = null; }, 2000);
  }
});

// Auth state listener
auth.onAuthStateChanged(async (user) => {
  currentUser = user;
  setAuthError('');
  if (usersUnsub) usersUnsub();
  if (messagesUnsub) messagesUnsub();

  if (user) {
    authBtn.style.display = 'none';
    logoutBtn.style.display = '';
    meEmail.textContent = user.email || '';
    if (typeof meAvatar !== 'undefined' && meAvatar) { meAvatar.src = ''; }

    // Ensure user doc exists
    const ref = usersCol.doc(user.uid);
    await ref.set({ uid: user.uid, email: user.email || '' }, { merge: true });

// Load user profile
const snap = await ref.get();
currentUserDoc = snap.data();
meName.textContent = currentUserDoc.username || '(no username)';
if (typeof meAvatar !== 'undefined' && meAvatar) { meAvatar.src = currentUserDoc.photoURL || ''; }

// Set presence now and start heartbeat
await ref.set({
isOnline: true,
lastActive: firebase.firestore.FieldValue.serverTimestamp(),
}, { merge: true });
startPresence();

// If no passcode set (existing accounts), prompt to register tab
if (!currentUserDoc.passcodeHash || !currentUserDoc.username) {
openAuth();
switchTab('register');
byId('authError').textContent = 'Complete profile: username + passcode.';
}
    // If no passcode set (existing accounts), prompt to register tab
    if (!currentUserDoc.passcodeHash || !currentUserDoc.username) {
      openAuth();
      switchTab('register');
      byId('authError').textContent = 'Complete profile: username + passcode.';
    }

    subscribeUsers();
  } else {
    authBtn.style.display = '';
    logoutBtn.style.display = 'none';
    meName.textContent = '—';
    meEmail.textContent = '—';
    currentUserDoc = null;
    selectedPeer = null;
    stopPresence();
    hideChat();
    document.body.classList.remove('chat-open');
  }
});

// Back button for mobile
if (backBtn) {
  backBtn.addEventListener('click', () => {
    selectedPeer = null;
    if (messagesUnsub) { messagesUnsub(); messagesUnsub = null; }
    if (peerUserUnsub) { peerUserUnsub(); peerUserUnsub = null; }
    if (chatDocUnsub) { chatDocUnsub(); chatDocUnsub = null; }
    typingIndicator.classList.add('hidden');
    peerName.textContent = 'Select a user';
    peerStatus.textContent = '—';
    messagesEl.innerHTML = '';
    document.body.classList.remove('chat-open');
  });
}
