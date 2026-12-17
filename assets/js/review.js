/*
 * Ngân hàng câu hỏi sai + Ôn thủ công + Ôn theo lịch (SRS) + Đồng bộ ngoại tuyến.
 * Phụ thuộc assets/js/result-queue.js (window.ExamResultQueue) để dùng chung
 * định danh học sinh đã lưu trên thiết bị.
 */
(function () {
  'use strict';

  var API = {
    bank: '/api/wrong-questions',
    review: '/api/wrong-questions/review',
    history: '/api/wrong-questions/history',
    sessions: '/api/review/sessions',
    register: '/api/student/register',
    me: '/api/student/me'
  };
  var DAY_MS = 24 * 60 * 60 * 1000;
  var AGAIN_DELAY_MS = 10 * 60 * 1000;
  var MAX_BANK_ITEMS = 500;
  var PAGE_SIZE = 100;
  var DB_NAME = 'exam-review-offline';
  var DB_VERSION = 2;
  var STORE_BANK = 'bank';
  var STORE_OUTBOX = 'outbox';
  var STORE_SESSIONS = 'sessions';
  var SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

  var RQ = window.ExamResultQueue || null;
  var ClassOptions = window.ExamClassOptions || null;
  var StudentNames = window.ExamStudentNames || null;
  var memStores = { bank: new Map(), outbox: new Map(), sessions: new Map() };
  var dbPromise = null;
  var dbBroken = false;
  var flushingOutbox = false;
  var bankLoading = false;
  var historyLoading = false;

  var state = {
    profile: null,
    profiles: [],
    profileFormOpen: false,
    items: [],
    stats: { total: 0, due: 0, overdue: 0, new: 0, learning: 0, review: 0, mastered: 0 },
    facets: { subjects: [], exams: [] },
    serverStats: null,
    serverFacets: null,
    serverTotal: 0,
    bankPartial: false,
    bankLoaded: false,
    bankFromCache: false,
    bankLoadSeq: 0,
    pendingCount: 0,
    failedCount: 0,
    offline: false,
    lastSyncAt: 0,
    randomSeed: Date.now(),
    activeTab: 'bank',
    bankFilters: { search: '', subject_id: '', exam_id: '', status: 'all', sort: 'wrong_count' },
    manualFilters: { subject_id: '', exam_id: '', count: '10', sort: 'wrong_count' },
    manualSession: null,
    srsSession: null,
    searchTimer: 0,
    savedSessions: { manual: null, srs: null },
    history: { sessions: null, events: null, error: '', loaded: false }
  };

  function $(id) {
    return document.getElementById(id);
  }

  function setProfileClassValue(value) {
    var select = $('profileClass');
    var other = $('profileClassOther');
    if (ClassOptions && typeof ClassOptions.setValue === 'function') {
      ClassOptions.setValue(select, other, value);
    } else if (select) {
      select.value = value || '';
    }
  }

  function readProfileClassValue() {
    var select = $('profileClass');
    var other = $('profileClassOther');
    if (ClassOptions && typeof ClassOptions.read === 'function') {
      return ClassOptions.read(select, other);
    }
    return String(select ? select.value : '').replace(/\s+/g, ' ').trim();
  }

  function focusProfileClassInput() {
    var select = $('profileClass');
    var other = $('profileClassOther');
    if (ClassOptions && typeof ClassOptions.focus === 'function') {
      ClassOptions.focus(select, other);
    } else if (select) {
      select.focus();
    }
  }

  function setProfileNumberForName(name) {
    var numberInput = $('profileNumber');
    if (!numberInput) return;
    if (!StudentNames || typeof StudentNames.numberOf !== 'function') {
      numberInput.value = '';
      return;
    }
    var className = readProfileClassValue();
    var matchesClass = !StudentNames.CLASS_NAME || !className ||
      className.toLowerCase() === String(StudentNames.CLASS_NAME).toLowerCase();
    numberInput.value = matchesClass ? StudentNames.numberOf(name) : '';
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function cloneJson(value) {
    try { return JSON.parse(JSON.stringify(value)); } catch (error) { return null; }
  }

  function uuid() {
    if (RQ && typeof RQ.uuid === 'function') return RQ.uuid();
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      try { return window.crypto.randomUUID(); } catch (error) {}
    }
    return 'evt_' + Date.now() + '_' + Math.floor(Math.random() * 1e9);
  }

  function formatDate(value) {
    if (!value) return '—';
    var ms = typeof value === 'number' ? value : Date.parse(value);
    if (!isFinite(ms)) return '—';
    try {
      return new Intl.DateTimeFormat('vi-VN', {
        day: '2-digit', month: '2-digit', year: 'numeric',
        hour: '2-digit', minute: '2-digit'
      }).format(new Date(ms));
    } catch (error) {
      return new Date(ms).toLocaleString();
    }
  }

  function formatShortDate(value) {
    if (!value) return '—';
    var ms = typeof value === 'number' ? value : Date.parse(value);
    if (!isFinite(ms)) return '—';
    try {
      return new Intl.DateTimeFormat('vi-VN', {
        day: '2-digit', month: '2-digit', year: 'numeric'
      }).format(new Date(ms));
    } catch (error) {
      return new Date(ms).toLocaleDateString();
    }
  }

  function setNote(text, kind) {
    var el = $('offlineNote');
    if (!el) return;
    el.textContent = text || '';
    if (kind) el.setAttribute('data-state', kind);
    else el.removeAttribute('data-state');
    el.hidden = !text;
  }

  function setSyncPill(text, kind) {
    var el = $('syncStatus');
    if (!el) return;
    el.textContent = text || '';
    if (kind) el.setAttribute('data-state', kind);
    else el.removeAttribute('data-state');
  }

  // ---------------- IndexedDB (có fallback bộ nhớ) ----------------
  function openDb() {
    if (dbBroken) return Promise.reject(new Error('IndexedDB không khả dụng'));
    if (dbPromise) return dbPromise;
    dbPromise = new Promise(function (resolve, reject) {
      if (!('indexedDB' in window) || !window.indexedDB) {
        reject(new Error('IndexedDB không khả dụng'));
        return;
      }
      var request;
      try {
        request = window.indexedDB.open(DB_NAME, DB_VERSION);
      } catch (error) {
        reject(error);
        return;
      }
      request.onupgradeneeded = function () {
        var db = request.result;
        if (!db.objectStoreNames.contains(STORE_BANK)) {
          db.createObjectStore(STORE_BANK, { keyPath: 'student_token' });
        }
        if (!db.objectStoreNames.contains(STORE_OUTBOX)) {
          db.createObjectStore(STORE_OUTBOX, { keyPath: 'event_id' });
        }
        if (!db.objectStoreNames.contains(STORE_SESSIONS)) {
          db.createObjectStore(STORE_SESSIONS, { keyPath: 'session_key' });
        }
      };
      request.onsuccess = function () { resolve(request.result); };
      request.onerror = function () { reject(request.error || new Error('Không mở được IndexedDB')); };
    }).catch(function (error) {
      dbBroken = true;
      throw error;
    });
    return dbPromise;
  }

  function storeKey(storeName, value) {
    if (storeName === STORE_BANK) return value.student_token;
    if (storeName === STORE_SESSIONS) return value.session_key;
    return value.event_id;
  }

  function memPut(storeName, value) {
    memStores[storeName].set(storeKey(storeName, value), value);
  }

  function getAllStore(storeName) {
    var memFallback = function () {
      return Array.from(memStores[storeName].values());
    };
    return openDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(storeName, 'readonly');
        var request = tx.objectStore(storeName).getAll();
        request.onsuccess = function () {
          resolve(Array.isArray(request.result) ? request.result : []);
        };
        request.onerror = function () { reject(request.error || new Error('Không đọc được IndexedDB')); };
      });
    }).then(function (persisted) {
      // Gộp bản trong bộ nhớ (nếu vừa ghi lúc DB lỗi) với bản trong IndexedDB.
      var map = new Map();
      persisted.forEach(function (item) {
        if (item) map.set(storeKey(storeName, item), item);
      });
      memStores[storeName].forEach(function (item, key) {
        map.set(key, item);
      });
      return Array.from(map.values());
    }).catch(function () {
      return memFallback();
    });
  }

  function putStore(storeName, value) {
    memPut(storeName, value);
    return openDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(storeName, 'readwrite');
        tx.objectStore(storeName).put(value);
        tx.oncomplete = function () { resolve(value); };
        tx.onerror = function () { reject(tx.error || new Error('Không ghi được IndexedDB')); };
        tx.onabort = function () { reject(tx.error || new Error('Ghi IndexedDB bị hủy')); };
      });
    }).catch(function () { return value; });
  }

  function deleteStore(storeName, key) {
    memStores[storeName].delete(key);
    return openDb().then(function (db) {
      return new Promise(function (resolve) {
        var tx = db.transaction(storeName, 'readwrite');
        tx.objectStore(storeName).delete(key);
        tx.oncomplete = function () { resolve(true); };
        tx.onerror = function () { resolve(false); };
        tx.onabort = function () { resolve(false); };
      });
    }).catch(function () { return false; });
  }

  // ---------------- Lưu / khôi phục phiên ôn tập ----------------
  function sessionStoreKey(mode, token) {
    return String(token || '') + ':' + (mode === 'srs' ? 'srs' : 'manual');
  }

  function saveSession(mode) {
    var session = state[mode === 'srs' ? 'srsSession' : 'manualSession'];
    if (!session || !state.profile) return Promise.resolve();
    var snapshot = cloneJson(session);
    if (!snapshot) return Promise.resolve();
    if (snapshot.phase === 'checking') {
      snapshot.phase = 'answering';
      snapshot.currentAnswer = null;
      snapshot.currentGrading = null;
      snapshot.currentEventId = null;
      snapshot.currentQueued = false;
      snapshot.error = '';
    } else if (snapshot.phase === 'submitting') {
      snapshot.phase = 'rating';
      snapshot.ratingBusy = false;
    }
    if (snapshot.phase === 'summary') {
      return deleteSavedSession(mode, state.profile);
    }
    var now = Date.now();
    snapshot.saved_at = now;
    var record = {
      session_key: sessionStoreKey(mode, state.profile.student_token),
      student_token: state.profile.student_token,
      mode: mode === 'srs' ? 'srs' : 'manual',
      session: snapshot,
      saved_at: now
    };
    return putStore(STORE_SESSIONS, record);
  }

  function deleteSavedSession(mode, profile) {
    var target = profile || state.profile;
    if (!target) return Promise.resolve();
    return deleteStore(STORE_SESSIONS, sessionStoreKey(mode, target.student_token));
  }

  function saveActiveSessionsToStorage() {
    ['manual', 'srs'].forEach(function (mode) {
      saveSession(mode);
    });
  }

  function restoreSavedSessions(profile) {
    if (!profile) return Promise.resolve();
    var token = profile.student_token;
    return getAllStore(STORE_SESSIONS).then(function (records) {
      if (!state.profile || state.profile.student_token !== token) return;
      var now = Date.now();
      (records || []).forEach(function (record) {
        if (!record || record.student_token !== token) return;
        var mode = record.mode === 'srs' ? 'srs' : (record.mode === 'manual' ? 'manual' : '');
        if (!mode) return;
        var session = record.session;
        var slotKey = mode === 'manual' ? 'manualSession' : 'srsSession';
        if (!session || !Array.isArray(session.items) || !session.items.length ||
            session.phase === 'summary' || (now - Number(record.saved_at || 0)) > SESSION_TTL_MS) {
          deleteSavedSession(mode, profile);
          return;
        }
        if (state[slotKey]) return;
        if (session.phase === 'checking') {
          session.phase = 'answering';
          session.currentAnswer = null;
          session.currentGrading = null;
          session.currentEventId = null;
          session.currentQueued = false;
          session.error = 'Phiên được khôi phục — câu này chưa được ghi nhận, vui lòng trả lời lại.';
        } else if (session.phase === 'submitting') {
          session.phase = 'rating';
          session.ratingBusy = false;
          session.error = 'Phiên được khôi phục — vui lòng chọn lại mức đánh giá.';
        }
        if (['answering', 'rating', 'feedback'].indexOf(session.phase) < 0) session.phase = 'answering';
        if (!Number.isInteger(session.index) || session.index < 0) session.index = 0;
        if (session.index >= session.items.length) session.index = 0;
        if (!Array.isArray(session.results)) session.results = [];
        session.items.forEach(ensureItemStatus);
        session.ratingBusy = false;
        state[slotKey] = session;
        var setup = $(mode === 'manual' ? 'manualSetup' : 'srsSetup');
        if (setup) setup.hidden = true;
        renderSession(mode);
        setNote('Đã khôi phục phiên ôn tập đang làm. Bạn có thể tiếp tục hoặc bấm “Hủy phiên” để bắt đầu phiên mới.', 'ok');
      });
    }).catch(function () {});
  }

  // ---------------- Gọi API ----------------
  function apiFetch(path, options, tokenOverride) {
    var opts = options || {};
    var headers = { 'Accept': 'application/json' };
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    var token = tokenOverride;
    if (!token && state.profile) token = state.profile.student_token;
    if (token) headers['X-Student-Token'] = token;

    var init = {
      method: opts.method || 'GET',
      headers: headers,
      credentials: 'same-origin',
      cache: 'no-store'
    };
    if (opts.body !== undefined) init.body = typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body);

    return fetch(path, init).then(function (response) {
      return response.text().then(function (text) {
        var data = null;
        try { data = text ? JSON.parse(text) : null; } catch (error) {}
        var code = data && data.error && data.error.code ? String(data.error.code) : '';
        var message = data && data.error && data.error.message
          ? String(data.error.message)
          : (response.ok ? '' : 'Máy chủ trả về lỗi HTTP ' + response.status + '.');
        return {
          ok: response.ok,
          status: response.status,
          data: data,
          code: code,
          message: message,
          network: false
        };
      });
    }).catch(function () {
      return {
        ok: false,
        status: 0,
        data: null,
        code: 'NETWORK_ERROR',
        message: 'Không kết nối được máy chủ (đang ngoại tuyến hoặc mạng lỗi).',
        network: true
      };
    });
  }

  function registerProfile(profile, options) {
    var opts = options || {};
    var target = profile || state.profile;
    if (!target) return Promise.resolve({ ok: false, skipped: true });
    var body = {
      student_name: target.student_name,
      student_class: target.student_class
    };
    return apiFetch(API.register, { method: 'POST', body: JSON.stringify(body) }, target.student_token)
      .then(function (res) {
        if (res.ok && res.data && res.data.student) {
          target.student_name = res.data.student.student_name || target.student_name;
          target.student_class = res.data.student.student_class || target.student_class;
          if (RQ && state.profile && state.profile.student_token === target.student_token) {
            RQ.rememberStudent(target.student_name, target.student_class, target.student_token);
            state.profile = RQ.getLastStudent() || target;
          }
        }
        if (!res.ok && !opts.silent && !res.network) {
          setNote(res.message || 'Không đăng ký được hồ sơ học sinh.', 'error');
        }
        return res;
      });
  }

  function apiWithStudent(path, options, profile) {
    var target = profile || state.profile;
    if (!target) return Promise.resolve({ ok: false, status: 401, code: 'NO_PROFILE', message: 'Chưa chọn hồ sơ.' });
    var token = target.student_token;
    return apiFetch(path, options, token).then(function (res) {
      if (res.status === 401 && res.code === 'STUDENT_NOT_REGISTERED') {
        return registerProfile(target, { silent: true }).then(function () {
          return apiFetch(path, options, token);
        });
      }
      return res;
    });
  }

  // ---------------- Hồ sơ học sinh trên thiết bị ----------------
  function refreshProfileSelect() {
    var select = $('profileSelect');
    if (!select) return;
    var profiles = RQ && typeof RQ.listStudentProfiles === 'function' ? RQ.listStudentProfiles() : [];
    state.profiles = profiles;
    var previous = select.value;
    select.innerHTML = '<option value="">— Chọn hồ sơ đã lưu trên thiết bị —</option>';
    profiles.forEach(function (p) {
      var opt = document.createElement('option');
      opt.value = p.student_token;
      opt.textContent = p.student_name + ' · ' + p.student_class;
      select.appendChild(opt);
    });
    if (previous && profiles.some(function (p) { return p.student_token === previous; })) {
      select.value = previous;
    } else if (state.profile && profiles.some(function (p) { return p.student_token === state.profile.student_token; })) {
      select.value = state.profile.student_token;
    } else {
      select.value = '';
    }
  }

  function renderProfileUI() {
    var p = state.profile;
    var badge = $('profileBadge');
    var current = $('profileCurrent');
    var form = $('profileForm');
    var app = $('appContent');
    var onboarding = $('onboardingEmpty');
    var nameEl = $('profileCurrentName');
    var classEl = $('profileCurrentClass');
    var toggle = $('toggleProfileForm');

    refreshProfileSelect();

    if (p) {
      if (badge) badge.textContent = 'Hồ sơ: ' + p.student_name + ' · Lớp ' + p.student_class;
      if (nameEl) nameEl.textContent = p.student_name;
      if (classEl) classEl.textContent = 'Lớp ' + p.student_class;
      if (current) current.hidden = false;
      if (form) form.hidden = !state.profileFormOpen;
      if (app) app.hidden = false;
      if (onboarding) onboarding.hidden = true;
      if (toggle) toggle.textContent = state.profileFormOpen ? 'Ẩn biểu mẫu hồ sơ' : 'Đổi / tạo hồ sơ khác';
      if (state.profileFormOpen) {
        var nameInput = $('profileName');
        if (nameInput && !nameInput.value) nameInput.value = p.student_name;
        if (!readProfileClassValue()) setProfileClassValue(p.student_class);
      }
    } else {
      if (badge) badge.textContent = 'Chưa chọn hồ sơ học sinh';
      if (current) current.hidden = true;
      if (form) form.hidden = false;
      if (app) app.hidden = true;
      if (onboarding) onboarding.hidden = false;
      if (toggle) toggle.textContent = 'Đổi / tạo hồ sơ khác';
    }
  }

  function hasActiveSession() {
    return ['manualSession', 'srsSession'].some(function (name) {
      var session = state[name];
      return !!(session && session.phase !== 'summary');
    });
  }

  function confirmSwitchProfile(targetToken) {
    if (!state.profile || state.profile.student_token === targetToken) return true;
    if (!hasActiveSession()) return true;
    try {
      return window.confirm('Bạn đang có phiên ôn tập chưa hoàn thành. Đổi hồ sơ sẽ tạm dừng phiên này (tiến độ đã được lưu để tiếp tục sau). Tiếp tục?');
    } catch (error) {
      return true;
    }
  }

  // Khóa định danh (lớp|họ tên) giống assets/js/result-queue.js để tìm hồ sơ
  // đã lưu trước khi tạo mới — tránh ghi localStorage khi người dùng bấm Hủy.
  function profileIdentityKey(name, className) {
    function norm(value) {
      return String(value == null ? '' : value)
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/đ/gi, 'd')
        .toLowerCase()
        .replace(/\s+/g, ' ')
        .trim();
    }
    return norm(className) + '|' + norm(name);
  }

  function clearActiveSessions() {
    state.manualSession = null;
    state.srsSession = null;
    state.savedSessions = { manual: null, srs: null };
    var ms = $('manualSession');
    var ss = $('srsSession');
    var mSetup = $('manualSetup');
    var sSetup = $('srsSetup');
    if (ms) ms.innerHTML = '';
    if (ss) ss.innerHTML = '';
    if (mSetup) mSetup.hidden = false;
    if (sSetup) sSetup.hidden = false;
  }

  function activateProfile(profile) {
    if (!profile) return;
    saveActiveSessionsToStorage();
    state.profile = profile;
    state.profileFormOpen = false;
    state.bankLoadSeq = (state.bankLoadSeq || 0) + 1;
    state.items = [];
    state.stats = { total: 0, due: 0, overdue: 0, new: 0, learning: 0, review: 0, mastered: 0 };
    state.facets = { subjects: [], exams: [] };
    state.serverStats = null;
    state.serverFacets = null;
    state.serverTotal = 0;
    state.bankPartial = false;
    state.bankLoaded = false;
    state.bankFromCache = false;
    state.pendingCount = 0;
    state.failedCount = 0;
    state.offline = false;
    state.lastSyncAt = 0;
    state.history = { sessions: null, events: null, error: '', loaded: false };
    clearActiveSessions();
    if (RQ && typeof RQ.rememberStudent === 'function') {
      var remembered = RQ.rememberStudent(profile.student_name, profile.student_class, profile.student_token);
      if (remembered) state.profile = remembered;
    }
    renderProfileUI();
    resetInputsForProfile();
    setNote('Đang tải ngân hàng câu sai…', '');
    setSyncPill('Đang tải…', '');
    var p = state.profile;
    var ready = navigator.onLine === false
      ? Promise.resolve()
      : registerProfile(p, { silent: true });
    renderFacetsAndFilters();
    ready.then(function () {
      if (state.profile && state.profile.student_token === p.student_token) {
        return loadBank({ forceNetwork: true }).then(function () {
          if (state.profile && state.profile.student_token === p.student_token) {
            return restoreSavedSessions(p);
          }
          return null;
        });
      }
      return null;
    });
  }

  function resetInputsForProfile() {
    var bankSearch = $('bankSearch');
    var bankSearchClear = $('bankSearchClear');
    var bankSubject = $('bankSubject');
    var bankExam = $('bankExam');
    var bankStatus = $('bankStatus');
    var bankSort = $('bankSort');
    var mSub = $('manualSubject');
    var mExam = $('manualExam');
    if (bankSearch) bankSearch.value = '';
    if (bankSearchClear) bankSearchClear.hidden = true;
    if (bankSubject) bankSubject.value = '';
    if (bankExam) bankExam.value = '';
    if (bankStatus) bankStatus.value = 'all';
    if (bankSort) bankSort.value = 'wrong_count';
    if (mSub) mSub.value = '';
    if (mExam) mExam.value = '';
    state.bankFilters = { search: '', subject_id: '', exam_id: '', status: 'all', sort: 'wrong_count' };
    state.manualFilters = { subject_id: '', exam_id: '', count: ($('manualCount') && $('manualCount').value) || '10', sort: ($('manualSort') && $('manualSort').value) || 'wrong_count' };
    var historyContent = $('historyContent');
    if (historyContent) historyContent.innerHTML = '';
    var bankList = $('bankList');
    if (bankList) bankList.innerHTML = '';
    var bankEmpty = $('bankEmpty');
    if (bankEmpty) bankEmpty.hidden = true;
    renderStats();
    renderBank();
    renderHistory();
  }

  function handleProfileSubmit(event) {
    event.preventDefault();
    var nameInput = $('profileName');
    var name = String(nameInput ? nameInput.value : '').replace(/\s+/g, ' ').trim();
    var className = String(readProfileClassValue() || '').replace(/\s+/g, ' ').trim();
    if (!name) {
      setNote('Vui lòng nhập họ và tên học sinh.', 'error');
      if (nameInput) nameInput.focus();
      return;
    }
    if (!className) {
      setNote('Vui lòng chọn lớp của học sinh (hoặc chọn “Khác, nhập tay”).', 'error');
      focusProfileClassInput();
      return;
    }
    if (name.length > 80 || className.length > 20) {
      setNote('Họ tên hoặc lớp quá dài.', 'error');
      return;
    }
    if (!RQ || typeof RQ.getOrCreateStudentToken !== 'function') {
      setNote('Không khởi tạo được mã định danh học sinh trên trình duyệt này.', 'error');
      return;
    }
    var targetKey = profileIdentityKey(name, className);
    var existingToken = '';
    (state.profiles || []).forEach(function (p) {
      if (profileIdentityKey(p.student_name, p.student_class) === targetKey) {
        existingToken = p.student_token;
      }
    });
    var switchingProfile = !!state.profile &&
      (!existingToken || existingToken !== state.profile.student_token);
    if (switchingProfile && hasActiveSession()) {
      var proceed = true;
      try {
        proceed = window.confirm('Bạn đang có phiên ôn tập chưa hoàn thành. Đổi hồ sơ sẽ tạm dừng phiên này (tiến độ đã được lưu để tiếp tục sau). Tiếp tục?');
      } catch (error) {
        proceed = true;
      }
      if (!proceed) return;
    }
    var token = existingToken || RQ.getOrCreateStudentToken(name, className);
    if (!token) {
      setNote('Không tạo được mã định danh học sinh trên trình duyệt này.', 'error');
      return;
    }
    var profile = RQ.rememberStudent(name, className, token);
    if (!profile) {
      setNote('Không lưu được hồ sơ học sinh trên trình duyệt này.', 'error');
      return;
    }
    activateProfile(profile);
  }

  // ---------------- Chấm điểm & SM-2 phía client (khớp server) ----------------
  function normNum(value) {
    if (typeof value !== 'string' && typeof value !== 'number') return null;
    var s = String(value).trim();
    if (!s || s.length > 50) return null;
    s = s.replace(',', '.');
    var match = /^([+-]?)(\d*)(?:\.(\d*))?$/.exec(s);
    if (!match) return null;
    var intPart = match[2] || '';
    var frac = match[3] || '';
    if (!intPart && !frac) return null;
    intPart = intPart.replace(/^0+/, '') || '0';
    frac = frac.replace(/0+$/, '');
    var negative = match[1] === '-' && !(intPart === '0' && frac === '');
    return (negative ? '-' : '') + intPart + (frac ? '.' + frac : '');
  }

  function scoreQuestionClient(q, answer) {
    if (!q) return 0;
    if (q.type === 'single') return answer === q.correct ? 1 : 0;
    if (q.type === 'multi') {
      var given = Array.isArray(answer) ? answer.slice().sort(function (a, b) { return a - b; }) : [];
      var right = Array.isArray(q.correctList) ? q.correctList.slice().sort(function (a, b) { return a - b; }) : [];
      if (!given.length || given.length !== right.length) return 0;
      for (var i = 0; i < given.length; i += 1) {
        if (given[i] !== right[i]) return 0;
      }
      return 1;
    }
    if (q.type === 'truefalse') {
      var total = (q.correctTF || []).length;
      if (!total) return 0;
      var correct = 0;
      for (var j = 0; j < total; j += 1) {
        if (Array.isArray(answer) && answer[j] === q.correctTF[j]) correct += 1;
      }
      if (q.tfScoring === 'equal') return correct / total;
      if (total === 4) return [0, 0.1, 0.25, 0.5, 1][correct];
      return correct / total;
    }
    if (q.type === 'shortanswer') {
      var x = normNum(answer);
      var y = normNum(q.correctAnswer);
      return !!x && x === y ? 1 : 0;
    }
    return 0;
  }

  function hasAnyAnswerClient(q, answer) {
    if (!q) return false;
    if (q.type === 'single') return typeof answer === 'number' && answer >= 0;
    if (q.type === 'multi') return Array.isArray(answer) && answer.length > 0;
    if (q.type === 'truefalse') {
      return Array.isArray(answer) && answer.some(function (v) { return v === true || v === false; });
    }
    return String(answer == null ? '' : answer).trim() !== '';
  }

  function normalizeAnswerClient(q, raw) {
    if (!q) throw new Error('Không có nội dung câu hỏi.');
    if (q.type === 'single') {
      if (!Number.isInteger(raw) || raw < 0 || raw >= (q.options || []).length) {
        throw new Error('Vui lòng chọn một đáp án.');
      }
      return raw;
    }
    if (q.type === 'multi') {
      if (!Array.isArray(raw) || !raw.length) throw new Error('Vui lòng chọn ít nhất một đáp án.');
      var seen = new Set();
      var picked = [];
      for (var i = 0; i < raw.length; i += 1) {
        var v = raw[i];
        if (!Number.isInteger(v) || v < 0 || v >= (q.options || []).length || seen.has(v)) {
          throw new Error('Đáp án nhiều lựa chọn không hợp lệ.');
        }
        seen.add(v);
        picked.push(v);
      }
      picked.sort(function (a, b) { return a - b; });
      return picked;
    }
    if (q.type === 'truefalse') {
      if (!Array.isArray(raw)) throw new Error('Vui lòng chọn Đúng hoặc Sai cho ít nhất một ý.');
      var any = false;
      var list = raw.map(function (item) {
        if (item === true || item === false) { any = true; return item; }
        return null;
      });
      if (!any) throw new Error('Vui lòng chọn Đúng hoặc Sai cho ít nhất một ý.');
      return list;
    }
    if (q.type === 'shortanswer') {
      var text = String(raw == null ? '' : raw).trim();
      if (!text) throw new Error('Vui lòng nhập câu trả lời.');
      if (text.length > 50) throw new Error('Câu trả lời quá dài (tối đa 50 ký tự).');
      return text;
    }
    throw new Error('Loại câu hỏi không được hỗ trợ.');
  }

  function gradeClient(q, answer) {
    var ratio = scoreQuestionClient(q, answer);
    var answered = hasAnyAnswerClient(q, answer);
    var correct = ratio === 1;
    var outcome = 'correct';
    if (!correct) {
      if (!answered) outcome = 'unanswered';
      else if (ratio > 0) outcome = 'partial';
      else outcome = 'wrong';
    }
    return {
      answer: answer,
      ratio: ratio,
      correct: correct,
      outcome: outcome,
      is_mistake: !correct
    };
  }

  function correctAnswerOfClient(q) {
    if (!q) return null;
    if (q.type === 'single') return q.correct;
    if (q.type === 'multi') {
      return Array.isArray(q.correctList) ? q.correctList.slice().sort(function (a, b) { return a - b; }) : [];
    }
    if (q.type === 'truefalse') return Array.isArray(q.correctTF) ? q.correctTF.slice() : [];
    if (q.type === 'shortanswer') return String(q.correctAnswer == null ? '' : q.correctAnswer).trim();
    return null;
  }

  function round2(value) {
    return Math.round(value * 100) / 100;
  }

  function clampNum(value, min, max) {
    if (!isFinite(value)) return min;
    return Math.min(max, Math.max(min, value));
  }

  function applySm2Client(current, rating, correct, nowMs) {
    var requested = ['again', 'hard', 'good'].indexOf(rating) >= 0 ? rating : 'again';
    var effective = correct ? requested : 'again';
    var ease = clampNum(Number(current && current.ease_factor) || 2.5, 1.3, 3.0);
    var interval = Math.max(0, Number(current && current.interval_days) || 0);
    var repetitions = Math.max(0, Math.floor(Number(current && current.repetitions) || 0));
    var lapses = Math.max(0, Math.floor(Number(current && current.lapses) || 0));
    var dueMs;
    var srsState;
    if (effective === 'again') {
      ease = Math.max(1.3, ease - 0.2);
      repetitions = 0;
      lapses += 1;
      interval = AGAIN_DELAY_MS / DAY_MS;
      dueMs = nowMs + AGAIN_DELAY_MS;
      srsState = 'learning';
    } else if (effective === 'hard') {
      ease = Math.max(1.3, ease - 0.15);
      repetitions += 1;
      if (repetitions <= 1) interval = 0.5;
      else interval = Math.max(1, round2(interval * 1.2));
      dueMs = nowMs + interval * DAY_MS;
      srsState = (repetitions >= 3 && interval >= 21) ? 'mastered' : (repetitions >= 2 && interval >= 6 ? 'review' : 'learning');
    } else {
      repetitions += 1;
      if (repetitions === 1) interval = 1;
      else if (repetitions === 2) interval = 6;
      else interval = Math.max(1, round2(interval * ease));
      dueMs = nowMs + interval * DAY_MS;
      srsState = (repetitions >= 3 && interval >= 21) ? 'mastered' : (repetitions >= 2 ? 'review' : 'learning');
    }
    return {
      ease_factor: round2(ease),
      interval_days: round2(interval),
      repetitions: repetitions,
      lapses: lapses,
      state: srsState,
      due_at: new Date(dueMs).toISOString(),
      requested_rating: requested,
      effective_rating: effective,
      downgraded: requested !== effective
    };
  }

  function srsStatusClient(item, nowMs) {
    var now = Number.isFinite(nowMs) ? nowMs : Date.now();
    var srs = (item && item.srs) || {};
    var dueMs = Date.parse(srs.due_at);
    var due = Number.isFinite(dueMs) ? dueMs <= now : true;
    var overdue = Number.isFinite(dueMs) ? dueMs < now - DAY_MS : true;
    var isNew = !srs.last_reviewed_at;
    return {
      due: due,
      overdue: overdue,
      is_new: isNew,
      due_in_days: Number.isFinite(dueMs) ? Math.round(((dueMs - now) / DAY_MS) * 100) / 100 : 0
    };
  }

  function ensureItemStatus(item) {
    if (!item) return;
    if (!item.srs) {
      item.srs = { ease_factor: 2.5, interval_days: 0, repetitions: 0, lapses: 0, state: 'new', due_at: new Date().toISOString(), last_reviewed_at: null };
    }
    item.status = srsStatusClient(item, Date.now());
  }

  function outcomeLabel(outcome) {
    if (outcome === 'correct') return 'Đúng';
    if (outcome === 'partial') return 'Đúng một phần';
    if (outcome === 'unanswered') return 'Chưa trả lời';
    return 'Sai';
  }

  function typeLabel(type) {
    if (type === 'single') return 'Một đáp án';
    if (type === 'multi') return 'Nhiều đáp án';
    if (type === 'truefalse') return 'Đúng / Sai';
    if (type === 'shortanswer') return 'Trả lời ngắn';
    return 'Câu hỏi';
  }

  function stateLabel(item) {
    if (!item) return '';
    if (item.status && item.status.is_new) return 'Câu mới';
    if (item.status && item.status.overdue) return 'Quá hạn';
    if (item.status && item.status.due) return 'Đến hạn';
    if (item.srs && item.srs.state === 'mastered') return 'Đã ghi nhớ';
    if (item.srs && item.srs.state === 'review') return 'Đang ôn tập';
    if (item.srs && item.srs.state === 'learning') return 'Đang học';
    return 'Câu mới';
  }

  function stateBadgeClass(item) {
    if (!item || !item.status) return 'new';
    if (item.status.is_new) return 'new';
    if (item.status.overdue) return 'overdue';
    if (item.status.due) return 'due';
    if (item.srs && item.srs.state) return item.srs.state;
    return 'new';
  }

  function letterOf(index) {
    return String.fromCharCode(65 + Number(index || 0));
  }

  function formatAnswerHtml(q, value) {
    if (!q) return escapeHtml('—');
    if (value === null || value === undefined) return '<span class="muted">(chưa trả lời)</span>';
    if (q.type === 'single') {
      if (!Number.isInteger(value) || !Array.isArray(q.options) || !q.options[value]) {
        return '<span class="muted">(chưa trả lời)</span>';
      }
      return '<b>' + letterOf(value) + '.</b> ' + q.options[value];
    }
    if (q.type === 'multi') {
      if (!Array.isArray(value) || !value.length) return '<span class="muted">(chưa trả lời)</span>';
      return '<b>' + escapeHtml(value.slice().sort(function (a, b) { return a - b; }).map(letterOf).join(', ')) + '</b>';
    }
    if (q.type === 'truefalse') {
      if (!Array.isArray(value) || !value.some(function (v) { return v === true || v === false; })) {
        return '<span class="muted">(chưa trả lời)</span>';
      }
      return escapeHtml(value.map(function (v, i) {
        var mark = v === true ? 'Đ' : (v === false ? 'S' : '—');
        return (i + 1) + ' ' + mark;
      }).join(' · '));
    }
    if (q.type === 'shortanswer') {
      var text = String(value).trim();
      return text ? '<b>' + escapeHtml(text) + '</b>' : '<span class="muted">(chưa trả lời)</span>';
    }
    return escapeHtml(String(value));
  }

  function renderStaticOptions(q, answer) {
    if (!q || !Array.isArray(q.options) || !q.options.length) return '';
    if (q.type === 'single') {
      var selected = Number.isInteger(answer) ? answer : -1;
      var rows = q.options.map(function (opt, i) {
        var isCorrect = i === q.correct;
        var isSelectedWrong = selected === i && i !== q.correct;
        var cls = 'option-row' + (isCorrect ? ' correct' : '') + (isSelectedWrong ? ' selected-wrong' : '');
        return '<li class="' + cls + '">' +
          '<input type="radio" disabled' + (selected === i ? ' checked' : '') + ' aria-label="Phương án ' + letterOf(i) + '">' +
          '<span class="opt-letter">' + letterOf(i) + '</span>' +
          '<span class="opt-body">' + opt + '</span></li>';
      }).join('');
      return '<ul class="option-list">' + rows + '</ul>';
    }
    if (q.type === 'multi') {
      var chosen = Array.isArray(answer) ? answer : [];
      var correctList = Array.isArray(q.correctList) ? q.correctList : [];
      var rows2 = q.options.map(function (opt, i) {
        var isCorrect2 = correctList.indexOf(i) >= 0;
        var isSelectedWrong2 = chosen.indexOf(i) >= 0 && !isCorrect2;
        var cls2 = 'option-row' + (isCorrect2 ? ' correct' : '') + (isSelectedWrong2 ? ' selected-wrong' : '');
        return '<li class="' + cls2 + '">' +
          '<input type="checkbox" disabled' + (chosen.indexOf(i) >= 0 ? ' checked' : '') + ' aria-label="Phương án ' + letterOf(i) + '">' +
          '<span class="opt-letter">' + letterOf(i) + '</span>' +
          '<span class="opt-body">' + opt + '</span></li>';
      }).join('');
      return '<ul class="option-list">' + rows2 + '</ul>';
    }
    if (q.type === 'truefalse') {
      var selectedList = Array.isArray(answer) ? answer : [];
      var rows3 = q.options.map(function (opt, i) {
        var picked = selectedList[i];
        var hasPicked = picked === true || picked === false;
        var correctTf = Array.isArray(q.correctTF) ? q.correctTF[i] : null;
        var effective = hasPicked ? picked : correctTf;
        var cls3 = 'option-row tf-row';
        if (hasPicked) cls3 += picked === correctTf ? ' correct' : ' selected-wrong';
        else if (effective === true || effective === false) cls3 += ' correct';
        return '<li class="' + cls3 + '">' +
          '<span class="opt-letter">' + (i + 1) + '</span>' +
          '<span class="opt-body">' + opt + '</span>' +
          '<span class="tf-choices">' +
            '<label><input type="radio" disabled' + (effective === true ? ' checked' : '') + '> Đúng</label>' +
            '<label><input type="radio" disabled' + (effective === false ? ' checked' : '') + '> Sai</label>' +
          '</span></li>';
      }).join('');
      return '<ul class="option-list">' + rows3 + '</ul>';
    }
    return '';
  }

  // ---------------- Thống kê, bộ lọc, sắp xếp ----------------
  function emptyStats() {
    return { total: 0, due: 0, overdue: 0, new: 0, learning: 0, review: 0, mastered: 0 };
  }

  function normalizeStats(value) {
    var stats = emptyStats();
    if (!value || typeof value !== 'object') return stats;
    Object.keys(stats).forEach(function (key) {
      var n = Number(value[key]);
      stats[key] = isFinite(n) ? n : 0;
    });
    return stats;
  }

  function computeStats(items, nowMs) {
    var now = Number.isFinite(nowMs) ? nowMs : Date.now();
    var stats = emptyStats();
    (items || []).forEach(function (item) {
      stats.total += 1;
      var status = srsStatusClient(item, now);
      if (status.due) stats.due += 1;
      if (status.overdue) stats.overdue += 1;
      if (status.is_new) stats.new += 1;
      var s = item.srs && item.srs.state;
      if (s === 'learning') stats.learning += 1;
      else if (s === 'review') stats.review += 1;
      else if (s === 'mastered') stats.mastered += 1;
    });
    return stats;
  }

  function computeFacets(items) {
    var subjects = new Map();
    var exams = new Map();
    (items || []).forEach(function (item) {
      var sid = item.subject_id || '';
      var sname = item.subject_name || sid || 'Khác';
      var skey = sid + '|' + sname;
      if (!subjects.has(skey)) subjects.set(skey, { id: sid, name: sname, count: 0 });
      subjects.get(skey).count += 1;
      var eid = item.exam_id || '';
      var etitle = item.exam_title || eid || 'Khác';
      var ekey = eid + '|' + etitle + '|' + sid;
      if (!exams.has(ekey)) exams.set(ekey, { id: eid, title: etitle, subject_id: sid, count: 0 });
      exams.get(ekey).count += 1;
    });
    var subjectList = Array.from(subjects.values()).sort(function (a, b) {
      return a.name.localeCompare(b.name, 'vi') || a.id.localeCompare(b.id);
    });
    var examList = Array.from(exams.values()).sort(function (a, b) {
      return a.title.localeCompare(b.title, 'vi') || a.id.localeCompare(b.id);
    });
    return { subjects: subjectList, exams: examList };
  }

  function recomputeDerived() {
    state.fixtures = null;
    if (state.bankPartial && state.serverStats) {
      state.stats = normalizeStats(state.serverStats);
      state.facets = state.serverFacets || computeFacets(state.items);
    } else {
      state.stats = computeStats(state.items, Date.now());
      state.facets = computeFacets(state.items);
    }
  }

  function localDateKey(value) {
    var d = value instanceof Date ? value : new Date(value);
    if (!isFinite(d.getTime())) return '';
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  function computeAccuracy(events, days) {
    var now = Date.now();
    var cutoff = now - days * DAY_MS;
    var list = (events || []).filter(function (ev) {
      var ms = Date.parse(ev && ev.created_at);
      return isFinite(ms) && ms >= cutoff && ms <= now + 60000;
    });
    var correct = list.filter(function (ev) { return !!ev.correct; }).length;
    return {
      total: list.length,
      correct: correct,
      pct: list.length ? Math.round((correct / list.length) * 100) : null
    };
  }

  function computeStreak(events) {
    var daySet = new Set();
    (events || []).forEach(function (ev) {
      var key = localDateKey(ev && ev.created_at);
      if (key) daySet.add(key);
    });
    if (!daySet.size) return 0;
    var cursor = new Date();
    cursor.setHours(12, 0, 0, 0);
    if (!daySet.has(localDateKey(cursor))) {
      cursor.setDate(cursor.getDate() - 1);
      if (!daySet.has(localDateKey(cursor))) return 0;
    }
    var streak = 0;
    while (daySet.has(localDateKey(cursor))) {
      streak += 1;
      cursor.setDate(cursor.getDate() - 1);
    }
    return streak;
  }

  function computeWeakSubjects(items) {
    var map = new Map();
    (items || []).forEach(function (item) {
      var id = item.subject_id || item.subject_name || 'khac';
      var name = item.subject_name || item.subject_id || 'Khác';
      var key = id + '|' + name;
      if (!map.has(key)) map.set(key, { id: id, name: name, total: 0, due: 0, wrongCount: 0, mastered: 0 });
      var row = map.get(key);
      row.total += 1;
      row.wrongCount += Number(item.wrong_count) || 0;
      if (item.status && item.status.due) row.due += 1;
      if (item.srs && item.srs.state === 'mastered') row.mastered += 1;
    });
    return Array.from(map.values()).sort(function (a, b) {
      return b.due - a.due || b.wrongCount - a.wrongCount || b.total - a.total || a.name.localeCompare(b.name, 'vi');
    }).slice(0, 3);
  }

  function hashString(str) {
    var h = 2166136261;
    var text = String(str || '');
    for (var i = 0; i < text.length; i += 1) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function shuffleCopy(list) {
    var arr = list.slice();
    for (var i = arr.length - 1; i > 0; i -= 1) {
      var j = Math.floor(Math.random() * (i + 1));
      var temp = arr[i];
      arr[i] = arr[j];
      arr[j] = temp;
    }
    return arr;
  }

  function itemMatchesStatus(item, status) {
    if (!status || status === 'all') return true;
    var st = srsStatusClient(item, Date.now());
    if (status === 'due') return st.due;
    if (status === 'overdue') return st.overdue;
    if (status === 'new') return st.is_new;
    if (status === 'learning' || status === 'review' || status === 'mastered') {
      return !!(item.srs && item.srs.state === status);
    }
    return true;
  }

  function normalizeSearchText(value) {
    var text = String(value == null ? '' : value).toLowerCase();
    try {
      text = text.normalize('NFD');
    } catch (error) {}
    return text
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/g, 'd')
      .replace(/[^a-z0-9\s]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function stripHtml(value) {
    return String(value == null ? '' : value)
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function buildItemSearchText(item) {
    var q = item && item.question ? item.question : {};
    var parts = [
      stripHtml(q.question),
      Array.isArray(q.options) ? q.options.map(stripHtml).join(' ') : '',
      item && item.exam_title ? item.exam_title : '',
      item && item.subject_name ? item.subject_name : '',
      item && item.question_type ? typeLabel(item.question_type) : ''
    ];
    return normalizeSearchText(parts.join(' '));
  }

  function itemMatchesSearch(item, query) {
    if (!query) return true;
    var tokens = query.split(' ').filter(Boolean);
    if (!tokens.length) return true;
    var haystack = buildItemSearchText(item);
    return tokens.every(function (token) { return haystack.indexOf(token) >= 0; });
  }

  function filterItems(items, filters) {
    var f = filters || {};
    var search = normalizeSearchText(f.search || '');
    return (items || []).filter(function (item) {
      if (f.subject_id && item.subject_id !== f.subject_id) return false;
      if (f.exam_id && item.exam_id !== f.exam_id) return false;
      if (!itemMatchesStatus(item, f.status)) return false;
      if (search && !itemMatchesSearch(item, search)) return false;
      return true;
    });
  }

  function sortItems(items, sort, randomForSession) {
    var arr = (items || []).slice();
    if (sort === 'random') {
      if (randomForSession) return shuffleCopy(arr);
      var seed = state.randomSeed;
      arr.sort(function (a, b) {
        return hashString(a.question_key + ':' + seed) - hashString(b.question_key + ':' + seed);
      });
      return arr;
    }
    if (sort === 'recent') {
      arr.sort(function (a, b) {
        return String(b.last_wrong_at || '').localeCompare(String(a.last_wrong_at || '')) ||
          String(b.question_key).localeCompare(String(a.question_key));
      });
      return arr;
    }
    if (sort === 'due') {
      arr.sort(function (a, b) {
        return String((a.srs && a.srs.due_at) || '').localeCompare(String((b.srs && b.srs.due_at) || '')) ||
          String(a.question_key).localeCompare(String(b.question_key));
      });
      return arr;
    }
    arr.sort(function (a, b) {
      return (Number(b.wrong_count) || 0) - (Number(a.wrong_count) || 0) ||
        String(b.last_wrong_at || '').localeCompare(String(a.last_wrong_at || '')) ||
        (Number(b.id) || 0) - (Number(a.id) || 0);
    });
    return arr;
  }

  function fillFacetSelect(select, placeholder, options, preferred) {
    if (!select) return;
    var values = options.map(function (o) { return o.value; });
    var chosen = values.indexOf(preferred) >= 0 ? preferred : '';
    var html = '<option value="">' + escapeHtml(placeholder) + '</option>';
    options.forEach(function (o) {
      html += '<option value="' + escapeHtml(o.value) + '"' + (o.value === chosen ? ' selected' : '') + '>' +
        escapeHtml(o.label) + '</option>';
    });
    select.innerHTML = html;
    if (select.value !== chosen) select.value = chosen;
    return chosen;
  }

  function populateFacetSelects() {
    var facets = state.facets || { subjects: [], exams: [] };
    var subjOpts = facets.subjects.map(function (s) {
      return { value: s.id, label: s.name + ' (' + s.count + ')' };
    });
    var bankSub = fillFacetSelect($('bankSubject'), 'Tất cả môn', subjOpts, state.bankFilters.subject_id);
    state.bankFilters.subject_id = bankSub;
    var bankExams = (state.facets.exams || []).filter(function (e) {
      return !bankSub || e.subject_id === bankSub;
    }).map(function (e) { return { value: e.id, label: e.title + ' (' + e.count + ')' }; });
    var bankExam = fillFacetSelect($('bankExam'), 'Tất cả đề', bankExams, state.bankFilters.exam_id);
    state.bankFilters.exam_id = bankExam;

    var manualSub = fillFacetSelect($('manualSubject'), 'Tất cả môn', subjOpts, state.manualFilters.subject_id);
    state.manualFilters.subject_id = manualSub;
    var manualExams = (state.facets.exams || []).filter(function (e) {
      return !manualSub || e.subject_id === manualSub;
    }).map(function (e) { return { value: e.id, label: e.title + ' (' + e.count + ')' }; });
    var manualExam = fillFacetSelect($('manualExam'), 'Tất cả đề', manualExams, state.manualFilters.exam_id);
    state.manualFilters.exam_id = manualExam;
  }

  function renderStats() {
    var loaded = !!(state.profile && state.bankLoaded);
    var card = $('learningDashboard');
    if (card) card.setAttribute('aria-busy', loaded ? 'false' : 'true');
    var grid = $('statsGrid');
    var dashSub = $('dashboardSub');
    var dashDue = $('dashDue');
    var dashNote = $('dashDueNote');
    var stats = state.stats || emptyStats();

    if (!loaded) {
      if (grid) {
        grid.innerHTML = ['Tổng câu sai', 'Cần ôn hôm nay', 'Câu mới', 'Đang học / ôn tập', 'Đã ghi nhớ'].map(function (label) {
          return '<div class="stat-card skeleton"><div class="label">' + escapeHtml(label) +
            '</div><div class="value">—</div></div>';
        }).join('');
      }
      if (dashSub) dashSub.textContent = state.profile ? 'Đang tải dữ liệu học tập…' : 'Chọn hồ sơ để xem tiến bộ học tập.';
      if (dashDue) dashDue.textContent = '—';
      if (dashNote) dashNote.textContent = state.profile ? 'Đang tải ngân hàng câu sai…' : 'Chưa có dữ liệu';
      var pText = $('progressText');
      if (pText) pText.textContent = '—';
      var pFill = $('progressFill');
      if (pFill) pFill.style.width = '0%';
      var pTrack = $('progressTrack');
      if (pTrack) pTrack.setAttribute('aria-valuenow', '0');
      var pDetail = $('statsDetail');
      if (pDetail) pDetail.textContent = state.profile ? 'Đang tải số liệu…' : '';
      renderDashboardPanels();
      return;
    }

    var cards = [
      { cls: '', label: 'Tổng câu sai', value: Number(stats.total) || 0 },
      { cls: 'due', label: 'Cần ôn hôm nay', value: Number(stats.due) || 0 },
      { cls: '', label: 'Câu mới', value: Number(stats.new) || 0 },
      { cls: 'learning', label: 'Đang học / ôn tập', value: (Number(stats.learning) || 0) + (Number(stats.review) || 0) },
      { cls: 'mastered', label: 'Đã ghi nhớ', value: Number(stats.mastered) || 0 }
    ];
    if (grid) {
      grid.innerHTML = cards.map(function (c) {
        return '<div class="stat-card ' + c.cls + '"><div class="label">' + escapeHtml(c.label) +
          '</div><div class="value">' + c.value + '</div></div>';
      }).join('');
    }

    var total = Number(stats.total) || 0;
    var mastered = Number(stats.mastered) || 0;
    var due = Number(stats.due) || 0;
    var overdue = Number(stats.overdue) || 0;
    var newCount = Number(stats.new) || 0;
    var pct = total > 0 ? Math.round((mastered / total) * 1000) / 10 : 0;

    if (dashDue) dashDue.textContent = String(due);
    if (dashNote) {
      var noteParts = [];
      noteParts.push(newCount > 0 ? newCount + ' câu mới' : 'Không có câu mới');
      if (overdue > 0) noteParts.push(overdue + ' quá hạn >24h');
      if (state.bankPartial && state.serverTotal) {
        noteParts.push('đang hiển thị ' + state.items.length + '/' + state.serverTotal + ' câu');
      }
      dashNote.textContent = noteParts.join(' · ');
    }
    if (dashSub) {
      var sub = state.bankPartial && state.serverTotal
        ? 'Số liệu tổng hợp từ máy chủ · hiển thị ' + state.items.length + '/' + state.serverTotal + ' câu đã tải.'
        : 'Cập nhật ' + formatDate(state.lastSyncAt || Date.now()) + '.';
      if (state.bankFromCache) sub += ' Đang dùng dữ liệu lưu trên thiết bị.';
      dashSub.textContent = sub;
    }

    var progressText = $('progressText');
    if (progressText) progressText.textContent = pct + '%';
    var fill = $('progressFill');
    if (fill) fill.style.width = Math.max(0, Math.min(100, pct)) + '%';
    var track = $('progressTrack');
    if (track) track.setAttribute('aria-valuenow', String(Math.round(pct)));
    var detail = $('statsDetail');
    if (detail) {
      detail.textContent = 'Trong đó: ' + newCount + ' câu mới · ' + overdue + ' quá hạn >24h · ' +
        (Number(stats.learning) || 0) + ' đang học · ' + (Number(stats.review) || 0) + ' đang ôn tập · ' +
        mastered + ' đã ghi nhớ.';
    }
    renderDashboardPanels();
  }

  function renderDashboardPanels() {
    var accuracyEl = $('dashboardAccuracy');
    var weakEl = $('dashboardWeak');
    var activityEl = $('dashboardActivity');
    var loaded = !!(state.profile && state.bankLoaded);

    if (accuracyEl) {
      if (!loaded) {
        accuracyEl.innerHTML = '<p class="muted small-text">Đang tải…</p>';
      } else if (!state.history.loaded && !state.history.error) {
        accuracyEl.innerHTML = '<p class="muted small-text">Đang tải lịch sử gần đây…</p>';
      } else if (state.history.error && !(state.history.events && state.history.events.length)) {
        accuracyEl.innerHTML = '<p class="muted small-text">Chưa tải được lịch sử gần đây. Bấm “Làm mới” để thử lại.</p>';
      } else {
        var events = Array.isArray(state.history.events) ? state.history.events : [];
        var acc7 = computeAccuracy(events, 7);
        var acc30 = computeAccuracy(events, 30);
        var streak = computeStreak(events);
        var pct7 = acc7.pct == null ? '—' : acc7.pct + '%';
        var pct30 = acc30.pct == null ? '—' : acc30.pct + '%';
        accuracyEl.innerHTML = '<div class="accuracy-grid">' +
          '<div class="accuracy-item"><span class="accuracy-label">7 ngày</span><strong>' + escapeHtml(pct7) + '</strong>' +
            '<span class="accuracy-sub">' + acc7.correct + '/' + acc7.total + ' lượt đúng</span></div>' +
          '<div class="accuracy-item"><span class="accuracy-label">30 ngày</span><strong>' + escapeHtml(pct30) + '</strong>' +
            '<span class="accuracy-sub">' + acc30.correct + '/' + acc30.total + ' lượt đúng</span></div>' +
          '<div class="accuracy-item"><span class="accuracy-label">Chuỗi ngày</span><strong>' + streak + '</strong>' +
            '<span class="accuracy-sub">ngày có hoạt động</span></div>' +
        '</div>' +
        '<p class="muted small-text dash-footnote">Dựa trên tối đa ' + events.length + ' lượt làm gần nhất.</p>';
      }
    }

    if (weakEl) {
      if (!loaded) {
        weakEl.innerHTML = '<p class="muted small-text">Đang tải…</p>';
      } else {
        var weak = computeWeakSubjects(state.items);
        if (!weak.length) {
          weakEl.innerHTML = '<p class="muted small-text">Chưa có môn nào cần chú ý.</p>';
        } else {
          weakEl.innerHTML = '<div class="weak-list">' + weak.map(function (s) {
            var ratio = s.total ? Math.round((s.due / s.total) * 100) : 0;
            return '<button type="button" class="weak-row" data-dashboard-subject="' + escapeHtml(s.id) + '">' +
              '<span class="weak-top"><b>' + escapeHtml(s.name) + '</b><span>' + s.due + '/' + s.total + ' cần ôn</span></span>' +
              '<span class="weak-bar" aria-hidden="true"><span style="width:' + ratio + '%"></span></span>' +
              '<span class="weak-meta">' + s.wrongCount + ' lần sai · ' + s.mastered + ' câu đã ghi nhớ</span>' +
            '</button>';
          }).join('') + '</div>';
        }
      }
    }

    if (activityEl) {
      if (!loaded || (!state.history.loaded && !state.history.error)) {
        activityEl.innerHTML = '<p class="muted small-text">Đang tải…</p>';
      } else if (state.history.error && !(state.history.events && state.history.events.length)) {
        activityEl.innerHTML = '<p class="muted small-text">Chưa tải được hoạt động gần đây. Bấm “Làm mới” để thử lại.</p>';
      } else {
        var evs = Array.isArray(state.history.events) ? state.history.events : [];
        if (!evs.length) {
          activityEl.innerHTML = '<p class="muted small-text">Chưa có hoạt động làm bài hoặc ôn tập.</p>';
        } else {
          activityEl.innerHTML = '<div class="activity-list">' + evs.slice(0, 5).map(function (ev) {
            var where = [];
            if (ev.subject_name || ev.subject_id) where.push(ev.subject_name || ev.subject_id);
            if (ev.exam_title || ev.exam_id) where.push(ev.exam_title || ev.exam_id);
            var dotCls = ev.correct ? 'ok' : (ev.outcome === 'partial' ? 'partial' : 'bad');
            return '<div class="activity-row">' +
              '<span class="activity-dot ' + dotCls + '" aria-hidden="true"></span>' +
              '<div><div class="activity-title">' + escapeHtml(sourceLabel(ev.source) + ' · ' + outcomeLabel(ev.outcome)) + '</div>' +
              '<div class="activity-meta">' + (where.length ? escapeHtml(where.join(' · ')) + ' · ' : '') +
                escapeHtml(formatDate(ev.created_at)) + '</div></div>' +
            '</div>';
          }).join('') + '</div>';
        }
      }
    }
  }

  function renderBankCard(item) {
    var q = item.question;
    var wrongBadge = '<span class="badge wrong-count">Sai ' + (Number(item.wrong_count) || 0) + ' lần</span>';
    var statusBadge = '<span class="badge ' + stateBadgeClass(item) + '">' + escapeHtml(stateLabel(item)) + '</span>';
    var subjectBadge = '<span class="badge">' + escapeHtml(item.subject_name || item.subject_id || 'Khác') + '</span>';
    var examBadge = item.exam_title ? '<span class="badge">' + escapeHtml(item.exam_title) + '</span>' : '';
    var typeBadge = '<span class="badge">' + escapeHtml(typeLabel(item.question_type || (q && q.type))) + '</span>';
    var questionHtml = q && q.question ? q.question : '<span class="muted">(Không có nội dung câu hỏi)</span>';
    var correctValue = q ? correctAnswerOfClient(q) : item.correct_answer;
    var dueLine = item.status && item.status.is_new
      ? 'Chưa ôn SRS'
      : ('Hạn ôn: ' + formatDate(item.srs && item.srs.due_at) +
        ((item.status && item.status.due) ? ' · đã đến hạn' : ' · còn ' + Math.max(0, Number(item.status && item.status.due_in_days) || 0) + ' ngày'));
    var srsMeta = 'Ease ' + Number((item.srs && item.srs.ease_factor) || 2.5).toFixed(2) +
      ' · Khoảng cách ' + Number((item.srs && item.srs.interval_days) || 0).toFixed(2) + ' ngày' +
      ' · Lần lặp ' + (Number(item.srs && item.srs.repetitions) || 0) +
      ' · Lapses ' + (Number(item.srs && item.srs.lapses) || 0);
    var selectedLine = '';
    if (q && item.last_selected_answer !== null && item.last_selected_answer !== undefined) {
      selectedLine = '<div class="q-answer-line">Lần chọn gần nhất: ' + formatAnswerHtml(q, item.last_selected_answer) + '</div>';
    }
    var detailsHtml = '<details><summary>Xem đáp án, lịch sử &amp; lịch ôn</summary>' +
      '<div class="q-detail">' +
        renderStaticOptions(q, item.last_selected_answer) +
        '<div class="q-answer-line">Đáp án đúng: ' + formatAnswerHtml(q, correctValue) + '</div>' +
        selectedLine +
        '<div class="q-answer-line">' + escapeHtml(dueLine) + '</div>' +
        '<div class="q-answer-line">' + escapeHtml(srsMeta) + '</div>' +
      '</div></details>';

    return '<article class="q-card" data-question-key="' + escapeHtml(item.question_key) + '">' +
      '<div class="q-card-head">' + statusBadge + subjectBadge + examBadge + typeBadge + wrongBadge + '</div>' +
      '<div class="q-text">' + questionHtml + '</div>' +
      '<div class="q-meta">' +
        '<span>Sai gần nhất: ' + escapeHtml(formatDate(item.last_wrong_at)) + '</span>' +
        '<span>Làm gần nhất: ' + escapeHtml(formatDate(item.last_attempt_at)) + ' (' + escapeHtml(outcomeLabel(item.last_outcome)) + ')</span>' +
        '<span>' + escapeHtml(dueLine) + '</span>' +
      '</div>' +
      '<div class="q-card-actions">' +
        '<button type="button" class="btn primary small" data-action="practice-item" data-key="' + escapeHtml(item.question_key) + '">Luyện câu này ngay</button>' +
        '<span class="muted small-text">Đáp án được ẩn để bạn tự kiểm tra trước.</span>' +
      '</div>' +
      detailsHtml +
    '</article>';
  }

  function renderBank() {
    var list = $('bankList');
    var empty = $('bankEmpty');
    var count = $('bankCount');
    var searchClear = $('bankSearchClear');
    var searchValue = state.bankFilters.search || '';
    if (searchClear) searchClear.hidden = !searchValue;
    if (!list) return;
    if (!state.profile || !state.bankLoaded) {
      list.innerHTML = '';
      if (empty) empty.hidden = true;
      if (count) count.textContent = state.profile ? 'Đang tải ngân hàng câu sai…' : '';
      return;
    }
    var filtered = sortItems(filterItems(state.items, state.bankFilters), state.bankFilters.sort, false);
    var total = state.items.length;
    var hasFilter = !!(searchValue || state.bankFilters.subject_id || state.bankFilters.exam_id ||
      (state.bankFilters.status && state.bankFilters.status !== 'all'));
    if (count) {
      if (searchValue) {
        count.textContent = 'Tìm thấy ' + filtered.length + ' / ' + total + ' câu sai cho “' + searchValue.trim() + '”';
      } else if (filtered.length === total) {
        count.textContent = 'Hiển thị ' + filtered.length + ' câu sai';
      } else {
        count.textContent = 'Hiển thị ' + filtered.length + ' / ' + total + ' câu sai';
      }
      if (state.bankPartial && state.serverTotal) {
        count.textContent += ' · đã tải ' + total + '/' + state.serverTotal + ' câu';
      }
      if (state.bankFromCache) count.textContent += ' · dữ liệu lưu trên thiết bị';
    }
    var emptyTitle = $('bankEmptyTitle');
    var emptyText = $('bankEmptyText');
    var emptyReset = $('bankEmptyReset');
    if (empty) empty.hidden = filtered.length > 0;
    if (emptyReset) emptyReset.hidden = !hasFilter;
    if (!filtered.length) {
      if (emptyTitle) {
        emptyTitle.textContent = searchValue
          ? 'Không tìm thấy câu phù hợp'
          : (hasFilter ? 'Chưa có câu sai phù hợp bộ lọc' : 'Ngân hàng câu sai đang trống');
      }
      if (emptyText) {
        emptyText.textContent = searchValue
          ? 'Thử từ khóa ngắn hơn, bỏ dấu hoặc xóa bộ lọc để xem toàn bộ ngân hàng.'
          : (hasFilter
            ? 'Hãy đổi môn/đề/trạng thái hoặc xóa bộ lọc để xem các câu khác.'
            : 'Hãy làm một đề và nộp bài để câu sai được tự động lưu vào ngân hàng.');
      }
      list.innerHTML = '';
      return;
    }
    list.innerHTML = filtered.map(renderBankCard).join('');
  }

  function renderFacetsAndFilters() {
    populateFacetSelects();
    renderManualPoolInfo();
    renderSrsPoolInfo();
  }

  // ---------------- Lưu cache & cập nhật item ----------------
  function persistBankCache() {
    if (!state.profile) return Promise.resolve();
    var record = {
      student_token: state.profile.student_token,
      student_name: state.profile.student_name,
      student_class: state.profile.student_class,
      items: state.items,
      stats: state.stats,
      facets: state.facets,
      server_stats: state.serverStats,
      server_facets: state.serverFacets,
      server_total: state.serverTotal,
      bank_partial: state.bankPartial,
      cached_at: Date.now()
    };
    return putStore(STORE_BANK, record);
  }

  function findItemByKey(key) {
    for (var i = 0; i < state.items.length; i += 1) {
      if (state.items[i].question_key === key) return state.items[i];
    }
    return null;
  }

  function syncSessionItemRefs(questionKey, item) {
    ['manualSession', 'srsSession'].forEach(function (name) {
      var session = state[name];
      if (!session || !Array.isArray(session.items)) return;
      for (var i = 0; i < session.items.length; i += 1) {
        if (session.items[i].question_key === questionKey) session.items[i] = item;
      }
    });
  }

  function refreshAfterBankMutation() {
    recomputeDerived();
    persistBankCache();
    renderStats();
    renderFacetsAndFilters();
    renderBank();
  }

  function statusSnapshot(item) {
    var st = srsStatusClient(item, Date.now());
    return {
      due: st.due,
      overdue: st.overdue,
      is_new: st.is_new,
      state: item && item.srs && item.srs.state ? item.srs.state : 'new'
    };
  }

  function adjustServerStats(oldSnap, newItem) {
    if (!state.bankPartial || !state.serverStats || !oldSnap) return;
    var next = statusSnapshot(newItem);
    var stats = state.serverStats;
    ['due', 'overdue', 'is_new'].forEach(function (key) {
      var statKey = key === 'is_new' ? 'new' : key;
      if (oldSnap[key] !== next[key]) stats[statKey] = (Number(stats[statKey]) || 0) + (next[key] ? 1 : 0) - (oldSnap[key] ? 1 : 0);
    });
    ['learning', 'review', 'mastered'].forEach(function (key) {
      if (oldSnap.state === key && next.state !== key) stats[key] = Math.max(0, (Number(stats[key]) || 0) - 1);
      if (oldSnap.state !== key && next.state === key) stats[key] = (Number(stats[key]) || 0) + 1;
    });
  }

  function replaceBankItem(questionKey, newItem) {
    if (!newItem) return;
    var idx = -1;
    for (var i = 0; i < state.items.length; i += 1) {
      if (state.items[i].question_key === questionKey) { idx = i; break; }
    }
    var oldSnap = idx >= 0 ? statusSnapshot(state.items[idx]) : null;
    if (idx >= 0) state.items[idx] = newItem;
    else state.items.push(newItem);
    ensureItemStatus(newItem);
    if (idx >= 0) adjustServerStats(oldSnap, newItem);
    syncSessionItemRefs(questionKey, newItem);
    refreshAfterBankMutation();
  }

  function applyLocalAttempt(questionKey, mode, grading, requestedRating, nowMs) {
    var item = findItemByKey(questionKey);
    if (!item) return { item: null, srsResult: null };
    var oldSnap = statusSnapshot(item);
    var now = Number.isFinite(nowMs) ? nowMs : Date.now();
    var nowIso = new Date(now).toISOString();
    item.last_selected_answer = grading.answer;
    item.last_attempt_at = nowIso;
    item.last_outcome = grading.outcome;
    if (!grading.correct) {
      item.wrong_count = (Number(item.wrong_count) || 0) + 1;
      item.last_wrong_at = nowIso;
      if (!item.first_wrong_at) item.first_wrong_at = nowIso;
    }
    var srsResult = null;
    if (mode === 'srs') {
      srsResult = applySm2Client(item.srs || {}, requestedRating, grading.correct, now);
      item.srs = Object.assign({}, item.srs || {}, {
        ease_factor: srsResult.ease_factor,
        interval_days: srsResult.interval_days,
        repetitions: srsResult.repetitions,
        lapses: srsResult.lapses,
        state: srsResult.state,
        due_at: srsResult.due_at,
        last_reviewed_at: nowIso
      });
    }
    ensureItemStatus(item);
    adjustServerStats(oldSnap, item);
    syncSessionItemRefs(questionKey, item);
    refreshAfterBankMutation();
    return { item: item, srsResult: srsResult };
  }

  // ---------------- Chọn câu cho phiên ôn ----------------
  function getManualPool() {
    var f = state.manualFilters || {};
    var filtered = (state.items || []).filter(function (item) {
      if (f.subject_id && item.subject_id !== f.subject_id) return false;
      if (f.exam_id && item.exam_id !== f.exam_id) return false;
      return true;
    });
    return sortItems(filtered, f.sort, true);
  }

  function getSrsPool() {
    var includeDueEl = $('srsIncludeDue');
    var includeNewEl = $('srsIncludeNew');
    var includeDue = includeDueEl ? !!includeDueEl.checked : true;
    var includeNew = includeNewEl ? !!includeNewEl.checked : true;
    var now = Date.now();
    var pool = (state.items || []).filter(function (item) {
      var st = srsStatusClient(item, now);
      if (st.is_new) return includeNew;
      return includeDue && st.due;
    });
    return pool.sort(function (a, b) {
      return String((a.srs && a.srs.due_at) || '').localeCompare(String((b.srs && b.srs.due_at) || '')) ||
        String(a.question_key).localeCompare(String(b.question_key));
    });
  }

  function renderManualPoolInfo() {
    var el = $('manualPoolInfo');
    if (!el) return;
    if (!state.profile || !state.bankLoaded) {
      el.textContent = state.profile ? 'Đang tải ngân hàng câu sai…' : '';
      return;
    }
    var pool = getManualPool();
    el.textContent = pool.length
      ? 'Có ' + pool.length + ' câu phù hợp trong ngân hàng câu sai. Phiên ôn thủ công không làm thay đổi lịch SRS.'
      : 'Chưa có câu sai phù hợp với bộ lọc. Hãy đổi môn/đề hoặc nộp thêm bài để lưu câu sai.';
  }

  function renderSrsPoolInfo() {
    var el = $('srsPoolInfo');
    if (!el) return;
    if (!state.profile || !state.bankLoaded) {
      el.textContent = state.profile ? 'Đang tải ngân hàng câu sai…' : '';
      return;
    }
    var now = Date.now();
    var dueCount = 0;
    var newCount = 0;
    (state.items || []).forEach(function (item) {
      var st = srsStatusClient(item, now);
      if (st.is_new) newCount += 1;
      else if (st.due) dueCount += 1;
    });
    var pool = getSrsPool();
    el.textContent = 'Đến hạn/quá hạn (câu cũ): ' + dueCount + ' · Câu mới: ' + newCount +
      ' · Sẽ chọn tối đa: ' + (pool.length ? pool.length : 0) + ' câu theo thứ tự hạn ôn gần nhất.';
  }

  function setSetupBusy(mode, busy) {
    var btn = $(mode === 'manual' ? 'startManual' : 'startSrs');
    if (!btn) return;
    btn.disabled = !!busy;
    if (mode === 'manual') btn.textContent = busy ? 'Đang tạo phiên…' : 'Bắt đầu phiên ôn thủ công';
    else btn.textContent = busy ? 'Đang tạo phiên…' : 'Bắt đầu ôn theo lịch';
  }

  function createRemoteSession(mode, filters, totalQuestions) {
    if (navigator.onLine === false || !state.profile) return Promise.resolve(null);
    return apiWithStudent(API.sessions, {
      method: 'POST',
      body: JSON.stringify({ mode: mode, total_questions: totalQuestions, filters: filters })
    }).then(function (res) {
      if (res.ok && res.data && res.data.session && res.data.session.id) return res.data.session.id;
      return null;
    }).catch(function () { return null; });
  }

  function completeRemoteSession(session) {
    if (!session || !session.sessionId || !state.profile) return Promise.resolve();
    var profile = state.profile;
    return apiWithStudent(API.sessions, {
      method: 'POST',
      body: JSON.stringify({ action: 'complete', session_id: session.sessionId })
    }, profile).then(function () {
      state.history.loaded = false;
    }).catch(function () {});
  }

  function makeSession(mode, items, filters, sessionId) {
    return {
      mode: mode,
      items: items,
      index: 0,
      results: [],
      sessionId: sessionId || null,
      startedAt: Date.now(),
      questionStartedAt: Date.now(),
      finishedAt: null,
      phase: 'answering',
      currentAnswer: null,
      currentGrading: null,
      currentSrsResult: null,
      currentEventId: null,
      currentQueued: false,
      error: '',
      ratingBusy: false
    };
  }

  function startManualSession() {
    if (!state.profile || !state.bankLoaded) return;
    if (state.manualSession) return;
    var pool = getManualPool();
    if (!pool.length) {
      setNote('Không có câu phù hợp để bắt đầu phiên ôn thủ công. Hãy đổi bộ lọc hoặc làm thêm đề.', 'warn');
      return;
    }
    var countVal = $('manualCount') ? $('manualCount').value : '10';
    var limit = countVal === 'all' ? pool.length : Math.min(parseInt(countVal, 10) || 10, pool.length);
    var selected = pool.slice(0, limit);
    var filters = {
      subject_id: state.manualFilters.subject_id || '',
      exam_id: state.manualFilters.exam_id || '',
      count: countVal,
      sort: state.manualFilters.sort || 'wrong_count'
    };
    setSetupBusy('manual', true);
    createRemoteSession('manual', filters, selected.length).then(function (sessionId) {
      setSetupBusy('manual', false);
      if (!state.profile) return;
      state.manualSession = makeSession('manual', selected, filters, sessionId);
      var setup = $('manualSetup');
      if (setup) setup.hidden = true;
      setNote('', '');
      saveSession('manual');
      renderSession('manual');
    });
  }

  function startSrsSession() {
    if (!state.profile || !state.bankLoaded) return;
    if (state.srsSession) return;
    var pool = getSrsPool();
    if (!pool.length) {
      setNote('Không có câu đến hạn hoặc câu mới theo lựa chọn hiện tại. Hãy bật thêm lựa chọn hoặc chờ đến hạn ôn.', 'warn');
      return;
    }
    var countVal = $('srsCount') ? $('srsCount').value : '10';
    var limit = countVal === 'all' ? pool.length : Math.min(parseInt(countVal, 10) || 10, pool.length);
    var selected = pool.slice(0, limit);
    var filters = {
      include_due: !!($('srsIncludeDue') && $('srsIncludeDue').checked),
      include_new: !!($('srsIncludeNew') && $('srsIncludeNew').checked),
      count: countVal
    };
    setSetupBusy('srs', true);
    createRemoteSession('srs', filters, selected.length).then(function (sessionId) {
      setSetupBusy('srs', false);
      if (!state.profile) return;
      state.srsSession = makeSession('srs', selected, filters, sessionId);
      var setup = $('srsSetup');
      if (setup) setup.hidden = true;
      setNote('', '');
      saveSession('srs');
      renderSession('srs');
    });
  }

  function startSinglePractice(questionKey) {
    var item = findItemByKey(questionKey);
    if (!item || !state.profile) return;
    switchTab('manual');
    setSetupBusy('manual', true);
    createRemoteSession('manual', { question_key: questionKey, count: 1, sort: 'recent' }, 1).then(function (sessionId) {
      setSetupBusy('manual', false);
      state.manualSession = makeSession('manual', [item], { question_key: questionKey, count: 1, sort: 'recent' }, sessionId);
      var setup = $('manualSetup');
      if (setup) setup.hidden = true;
      setNote('', '');
      saveSession('manual');
      renderSession('manual');
    });
  }

  // ---------------- Gửi kết quả ôn tập & hàng đợi ngoại tuyến ----------------
  function enqueueOutbox(profile, payload, message) {
    if (!profile || !payload || !payload.event_id) return Promise.resolve(null);
    var entry = {
      event_id: payload.event_id,
      student_token: profile.student_token,
      student_name: profile.student_name,
      student_class: profile.student_class,
      payload: payload,
      created_at: Date.now(),
      attempts: 0,
      last_error: message || ''
    };
    return putStore(STORE_OUTBOX, entry).then(function () {
      updatePendingUI();
      return entry;
    });
  }

  function postReviewWithAuthRetry(payload, profile) {
    var sent = cloneJson(payload) || payload;
    sent.event_id = sent.event_id || uuid();
    var registerRetried = false;
    var sessionRetried = false;
    var attempt = 0;

    function run() {
      if (attempt >= 5) {
        return Promise.resolve({
          ok: false, status: 0, code: 'RETRY_LIMIT',
          message: 'Không gửi được kết quả sau nhiều lần thử.', network: true, sentPayload: sent
        });
      }
      attempt += 1;
      return apiFetch(API.review, { method: 'POST', body: JSON.stringify(sent) }, profile.student_token)
        .then(function (res) {
          if (res.network) return Object.assign({}, res, { sentPayload: sent });
          if (res.status === 401 && res.code === 'STUDENT_NOT_REGISTERED' && !registerRetried) {
            registerRetried = true;
            return registerProfile(profile, { silent: true }).then(run);
          }
          if (res.status === 404 && res.code === 'SESSION_NOT_FOUND' && sent.session_id && !sessionRetried) {
            sessionRetried = true;
            delete sent.session_id;
            return run();
          }
          return Object.assign({}, res, { sentPayload: sent });
        });
    }
    return run();
  }

  function sendReview(payload, profile) {
    if (!profile) return Promise.resolve({ ok: false, queued: false, message: 'Chưa chọn hồ sơ học sinh.' });
    return postReviewWithAuthRetry(payload, profile).then(function (res) {
      if (res.ok && res.data && res.data.ok) return { ok: true, data: res.data };
      if (res.network || res.status === 0 || res.status === 429 || res.status >= 500) {
        return enqueueOutbox(profile, res.sentPayload || payload, res.message).then(function () {
          return { ok: false, queued: true, message: res.message || 'Đã lưu câu trả lời để đồng bộ sau.' };
        });
      }
      return {
        ok: false,
        queued: false,
        status: res.status,
        code: res.code,
        message: res.message || 'Không ghi nhận được câu trả lời.'
      };
    });
  }

  function pushSessionResult(session, entry) {
    session.results.push(entry);
  }

  function submitManualCheck(session) {
    var item = session.items[session.index];
    var q = item.question;
    var answer = session.currentAnswer;
    var localGrading = gradeClient(q, answer);
    var eventId = uuid();
    session.currentEventId = eventId;
    session.phase = 'checking';
    session.error = '';
    renderSession('manual');

    var payload = {
      mode: 'manual',
      question_key: item.question_key,
      answer: answer,
      event_id: eventId,
      duration_ms: Math.min(3600000, Math.max(0, Date.now() - session.questionStartedAt))
    };
    if (session.sessionId) payload.session_id = session.sessionId;

    sendReview(payload, state.profile).then(function (result) {
      if (state.manualSession !== session) return;
      if (result.ok) {
        var data = result.data;
        var grading = {
          answer: data.grading ? data.grading.answer : localGrading.answer,
          ratio: data.grading ? data.grading.ratio : localGrading.ratio,
          correct: !!(data.grading && data.grading.correct),
          outcome: data.grading ? data.grading.outcome : localGrading.outcome
        };
        if (data.question) replaceBankItem(item.question_key, data.question);
        session.currentGrading = grading;
        session.currentAnswer = grading.answer;
        session.currentQueued = false;
        session.phase = 'feedback';
        pushSessionResult(session, {
          question_key: item.question_key,
          item: data.question || findItemByKey(item.question_key) || item,
          correct: grading.correct,
          outcome: grading.outcome,
          requested_rating: null,
          effective_rating: null,
          queued: false
        });
        renderSession('manual');
        return;
      }
      if (result.queued) {
        var localResult = applyLocalAttempt(item.question_key, 'manual', localGrading, null, Date.now());
        session.currentGrading = localGrading;
        session.currentQueued = true;
        session.phase = 'feedback';
        pushSessionResult(session, {
          question_key: item.question_key,
          item: localResult.item || item,
          correct: localGrading.correct,
          outcome: localGrading.outcome,
          requested_rating: null,
          effective_rating: null,
          queued: true
        });
        renderSession('manual');
        updatePendingUI();
        return;
      }
      session.phase = 'answering';
      session.error = result.message || 'Không ghi nhận được câu trả lời.';
      renderSession('manual');
    });
  }

  function submitSrsRating(session, rating) {
    if (!session || session.phase !== 'rating' || session.ratingBusy) return;
    session.ratingBusy = true;
    var item = session.items[session.index];
    var q = item.question;
    var answer = session.currentAnswer;
    var localGrading = session.currentGrading || gradeClient(q, answer);
    var eventId = uuid();
    session.currentEventId = eventId;
    session.error = '';
    session.phase = 'submitting';
    renderSession('srs');

    var payload = {
      mode: 'srs',
      question_key: item.question_key,
      answer: answer,
      rating: rating,
      event_id: eventId,
      duration_ms: Math.min(3600000, Math.max(0, Date.now() - session.questionStartedAt))
    };
    if (session.sessionId) payload.session_id = session.sessionId;

    sendReview(payload, state.profile).then(function (result) {
      if (state.srsSession !== session) return;
      session.ratingBusy = false;
      if (result.ok) {
        var data = result.data;
        var grading = {
          answer: data.grading ? data.grading.answer : localGrading.answer,
          ratio: data.grading ? data.grading.ratio : localGrading.ratio,
          correct: !!(data.grading && data.grading.correct),
          outcome: data.grading ? data.grading.outcome : localGrading.outcome
        };
        if (data.question) replaceBankItem(item.question_key, data.question);
        session.currentGrading = grading;
        session.currentAnswer = grading.answer;
        session.currentSrsResult = data.srs || null;
        session.currentQueued = false;
        session.phase = 'feedback';
        pushSessionResult(session, {
          question_key: item.question_key,
          item: data.question || findItemByKey(item.question_key) || item,
          correct: grading.correct,
          outcome: grading.outcome,
          requested_rating: data.srs ? data.srs.requested_rating : null,
          effective_rating: data.srs ? data.srs.effective_rating : null,
          queued: false
        });
        renderSession('srs');
        return;
      }
      if (result.queued) {
        var localResult = applyLocalAttempt(item.question_key, 'srs', localGrading, rating, Date.now());
        session.currentGrading = localGrading;
        session.currentSrsResult = localResult.srsResult;
        session.currentQueued = true;
        session.phase = 'feedback';
        pushSessionResult(session, {
          question_key: item.question_key,
          item: localResult.item || item,
          correct: localGrading.correct,
          outcome: localGrading.outcome,
          requested_rating: rating,
          effective_rating: localResult.srsResult ? localResult.srsResult.effective_rating : rating,
          queued: true
        });
        renderSession('srs');
        updatePendingUI();
        return;
      }
      session.phase = 'rating';
      session.error = result.message || 'Không lưu được mức đánh giá.';
      renderSession('srs');
    });
  }

  function nextSessionQuestion(mode) {
    var session = state[mode === 'manual' ? 'manualSession' : 'srsSession'];
    if (!session || session.phase !== 'feedback') return;
    session.index += 1;
    session.currentAnswer = null;
    session.currentGrading = null;
    session.currentSrsResult = null;
    session.currentEventId = null;
    session.currentQueued = false;
    session.error = '';
    session.ratingBusy = false;
    session.questionStartedAt = Date.now();
    if (session.index >= session.items.length) {
      session.phase = 'summary';
      session.finishedAt = Date.now();
      deleteSavedSession(mode, state.profile);
      completeRemoteSession(session);
    } else {
      session.phase = 'answering';
      saveSession(mode);
    }
    renderSession(mode);
  }

  function closeSession(mode) {
    var key = mode === 'manual' ? 'manualSession' : 'srsSession';
    var session = state[key];
    if (!session) return;
    if (session.phase !== 'summary') {
      var ok = true;
      try { ok = window.confirm('Hủy phiên ôn tập đang làm? Các câu đã trả lời vẫn được lưu vào lịch sử.'); } catch (error) { ok = true; }
      if (!ok) return;
      if (session.sessionId) completeRemoteSession(session);
    }
    deleteSavedSession(mode, state.profile);
    state[key] = null;
    var slot = $(mode === 'manual' ? 'manualSession' : 'srsSession');
    if (slot) slot.innerHTML = '';
    var setup = $(mode === 'manual' ? 'manualSetup' : 'srsSetup');
    if (setup) setup.hidden = false;
    renderManualPoolInfo();
    renderSrsPoolInfo();
  }

  // ---------------- Giao diện phiên ôn ----------------
  function renderAnswerInputs(q) {
    if (!q) return '';
    if (q.type === 'single') {
      return '<ul class="option-list">' + (q.options || []).map(function (opt, i) {
        return '<li><label class="option-row">' +
          '<input type="radio" name="single-answer" value="' + i + '">' +
          '<span class="opt-letter">' + letterOf(i) + '</span>' +
          '<span class="opt-body">' + opt + '</span>' +
        '</label></li>';
      }).join('') + '</ul>';
    }
    if (q.type === 'multi') {
      return '<ul class="option-list">' + (q.options || []).map(function (opt, i) {
        return '<li><label class="option-row">' +
          '<input type="checkbox" name="multi-answer" value="' + i + '">' +
          '<span class="opt-letter">' + letterOf(i) + '</span>' +
          '<span class="opt-body">' + opt + '</span>' +
        '</label></li>';
      }).join('') + '</ul>';
    }
    if (q.type === 'truefalse') {
      var statements = Array.isArray(q.options) ? q.options : [];
      return '<ul class="option-list">' + statements.map(function (opt, i) {
        return '<li class="option-row tf-row">' +
          '<span class="opt-letter">' + (i + 1) + '</span>' +
          '<span class="opt-body">' + opt + '</span>' +
          '<span class="tf-choices">' +
            '<label><input type="radio" name="tf-' + i + '" value="true"> Đúng</label>' +
            '<label><input type="radio" name="tf-' + i + '" value="false"> Sai</label>' +
          '</span></li>';
      }).join('') + '</ul>';
    }
    if (q.type === 'shortanswer') {
      return '<div class="field short-input"><label for="short-answer-input">Câu trả lời ngắn (số hoặc biểu thức số)</label>' +
        '<input id="short-answer-input" type="text" name="short-answer" maxlength="50" autocomplete="off" inputmode="decimal" placeholder="Nhập đáp án…"></div>';
    }
    return '<p class="muted">Loại câu hỏi này chưa hỗ trợ ôn tập trực tiếp.</p>';
  }

  function renderFeedbackBlock(session, mode) {
    var item = session.items[session.index];
    var q = item.question;
    var grading = session.currentGrading;
    if (!grading) return '';
    var ratio = Number(grading.ratio) || 0;
    var cls = grading.correct ? 'ok' : (ratio > 0 ? 'partial' : 'bad');
    var title = grading.correct ? 'Chính xác!' : (grading.outcome === 'unanswered' ? 'Chưa trả lời' : (ratio > 0 ? 'Đúng một phần' : 'Chưa đúng'));
    var correctValue = q ? correctAnswerOfClient(q) : item.correct_answer;
    var html = '<div class="feedback ' + cls + '">' +
      '<div class="feedback-title">' + escapeHtml(title) + ' · ' + Math.round(ratio * 100) + '%</div>' +
      '<div class="answer-line">Câu trả lời của bạn: ' + formatAnswerHtml(q, session.currentAnswer) + '</div>' +
      '<div class="answer-line">Đáp án đúng: ' + formatAnswerHtml(q, correctValue) + '</div>';
    if (mode === 'srs') {
      if (session.phase === 'rating') {
        if (!grading.correct) {
          html += '<p>Bạn trả lời chưa đúng nên lịch ôn sẽ luôn được tính là <b>Again</b> dù chọn mức nào.</p>';
        }
        html += '<div class="rating-row">' +
          '<span class="muted small-text">Tự đánh giá sau khi xem đáp án:</span>' +
          '<button type="button" class="btn rating-again" data-action="rate" data-rating="again">Again</button>' +
          '<button type="button" class="btn rating-hard" data-action="rate" data-rating="hard">Hard</button>' +
          '<button type="button" class="btn rating-good" data-action="rate" data-rating="good">Good</button>' +
        '</div>';
      } else if (session.phase === 'submitting') {
        html += '<p class="muted">Đang lưu lịch ôn tập…</p>';
      } else if (session.phase === 'feedback' && session.currentSrsResult) {
        var srs = session.currentSrsResult;
        var effective = String(srs.effective_rating || '').toLowerCase();
        var effLabel = effective === 'again' ? 'Again' : (effective === 'hard' ? 'Hard' : 'Good');
        var requested = String(srs.requested_rating || effective).toLowerCase();
        var downgraded = requested !== effective;
        var interval = Number(srs.interval_days) || 0;
        var intervalText = effective === 'again'
          ? '10 phút'
          : (interval >= 1 ? interval + ' ngày' : Math.round(interval * 24) + ' giờ');
        html += '<div class="schedule-line"><b>Đã xếp lịch: ' + escapeHtml(effLabel) + '</b>' +
          (downgraded ? ' (bạn chọn ' + escapeHtml(ratingLabel(requested)) + ' nhưng câu sai nên tính Again)' : '') +
          ' · Khoảng cách: ' + escapeHtml(intervalText) +
          ' · Hạn ôn: ' + escapeHtml(formatDate(srs.due_at)) +
          ' · Trạng thái: ' + escapeHtml(srs.state === 'mastered' ? 'Đã ghi nhớ' : (srs.state === 'review' ? 'Đang ôn tập' : 'Đang học')) +
          ' · Lần lặp: ' + (Number(srs.repetitions) || 0) +
          '</div>';
      }
    }
    if (session.currentQueued) {
      html += '<p class="muted">Chưa có mạng — câu trả lời đã lưu trên thiết bị và sẽ tự đồng bộ khi có mạng.</p>';
    }
    html += '</div>';
    return html;
  }

  function wrongResultsOfSession(session) {
    var seen = new Set();
    var items = [];
    ((session && session.results) || []).forEach(function (r) {
      if (!r || r.correct || !r.item || !r.question_key) return;
      if (seen.has(r.question_key)) return;
      seen.add(r.question_key);
      items.push(r.item);
    });
    return items;
  }

  function startRetryWrongSession(mode, session) {
    var wrongItems = wrongResultsOfSession(session);
    if (!wrongItems.length || !state.profile) return;
    var token = state.profile.student_token;
    deleteSavedSession(mode, state.profile);
    var oldKey = mode === 'srs' ? 'srsSession' : 'manualSession';
    state[oldKey] = null;
    switchTab('manual');
    setSetupBusy('manual', true);
    var filters = { retry: true, count: wrongItems.length, sort: 'recent' };
    createRemoteSession('manual', filters, wrongItems.length).then(function (sessionId) {
      setSetupBusy('manual', false);
      if (!state.profile || state.profile.student_token !== token) return;
      state.manualSession = makeSession('manual', wrongItems, filters, sessionId);
      var setup = $('manualSetup');
      if (setup) setup.hidden = true;
      setNote('Đang ôn lại ' + wrongItems.length + ' câu sai từ phiên trước.', 'ok');
      saveSession('manual');
      renderSession('manual');
    });
  }

  function renderSession(mode) {
    var session = state[mode === 'manual' ? 'manualSession' : 'srsSession'];
    var slot = $(mode === 'manual' ? 'manualSession' : 'srsSession');
    if (!slot) return;
    if (!session) {
      slot.innerHTML = '';
      return;
    }
    var modeLabel = mode === 'manual' ? 'Ôn thủ công' : 'Ôn theo lịch SRS';
    if (session.phase === 'summary') {
      deleteSavedSession(mode, state.profile);
      var total = session.items.length;
      var answeredCount = session.results.length;
      var correctCount = session.results.filter(function (r) { return r.correct; }).length;
      var wrongCount = answeredCount - correctCount;
      var queuedCount = session.results.filter(function (r) { return r.queued; }).length;
      var accuracy = answeredCount ? Math.round((correctCount / answeredCount) * 100) : 0;
      var wrongItems = wrongResultsOfSession(session);
      var durationMs = Math.max(0, (session.finishedAt || Date.now()) - (session.startedAt || Date.now()));
      var durationMin = Math.max(1, Math.round(durationMs / 60000));
      var wrongHtml = '';
      if (wrongItems.length) {
        wrongHtml = '<div class="summary-wrong">' +
          '<h3>Câu cần ôn lại (' + wrongItems.length + ')</h3>' +
          '<ul class="summary-wrong-list">' + wrongItems.map(function (item) {
            var q = item.question || {};
            var snippet = stripHtml(q.question || '').slice(0, 160);
            if ((q.question || '').length > 160) snippet += '…';
            return '<li><span class="badge overdue">' + escapeHtml(stateLabel(item)) + '</span>' +
              '<span class="summary-wrong-text">' + escapeHtml(snippet || '(Không có nội dung câu hỏi)') + '</span>' +
              '<span class="muted small-text">' + escapeHtml(item.exam_title || item.subject_name || '') + '</span></li>';
          }).join('') + '</ul></div>';
      }
      slot.innerHTML = '<div class="session-card summary-box">' +
        '<div class="session-top"><div class="session-badges"><span class="badge review">' + escapeHtml(modeLabel) + '</span>' +
        '<span class="badge mastered">Hoàn thành</span></div></div>' +
        '<div class="big">' + correctCount + ' / ' + total + ' câu đúng</div>' +
        '<div class="summary-accuracy">Độ chính xác: <b>' + accuracy + '%</b> · Thời gian: <b>' + durationMin + ' phút</b></div>' +
        '<div class="summary-stats">' +
          '<span class="badge mastered">Đúng: ' + correctCount + '</span>' +
          '<span class="badge overdue">Chưa đúng: ' + wrongCount + '</span>' +
          '<span class="badge">Đã làm: ' + answeredCount + ' / ' + total + '</span>' +
          (queuedCount ? '<span class="badge due">Chờ đồng bộ: ' + queuedCount + '</span>' : '') +
        '</div>' +
        wrongHtml +
        '<p class="muted small-text">' + (mode === 'manual'
          ? 'Kết quả phiên thủ công đã được ghi vào lịch sử; lịch SRS không thay đổi.'
          : 'Lịch SRS đã được cập nhật theo các mức Again / Hard / Good bạn chọn.') + '</p>' +
        '<div class="form-actions summary-actions">' +
          (wrongItems.length
            ? '<button type="button" class="btn primary" data-action="retry-wrong">Ôn lại ' + wrongItems.length + ' câu sai</button>'
            : '') +
          '<button type="button" class="btn ghost" data-action="close-session">Đóng phiên &amp; chọn phiên khác</button>' +
        '</div>' +
      '</div>';
      return;
    }

    var item = session.items[session.index];
    if (!item) {
      session.phase = 'summary';
      renderSession(mode);
      return;
    }
    var q = item.question;
    var isAnswering = session.phase === 'answering';
    var isChecking = session.phase === 'checking';
    var showStatic = !isAnswering && !isChecking;
    var top = '<div class="session-top">' +
      '<div class="session-progress">' + escapeHtml(modeLabel) + ' · Câu ' + (session.index + 1) + ' / ' + session.items.length + '</div>' +
      '<div class="session-badges">' +
        '<span class="badge ' + stateBadgeClass(item) + '">' + escapeHtml(stateLabel(item)) + '</span>' +
        '<span class="badge wrong-count">Sai ' + (Number(item.wrong_count) || 0) + ' lần</span>' +
      '</div>' +
      '<button type="button" class="btn ghost small" data-action="cancel-session">Hủy phiên</button>' +
    '</div>';

    var meta = '<div class="q-meta"><span>' + escapeHtml(item.subject_name || item.subject_id || 'Khác') + '</span>' +
      (item.exam_title ? '<span>' + escapeHtml(item.exam_title) + '</span>' : '') +
      '<span>' + escapeHtml(typeLabel(item.question_type || (q && q.type))) + '</span></div>';
    var questionHtml = '<div class="question-box">' +
      '<div class="q-text">' + (q && q.question ? q.question : '<span class="muted">(Không có nội dung câu hỏi)</span>') + '</div>' +
      meta;
    if (isAnswering) {
      questionHtml += '<form class="answer-form" data-session-form="' + mode + '" novalidate>' +
        '<div class="answer-area">' + renderAnswerInputs(q) + '</div>' +
        '<p class="form-note session-error" role="alert" id="session-error-' + mode + '">' + escapeHtml(session.error || '') + '</p>' +
        '<div class="form-actions" style="margin-top:12px">' +
          '<button type="submit" class="btn primary" id="session-check-btn">' +
            (mode === 'manual' ? 'Kiểm tra đáp án' : 'Kiểm tra &amp; xem đánh giá') +
          '</button>' +
        '</div>' +
      '</form>';
    } else if (isChecking) {
      questionHtml += '<p class="muted" style="margin-top:12px">Đang chấm và lưu câu trả lời…</p>';
    } else {
      questionHtml += '<div class="answer-area">' + renderStaticOptions(q, session.currentAnswer) + '</div>';
      questionHtml += renderFeedbackBlock(session, mode);
      if (session.phase === 'feedback') {
        questionHtml += '<div class="form-actions" style="margin-top:12px">' +
          '<button type="button" class="btn primary" data-action="next-question">' +
            (session.index + 1 >= session.items.length ? 'Xem kết quả phiên' : 'Câu tiếp theo') +
          '</button>' +
        '</div>';
      }
    }
    questionHtml += '</div>';
    slot.innerHTML = '<div class="session-card">' + top + questionHtml + '</div>';

    if (isAnswering && session.error) {
      var errEl = $('session-error-' + mode);
      if (errEl) errEl.textContent = session.error;
    }
    saveSession(mode);
  }

  function showSessionError(mode, message) {
    var el = $('session-error-' + mode);
    if (el) el.textContent = message || '';
  }

  function handleSessionSubmit(mode, event) {
    event.preventDefault();
    var session = state[mode === 'manual' ? 'manualSession' : 'srsSession'];
    if (!session || session.phase !== 'answering') return;
    var item = session.items[session.index];
    var q = item && item.question;
    if (!q) return;
    var raw;
    if (q.type === 'single') {
      var single = event.target.querySelector('input[name="single-answer"]:checked');
      if (!single) { showSessionError(mode, 'Vui lòng chọn một đáp án.'); return; }
      raw = Number(single.value);
    } else if (q.type === 'multi') {
      var checked = event.target.querySelectorAll('input[name="multi-answer"]:checked');
      if (!checked.length) { showSessionError(mode, 'Vui lòng chọn ít nhất một đáp án.'); return; }
      raw = Array.prototype.map.call(checked, function (el) { return Number(el.value); });
    } else if (q.type === 'truefalse') {
      var statements = Array.isArray(q.options) ? q.options.length : 0;
      var arr = [];
      var any = false;
      for (var i = 0; i < statements; i += 1) {
        var picked = event.target.querySelector('input[name="tf-' + i + '"]:checked');
        if (picked) {
          var boolVal = picked.value === 'true';
          arr.push(boolVal);
          any = true;
        } else {
          arr.push(null);
        }
      }
      if (!any) { showSessionError(mode, 'Vui lòng chọn Đúng hoặc Sai cho ít nhất một ý.'); return; }
      raw = arr;
    } else if (q.type === 'shortanswer') {
      var input = event.target.querySelector('input[name="short-answer"]');
      raw = input ? input.value : '';
    } else {
      showSessionError(mode, 'Loại câu hỏi này chưa hỗ trợ ôn tập trực tiếp.');
      return;
    }
    var answer;
    try {
      answer = normalizeAnswerClient(q, raw);
    } catch (error) {
      showSessionError(mode, error && error.message ? error.message : 'Câu trả lời không hợp lệ.');
      return;
    }
    session.error = '';
    session.currentAnswer = answer;
    if (mode === 'manual') {
      submitManualCheck(session);
    } else {
      session.currentGrading = gradeClient(q, answer);
      session.currentSrsResult = null;
      session.currentQueued = false;
      session.phase = 'rating';
      renderSession('srs');
    }
  }

  function handleSessionClick(mode, event) {
    var target = event.target && event.target.closest ? event.target.closest('[data-action]') : null;
    if (!target) return;
    var action = target.getAttribute('data-action');
    var session = state[mode === 'manual' ? 'manualSession' : 'srsSession'];
    if (!session) return;
    if (action === 'cancel-session') {
      closeSession(mode);
    } else if (action === 'close-session') {
      closeSession(mode);
    } else if (action === 'next-question') {
      nextSessionQuestion(mode);
    } else if (action === 'retry-wrong') {
      startRetryWrongSession(mode, session);
    } else if (action === 'rate') {
      var rating = String(target.getAttribute('data-rating') || '').toLowerCase();
      if (['again', 'hard', 'good'].indexOf(rating) >= 0) {
        submitSrsRating(session, rating);
      }
    }
  }

  // ---------------- Tải ngân hàng (phân trang + cache ngoại tuyến) ----------------
  function renderBankScreen() {
    renderStats();
    populateFacetSelects();
    renderBank();
    renderManualPoolInfo();
    renderSrsPoolInfo();
  }

  async function loadBankFromCache(profile, offline, seq) {
    var token = profile.student_token;
    var records = await getAllStore(STORE_BANK);
    if (!state.profile || state.profile.student_token !== token) return;
    if (seq !== undefined && state.bankLoadSeq !== seq) return;
    var record = null;
    for (var i = 0; i < records.length; i += 1) {
      if (records[i] && records[i].student_token === token) { record = records[i]; break; }
    }
    if (record && Array.isArray(record.items)) {
      state.items = record.items;
      state.items.forEach(ensureItemStatus);
      state.bankLoaded = true;
      state.bankFromCache = true;
      state.lastSyncAt = Number(record.cached_at) || 0;
      state.serverStats = record.server_stats || null;
      state.serverFacets = record.server_facets || null;
      state.serverTotal = Number(record.server_total) || state.items.length;
      state.bankPartial = !!record.bank_partial && state.serverTotal > state.items.length;
      recomputeDerived();
      renderBankScreen();
      if (offline) {
        state.offline = true;
        setNote('Ngoại tuyến — đang dùng ngân hàng câu sai đã lưu trên thiết bị. Câu trả lời mới sẽ được xếp hàng và tự đồng bộ khi có mạng.', 'warn');
      }
    } else {
      state.items = [];
      state.bankLoaded = true;
      state.bankFromCache = false;
      state.serverStats = null;
      state.serverFacets = null;
      state.serverTotal = 0;
      state.bankPartial = false;
      recomputeDerived();
      renderBankScreen();
      if (offline) {
        state.offline = true;
        setNote('Ngoại tuyến và chưa có ngân hàng câu sai lưu trên thiết bị này. Khi có mạng, ngân hàng sẽ tự tải lại.', 'error');
      }
    }
    await updatePendingUI();
    if (state.profile && state.profile.student_token === token && !state.history.loaded) {
      loadHistory(false);
    }
  }

  async function loadBank(options) {
    var opts = options || {};
    if (!state.profile) return;
    var profile = state.profile;
    var token = profile.student_token;
    var seq = (state.bankLoadSeq || 0) + 1;
    state.bankLoadSeq = seq;
    function isCurrent() {
      return !!(state.profile && state.profile.student_token === token && state.bankLoadSeq === seq);
    }

    if (navigator.onLine === false) {
      await loadBankFromCache(profile, true, seq);
      return;
    }

    bankLoading = true;
    setSyncPill('Đang tải…', '');
    var succeeded = false;
    var failedMessage = '';
    try {
      var items = [];
      var offset = 0;
      var serverStats = null;
      var serverFacets = null;
      var serverTotal = 0;
      while (offset < MAX_BANK_ITEMS) {
        var res = await apiWithStudent(
          API.bank + '?limit=' + PAGE_SIZE + '&offset=' + offset + '&sort=wrong_count',
          { method: 'GET' },
          profile
        );
        if (!isCurrent()) return;
        if (res.network) {
          failedMessage = 'network';
          break;
        }
        if (!res.ok || !res.data || !res.data.ok) {
          failedMessage = res.message || 'Không tải được ngân hàng câu sai.';
          break;
        }
        if (res.data.stats) serverStats = res.data.stats;
        if (res.data.facets) serverFacets = res.data.facets;
        serverTotal = Math.max(serverTotal, Number(res.data.stats && res.data.stats.total) || 0);
        var page = Array.isArray(res.data.items) ? res.data.items : [];
        items = items.concat(page);
        var total = Number(res.data.filtered_total) || 0;
        offset += page.length;
        if (!page.length || offset >= total || page.length < PAGE_SIZE) break;
      }
      if (!isCurrent()) return;
      if (failedMessage === 'network') {
        state.offline = true;
        setSyncPill('Ngoại tuyến', 'offline');
        await loadBankFromCache(profile, true, seq);
      } else if (failedMessage) {
        await loadBankFromCache(profile, false, seq);
        if (isCurrent()) {
          setNote(failedMessage + (state.bankFromCache
            ? ' Đang dùng dữ liệu đã lưu trên thiết bị.'
            : ''), 'error');
          setSyncPill('Lỗi tải dữ liệu', 'offline');
        }
      } else {
        state.items = items;
        state.items.forEach(ensureItemStatus);
        state.bankLoaded = true;
        state.bankFromCache = false;
        state.offline = false;
        state.lastSyncAt = Date.now();
        state.serverStats = serverStats;
        state.serverFacets = serverFacets;
        state.serverTotal = serverTotal || items.length;
        state.bankPartial = !!(serverStats && state.serverTotal > items.length);
        recomputeDerived();
        renderBankScreen();
        setNote(state.bankPartial
          ? 'Đã tải ' + items.length + '/' + state.serverTotal + ' câu sai từ máy chủ (giới hạn hiển thị ' + MAX_BANK_ITEMS + ' câu). Số liệu tổng hợp lấy từ máy chủ.'
          : 'Đã tải ' + items.length + ' câu sai từ máy chủ. Dữ liệu được lưu trên thiết bị để dùng ngoại tuyến.', state.bankPartial ? 'warn' : 'ok');
        await persistBankCache();
        succeeded = true;
      }
    } catch (error) {
      if (isCurrent()) {
        state.offline = true;
        await loadBankFromCache(profile, true, seq);
      }
    } finally {
      if (state.bankLoadSeq === seq) bankLoading = false;
    }

    if (!isCurrent()) return;
    if (succeeded && !opts.skipFlush) {
      await flushOutbox(true);
    } else {
      await updatePendingUI();
    }
    if (isCurrent() && (state.activeTab === 'history' || !state.history.loaded)) loadHistory(false);
  }

  // ---------------- Đồng bộ hàng đợi ôn tập ----------------
  async function updatePendingUI() {
    if (!state.profile) {
      setSyncPill('', '');
      return 0;
    }
    var token = state.profile.student_token;
    var entries = await getAllStore(STORE_OUTBOX);
    if (!state.profile || state.profile.student_token !== token) return 0;
    var mine = entries.filter(function (e) { return e && e.student_token === token; });
    var pending = mine.filter(function (e) { return !e.dead; }).length;
    var failed = mine.filter(function (e) { return !!e.dead; }).length;
    state.pendingCount = pending;
    state.failedCount = failed;
    if (flushingOutbox) {
      setSyncPill('Đang đồng bộ…', '');
    } else if (navigator.onLine === false || state.offline) {
      var offlineText = pending > 0 ? 'Ngoại tuyến · ' + pending + ' chờ đồng bộ' : 'Ngoại tuyến';
      if (failed > 0) offlineText += ' · ' + failed + ' lỗi';
      setSyncPill(offlineText, 'offline');
    } else if (pending > 0 || failed > 0) {
      var parts = [];
      if (pending > 0) parts.push('Còn ' + pending + ' câu chờ đồng bộ');
      if (failed > 0) parts.push(failed + ' câu lỗi đồng bộ');
      setSyncPill(parts.join(' · '), 'offline');
    } else if (state.bankLoaded) {
      setSyncPill('Đã đồng bộ', 'ready');
    } else {
      setSyncPill('', '');
    }
    return pending;
  }

  async function flushOutbox(reloadAfter) {
    if (flushingOutbox || !state.profile) return;
    if (navigator.onLine === false) {
      await updatePendingUI();
      return;
    }
    var profile = state.profile;
    var token = profile.student_token;
    var removed = 0;
    var changed = false;
    flushingOutbox = true;
    setSyncPill('Đang đồng bộ…', '');
    try {
      var entries = await getAllStore(STORE_OUTBOX);
      entries = entries.filter(function (e) {
        return e && e.student_token === token && e.payload && e.event_id && !e.dead;
      }).sort(function (a, b) { return (a.created_at || 0) - (b.created_at || 0); });

      for (var i = 0; i < entries.length; i += 1) {
        if (!state.profile || state.profile.student_token !== token) break;
        var entry = entries[i];
        var entryProfile = {
          student_token: entry.student_token,
          student_name: entry.student_name || profile.student_name,
          student_class: entry.student_class || profile.student_class
        };
        var payload = cloneJson(entry.payload) || { event_id: entry.event_id };
        payload.event_id = payload.event_id || entry.event_id;
        var res = await postReviewWithAuthRetry(payload, entryProfile);
        if (res.network || res.status === 0 || res.status === 429 || res.status >= 500) {
          entry.attempts = (Number(entry.attempts) || 0) + 1;
          entry.last_error = res.message || 'Lỗi mạng';
          if (res.sentPayload) entry.payload = res.sentPayload;
          await putStore(STORE_OUTBOX, entry);
          state.offline = !!res.network;
          break;
        }
        if (res.ok && res.data && res.data.ok) {
          await deleteStore(STORE_OUTBOX, entry.event_id);
          removed += 1;
          changed = true;
          continue;
        }
        // Lỗi 4xx: giữ lại để không mất câu trả lời và không chặn các câu khác.
        // Sau 3 lần thất bại, đánh dấu dead để người dùng thấy có lỗi đồng bộ.
        entry.attempts = (Number(entry.attempts) || 0) + 1;
        entry.last_error = res.message || ('Máy chủ từ chối với HTTP ' + res.status + '.');
        entry.last_status = res.status || 0;
        entry.failed_at = Date.now();
        if (entry.attempts >= 3) entry.dead = true;
        await putStore(STORE_OUTBOX, entry);
      }
    } catch (error) {
      // Không làm treo giao diện nếu IndexedDB lỗi bất ngờ.
    } finally {
      flushingOutbox = false;
    }
    await updatePendingUI();
    if (changed) {
      state.history.loaded = false;
      if (state.activeTab === 'history') loadHistory(true);
    }
    if (removed > 0 && reloadAfter && state.profile && state.profile.student_token === token && navigator.onLine !== false) {
      await loadBank({ skipFlush: true, forceNetwork: true });
    } else if (removed > 0 && state.bankLoaded) {
      setNote('Đã đồng bộ ' + removed + ' câu trả lời đang chờ.', 'ok');
    }
  }

  // ---------------- Lịch sử ôn tập ----------------
  function historyAnswerText(value) {
    if (value === null || value === undefined) return '(chưa trả lời)';
    if (Array.isArray(value)) {
      return value.map(function (v) {
        if (v === true) return 'Đ';
        if (v === false) return 'S';
        if (v === null || v === undefined) return '—';
        return String(v);
      }).join(', ');
    }
    if (typeof value === 'boolean') return value ? 'Đúng' : 'Sai';
    return String(value);
  }

  function sourceLabel(source) {
    if (source === 'exam') return 'Bài thi';
    if (source === 'manual') return 'Ôn thủ công';
    if (source === 'srs') return 'Ôn SRS';
    return source || 'Khác';
  }

  function ratingLabel(rating) {
    if (rating === 'again') return 'Again';
    if (rating === 'hard') return 'Hard';
    if (rating === 'good') return 'Good';
    return '—';
  }

  function facetSubjectName(id) {
    if (!id) return '';
    var list = (state.facets && state.facets.subjects) || [];
    for (var i = 0; i < list.length; i += 1) {
      if (list[i].id === id) return list[i].name || id;
    }
    return id;
  }

  function facetExamTitle(id) {
    if (!id) return '';
    var list = (state.facets && state.facets.exams) || [];
    for (var i = 0; i < list.length; i += 1) {
      if (list[i].id === id) return list[i].title || id;
    }
    return id;
  }

  function renderHistory() {
    var box = $('historyContent');
    if (!box) return;
    var h = state.history || {};
    var html = '';
    if (h.error) {
      html += '<p class="offline-note" data-state="warn" role="status">' + escapeHtml(h.error) + '</p>';
    }
    if (!h.loaded && !h.error) {
      html += '<p class="muted">Đang tải lịch sử ôn tập…</p>';
    } else {
      var sessions = Array.isArray(h.sessions) ? h.sessions : [];
      html += '<h3 class="history-section-title">Phiên ôn tập gần đây (' + sessions.length + ')</h3>';
      if (!sessions.length) {
        html += '<p class="muted small-text">Chưa có phiên ôn tập nào được lưu trên máy chủ.</p>';
      } else {
        html += '<div class="history-list">' + sessions.map(function (s) {
          var modeText = s.mode === 'srs' ? 'SRS' : 'Thủ công';
          var statusText = s.completed_at ? 'Hoàn thành' : 'Đang làm / chưa đóng';
          var filterParts = [];
          if (s.filters && s.filters.subject_id) filterParts.push('Môn: ' + facetSubjectName(s.filters.subject_id));
          if (s.filters && s.filters.exam_id) filterParts.push('Đề: ' + facetExamTitle(s.filters.exam_id));
          return '<div class="history-row">' +
            '<div class="top"><span>' + escapeHtml(modeText) + ' · ' + escapeHtml(statusText) + '</span>' +
            '<span>' + escapeHtml(formatDate(s.started_at)) + '</span></div>' +
            '<div class="meta">Đúng ' + (Number(s.correct_count) || 0) + ' / ' + (Number(s.total_questions) || 0) +
              ' · Sai ' + (Number(s.wrong_count) || 0) +
              ' · Đã làm ' + (Number(s.answered_count) || 0) + '/' + (Number(s.total_questions) || 0) +
              (filterParts.length ? ' · ' + escapeHtml(filterParts.join(' · ')) : '') + '</div>' +
          '</div>';
        }).join('') + '</div>';
      }

      var events = Array.isArray(h.events) ? h.events : [];
      html += '<h3 class="history-section-title">Các lần làm câu gần đây (' + events.length + ')</h3>';
      if (!events.length) {
        html += '<p class="muted small-text">Chưa có lượt làm câu nào.</p>';
      } else {
        html += '<div class="history-list">' + events.map(function (ev) {
          var ratingText = '';
          if (ev.source === 'srs') {
            ratingText = ' · Đánh giá: ' + ratingLabel(ev.effective_rating || ev.rating) +
              (ev.requested_rating && ev.rating && ev.requested_rating !== ev.rating
                ? ' (đã chọn ' + ratingLabel(ev.requested_rating) + ')'
                : '');
          }
          var where = [];
          if (ev.subject_name || ev.subject_id) where.push(ev.subject_name || ev.subject_id);
          if (ev.exam_title || ev.exam_id) where.push(ev.exam_title || ev.exam_id);
          return '<div class="history-row">' +
            '<div class="top"><span>' + escapeHtml(sourceLabel(ev.source)) + ' · ' + escapeHtml(outcomeLabel(ev.outcome)) + '</span>' +
            '<span>' + escapeHtml(formatDate(ev.created_at)) + '</span></div>' +
            '<div class="meta">' +
              (where.length ? escapeHtml(where.join(' · ')) + ' · ' : '') +
              'Câu #' + ((Number(ev.question_index) || 0) + 1) +
              ' · Chọn: ' + escapeHtml(historyAnswerText(ev.selected_answer)) +
              ' → Đúng: ' + escapeHtml(historyAnswerText(ev.correct_answer)) +
              escapeHtml(ratingText) +
            '</div>' +
          '</div>';
        }).join('') + '</div>';
      }
    }
    box.innerHTML = html;
    renderDashboardPanels();
  }

  async function loadHistory(force) {
    if (!state.profile) return;
    if (historyLoading) return;
    var profile = state.profile;
    var token = profile.student_token;
    if (navigator.onLine === false) {
      state.history.error = 'Ngoại tuyến — không tải được lịch sử từ máy chủ. Các câu trả lời mới vẫn được lưu trong hàng đợi và sẽ đồng bộ khi có mạng.';
      state.history.loaded = true;
      renderHistory();
      return;
    }
    historyLoading = true;
    if (!state.history.loaded || force) {
      state.history.error = '';
      renderHistory();
    }
    try {
      var results = await Promise.all([
        apiWithStudent(API.sessions + '?limit=20', { method: 'GET' }, profile),
        apiWithStudent(API.history + '?limit=50', { method: 'GET' }, profile)
      ]);
      if (!state.profile || state.profile.student_token !== token) return;
      var sessRes = results[0];
      var evRes = results[1];
      if (!sessRes.ok || !evRes.ok) {
        var msg = (!sessRes.ok ? sessRes.message : '') || (!evRes.ok ? evRes.message : '') || 'Không tải được lịch sử.';
        state.history.error = sessRes.network || evRes.network
          ? 'Ngoại tuyến — không tải được lịch sử từ máy chủ.'
          : msg;
        state.history.loaded = true;
      } else {
        state.history.sessions = (sessRes.data && sessRes.data.sessions) || [];
        state.history.events = (evRes.data && evRes.data.items) || [];
        state.history.error = '';
        state.history.loaded = true;
      }
      renderHistory();
    } catch (error) {
      state.history.error = 'Không tải được lịch sử ôn tập.';
      state.history.loaded = true;
      renderHistory();
    } finally {
      historyLoading = false;
    }
  }

  // ---------------- Tab & sự kiện ----------------
  function switchTab(tab) {
    var tabs = ['bank', 'manual', 'srs', 'history'];
    if (tabs.indexOf(tab) < 0) tab = 'bank';
    state.activeTab = tab;
    var buttons = document.querySelectorAll('#tabs .tab');
    Array.prototype.forEach.call(buttons, function (btn) {
      var selected = btn.getAttribute('data-tab') === tab;
      btn.setAttribute('aria-selected', selected ? 'true' : 'false');
      btn.setAttribute('tabindex', selected ? '0' : '-1');
    });
    tabs.forEach(function (name) {
      var panel = $('panel-' + name);
      if (panel) panel.hidden = name !== tab;
    });
    if (tab === 'history' && state.profile) loadHistory(false);
  }

  function bindEvents() {
    var profileClass = $('profileClass');
    var profileClassOther = $('profileClassOther');
    if (profileClass && ClassOptions && typeof ClassOptions.setup === 'function') {
      ClassOptions.setup(profileClass, profileClassOther, '');
    }
    if (StudentNames && typeof StudentNames.setup === 'function') {
      StudentNames.setup($('profileNumber'), $('profileName'));
    }

    var profileForm = $('profileForm');
    if (profileForm) profileForm.addEventListener('submit', handleProfileSubmit);

    var profileSelect = $('profileSelect');
    if (profileSelect) {
      profileSelect.addEventListener('change', function () {
        var token = profileSelect.value;
        if (!token) return;
        var found = null;
        state.profiles.forEach(function (p) { if (p.student_token === token) found = p; });
        if (!found) return;
        if (!confirmSwitchProfile(found.student_token)) {
          profileSelect.value = state.profile ? state.profile.student_token : '';
          return;
        }
        var nameInput = $('profileName');
        if (nameInput) nameInput.value = found.student_name;
        setProfileClassValue(found.student_class);
        setProfileNumberForName(found.student_name);
        activateProfile(found);
      });
    }

    var toggle = $('toggleProfileForm');
    if (toggle) {
      toggle.addEventListener('click', function () {
        state.profileFormOpen = !state.profileFormOpen;
        var nameInput = $('profileName');
        if (state.profileFormOpen && state.profile) {
          if (nameInput) nameInput.value = state.profile.student_name;
          setProfileClassValue(state.profile.student_class);
          setProfileNumberForName(state.profile.student_name);
        }
        renderProfileUI();
        if (state.profileFormOpen && nameInput) nameInput.focus();
      });
    }

    var newBtn = $('profileNewBtn');
    if (newBtn) {
      newBtn.addEventListener('click', function () {
        var nameInput = $('profileName');
        var numberInput = $('profileNumber');
        if (nameInput) nameInput.value = '';
        if (numberInput) numberInput.value = '';
        setProfileClassValue('');
        var select = $('profileSelect');
        if (select) select.value = '';
        if (nameInput) nameInput.focus();
      });
    }

    var tabs = $('tabs');
    if (tabs) {
      tabs.addEventListener('click', function (event) {
        var btn = event.target && event.target.closest ? event.target.closest('.tab') : null;
        if (!btn) return;
        switchTab(btn.getAttribute('data-tab'));
      });
      tabs.addEventListener('keydown', function (event) {
        var buttons = Array.prototype.slice.call(tabs.querySelectorAll('.tab'));
        if (!buttons.length) return;
        var current = buttons.indexOf(document.activeElement);
        if (current < 0) return;
        var next = -1;
        if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = (current + 1) % buttons.length;
        else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = (current - 1 + buttons.length) % buttons.length;
        else if (event.key === 'Home') next = 0;
        else if (event.key === 'End') next = buttons.length - 1;
        if (next < 0) return;
        event.preventDefault();
        var target = buttons[next];
        switchTab(target.getAttribute('data-tab'));
        target.focus();
      });
    }

    var bankSearch = $('bankSearch');
    var bankSearchClear = $('bankSearchClear');
    function applyBankSearch(value, immediate) {
      var next = String(value == null ? '' : value);
      if (bankSearch && bankSearch.value !== next) bankSearch.value = next;
      state.bankFilters.search = next.trim();
      if (state.searchTimer) {
        clearTimeout(state.searchTimer);
        state.searchTimer = 0;
      }
      if (immediate) {
        renderBank();
      } else {
        state.searchTimer = setTimeout(function () {
          state.searchTimer = 0;
          renderBank();
        }, 160);
      }
    }
    if (bankSearch) {
      bankSearch.addEventListener('input', function () {
        state.bankFilters.search = bankSearch.value.trim();
        if (state.searchTimer) clearTimeout(state.searchTimer);
        state.searchTimer = setTimeout(function () {
          state.searchTimer = 0;
          renderBank();
        }, 160);
      });
      bankSearch.addEventListener('search', function () {
        applyBankSearch(bankSearch.value, true);
      });
      bankSearch.addEventListener('keydown', function (event) {
        if (event.key === 'Escape' && bankSearch.value) {
          event.preventDefault();
          applyBankSearch('', true);
        }
      });
    }
    if (bankSearchClear) {
      bankSearchClear.addEventListener('click', function () {
        applyBankSearch('', true);
        if (bankSearch) bankSearch.focus();
      });
    }
    var bankEmptyReset = $('bankEmptyReset');
    if (bankEmptyReset) {
      bankEmptyReset.addEventListener('click', function () {
        if (state.searchTimer) { clearTimeout(state.searchTimer); state.searchTimer = 0; }
        state.bankFilters.search = '';
        state.bankFilters.subject_id = '';
        state.bankFilters.exam_id = '';
        state.bankFilters.status = 'all';
        if (bankSearch) bankSearch.value = '';
        var bankSubjectEl = $('bankSubject');
        var bankExamEl = $('bankExam');
        var bankStatusEl = $('bankStatus');
        if (bankSubjectEl) bankSubjectEl.value = '';
        if (bankExamEl) bankExamEl.value = '';
        if (bankStatusEl) bankStatusEl.value = 'all';
        populateFacetSelects();
        renderBank();
        if (bankSearch) bankSearch.focus();
      });
    }

    var dashboardRefresh = $('dashboardRefresh');
    if (dashboardRefresh) {
      dashboardRefresh.addEventListener('click', function () {
        if (!state.profile) return;
        dashboardRefresh.disabled = true;
        var done = function () {
          dashboardRefresh.disabled = false;
        };
        loadBank({ forceNetwork: true }).then(function () {
          return loadHistory(true);
        }).then(done, done);
      });
    }
    var dashboardStartSrs = $('dashboardStartSrs');
    if (dashboardStartSrs) {
      dashboardStartSrs.addEventListener('click', function () {
        switchTab('srs');
        if (state.profile && state.bankLoaded && !state.srsSession) {
          startSrsSession();
        }
      });
    }
    var dashboardWeak = $('dashboardWeak');
    if (dashboardWeak) {
      dashboardWeak.addEventListener('click', function (event) {
        var btn = event.target && event.target.closest ? event.target.closest('[data-dashboard-subject]') : null;
        if (!btn) return;
        var subjectId = btn.getAttribute('data-dashboard-subject') || '';
        state.bankFilters.subject_id = subjectId;
        state.bankFilters.exam_id = '';
        state.bankFilters.status = 'all';
        var bankSubjectEl = $('bankSubject');
        if (bankSubjectEl) bankSubjectEl.value = subjectId;
        var bankExamEl = $('bankExam');
        if (bankExamEl) bankExamEl.value = '';
        var bankStatusEl = $('bankStatus');
        if (bankStatusEl) bankStatusEl.value = 'all';
        populateFacetSelects();
        switchTab('bank');
        renderBank();
        var bankList = $('bankList');
        if (bankList && bankList.scrollIntoView) {
          try { bankList.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (error) { bankList.scrollIntoView(); }
        }
      });
    }

    var bankSubject = $('bankSubject');
    if (bankSubject) {
      bankSubject.addEventListener('change', function () {
        state.bankFilters.subject_id = bankSubject.value;
        state.bankFilters.exam_id = '';
        populateFacetSelects();
        renderBank();
      });
    }
    var bankExam = $('bankExam');
    if (bankExam) {
      bankExam.addEventListener('change', function () {
        state.bankFilters.exam_id = bankExam.value;
        renderBank();
      });
    }
    var bankStatus = $('bankStatus');
    if (bankStatus) {
      bankStatus.addEventListener('change', function () {
        state.bankFilters.status = bankStatus.value;
        renderBank();
      });
    }
    var bankSort = $('bankSort');
    if (bankSort) {
      bankSort.addEventListener('change', function () {
        state.bankFilters.sort = bankSort.value;
        if (bankSort.value === 'random') state.randomSeed = Date.now();
        renderBank();
      });
    }
    var bankRefresh = $('bankRefresh');
    if (bankRefresh) {
      bankRefresh.addEventListener('click', function () {
        if (!state.profile) return;
        state.randomSeed = Date.now();
        loadBank({ forceNetwork: true });
      });
    }
    var bankList = $('bankList');
    if (bankList) {
      bankList.addEventListener('click', function (event) {
        var btn = event.target && event.target.closest ? event.target.closest('[data-action="practice-item"]') : null;
        if (!btn) return;
        startSinglePractice(btn.getAttribute('data-key'));
      });
    }

    var manualSubject = $('manualSubject');
    if (manualSubject) {
      manualSubject.addEventListener('change', function () {
        state.manualFilters.subject_id = manualSubject.value;
        state.manualFilters.exam_id = '';
        populateFacetSelects();
        renderManualPoolInfo();
      });
    }
    var manualExam = $('manualExam');
    if (manualExam) {
      manualExam.addEventListener('change', function () {
        state.manualFilters.exam_id = manualExam.value;
        renderManualPoolInfo();
      });
    }
    var manualCount = $('manualCount');
    if (manualCount) {
      manualCount.addEventListener('change', function () {
        state.manualFilters.count = manualCount.value;
        renderManualPoolInfo();
      });
    }
    var manualSort = $('manualSort');
    if (manualSort) {
      manualSort.addEventListener('change', function () {
        state.manualFilters.sort = manualSort.value;
        renderManualPoolInfo();
      });
    }
    var startManual = $('startManual');
    if (startManual) startManual.addEventListener('click', startManualSession);
    var startSrs = $('startSrs');
    if (startSrs) startSrs.addEventListener('click', startSrsSession);

    var srsIncludeDue = $('srsIncludeDue');
    var srsIncludeNew = $('srsIncludeNew');
    var srsCount = $('srsCount');
    if (srsIncludeDue) srsIncludeDue.addEventListener('change', renderSrsPoolInfo);
    if (srsIncludeNew) srsIncludeNew.addEventListener('change', renderSrsPoolInfo);
    if (srsCount) srsCount.addEventListener('change', renderSrsPoolInfo);

    ['manual', 'srs'].forEach(function (mode) {
      var slot = $(mode === 'manual' ? 'manualSession' : 'srsSession');
      if (!slot) return;
      slot.addEventListener('submit', function (event) {
        if (event.target && event.target.getAttribute && event.target.getAttribute('data-session-form') === mode) {
          handleSessionSubmit(mode, event);
        }
      });
      slot.addEventListener('click', function (event) {
        handleSessionClick(mode, event);
      });
    });

    var refreshHistory = $('refreshHistory');
    if (refreshHistory) {
      refreshHistory.addEventListener('click', function () { loadHistory(true); });
    }

    window.addEventListener('online', function () {
      state.offline = false;
      if (!state.profile) return;
      updatePendingUI();
      flushOutbox(true).then(function () {
        if (state.profile && state.bankLoaded) loadBank({ skipFlush: true });
      });
    });
    window.addEventListener('offline', function () {
      state.offline = true;
      if (state.profile) {
        setNote('Ngoại tuyến — bạn vẫn có thể ôn tập từ dữ liệu đã lưu; câu trả lời mới sẽ tự đồng bộ khi có mạng.', 'warn');
      }
      updatePendingUI();
    });
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'hidden') {
        saveActiveSessionsToStorage();
      } else if (document.visibilityState === 'visible' && state.profile && navigator.onLine !== false) {
        flushOutbox(true);
      }
    });
    window.addEventListener('pagehide', function () {
      saveActiveSessionsToStorage();
    });
    window.addEventListener('exam-result-synced', function () {
      if (!state.profile || navigator.onLine === false) return;
      setTimeout(function () {
        if (state.profile) loadBank({ skipFlush: true, forceNetwork: true });
      }, 500);
    });
  }

  function init() {
    bindEvents();
    if (!RQ) {
      setNote('Không tải được thành phần lưu hồ sơ học sinh (result-queue.js).', 'error');
      renderProfileUI();
      return;
    }
    var last = RQ.getLastStudent();
    state.profile = last || null;
    renderProfileUI();
    if (state.profile) {
      activateProfile(state.profile);
    } else {
      setNote('', '');
      setSyncPill('', '');
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
