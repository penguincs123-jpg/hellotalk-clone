/**
 * HelloTalk Clone — SPA JavaScript
 * Vanilla JS, No frameworks, No imports
 * Arabic comments + English comments
 * ============================================================
 */

/* ============================================================
   إعدادات الاتصال — Connection Config
   ============================================================ */
const API_BASE = window.location.origin + '/api';
const WS_URL   = (window.location.protocol === 'https:' ? 'wss://' : 'ws://') + window.location.host + '/ws';

/* ============================================================
   الحالة العامة — Global State
   ============================================================ */
let currentUser          = null;
let token                = localStorage.getItem('ht_token');
let currentPage          = 'feed';
let ws                   = null;
let wsRetries            = 0;
const WS_MAX_RETRIES     = 5;
let wsPingInterval       = null;
let onlineUsers          = new Set();
let conversations        = {};          // convId → conv object
let activeConversationId = null;
let activeConvUserId     = null;
let feedPage             = 0;
let feedLoading          = false;
let feedDone             = false;
let typingTimeout        = null;        // debounce for chat typing indicator
let searchDebounce       = null;
let selectedMediaFile    = null;        // file chosen for new post
let selectedMediaUrl     = null;        // remote URL after upload

/* ============================================================
   خريطة اللغات — Language display map
   ============================================================ */
const LANG_MAP = {
  ar: '🇸🇦 العربية',
  en: '🇺🇸 الإنجليزية',
  fr: '🇫🇷 الفرنسية',
  es: '🇪🇸 الإسبانية',
  de: '🇩🇪 الألمانية',
  zh: '🇨🇳 الصينية',
  ja: '🇯🇵 اليابانية',
  ko: '🇰🇷 الكورية',
  tr: '🇹🇷 التركية',
  ru: '🇷🇺 الروسية',
};

const AVATAR_COLORS = [
  '#7c3aed','#06b6d4','#10b981','#f59e0b','#ef4444',
  '#3b82f6','#8b5cf6','#ec4899','#14b8a6','#f97316',
];

/* ============================================================
   بدء التشغيل — Bootstrap
   ============================================================ */
document.addEventListener('DOMContentLoaded', () => {
  if (token) {
    // محاولة تحميل المستخدم الحالي
    loadCurrentUser()
      .then(() => {
        showApp();
        loadFeed();
        connectWS();
        renderSidebarUser();
        loadRooms();
      })
      .catch(() => {
        // التوكن منتهي أو غير صالح
        clearToken();
        showAuthScreen();
      });
  } else {
    showAuthScreen();
  }

  // Infinite scroll for feed
  window.addEventListener('scroll', onWindowScroll);

  // History back button
  window.addEventListener('popstate', (e) => {
    if (e.state && e.state.page) showPage(e.state.page, false);
  });
});

/* ============================================================
   شاشة المصادقة — Auth Screen
   ============================================================ */
function showAuthScreen() {
  document.getElementById('auth-screen').classList.remove('hidden');
  document.getElementById('app-screen').classList.add('hidden');
}

function showApp() {
  document.getElementById('auth-screen').classList.add('hidden');
  document.getElementById('app-screen').classList.remove('hidden');
}

function switchAuthTab(tab) {
  document.getElementById('tab-login').classList.toggle('active', tab === 'login');
  document.getElementById('tab-register').classList.toggle('active', tab === 'register');
  document.getElementById('login-form').classList.toggle('hidden', tab !== 'login');
  document.getElementById('register-form').classList.toggle('hidden', tab !== 'register');
}

/* ---------- تسجيل الدخول — Login ---------- */
async function handleLogin(e) {
  e.preventDefault();
  const btn  = document.getElementById('login-btn');
  const email    = document.getElementById('login-email').value.trim();
  const password = document.getElementById('login-password').value;

  setButtonLoading(btn, true);
  try {
    const data = await apiRequest('POST', '/auth/login', { email, password });
    token = data.token;
    localStorage.setItem('ht_token', token);
    currentUser = data.user;
    showApp();
    renderSidebarUser();
    loadFeed();
    connectWS();
    loadRooms();
    showToast('أهلاً بك! 👋', 'success');
  } catch (err) {
    showToast(err.message || 'خطأ في تسجيل الدخول', 'error');
  } finally {
    setButtonLoading(btn, false);
  }
}

/* ---------- إنشاء حساب — Register ---------- */
async function handleRegister(e) {
  e.preventDefault();
  const btn = document.getElementById('register-btn');
  const payload = {
    display_name:  document.getElementById('reg-displayname').value.trim(),
    username:      document.getElementById('reg-username').value.trim().toLowerCase(),
    email:         document.getElementById('reg-email').value.trim(),
    password:      document.getElementById('reg-password').value,
    native_lang:   document.getElementById('reg-native').value,
    learning_lang: document.getElementById('reg-learning').value,
  };

  if (!payload.display_name || !payload.username || !payload.email || !payload.password) {
    showToast('يرجى ملء جميع الحقول', 'error');
    return;
  }

  setButtonLoading(btn, true);
  try {
    const data = await apiRequest('POST', '/auth/register', payload);
    token = data.token;
    localStorage.setItem('ht_token', token);
    currentUser = data.user;
    showApp();
    renderSidebarUser();
    loadFeed();
    connectWS();
    loadRooms();
    showToast('مرحباً ' + currentUser.display_name + '! 🎉', 'success');
  } catch (err) {
    showToast(err.message || 'خطأ في إنشاء الحساب', 'error');
  } finally {
    setButtonLoading(btn, false);
  }
}

/* ---------- تسجيل الخروج — Logout ---------- */
function logout() {
  if (ws) { ws.close(); ws = null; }
  clearInterval(wsPingInterval);
  clearToken();
  currentUser = null;
  feedPage = 0; feedDone = false; feedLoading = false;
  onlineUsers.clear();
  conversations = {};
  activeConversationId = null;
  document.getElementById('feed-container').innerHTML = '';
  showAuthScreen();
  showToast('وداعاً! 👋', 'info');
}

function clearToken() {
  token = null;
  localStorage.removeItem('ht_token');
}

/* ---------- تحميل المستخدم الحالي ---------- */
async function loadCurrentUser() {
  const data = await apiRequest('GET', '/auth/me');
  currentUser = data;
  return data;
}

/* ============================================================
   التنقل — Navigation
   ============================================================ */
function showPage(name, pushState = true) {
  currentPage = name;

  // إخفاء كل الصفحات
  document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));

  const page = document.getElementById('page-' + name);
  if (page) page.classList.add('active');

  // تحديث الـ sidebar nav
  document.querySelectorAll('.nav-item').forEach(item => {
    item.classList.toggle('active', item.dataset.page === name);
  });

  // تحديث الـ mobile nav
  document.querySelectorAll('.mobile-nav-item').forEach(item => {
    item.classList.toggle('active', item.dataset.page === name);
  });

  if (pushState) {
    history.pushState({ page: name }, '', '#' + name);
  }

  // تحميل البيانات عند التنقل
  if (name === 'explore') loadExplore();
  if (name === 'chat')    loadConversations();
}

/* ============================================================
   صفحة الرئيسية — Feed Page
   ============================================================ */
async function loadFeed(page = 0) {
  if (feedLoading || feedDone) return;
  feedLoading = true;

  if (page === 0) {
    document.getElementById('feed-container').innerHTML = renderSkeletons(3);
    feedDone = false;
  }

  const loadMoreEl = document.getElementById('feed-load-more');
  if (page > 0) loadMoreEl.classList.remove('hidden');

  try {
    const data = await apiRequest('GET', `/feed?page=${page}&limit=10`);
    const posts = Array.isArray(data) ? data : (data.posts || []);

    if (page === 0) {
      document.getElementById('feed-container').innerHTML = '';
      // Load online users stories
      loadOnlineStories();
    }

    if (posts.length === 0) {
      if (page === 0) {
        document.getElementById('feed-container').innerHTML = renderEmptyState(
          '📝', 'لا توجد منشورات بعد', 'تابع أشخاصاً لترى منشوراتهم هنا، أو اكتشف منشورات جديدة!'
        );
      }
      feedDone = true;
    } else {
      const container = document.getElementById('feed-container');
      posts.forEach(post => {
        container.insertAdjacentHTML('beforeend', renderPostCard(post));
      });
      feedPage = page;
      if (posts.length < 10) feedDone = true;
    }
  } catch (err) {
    if (page === 0) {
      document.getElementById('feed-container').innerHTML = renderEmptyState(
        '⚠️', 'تعذر التحميل', 'تأكد من تشغيل الخادم على المنفذ 8080'
      );
    }
  } finally {
    feedLoading = false;
    loadMoreEl.classList.add('hidden');
  }
}

/* تحميل لائحة المستخدمين المتصلين في أعلى الفيد */
async function loadOnlineStories() {
  const row = document.getElementById('stories-row');
  // Placeholder stories while loading
  try {
    const users = await apiRequest('GET', '/users/search?q=&limit=12');
    const list = Array.isArray(users) ? users : (users.users || users.results || []);
    row.innerHTML = '';
    list.slice(0, 12).forEach(user => {
      const isOnline = onlineUsers.has(user.id);
      row.insertAdjacentHTML('beforeend', `
        <div class="story-item" onclick="loadProfile('${user.id}'); showPage('profile')">
          <div class="story-avatar-wrap ${isOnline ? '' : 'offline'}">
            ${renderAvatarTag(user.avatar_url, user.display_name, 54)}
            ${isOnline ? '<div class="story-online-dot"></div>' : ''}
          </div>
          <span class="story-name">${escHtml(user.display_name)}</span>
        </div>
      `);
    });
  } catch (_) {
    row.innerHTML = '';
  }
}

/* تمرير لا نهائي — Infinite scroll */
function onWindowScroll() {
  if (currentPage !== 'feed') return;
  const scrolled = window.scrollY + window.innerHeight;
  const total    = document.documentElement.scrollHeight;
  if (scrolled >= total - 200) {
    loadFeed(feedPage + 1);
  }
}

/* ============================================================
   بطاقة المنشور — Post Card Renderer
   ============================================================ */
function renderPostCard(post) {
  const liked    = post.liked_by_me || false;
  const timeStr  = timeAgo(post.created_at);
  const nativeLang   = LANG_MAP[post.native_lang]  || post.native_lang  || '';
  const learningLang = LANG_MAP[post.learning_lang] || post.learning_lang || '';

  let mediaHtml = '';
  if (post.media_url) {
    if (post.media_type === 'video') {
      mediaHtml = `<video class="post-video" src="${post.media_url}" controls preload="none"></video>`;
    } else {
      mediaHtml = `<img class="post-media" src="${post.media_url}" alt="صورة" loading="lazy" onclick="openMediaLightbox('${post.media_url}')" />`;
    }
  }

  return `
    <article class="post-card" id="post-${post.id}">
      <div class="post-header">
        <div onclick="loadProfile('${post.user_id}'); showPage('profile')" style="cursor:pointer">
          ${renderAvatarTag(post.avatar_url, post.display_name, 44, 'md')}
        </div>
        <div class="post-user-info">
          <div class="post-user-name" onclick="loadProfile('${post.user_id}'); showPage('profile')">
            ${escHtml(post.display_name)}
          </div>
          <div class="post-meta">
            <span class="post-time">${timeStr}</span>
            ${nativeLang   ? `<span class="lang-badge native">${nativeLang}</span>`   : ''}
            ${learningLang ? `<span class="lang-badge learning">📚 ${learningLang}</span>` : ''}
          </div>
        </div>
      </div>
      ${post.content ? `<div class="post-content">${escHtml(post.content)}</div>` : ''}
      ${mediaHtml}
      <div class="post-actions">
        <button class="post-action-btn ${liked ? 'liked' : ''}" id="like-btn-${post.id}" onclick="toggleLike('${post.id}')">
          <span class="action-icon">❤️</span>
          <span id="like-count-${post.id}">${post.likes_count || 0}</span>
        </button>
        <button class="post-action-btn" onclick="showToast('التعليقات قريباً!', 'info')">
          <span class="action-icon">💬</span>
          <span>${post.comments_count || 0}</span>
        </button>
        <button class="post-action-btn" onclick="sharePost('${post.id}')">
          <span class="action-icon">🔗</span>
          <span>مشاركة</span>
        </button>
        ${(currentUser && post.user_id === currentUser.id) ? `
          <button class="post-action-btn" style="margin-right:auto;color:var(--danger)" onclick="deletePost('${post.id}')">
            <span class="action-icon">🗑️</span>
          </button>
        ` : `
          <button class="post-action-btn" style="margin-right:auto" onclick="openConversation('${post.user_id}','${escHtml(post.display_name)}','${post.avatar_url||''}')">
            <span class="action-icon">✉️</span> راسله
          </button>
        `}
      </div>
    </article>
  `;
}

/* ---------- الإعجاب — Like Toggle ---------- */
async function toggleLike(postId) {
  const btn       = document.getElementById('like-btn-' + postId);
  const countEl   = document.getElementById('like-count-' + postId);
  if (!btn) return;

  const wasLiked  = btn.classList.contains('liked');
  const prevCount = parseInt(countEl.textContent, 10) || 0;

  // Optimistic UI update
  btn.classList.toggle('liked', !wasLiked);
  countEl.textContent = wasLiked ? prevCount - 1 : prevCount + 1;

  try {
    await apiRequest('POST', `/posts/${postId}/like`);
  } catch (_) {
    // Revert on error
    btn.classList.toggle('liked', wasLiked);
    countEl.textContent = prevCount;
  }
}

/* ---------- حذف منشور — Delete Post ---------- */
async function deletePost(postId) {
  if (!confirm('هل أنت متأكد من حذف هذا المنشور؟')) return;
  try {
    await apiRequest('DELETE', `/posts/${postId}`);
    const el = document.getElementById('post-' + postId);
    if (el) { el.style.opacity = '0'; setTimeout(() => el.remove(), 300); }
    showToast('تم حذف المنشور', 'success');
  } catch (err) {
    showToast(err.message || 'تعذر حذف المنشور', 'error');
  }
}

/* ---------- مشاركة منشور — Share ---------- */
function sharePost(postId) {
  const url = window.location.origin + '/?post=' + postId;
  if (navigator.share) {
    navigator.share({ title: 'HelloTalk Post', url });
  } else {
    navigator.clipboard.writeText(url).then(() => showToast('تم نسخ الرابط 📋', 'success'));
  }
}

/* ============================================================
   صفحة الاكتشاف — Explore Page
   ============================================================ */
async function loadExplore() {
  const container = document.getElementById('explore-container');
  container.innerHTML = renderSkeletons(4);
  try {
    const data  = await apiRequest('GET', '/explore');
    const posts = Array.isArray(data) ? data : (data.posts || []);
    container.innerHTML = '';
    if (posts.length === 0) {
      container.innerHTML = renderEmptyState('🌍', 'لا توجد منشورات', 'كن أول من ينشر!');
    } else {
      posts.forEach(post => container.insertAdjacentHTML('beforeend', renderPostCard(post)));
    }
  } catch (_) {
    container.innerHTML = renderEmptyState('⚠️', 'تعذر التحميل', 'تأكد من تشغيل الخادم');
  }
}

/* ---------- بحث المستخدمين — User Search ---------- */
function debounceSearch(query) {
  clearTimeout(searchDebounce);
  searchDebounce = setTimeout(() => searchUsers(query), 400);
}

async function searchUsers(query) {
  const resultsEl = document.getElementById('search-results');
  if (!query.trim()) {
    resultsEl.classList.add('hidden');
    resultsEl.innerHTML = '';
    return;
  }

  resultsEl.classList.remove('hidden');
  resultsEl.innerHTML = '<div class="load-more-wrap"><div class="load-spinner"></div></div>';

  try {
    const data  = await apiRequest('GET', `/users/search?q=${encodeURIComponent(query)}`);
    const users = Array.isArray(data) ? data : (data.users || data.results || []);

    if (users.length === 0) {
      resultsEl.innerHTML = renderEmptyState('🔎', 'لا نتائج', 'جرب كلمة بحث مختلفة');
      return;
    }

    resultsEl.innerHTML = users.map(user => renderUserCard(user)).join('');
  } catch (_) {
    resultsEl.innerHTML = renderEmptyState('⚠️', 'خطأ في البحث', '');
  }
}

function renderUserCard(user) {
  const isSelf    = currentUser && user.id === currentUser.id;
  const nativeLang   = LANG_MAP[user.native_lang]  || user.native_lang  || '';
  const learningLang = LANG_MAP[user.learning_lang] || user.learning_lang || '';

  return `
    <div class="user-card">
      <div onclick="loadProfile('${user.id}'); showPage('profile')" style="cursor:pointer">
        ${renderAvatarTag(user.avatar_url, user.display_name, 44, 'md')}
      </div>
      <div class="user-card-info">
        <div class="user-card-name" onclick="loadProfile('${user.id}'); showPage('profile')" style="cursor:pointer">
          ${escHtml(user.display_name)}
        </div>
        <div class="user-card-langs">
          ${nativeLang ? `🗣️ ${nativeLang}` : ''}
          ${learningLang ? ` · 📚 ${learningLang}` : ''}
        </div>
      </div>
      ${!isSelf ? `
        <button class="btn btn-secondary btn-sm" id="follow-btn-${user.id}" onclick="toggleFollow('${user.id}', '${escHtml(user.display_name)}')">
          ${user.is_following ? 'إلغاء المتابعة' : '+ متابعة'}
        </button>
        <button class="btn btn-primary btn-sm" onclick="openConversation('${user.id}','${escHtml(user.display_name)}','${user.avatar_url||''}')">
          💬
        </button>
      ` : ''}
    </div>
  `;
}

/* ---------- المتابعة — Follow Toggle ---------- */
async function toggleFollow(userId, name) {
  const btn = document.getElementById('follow-btn-' + userId);
  if (!btn) return;
  const following = btn.textContent.trim() === 'إلغاء المتابعة';
  btn.disabled = true;
  try {
    const data = await apiRequest('POST', `/users/${userId}/follow`);
    btn.textContent = data.following ? 'إلغاء المتابعة' : '+ متابعة';
    showToast(data.following ? `تتابع الآن ${name}` : `ألغيت متابعة ${name}`, 'success');
  } catch (_) {
    btn.textContent = following ? 'إلغاء المتابعة' : '+ متابعة';
  } finally {
    btn.disabled = false;
  }
}

/* ============================================================
   المنشور الجديد — New Post Modal
   ============================================================ */
function openNewPost() {
  if (!currentUser) return;
  // Fill composer avatar / name
  document.getElementById('compose-avatar').innerHTML = renderAvatarTag(currentUser.avatar_url, currentUser.display_name, 44, 'md');
  document.getElementById('compose-user-name').textContent = currentUser.display_name;
  const nL = LANG_MAP[currentUser.native_lang] || '';
  const lL = LANG_MAP[currentUser.learning_lang] || '';
  document.getElementById('compose-user-lang').textContent = `${nL}  ·  📚 ${lL}`;
  document.getElementById('new-post-modal').classList.add('open');
  setTimeout(() => document.getElementById('compose-textarea').focus(), 300);
}

function closeNewPost() {
  document.getElementById('new-post-modal').classList.remove('open');
  document.getElementById('compose-textarea').value = '';
  removeMedia();
}

/* ---------- اختيار ملف الميديا — Media Select ---------- */
function handleMediaSelect(event) {
  const file = event.target.files[0];
  if (!file) return;

  selectedMediaFile = file;
  const previewArea = document.getElementById('media-preview-area');
  const previewImg  = document.getElementById('media-preview-img');
  const previewVid  = document.getElementById('media-preview-video');

  previewArea.classList.add('show');
  const url = URL.createObjectURL(file);

  if (file.type.startsWith('video/')) {
    previewImg.style.display = 'none';
    previewVid.style.display = 'block';
    previewVid.src = url;
  } else {
    previewVid.style.display = 'none';
    previewImg.style.display = 'block';
    previewImg.src = url;
  }
}

function removeMedia() {
  selectedMediaFile = null;
  selectedMediaUrl  = null;
  document.getElementById('media-preview-area').classList.remove('show');
  document.getElementById('media-preview-img').src = '';
  document.getElementById('media-preview-video').src = '';
  document.getElementById('media-file-input').value = '';
}

/* ---------- إرسال المنشور — Submit Post ---------- */
async function submitPost() {
  const btn     = document.getElementById('submit-post-btn');
  const content = document.getElementById('compose-textarea').value.trim();

  if (!content && !selectedMediaFile) {
    showToast('اكتب شيئاً أو أضف صورة', 'error');
    return;
  }

  setButtonLoading(btn, true);

  try {
    let mediaUrl  = null;
    let mediaType = null;

    // رفع الميديا إن وُجدت
    if (selectedMediaFile) {
      const formData = new FormData();
      formData.append('file', selectedMediaFile);
      const uploadResp = await fetch(API_BASE + '/upload', {
        method:  'POST',
        headers: { 'Authorization': 'Bearer ' + token },
        body:    formData,
      });
      if (!uploadResp.ok) throw new Error('فشل رفع الملف');
      const uploadData = await uploadResp.json();
      mediaUrl  = uploadData.url;
      mediaType = selectedMediaFile.type.startsWith('video/') ? 'video' : 'image';
    }

    const post = await apiRequest('POST', '/posts', { content, media_url: mediaUrl, media_type: mediaType });

    // أضف المنشور في أعلى الفيد
    document.getElementById('feed-container').insertAdjacentHTML('afterbegin', renderPostCard(post));

    closeNewPost();
    showToast('تم النشر بنجاح! 🎉', 'success');
    if (currentPage !== 'feed') showPage('feed');
  } catch (err) {
    showToast(err.message || 'تعذر النشر', 'error');
  } finally {
    setButtonLoading(btn, false);
  }
}

/* ============================================================
   المحادثات — Chat Page
   ============================================================ */
async function loadConversations() {
  const listEl = document.getElementById('conv-list');
  listEl.innerHTML = `<div class="skeleton-card">
    <div class="skeleton-row" style="margin-bottom:0">
      <div class="skeleton skeleton-avatar"></div>
      <div style="flex:1;display:flex;flex-direction:column;gap:8px">
        <div class="skeleton skeleton-line skeleton-medium"></div>
        <div class="skeleton skeleton-line skeleton-short"></div>
      </div>
    </div>
  </div>`.repeat(4);

  try {
    const data  = await apiRequest('GET', '/conversations');
    const convs = Array.isArray(data) ? data : (data.conversations || []);
    listEl.innerHTML = '';

    if (convs.length === 0) {
      listEl.innerHTML = renderEmptyState('💬', 'لا توجد محادثات', 'ابدأ محادثة مع أي مستخدم!');
      return;
    }

    let totalUnread = 0;

    convs.forEach(conv => {
      conversations[conv.id] = conv;
      const otherUser = conv.other_user || {};
      const unread    = currentUser
        ? (currentUser.id === conv.user1_id ? conv.unread_count_user1 : conv.unread_count_user2)
        : 0;
      totalUnread += unread;

      const timeStr = conv.last_message_at ? timeAgo(conv.last_message_at) : '';

      listEl.insertAdjacentHTML('beforeend', `
        <div class="conv-item ${unread > 0 ? 'unread' : ''}" onclick="openConversation('${otherUser.id}','${escHtml(otherUser.display_name || '')}','${otherUser.avatar_url || ''}')">
          <div style="position:relative">
            ${renderAvatarTag(otherUser.avatar_url, otherUser.display_name, 46, 'md')}
            ${onlineUsers.has(otherUser.id) ? '<div class="story-online-dot" style="bottom:0;right:0"></div>' : ''}
          </div>
          <div class="conv-info">
            <div class="conv-name">${escHtml(otherUser.display_name || 'مجهول')}</div>
            <div class="conv-preview">${escHtml(conv.last_message_preview || 'لا رسائل بعد')}</div>
          </div>
          <div class="conv-meta">
            <span class="conv-time">${timeStr}</span>
            ${unread > 0 ? `<span class="unread-badge">${unread}</span>` : ''}
          </div>
        </div>
      `);
    });

    // تحديث شارة الإشعارات
    updateChatBadge(totalUnread);

  } catch (_) {
    listEl.innerHTML = renderEmptyState('⚠️', 'تعذر التحميل', '');
  }
}

function updateChatBadge(count) {
  const sb = document.getElementById('sidebar-chat-badge');
  const mb = document.getElementById('mobile-chat-badge');
  if (count > 0) {
    sb.textContent = count; sb.classList.remove('hidden');
    mb.textContent = count; mb.classList.remove('hidden');
  } else {
    sb.classList.add('hidden');
    mb.classList.add('hidden');
  }
}

/* ============================================================
   نافذة المحادثة — Chat Window
   ============================================================ */
async function openConversation(userId, userName, userAvatar) {
  if (!userId) return;
  activeConvUserId = userId;

  // Update chat window header
  document.getElementById('chat-window-name').textContent = userName;
  document.getElementById('chat-window-avatar').innerHTML = renderAvatarTag(userAvatar, userName, 38, 'sm');

  const isOnline = onlineUsers.has(userId);
  const dot = document.getElementById('chat-online-dot');
  dot.classList.toggle('offline', !isOnline);
  document.getElementById('chat-status-text').textContent = isOnline ? 'متصل الآن' : 'غير متصل';

  // Open window
  document.getElementById('chat-window').classList.add('open');
  document.getElementById('chat-messages').innerHTML = `<div class="load-more-wrap"><div class="load-spinner"></div></div>`;

  try {
    // Get or create conversation
    const data = await apiRequest('GET', `/conversations`);
    const convs = Array.isArray(data) ? data : (data.conversations || []);
    let conv = convs.find(c => {
      const other = c.other_user || {};
      return other.id === userId;
    });

    if (!conv) {
      // Create by sending initial empty message then removing - or use API
      // Try a dedicated endpoint or just load messages for new conv
      conv = { id: null };
    }

    if (conv.id) {
      activeConversationId = conv.id;
      await loadMessages(conv.id);
      markRead(conv.id);
    } else {
      document.getElementById('chat-messages').innerHTML = renderEmptyState('💬', 'ابدأ المحادثة', 'أرسل رسالة للبدء!');
    }
  } catch (_) {
    document.getElementById('chat-messages').innerHTML = renderEmptyState('⚠️', 'خطأ', '');
  }
}

async function loadMessages(convId) {
  try {
    const data = await apiRequest('GET', `/conversations/${convId}/messages`);
    const msgs = Array.isArray(data) ? data : (data.messages || []);
    const container = document.getElementById('chat-messages');
    container.innerHTML = '';

    msgs.forEach(msg => appendMessage(msg));
    scrollChatBottom();
  } catch (_) {
    document.getElementById('chat-messages').innerHTML = renderEmptyState('⚠️', 'تعذر تحميل الرسائل', '');
  }
}

function appendMessage(msg) {
  const isSent = currentUser && msg.sender_id === currentUser.id;
  const timeStr = msg.created_at ? timeAgo(msg.created_at) : '';
  const container = document.getElementById('chat-messages');
  container.insertAdjacentHTML('beforeend', `
    <div class="msg-bubble ${isSent ? 'sent' : 'received'}" id="msg-${msg.id}">
      ${escHtml(msg.content || '')}
      ${msg.media_url ? `<img src="${msg.media_url}" style="max-width:200px;border-radius:8px;margin-top:6px" />` : ''}
      <div class="msg-time">${timeStr}</div>
    </div>
  `);
}

function scrollChatBottom() {
  const el = document.getElementById('chat-messages');
  if (el) el.scrollTop = el.scrollHeight;
}

function closeChatWindow() {
  document.getElementById('chat-window').classList.remove('open');
  activeConversationId = null;
  activeConvUserId = null;
}

/* ---------- إرسال رسالة — Send Message ---------- */
function sendChatMessage() {
  const input   = document.getElementById('chat-input');
  const content = input.value.trim();
  if (!content || !activeConvUserId) return;

  // إرسال عبر WebSocket
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({
      action:          'send_message',
      conversation_id: activeConversationId,
      receiver_id:     activeConvUserId,
      content,
    }));
  } else {
    // Fallback: HTTP
    apiRequest('POST', activeConversationId
      ? `/conversations/${activeConversationId}/messages`
      : `/conversations`, { content, receiver_id: activeConvUserId })
      .then(data => {
        appendMessage(data);
        scrollChatBottom();
      }).catch(_ => showToast('فشل إرسال الرسالة', 'error'));
  }

  // Optimistic bubble
  const tempMsg = {
    id:         'temp-' + Date.now(),
    sender_id:  currentUser ? currentUser.id : '',
    content,
    created_at: new Date().toISOString(),
  };
  appendMessage(tempMsg);
  scrollChatBottom();

  input.value = '';
  input.style.height = 'auto';
}

/* ---------- مؤشر الكتابة — Typing indicator ---------- */
let typingEmitted = false;
function onChatInput(event) {
  // Auto resize textarea
  const el = event.target;
  el.style.height = 'auto';
  el.style.height = Math.min(el.scrollHeight, 120) + 'px';

  // Emit typing event (debounced)
  if (!typingEmitted && ws && ws.readyState === WebSocket.OPEN && activeConversationId) {
    ws.send(JSON.stringify({ action: 'typing', conversation_id: activeConversationId }));
    typingEmitted = true;
    setTimeout(() => { typingEmitted = false; }, 2000);
  }
}

function onChatKeydown(event) {
  // Ctrl+Enter or just Enter (desktop) to send
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    sendChatMessage();
  }
}

function markRead(convId) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ action: 'mark_read', conversation_id: convId }));
  }
}

/* ============================================================
   صفحة البروفايل — Profile Page
   ============================================================ */
async function loadProfile(userId) {
  if (!userId) return;
  const container = document.getElementById('profile-container');
  container.innerHTML = renderSkeletons(1, true);

  try {
    const data  = await apiRequest('GET', `/users/${userId}`);
    const user  = data.user || data;
    const posts = data.posts || [];
    const isSelf = currentUser && user.id === currentUser.id;

    const nativeLang   = LANG_MAP[user.native_lang]  || user.native_lang  || '';
    const learningLang = LANG_MAP[user.learning_lang] || user.learning_lang || '';

    container.innerHTML = `
      <div class="profile-info-card">
        <div class="profile-cover">
          <span class="profile-cover-placeholder">🌍</span>
        </div>
        <div class="profile-top">
          <div class="profile-avatar-wrap">
            ${renderAvatarTag(user.avatar_url, user.display_name, 80, 'xl')}
            ${onlineUsers.has(user.id) ? '<div class="profile-online-dot"></div>' : ''}
          </div>
          <div class="profile-actions">
            ${isSelf ? `
              <button class="btn btn-secondary btn-sm" onclick="toggleEditForm()">✏️ تعديل</button>
            ` : `
              <button class="btn btn-secondary btn-sm" id="follow-profile-btn" onclick="toggleFollow('${user.id}','${escHtml(user.display_name)}')">
                ${user.is_following ? 'إلغاء المتابعة' : '+ متابعة'}
              </button>
              <button class="btn btn-primary btn-sm" onclick="openConversation('${user.id}','${escHtml(user.display_name)}','${user.avatar_url||''}')">
                💬 راسله
              </button>
            `}
          </div>
          <div class="profile-name">${escHtml(user.display_name)}</div>
          <div class="profile-username">@${escHtml(user.username)}</div>
          ${user.bio ? `<div class="profile-bio">${escHtml(user.bio)}</div>` : ''}
          <div class="profile-langs">
            ${nativeLang   ? `<span class="lang-badge native">🗣️ ${nativeLang} (لغتي)</span>` : ''}
            ${learningLang ? `<span class="lang-badge learning">📚 ${learningLang} (أتعلم)</span>` : ''}
          </div>
          <div class="profile-stats">
            <div class="stat-item">
              <span class="stat-num">${user.posts_count || 0}</span>
              <span class="stat-label">منشور</span>
            </div>
            <div class="stat-item">
              <span class="stat-num">${user.followers_count || 0}</span>
              <span class="stat-label">متابع</span>
            </div>
            <div class="stat-item">
              <span class="stat-num">${user.following_count || 0}</span>
              <span class="stat-label">يتابع</span>
            </div>
          </div>
        </div>

        ${isSelf ? `
          <div class="edit-form" id="edit-profile-form">
            <div class="form-group">
              <label>الاسم المعروض</label>
              <input type="text" class="form-control" id="edit-displayname" value="${escHtml(user.display_name)}" />
            </div>
            <div class="form-group">
              <label>النبذة التعريفية</label>
              <textarea class="form-control" id="edit-bio" rows="3">${escHtml(user.bio || '')}</textarea>
            </div>
            <div class="edit-form form-row" style="display:grid;grid-template-columns:1fr 1fr;gap:10px;padding:0;border:none;background:transparent;margin-top:0">
              <div class="form-group">
                <label>لغتي الأم</label>
                <select class="form-control" id="edit-native">${buildLangOptions(user.native_lang)}</select>
              </div>
              <div class="form-group">
                <label>أتعلم</label>
                <select class="form-control" id="edit-learning">${buildLangOptions(user.learning_lang)}</select>
              </div>
            </div>
            <div style="display:flex;gap:8px">
              <button class="btn btn-primary btn-sm" onclick="saveProfile()">💾 حفظ</button>
              <button class="btn btn-secondary btn-sm" onclick="toggleEditForm()">إلغاء</button>
            </div>
          </div>
        ` : ''}
      </div>

      <div class="section-label">منشورات ${escHtml(user.display_name)}</div>
      <div id="profile-posts">
        ${posts.length === 0
          ? renderEmptyState('📝', 'لا توجد منشورات بعد', '')
          : posts.map(p => renderPostCard(p)).join('')}
      </div>
    `;
  } catch (_) {
    container.innerHTML = renderEmptyState('⚠️', 'تعذر تحميل البروفايل', '');
  }
}

function toggleEditForm() {
  const form = document.getElementById('edit-profile-form');
  if (form) form.classList.toggle('show');
}

function buildLangOptions(selected) {
  return Object.entries(LANG_MAP).map(([code, label]) =>
    `<option value="${code}" ${code === selected ? 'selected' : ''}>${label}</option>`
  ).join('');
}

async function saveProfile() {
  const payload = {
    display_name:  document.getElementById('edit-displayname').value.trim(),
    bio:           document.getElementById('edit-bio').value.trim(),
    native_lang:   document.getElementById('edit-native').value,
    learning_lang: document.getElementById('edit-learning').value,
  };

  try {
    const updated = await apiRequest('PUT', '/users/me', payload);
    currentUser = { ...currentUser, ...updated };
    renderSidebarUser();
    loadProfile(currentUser.id);
    showToast('تم تحديث الملف الشخصي ✅', 'success');
  } catch (err) {
    showToast(err.message || 'تعذر التحديث', 'error');
  }
}

/* ============================================================
   الغرف الصوتية — Voice Rooms (Static Sample)
   ============================================================ */
function loadRooms() {
  const grid = document.getElementById('rooms-grid');
  if (!grid) return;

  const sampleRooms = [
    { icon: '🇺🇸', title: 'English Practice Room', desc: 'تحدث الإنجليزية مع الناطقين الأصليين', count: 7, live: true },
    { icon: '🇸🇦', title: 'Arabic Learning Lounge', desc: 'تعلم العربية الفصحى والعامية', count: 12, live: true },
    { icon: '🇫🇷', title: 'Café Français', desc: 'ممارسة الفرنسية في أجواء مريحة', count: 4, live: true },
    { icon: '🇯🇵', title: 'Japanese Corner', desc: 'تعلم اليابانية مع مجتمع نشط', count: 9, live: false },
    { icon: '🇩🇪', title: 'Deutsch Runde', desc: 'ممارسة اللغة الألمانية', count: 3, live: false },
    { icon: '🌍', title: 'World Languages Hub', desc: 'تحدث بأي لغة تريد!', count: 20, live: true },
  ];

  grid.innerHTML = sampleRooms.map(room => `
    <div class="room-card" onclick="joinRoom('${escHtml(room.title)}')">
      ${room.live ? '<div class="room-live-badge"><div class="room-live-dot"></div> LIVE</div>' : ''}
      <div class="room-icon">${room.icon}</div>
      <div class="room-title">${escHtml(room.title)}</div>
      <div class="room-desc">${escHtml(room.desc)}</div>
      <div style="display:flex;align-items:center;gap:8px">
        <span class="room-count">👥 ${room.count}</span>
        <button class="btn btn-primary btn-xs">انضم</button>
      </div>
    </div>
  `).join('');
}

function joinRoom(title) {
  showToast(`جاري الانضمام إلى "${title}" 🎙️`, 'info');
  // Real implementation would redirect to voice room feature at port 8080/voice
  // window.open('http://localhost:8080/voice?room=' + encodeURIComponent(title));
}

/* ============================================================
   WebSocket
   ============================================================ */
function connectWS() {
  if (!token) return;
  if (ws && ws.readyState === WebSocket.OPEN) return;

  try {
    ws = new WebSocket(WS_URL + '?token=' + encodeURIComponent(token));

    ws.onopen = () => {
      console.log('[WS] Connected');
      wsRetries = 0;
      // Keep-alive ping every 30s
      clearInterval(wsPingInterval);
      wsPingInterval = setInterval(() => {
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ action: 'ping' }));
        }
      }, 30000);
    };

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        handleWSEvent(msg);
      } catch (_) {}
    };

    ws.onclose = () => {
      console.log('[WS] Disconnected');
      clearInterval(wsPingInterval);
      ws = null;
      if (wsRetries < WS_MAX_RETRIES) {
        wsRetries++;
        setTimeout(connectWS, 3000);
      }
    };

    ws.onerror = (err) => {
      console.warn('[WS] Error', err);
    };
  } catch (err) {
    console.warn('[WS] Failed to connect:', err);
  }
}

function handleWSEvent(msg) {
  switch (msg.type || msg.event) {
    case 'pong':
      break;

    case 'new_message': {
      const m = msg.message || msg;
      // If we just opened a new conversation without an id yet, bind it
      if (!activeConversationId && activeConvUserId && (m.sender_id === activeConvUserId || (currentUser && m.sender_id === currentUser.id))) {
        activeConversationId = m.conversation_id;
      }
      // Add bubble if chat window open and matches conversation
      if (activeConversationId && m.conversation_id === activeConversationId) {
        // Skip if it's our own (already added optimistically)
        if (!currentUser || m.sender_id !== currentUser.id) {
          appendMessage(m);
          scrollChatBottom();
          playSoftBeep();
        }
      }
      // Update conversation list unread count
      loadConversations();
      break;
    }

    case 'typing': {
      if (activeConversationId && msg.conversation_id === activeConversationId) {
        const indicator = document.getElementById('typing-indicator');
        indicator.classList.add('show');
        clearTimeout(typingTimeout);
        typingTimeout = setTimeout(() => indicator.classList.remove('show'), 2500);
      }
      break;
    }

    case 'user_online': {
      onlineUsers.add(msg.user_id);
      // Update online dot in chat window
      if (activeConvUserId === msg.user_id) {
        document.getElementById('chat-online-dot').classList.remove('offline');
        document.getElementById('chat-status-text').textContent = 'متصل الآن';
      }
      break;
    }

    case 'user_offline': {
      onlineUsers.delete(msg.user_id);
      if (activeConvUserId === msg.user_id) {
        document.getElementById('chat-online-dot').classList.add('offline');
        document.getElementById('chat-status-text').textContent = 'غير متصل';
      }
      break;
    }
  }
}

/* نغمة رسالة واردة — Soft beep */
function playSoftBeep() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.frequency.value = 880;
    gain.gain.setValueAtTime(0.1, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.3);
    osc.start();
    osc.stop(ctx.currentTime + 0.3);
  } catch (_) {}
}

/* ============================================================
   الـ Sidebar — Sidebar User Info
   ============================================================ */
function renderSidebarUser() {
  if (!currentUser) return;
  document.getElementById('sidebar-avatar').innerHTML = renderAvatarTag(currentUser.avatar_url, currentUser.display_name, 36, 'sm');
  document.getElementById('sidebar-name').textContent = currentUser.display_name;
  const nL = LANG_MAP[currentUser.native_lang]  || currentUser.native_lang  || '';
  const lL = LANG_MAP[currentUser.learning_lang] || currentUser.learning_lang || '';
  document.getElementById('sidebar-lang').textContent = `${nL} → ${lL}`;
}

/* ============================================================
   الأدوات — Utilities
   ============================================================ */

/**
 * زمن نسبي بالعربية — Arabic relative time
 */
function timeAgo(isoString) {
  if (!isoString) return '';
  const now   = Date.now();
  const past  = new Date(isoString).getTime();
  const diff  = Math.floor((now - past) / 1000); // seconds

  if (diff < 60)         return 'الآن';
  if (diff < 3600)       return `منذ ${Math.floor(diff / 60)} دقيقة`;
  if (diff < 86400)      return `منذ ${Math.floor(diff / 3600)} ساعة`;
  if (diff < 172800)     return 'أمس';
  if (diff < 604800)     return `منذ ${Math.floor(diff / 86400)} أيام`;
  if (diff < 2592000)    return `منذ ${Math.floor(diff / 604800)} أسبوع`;
  if (diff < 31536000)   return `منذ ${Math.floor(diff / 2592000)} شهر`;
  return `منذ ${Math.floor(diff / 31536000)} سنة`;
}

/**
 * رندر الصورة الرمزية — Avatar renderer
 */
function renderAvatarTag(url, name, size = 44, sizeClass = 'md') {
  const letter = (name || '؟').charAt(0).toUpperCase();
  const colorIndex = (name || '').split('').reduce((a, c) => a + c.charCodeAt(0), 0) % AVATAR_COLORS.length;
  const bgColor = AVATAR_COLORS[colorIndex];

  if (url && url !== 'null' && url !== 'undefined') {
    return `<img src="${url}" alt="${escHtml(name)}" class="avatar avatar-${sizeClass}" width="${size}" height="${size}" loading="lazy" onerror="this.outerHTML=\`<div class='avatar avatar-${sizeClass}' style='width:${size}px;height:${size}px;background:${bgColor};font-size:${Math.floor(size*0.4)}px'>${letter}</div>\`" />`;
  }

  return `<div class="avatar avatar-${sizeClass}" style="width:${size}px;height:${size}px;background:${bgColor};font-size:${Math.floor(size*0.4)}px">${letter}</div>`;
}

/**
 * إشعار منبثق — Toast notification
 */
function showToast(text, type = 'info') {
  const container = document.getElementById('toast-container');
  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  toast.textContent = text;
  container.appendChild(toast);

  setTimeout(() => {
    toast.classList.add('toast-out');
    setTimeout(() => toast.remove(), 400);
  }, 3200);
}

/**
 * طلب API — API request with auth
 */
async function apiRequest(method, path, body = null) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = 'Bearer ' + token;

  const opts = { method, headers };
  if (body && method !== 'GET') opts.body = JSON.stringify(body);

  const resp = await fetch(API_BASE + path, opts);

  let data;
  try {
    data = await resp.json();
  } catch (_) {
    data = {};
  }

  if (!resp.ok) {
    const errMsg = data.error || data.message || data.detail || `HTTP ${resp.status}`;
    throw new Error(errMsg);
  }

  return data;
}

/**
 * تعطيل/تفعيل زر مع مؤشر تحميل — Button loading state
 */
function setButtonLoading(btn, loading) {
  if (!btn) return;
  if (loading) {
    btn.disabled = true;
    btn.dataset.origText = btn.innerHTML;
    btn.innerHTML = '<span class="spinner"></span>';
  } else {
    btn.disabled = false;
    btn.innerHTML = btn.dataset.origText || btn.innerHTML;
  }
}

/**
 * هيكل تحميل — Skeleton placeholders
 */
function renderSkeletons(count = 3, profile = false) {
  if (profile) {
    return `
      <div class="skeleton-card">
        <div class="skeleton skeleton-block" style="height:120px;margin-bottom:16px;border-radius:12px 12px 0 0"></div>
        <div style="padding:16px">
          <div class="skeleton skeleton-avatar" style="width:70px;height:70px;margin-bottom:12px"></div>
          <div class="skeleton skeleton-line skeleton-medium" style="margin-bottom:8px"></div>
          <div class="skeleton skeleton-line skeleton-short"></div>
        </div>
      </div>
    `;
  }
  return Array.from({ length: count }, () => `
    <div class="skeleton-card">
      <div class="skeleton-row">
        <div class="skeleton skeleton-avatar"></div>
        <div style="flex:1;display:flex;flex-direction:column;gap:8px">
          <div class="skeleton skeleton-line skeleton-medium"></div>
          <div class="skeleton skeleton-line skeleton-short"></div>
        </div>
      </div>
      <div class="skeleton skeleton-line skeleton-long" style="margin-bottom:8px"></div>
      <div class="skeleton skeleton-line" style="width:60%"></div>
    </div>
  `).join('');
}

/**
 * حالة فارغة — Empty state
 */
function renderEmptyState(icon, title, desc) {
  return `
    <div class="empty-state">
      <div class="empty-icon">${icon}</div>
      <div class="empty-title">${title}</div>
      ${desc ? `<div class="empty-desc">${desc}</div>` : ''}
    </div>
  `;
}

/**
 * تهريب HTML — HTML escape to prevent XSS
 */
function escHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * فتح صورة كاملة — Media lightbox
 */
function openMediaLightbox(url) {
  const overlay = document.createElement('div');
  overlay.style.cssText = `
    position:fixed;inset:0;background:rgba(0,0,0,0.9);z-index:1000;
    display:flex;align-items:center;justify-content:center;cursor:zoom-out;
    backdrop-filter:blur(4px);
  `;
  overlay.innerHTML = `<img src="${url}" style="max-width:95vw;max-height:95vh;border-radius:12px;object-fit:contain" />`;
  overlay.onclick = () => overlay.remove();
  document.body.appendChild(overlay);
}
