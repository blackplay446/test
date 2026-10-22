/* Anime Spanish Tracker — vanilla JS, IndexedDB first, no build step or backend. */
(() => {
  'use strict';

  const DB_NAME = 'AnimeTrackerDB';
  const DB_VERSION = 1;
  const STORE_NAMES = ['anime', 'userAnime', 'episodeWatches', 'settings'];
  const WATCH_LANGUAGES = new Set(['SPANISH', 'RUSSIAN']);
  const AUDIO_LANGUAGES = new Set(['SPANISH', 'RUSSIAN', 'JAPANESE', 'OTHER']);
  const SUBTITLE_LANGUAGES = new Set(['SPANISH', 'RUSSIAN', 'NONE', 'OTHER']);
  const STATUS_TEXT = {
    WATCHING: 'Смотрю', COMPLETED: 'Завершено', PLANNING: 'В планах',
    PAUSED: 'Приостановлено', DROPPED: 'Брошено'
  };
  const STATUS_FILTERS = [
    ['ALL', 'Все статусы'], ['WATCHING', 'Смотрю'], ['COMPLETED', 'Завершено'],
    ['PLANNING', 'Планирую'], ['PAUSED', 'Приостановлено'], ['DROPPED', 'Брошено']
  ];
  const PERIODS = [
    ['all', 'Всё время'], ['year', 'Этот год'], ['month', 'Этот месяц'],
    ['30days', 'Последние 30 дней'], ['7days', 'Последние 7 дней']
  ];
  const NAV_ITEMS = [
    ['dashboard', '⌂', 'Главная'], ['library', '🎬', 'Аниме'],
    ['spanish', '🇪🇸', 'Испанский'], ['stats', '▥', 'Статистика'], ['settings', '⚙', 'Настройки']
  ];

  const state = {
    db: null,
    data: { anime: [], userAnime: [], episodeWatches: [], settings: [] },
    route: 'dashboard',
    detailId: null,
    libraryQuery: '',
    libraryLanguage: 'ALL',
    libraryStatus: 'ALL',
    librarySort: 'recent-watch',
    statsLanguage: 'ALL',
    statsPeriod: 'all',
    calendarLanguage: 'ALL',
    defaultLanguage: 'SPANISH',
    modal: null,
    searchResults: [],
    searchMessage: '',
    searching: false,
    manualOpen: false,
    pendingImport: null
  };

  const app = document.getElementById('app');
  const modalRoot = document.getElementById('modal-root');
  const toastRoot = document.getElementById('toast-root');

  // ---------- IndexedDB ----------
  function openDatabase() {
    return new Promise((resolve, reject) => {
      if (!('indexedDB' in window)) {
        reject(new Error('В этом браузере недоступен IndexedDB.'));
        return;
      }
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains('anime')) db.createObjectStore('anime', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('userAnime')) {
          const store = db.createObjectStore('userAnime', { keyPath: 'id' });
          store.createIndex('animeId', 'animeId', { unique: false });
          store.createIndex('status', 'status', { unique: false });
        }
        if (!db.objectStoreNames.contains('episodeWatches')) {
          const store = db.createObjectStore('episodeWatches', { keyPath: 'id' });
          store.createIndex('animeId', 'animeId', { unique: false });
          store.createIndex('userAnimeId', 'userAnimeId', { unique: false });
          store.createIndex('watchedAt', 'watchedAt', { unique: false });
          store.createIndex('watchLanguage', 'watchLanguage', { unique: false });
        }
        if (!db.objectStoreNames.contains('settings')) db.createObjectStore('settings', { keyPath: 'id' });
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => db.close();
        resolve(db);
      };
      request.onerror = () => reject(request.error || new Error('Не удалось открыть IndexedDB.'));
      request.onblocked = () => reject(new Error('База занята другой вкладкой. Закройте другие вкладки приложения и обновите страницу.'));
    });
  }

  function dbGetAll(storeName) {
    return new Promise((resolve, reject) => {
      const tx = state.db.transaction(storeName, 'readonly');
      const request = tx.objectStore(storeName).getAll();
      request.onsuccess = () => resolve(request.result || []);
      request.onerror = () => reject(request.error || new Error(`Ошибка чтения ${storeName}.`));
      tx.onabort = () => reject(tx.error || new Error(`Чтение ${storeName} прервано.`));
    });
  }

  function dbWriteBatch(operations) {
    if (!operations.length) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const stores = [...new Set(operations.map((operation) => operation.store))];
      const tx = state.db.transaction(stores, 'readwrite');
      for (const operation of operations) {
        const store = tx.objectStore(operation.store);
        if (operation.type === 'delete') store.delete(operation.id);
        else if (operation.type === 'clear') store.clear();
        else store.put(operation.value);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Не удалось сохранить данные.'));
      tx.onabort = () => reject(tx.error || new Error('Сохранение отменено.'));
    });
  }

  async function refreshData() {
    const [anime, userAnime, episodeWatches, settings] = await Promise.all(
      STORE_NAMES.map((name) => dbGetAll(name))
    );
    state.data = { anime, userAnime, episodeWatches, settings };
    const prefs = settings.find((item) => item.id === 'preferences');
    if (prefs && (prefs.value?.defaultLanguage === 'SPANISH' || prefs.value?.defaultLanguage === 'RUSSIAN')) {
      state.defaultLanguage = prefs.value.defaultLanguage;
    }
  }

  // ---------- Shared helpers ----------
  const numberFormat = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 });
  const integerFormat = new Intl.NumberFormat('ru-RU');
  const dateFormat = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });
  const shortDateFormat = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short', year: 'numeric' });

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (character) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[character]);
  }

  function stripHtml(value) {
    return String(value || '').replace(/<br\s*\/?\s*>/gi, ' ').replace(/<\/?p\s*>/gi, ' ')
      .replace(/<[^>]*>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&')
      .replace(/&#039;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();
  }

  function makeId(prefix = 'id') {
    const uuid = window.crypto?.randomUUID?.();
    if (uuid) return `${prefix}-${uuid}`;
    return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 11)}`;
  }

  function localDayKey(dateLike = new Date()) {
    const date = dateLike instanceof Date ? dateLike : new Date(dateLike);
    if (Number.isNaN(date.getTime())) return '';
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  }

  function todayKey() { return localDayKey(new Date()); }
  function formatDate(value, short = false) {
    if (!value) return '—';
    const date = value instanceof Date ? value : new Date(value);
    return Number.isNaN(date.getTime()) ? '—' : (short ? shortDateFormat : dateFormat).format(date);
  }
  function formatHours(minutes) {
    const hours = (Number(minutes) || 0) / 60;
    return `${numberFormat.format(hours)} ч`;
  }
  function formatMonth(year, monthIndex, options = { month: 'short' }) {
    return new Intl.DateTimeFormat('ru-RU', options).format(new Date(year, monthIndex, 1));
  }
  function normalizedCount(value) { return integerFormat.format(Math.max(0, Math.round(Number(value) || 0))); }
  function getAnimeMap() { return new Map(state.data.anime.map((anime) => [String(anime.id), anime])); }
  function getUserForAnime(animeId) {
    return state.data.userAnime.find((item) => String(item.animeId) === String(animeId));
  }
  function getWatchesForAnime(animeId) {
    return state.data.episodeWatches.filter((watch) => String(watch.animeId) === String(animeId));
  }
  function watchedEpisodeNumbers(watches) {
    return new Set(watches.map((watch) => Number(watch.episodeNumber)).filter((value) => Number.isFinite(value) && value > 0));
  }
  function titleOf(anime) {
    return anime?.englishTitle || anime?.title || anime?.nativeTitle || 'Без названия';
  }
  function initialsOf(title) {
    const words = String(title || 'あ').replace(/[^\p{L}\p{N}\s]/gu, ' ').trim().split(/\s+/).filter(Boolean);
    return (words.length > 1 ? words.slice(0, 2).map((word) => word[0]).join('') : (words[0] || 'あ').slice(0, 2)).toUpperCase();
  }
  function posterColor(title) {
    let hash = 0;
    for (const char of String(title || 'anime')) hash = ((hash << 5) - hash + char.charCodeAt(0)) | 0;
    const hue = Math.abs(hash) % 360;
    return `linear-gradient(145deg,hsl(${hue} 22% 19%),hsl(${(hue + 44) % 360} 28% 31%))`;
  }
  function languageName(language) { return language === 'RUSSIAN' ? '🇷🇺 Русский' : '🇪🇸 Испанский'; }
  function audioName(language) {
    return ({ SPANISH: '🇪🇸 Испанский', RUSSIAN: '🇷🇺 Русский', JAPANESE: '🇯🇵 Японский', OTHER: 'Другое' })[language] || '—';
  }
  function subtitleName(language) {
    return ({ SPANISH: '🇪🇸 Испанские', RUSSIAN: '🇷🇺 Русские', NONE: 'Без субтитров', OTHER: 'Другие' })[language] || '—';
  }

  function startOfToday() {
    const date = new Date();
    return new Date(date.getFullYear(), date.getMonth(), date.getDate());
  }

  function withinPeriod(watch, period, now = new Date()) {
    const date = new Date(watch.watchedAt);
    if (Number.isNaN(date.getTime())) return false;
    if (period === 'all') return true;
    if (period === 'year') return date.getFullYear() === now.getFullYear();
    if (period === 'month') return date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth();
    const start = startOfToday();
    const days = period === '7days' ? 7 : 30;
    start.setDate(start.getDate() - (days - 1));
    const tomorrow = startOfToday();
    tomorrow.setDate(tomorrow.getDate() + 1);
    return date >= start && date < tomorrow;
  }

  function filterWatchesByLanguage(watches, language = 'ALL') {
    return language === 'ALL' ? watches : watches.filter((watch) => watch.watchLanguage === language);
  }

  function uniqueAnimeCount(watches) { return new Set(watches.map((watch) => String(watch.animeId))).size; }
  function totalMinutes(watches) {
    const animeById = getAnimeMap();
    return watches.reduce((total, watch) => total + (Number(animeById.get(String(watch.animeId))?.durationPerEpisode) || 24), 0);
  }
  function groupByDay(watches) {
    const counts = new Map();
    for (const watch of watches) {
      const key = localDayKey(watch.watchedAt);
      if (key) counts.set(key, (counts.get(key) || 0) + 1);
    }
    return counts;
  }
  function groupByMonth(watches) {
    const counts = new Map();
    for (const watch of watches) {
      const date = new Date(watch.watchedAt);
      if (Number.isNaN(date.getTime())) continue;
      const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    return counts;
  }
  function groupByYear(watches) {
    const counts = new Map();
    for (const watch of watches) {
      const year = new Date(watch.watchedAt).getFullYear();
      if (Number.isFinite(year)) counts.set(year, (counts.get(year) || 0) + 1);
    }
    return counts;
  }
  function countActiveDays(watches) { return groupByDay(watches).size; }

  function getSpanishMetrics() {
    const spanish = state.data.episodeWatches.filter((watch) => watch.watchLanguage === 'SPANISH');
    const now = new Date();
    const days = groupByDay(spanish);
    const today = todayKey();
    const firstDate = spanish.reduce((earliest, watch) => {
      const date = new Date(watch.watchedAt);
      return Number.isNaN(date.getTime()) ? earliest : Math.min(earliest, date.getTime());
    }, Infinity);
    const daysActive = Number.isFinite(firstDate)
      ? Math.max(1, Math.floor((startOfToday().getTime() - new Date(firstDate).setHours(0, 0, 0, 0)) / 86400000) + 1)
      : 1;
    let streak = 0;
    const cursor = startOfToday();
    if (!days.has(localDayKey(cursor))) cursor.setDate(cursor.getDate() - 1);
    while (days.has(localDayKey(cursor))) {
      streak += 1;
      cursor.setDate(cursor.getDate() - 1);
    }
    const months = groupByMonth(spanish);
    const years = groupByYear(spanish);
    const bestMonth = [...months.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
    const bestYear = [...years.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0];
    const allWatches = state.data.episodeWatches;
    const audioAnime = new Set(allWatches.filter((watch) => watch.audioLanguage === 'SPANISH').map((watch) => String(watch.animeId)));
    const subtitleAnime = new Set(allWatches.filter((watch) => watch.subtitleLanguage === 'SPANISH').map((watch) => String(watch.animeId)));
    const bothAnime = new Set(allWatches.filter((watch) => watch.audioLanguage === 'SPANISH' && watch.subtitleLanguage === 'SPANISH').map((watch) => String(watch.animeId)));
    const spanishAnime = uniqueAnimeCount(spanish);
    const minutes = totalMinutes(spanish);
    const day7 = new Date(startOfToday());
    day7.setDate(day7.getDate() - 6);
    const day30 = new Date(startOfToday());
    day30.setDate(day30.getDate() - 29);
    const tomorrow = new Date(startOfToday());
    tomorrow.setDate(tomorrow.getDate() + 1);
    const inRange = (watch, start) => {
      const date = new Date(watch.watchedAt);
      return date >= start && date < tomorrow;
    };
    const monthName = bestMonth ? (() => {
      const [year, month] = bestMonth[0].split('-').map(Number);
      return `${formatMonth(year, month - 1, { month: 'long' })} ${year}`;
    })() : '—';

    return {
      watches: spanish,
      anime: spanishAnime,
      episodes: spanish.length,
      minutes,
      today: days.get(today) || 0,
      last7: spanish.filter((watch) => inRange(watch, day7)).length,
      last30: spanish.filter((watch) => inRange(watch, day30)).length,
      thisYear: spanish.filter((watch) => new Date(watch.watchedAt).getFullYear() === now.getFullYear()).length,
      avgDay: spanish.length / daysActive,
      avgWeek: (spanish.length / daysActive) * 7,
      streak,
      bestMonth: bestMonth ? { label: monthName, count: bestMonth[1] } : { label: '—', count: 0 },
      bestYear: bestYear ? { label: String(bestYear[0]), count: bestYear[1] } : { label: '—', count: 0 },
      audioAnime: audioAnime.size,
      subtitleAnime: subtitleAnime.size,
      bothAnime: bothAnime.size
    };
  }

  // ---------- Shell and navigation ----------
  function navMarkup() {
    return NAV_ITEMS.map(([route, icon, label]) => `
      <a class="nav-link ${state.route === route && !state.detailId ? 'active' : ''}" href="#${route}" data-route="${route}" ${state.route === route && !state.detailId ? 'aria-current="page"' : ''}>
        <span class="nav-icon" aria-hidden="true">${icon}</span><span>${label}</span>
      </a>`).join('');
  }

  function renderShell() {
    app.innerHTML = `
      <div class="app-shell">
        <aside class="sidebar" aria-label="Основная навигация">
          <a href="#dashboard" class="brand" aria-label="Anime Spanish Tracker — главная">
            <span class="brand-mark">あ</span>
            <span class="brand-copy"><span class="brand-name">Anime Spanish<br>Tracker</span><span class="brand-caption">Your watch journal</span></span>
          </a>
          <div class="nav-label">Меню</div>
          <nav class="side-nav">${navMarkup()}</nav>
          <div class="sidebar-spacer"></div>
          <div class="sidebar-note"><strong>Un episodio a la vez ✨</strong><p>Каждая серия — маленький шаг к свободному испанскому.</p></div>
          <div class="sidebar-footer"><span class="local-dot"></span><span>Данные только на этом устройстве</span></div>
        </aside>
        <div class="app-main">
          <header class="topbar">
            <div class="topbar-left"><span class="local-dot"></span><span>Личная библиотека · IndexedDB</span></div>
            <a class="topbar-logo" href="#dashboard"><span class="brand-mark">あ</span><span>Anime Tracker</span></a>
            <div class="topbar-right">
              <div class="today-chip"><span>◷</span><span id="topbar-date"></span></div>
              <button class="button button-primary" type="button" data-action="open-add"><span aria-hidden="true">＋</span><span class="button-long-label">Добавить аниме</span></button>
            </div>
          </header>
          <main id="main-content" class="main-content" tabindex="-1"></main>
        </div>
        <nav class="mobile-nav" aria-label="Нижняя навигация">${navMarkup()}</nav>
      </div>`;
    document.getElementById('topbar-date').textContent = new Intl.DateTimeFormat('ru-RU', { weekday: 'short', day: 'numeric', month: 'short' }).format(new Date());
  }

  function applyRouteFromHash() {
    let route = decodeURIComponent(window.location.hash.replace(/^#/, '') || 'dashboard');
    if (route.startsWith('anime/')) {
      state.detailId = route.slice('anime/'.length);
      state.route = 'library';
    } else {
      state.detailId = null;
      const routes = new Set(NAV_ITEMS.map(([key]) => key));
      state.route = routes.has(route) ? route : 'dashboard';
    }
    render();
  }

  function navigate(route) {
    const hash = `#${route}`;
    if (window.location.hash === hash) applyRouteFromHash();
    else window.location.hash = route;
  }

  function render() {
    if (!state.db) return;
    const main = document.getElementById('main-content');
    if (!main) return;
    if (state.detailId) {
      const anime = getAnimeMap().get(String(state.detailId));
      const userAnime = getUserForAnime(state.detailId);
      if (anime && userAnime) main.innerHTML = renderDetail(anime, userAnime);
      else {
        state.detailId = null;
        navigate('library');
        return;
      }
    } else {
      const views = {
        dashboard: renderDashboard,
        library: renderLibrary,
        spanish: renderSpanish,
        stats: renderStatistics,
        settings: renderSettings
      };
      main.innerHTML = (views[state.route] || renderDashboard)();
    }
    requestAnimationFrame(drawVisibleCharts);
  }

  // ---------- Dashboard ----------
  function renderDashboard() {
    const { episodeWatches } = state.data;
    const spanish = filterWatchesByLanguage(episodeWatches, 'SPANISH');
    const russian = filterWatchesByLanguage(episodeWatches, 'RUSSIAN');
    const recent = [...episodeWatches].sort((a, b) => new Date(b.watchedAt) - new Date(a.watchedAt)).slice(0, 5);
    const animeMap = getAnimeMap();
    const metrics = [
      ['Всего аниме', normalizedCount(state.data.userAnime.length), '📚', 'В вашей библиотеке', 'accent-purple'],
      ['Просмотрено серий', normalizedCount(episodeWatches.length), '▶', 'Включая повторные просмотры', 'accent-peach'],
      ['Время просмотра', formatHours(totalMinutes(episodeWatches)), '◷', 'На основе длительности серий', 'accent-green']
    ];
    return `
      <section class="dashboard-hero">
        <div class="hero-copy"><span class="hero-kicker">Bienvenido a tu rincón anime</span><h1>Твой путь. Твои истории.</h1><p>Собирай просмотренное, отмечай серии на испанском и наблюдай, как растёт твой прогресс — эпизод за эпизодом.</p></div>
        <div class="hero-quote"><span class="quote-emoji" aria-hidden="true">🌙</span><strong>Un episodio a la vez.</strong><span>По одной серии за раз.</span></div>
      </section>
      <section class="stats-grid" aria-label="Общая статистика">
        ${metrics.map(([label, value, icon, foot, accent]) => `<article class="metric-card ${accent}"><div class="metric-top"><span>${label}</span><span class="metric-icon">${icon}</span></div><strong class="metric-value">${value}</strong><div class="metric-foot">${foot}</div></article>`).join('')}
      </section>
      <section class="language-summary-grid" aria-label="Статистика по языкам">
        ${renderLanguageSummary('spanish', '🇪🇸 Испанский', spanish, 'linear')}
        ${renderLanguageSummary('russian', '🇷🇺 Русский', russian, 'wave')}
      </section>
      <section class="dashboard-bottom-grid">
        <div class="panel panel-pad">
          <div class="section-head"><div><h2 class="section-title">Недавно отмечено</h2><p class="section-subtitle">Последние записи в истории просмотров</p></div><button class="button button-quiet button-small" data-route="library" type="button">Вся библиотека →</button></div>
          ${recent.length ? `<div class="recent-list">${recent.map((watch) => {
            const title = animeMap.get(String(watch.animeId));
            const user = getUserForAnime(watch.animeId);
            return `<button class="recent-item" type="button" data-action="open-detail" data-id="${escapeHtml(watch.animeId)}" style="width:100%;border-left:0;border-right:0;border-top-color:var(--line);text-align:left;background:none;color:inherit;cursor:pointer">
              <span class="recent-cover">${escapeHtml(initialsOf(titleOf(title)))}${title?.coverImage ? `<img src="${escapeHtml(title.coverImage)}" alt="" loading="lazy" data-cover-image>` : ''}</span>
              <span class="recent-copy"><strong>${escapeHtml(titleOf(title))}</strong><span>Серия ${normalizedCount(watch.episodeNumber)} · ${languageName(watch.watchLanguage)}${watch.rewatch ? ' · повтор' : ''}</span></span>
              <span class="recent-side">${formatDate(watch.watchedAt, true)}</span>
            </button>`;
          }).join('')}</div>` : renderEmptyState('📺', 'История пока пуста', 'Добавь первое аниме и отметь просмотренную серию — статистика появится автоматически.', 'Добавить аниме')}
        </div>
        <div class="panel panel-pad">
          <div class="section-head"><div><h2 class="section-title">Твой испанский</h2><p class="section-subtitle">Небольшие шаги складываются в большой путь</p></div></div>
          <div style="display:flex;align-items:flex-end;justify-content:space-between;gap:10px;padding:9px 0 16px">
            <div><div style="font:800 36px Manrope,sans-serif;letter-spacing:-.07em">${normalizedCount(spanish.length)}</div><div style="color:var(--muted);font-size:10px">серий на испанском</div></div>
            <div style="color:#d8bfff;font-size:11px;font-weight:700">🔥 ${getSpanishMetrics().streak} дней</div>
          </div>
          <div class="mini-track"><span style="width:${Math.min(100, episodeWatches.length ? spanish.length / episodeWatches.length * 100 : 0)}%"></span></div>
          <div style="display:flex;justify-content:space-between;margin-top:10px;color:var(--muted);font-size:9px"><span>Сегодня · ${getSpanishMetrics().today} сер.</span><span>7 дней · ${getSpanishMetrics().last7} сер.</span></div>
          <button class="button button-small" type="button" data-route="spanish" style="margin-top:18px;width:100%">Открыть Spanish Progress <span>→</span></button>
        </div>
      </section>`;
  }

  function renderLanguageSummary(kind, label, watches) {
    const emoji = kind === 'spanish' ? '🇪🇸' : '🇷🇺';
    return `<article class="language-summary ${kind}"><div><div class="language-label"><span>${emoji}</span><span>${label}</span></div><div class="language-counts"><div class="language-count"><strong>${normalizedCount(uniqueAnimeCount(watches))}</strong><span>аниме</span></div><div class="language-count"><strong>${normalizedCount(watches.length)}</strong><span>серий</span></div></div></div><div class="language-summary-mark" aria-hidden="true">${emoji}</div></article>`;
  }

  function renderEmptyState(icon, title, text, buttonLabel = '') {
    return `<div class="empty-state"><span class="empty-icon">${icon}</span><h3>${title}</h3><p>${text}</p>${buttonLabel ? `<button class="button button-primary button-small" type="button" data-action="open-add" style="margin-top:16px">＋ ${buttonLabel}</button>` : ''}</div>`;
  }

  // ---------- Library ----------
  function renderLibrary() {
    const userRecords = getLibraryRecords();
    const languageFilters = [['ALL', 'Все языки'], ['SPANISH', '🇪🇸 Испанский'], ['RUSSIAN', '🇷🇺 Русский']];
    return `
      <div class="page-heading"><div><span class="eyebrow"><span class="eyebrow-dot"></span>Коллекция</span><h1>Мои аниме</h1><p class="page-description">Твоя библиотека, история просмотров и планы на следующую серию.</p></div><div class="page-actions"><button class="button button-primary" type="button" data-action="open-add"><span>＋</span><span class="button-long-label">Добавить аниме</span></button></div></div>
      <div class="library-toolbar">
        <label class="search-wrap"><span class="search-icon" aria-hidden="true">⌕</span><input class="field" type="search" placeholder="Найти в библиотеке…" aria-label="Поиск по названию" data-library-search value="${escapeHtml(state.libraryQuery)}"></label>
        <select class="select-field" aria-label="Фильтр по языку" data-library-language>
          ${languageFilters.map(([value, label]) => `<option value="${value}" ${state.libraryLanguage === value ? 'selected' : ''}>${label}</option>`).join('')}
        </select>
        <select class="select-field" aria-label="Сортировка библиотеки" data-library-sort>
          ${[
            ['recent-watch', 'Недавно просмотренные'], ['recent-added', 'Недавно добавленные'], ['title', 'Название'],
            ['rating', 'Рейтинг'], ['progress', 'Прогресс'], ['start', 'Дата начала'], ['end', 'Дата окончания']
          ].map(([value, label]) => `<option value="${value}" ${state.librarySort === value ? 'selected' : ''}>${label}</option>`).join('')}
        </select>
      </div>
      <div class="filters-row" aria-label="Фильтр по статусу">
        ${STATUS_FILTERS.map(([value, label]) => `<button class="filter-chip ${state.libraryStatus === value ? 'active' : ''}" type="button" data-library-status="${value}">${label}</button>`).join('')}
      </div>
      <div id="library-results">${renderLibraryResults(userRecords)}</div>`;
  }

  function getLibraryRecords() {
    const animeMap = getAnimeMap();
    const query = state.libraryQuery.trim().toLocaleLowerCase('ru');
    const records = state.data.userAnime.map((user) => ({ user, anime: animeMap.get(String(user.animeId)), watches: getWatchesForAnime(user.animeId) }))
      .filter((record) => record.anime);
    return records.filter(({ user, anime, watches }) => {
      if (state.libraryStatus !== 'ALL' && user.status !== state.libraryStatus) return false;
      if (state.libraryLanguage !== 'ALL' && !watches.some((watch) => watch.watchLanguage === state.libraryLanguage)) return false;
      if (!query) return true;
      return [anime.title, anime.englishTitle, anime.nativeTitle].filter(Boolean).some((title) => title.toLocaleLowerCase('ru').includes(query));
    }).sort((left, right) => compareLibraryRecords(left, right, state.librarySort));
  }

  function compareLibraryRecords(a, b, sort) {
    const latest = (watches) => Math.max(0, ...watches.map((watch) => new Date(watch.watchedAt).getTime() || 0));
    const seen = (watches) => watchedEpisodeNumbers(watches).size;
    if (sort === 'title') return titleOf(a.anime).localeCompare(titleOf(b.anime), 'ru');
    if (sort === 'rating') return (Number(b.user.rating) || 0) - (Number(a.user.rating) || 0);
    if (sort === 'progress') return (seen(b.watches) / (Number(b.anime.totalEpisodes) || 1)) - (seen(a.watches) / (Number(a.anime.totalEpisodes) || 1));
    if (sort === 'recent-added') return new Date(b.user.createdAt || 0) - new Date(a.user.createdAt || 0);
    if (sort === 'start') return new Date(b.user.startedAt || 0) - new Date(a.user.startedAt || 0);
    if (sort === 'end') return new Date(b.user.completedAt || 0) - new Date(a.user.completedAt || 0);
    return latest(b.watches) - latest(a.watches);
  }

  function renderLibraryResults(records) {
    if (!records.length) {
      const hasItems = state.data.userAnime.length > 0;
      const empty = hasItems
        ? renderEmptyState('⌕', 'Ничего не нашлось', 'Попробуй изменить поиск или фильтры.')
        : renderEmptyState('🎬', 'Библиотека ждёт первую историю', 'Найди аниме через AniList или добавь его вручную.', 'Добавить аниме');
      return `<div class="library-meta"><span>0 аниме</span></div>${empty}`;
    }
    return `<div class="library-meta"><span>${normalizedCount(records.length)} ${records.length === 1 ? 'аниме' : 'аниме в библиотеке'}</span><span>${normalizedCount(state.data.episodeWatches.length)} записей просмотров</span></div><div class="library-grid">${records.map(renderAnimeCard).join('')}</div>`;
  }

  function renderAnimeCard({ user, anime, watches }) {
    const seen = watchedEpisodeNumbers(watches).size;
    const total = Number(anime.totalEpisodes) || 0;
    const percent = total ? Math.min(100, Math.round(seen / total * 100)) : 0;
    const latest = [...watches].sort((a, b) => new Date(b.watchedAt) - new Date(a.watchedAt))[0];
    const languages = [...new Set(watches.map((watch) => watch.watchLanguage))];
    const activeLangs = languages.length ? languages : [user.preferredLanguage || state.defaultLanguage];
    const image = anime.coverImage ? `<img src="${escapeHtml(anime.coverImage)}" alt="Обложка: ${escapeHtml(titleOf(anime))}" loading="lazy" data-cover-image>` : '';
    return `<article class="anime-card" role="button" tabindex="0" data-action="open-detail" data-id="${escapeHtml(anime.id)}" aria-label="Открыть ${escapeHtml(titleOf(anime))}">
      <div class="anime-card-art" style="--poster-bg:${posterColor(titleOf(anime))}"><div class="poster-placeholder"><span>${escapeHtml(initialsOf(titleOf(anime)))}</span></div>${image}<span class="art-shade"></span><span class="card-status">${STATUS_TEXT[user.status] || 'В планах'}</span>${user.rating ? `<span class="card-rating">★ ${escapeHtml(user.rating)}/10</span>` : ''}</div>
      <div class="anime-card-body"><h2 class="anime-card-title" title="${escapeHtml(titleOf(anime))}">${escapeHtml(titleOf(anime))}</h2>
        <div class="anime-card-subtitle"><span>${normalizedCount(seen)} / ${total ? normalizedCount(total) : '—'} серий</span><span>${percent}%</span></div>
        <div class="progress-line"><span style="width:${percent}%"></span></div>
        <div class="card-footer"><span class="language-tags">${activeLangs.map((language) => `<span class="language-tag">${language === 'RUSSIAN' ? '🇷🇺 Рус' : '🇪🇸 Esp'}</span>`).join('')}</span><span>${latest ? formatDate(latest.watchedAt, true) : (user.startedAt ? formatDate(user.startedAt, true) : 'Без просмотров')}</span></div>
      </div>
    </article>`;
  }

  // ---------- Spanish progress ----------
  function renderSpanish() {
    const metrics = getSpanishMetrics();
    const allAnimeCount = uniqueAnimeCount(state.data.episodeWatches);
    const monthGroups = groupByMonth(metrics.watches);
    const yearGroups = groupByYear(metrics.watches);
    const maxMonth = Math.max(1, ...monthGroups.values());
    const maxYear = Math.max(1, ...yearGroups.values());
    const bestLabel = metrics.bestMonth.count ? `${metrics.bestMonth.label} · ${normalizedCount(metrics.bestMonth.count)} сер.` : 'Появится после первых просмотров';
    const audioSubtitle = [
      ['🇪🇸 Испанское аудио', metrics.audioAnime],
      ['🇪🇸 Испанские субтитры', metrics.subtitleAnime],
      ['Аудио + субтитры', metrics.bothAnime]
    ];
    return `
      <section class="spanish-hero"><div class="spanish-hero-copy"><span class="eyebrow"><span class="eyebrow-dot"></span>Tu progreso · Spanish Progress</span><h1>¡Muy bien! Ты на пути.</h1><p>Смотри в своём темпе, отмечай каждую серию на испанском и замечай, как привычка становится прогрессом.</p></div><div class="spanish-hero-number"><strong>${normalizedCount(metrics.episodes)}</strong><span>серий на испанском</span></div></section>
      <section class="spanish-metrics" aria-label="Прогресс испанского">
        ${[
          ['Аниме на испанском', normalizedCount(metrics.anime), 'с хотя бы одним просмотром'],
          ['Общее время', formatHours(metrics.minutes), 'включая повторы'],
          ['Сегодня', normalizedCount(metrics.today), 'серий'],
          ['Последние 7 дней', normalizedCount(metrics.last7), 'серий'],
          ['Последние 30 дней', normalizedCount(metrics.last30), 'серий'],
          [`В ${new Date().getFullYear()} году`, normalizedCount(metrics.thisYear), 'серий'],
          ['В среднем за день', `${numberFormat.format(metrics.avgDay)}`, 'серий в день'],
          ['В среднем за неделю', `${numberFormat.format(metrics.avgWeek)}`, 'серий в неделю']
        ].map(([label, value, hint]) => `<article class="spanish-metric"><span>${label}</span><strong>${value}</strong><small>${hint}</small></article>`).join('')}
      </section>
      <section class="spanish-panels">
        <div class="panel panel-pad"><div class="section-head"><div><h2 class="section-title">Твоя регулярность</h2><p class="section-subtitle">Серии просмотров и личные рекорды</p></div></div>
          <div class="progress-list">
            <div class="progress-list-row"><span>🔥 Текущий streak</span><div class="mini-track"><span style="width:${Math.min(100, metrics.streak / 30 * 100)}%"></span></div><strong>${normalizedCount(metrics.streak)} дн.</strong></div>
            <div class="progress-list-row"><span>🏆 Лучший месяц</span><div class="mini-track"><span style="width:${Math.min(100, metrics.bestMonth.count / maxMonth * 100)}%"></span></div><strong>${normalizedCount(metrics.bestMonth.count)}</strong></div>
            <div class="progress-list-row"><span>🌟 Лучший год</span><div class="mini-track"><span style="width:${Math.min(100, metrics.bestYear.count / maxYear * 100)}%"></span></div><strong>${escapeHtml(metrics.bestYear.label)} · ${normalizedCount(metrics.bestYear.count)}</strong></div>
          </div>
          <p class="control-hint" style="margin-top:15px">Лучший месяц: ${escapeHtml(bestLabel)}. Streak засчитывается по календарным дням; серия может продолжаться со вчерашнего дня.</p>
        </div>
        <div class="panel panel-pad"><div class="section-head"><div><h2 class="section-title">Как ты смотришь</h2><p class="section-subtitle">Испанское аудио и субтитры во всей истории</p></div></div>
          <div class="progress-list">${audioSubtitle.map(([label, count]) => `<div class="progress-list-row"><span>${label}</span><div class="mini-track"><span style="width:${allAnimeCount ? Math.min(100, count / allAnimeCount * 100) : 0}%"></span></div><strong>${normalizedCount(count)} аниме</strong></div>`).join('')}</div>
          <p class="control-hint" style="margin-top:15px">Укажи аудио и субтитры перед отметкой серии в карточке аниме.</p>
        </div>
      </section>
      ${renderActivityCalendar(state.data.episodeWatches.filter((watch) => watch.watchLanguage === 'SPANISH'), 'Активность на испанском', 'calendar-spanish', 'SPANISH')}
      <div class="panel panel-pad" style="margin-top:14px"><div class="section-head"><div><h2 class="section-title">Первые шаги — уже прогресс</h2><p class="section-subtitle">Продолжай с того аниме, которое сейчас смотришь</p></div><button class="button button-small" type="button" data-route="library">Моя библиотека →</button></div>
        ${renderRecentAnimeOnLanguage('SPANISH')}
      </div>`;
  }

  function renderRecentAnimeOnLanguage(language) {
    const map = getAnimeMap();
    const latestByAnime = new Map();
    for (const watch of state.data.episodeWatches) {
      if (watch.watchLanguage !== language) continue;
      const old = latestByAnime.get(String(watch.animeId));
      if (!old || new Date(watch.watchedAt) > new Date(old.watchedAt)) latestByAnime.set(String(watch.animeId), watch);
    }
    const rows = [...latestByAnime.values()].sort((a, b) => new Date(b.watchedAt) - new Date(a.watchedAt)).slice(0, 4);
    if (!rows.length) return renderEmptyState('🇪🇸', 'Пока нет записей на испанском', 'Выбери испанский язык в карточке аниме и отметь первую серию.', 'Найти аниме');
    return `<div class="recent-list">${rows.map((watch) => {
      const anime = map.get(String(watch.animeId));
      const user = getUserForAnime(watch.animeId);
      const seen = watchedEpisodeNumbers(getWatchesForAnime(watch.animeId)).size;
      return `<button class="recent-item" type="button" data-action="open-detail" data-id="${escapeHtml(watch.animeId)}" style="width:100%;border:0;border-top:1px solid var(--line);text-align:left;background:none;color:inherit;cursor:pointer"><span class="recent-cover">${escapeHtml(initialsOf(titleOf(anime)))}${anime?.coverImage ? `<img src="${escapeHtml(anime.coverImage)}" alt="" loading="lazy" data-cover-image>` : ''}</span><span class="recent-copy"><strong>${escapeHtml(titleOf(anime))}</strong><span>${STATUS_TEXT[user?.status] || 'В планах'} · последняя серия ${normalizedCount(watch.episodeNumber)}</span></span><span class="recent-side">${normalizedCount(seen)} / ${Number(anime?.totalEpisodes) || '—'}</span></button>`;
    }).join('')}</div>`;
  }

  // ---------- Statistics and activity calendar ----------
  function getSelectedStatistics() {
    return filterWatchesByLanguage(state.data.episodeWatches, state.statsLanguage)
      .filter((watch) => withinPeriod(watch, state.statsPeriod));
  }

  function renderStatistics() {
    const watches = getSelectedStatistics();
    const activeDays = countActiveDays(watches);
    return `
      <div class="page-heading stats-heading"><div><span class="eyebrow"><span class="eyebrow-dot"></span>Цифры и привычки</span><h1>Статистика</h1><p class="page-description">История каждого просмотра — от первой серии до сегодняшнего дня.</p></div>
        <div class="toolbar-filters"><select class="select-field" aria-label="Язык статистики" data-stats-language><option value="ALL" ${state.statsLanguage === 'ALL' ? 'selected' : ''}>Все языки</option><option value="SPANISH" ${state.statsLanguage === 'SPANISH' ? 'selected' : ''}>🇪🇸 Испанский</option><option value="RUSSIAN" ${state.statsLanguage === 'RUSSIAN' ? 'selected' : ''}>🇷🇺 Русский</option></select>
          <select class="select-field" aria-label="Период статистики" data-stats-period>${PERIODS.map(([value, label]) => `<option value="${value}" ${state.statsPeriod === value ? 'selected' : ''}>${label}</option>`).join('')}</select></div>
      </div>
      <section class="stats-overview"><article class="stats-overview-card"><span>Просмотрено серий</span><strong>${normalizedCount(watches.length)}</strong></article><article class="stats-overview-card"><span>Аниме</span><strong>${normalizedCount(uniqueAnimeCount(watches))}</strong></article><article class="stats-overview-card"><span>Время просмотра</span><strong>${formatHours(totalMinutes(watches))}</strong></article><article class="stats-overview-card"><span>Активных дней</span><strong>${normalizedCount(activeDays)}</strong></article></section>
      <section class="charts-grid" aria-label="Графики статистики">
        <article class="chart-card"><div class="chart-card-header"><div><h2>Просмотр по месяцам</h2><p>Число записей просмотров за месяц</p></div><span class="chart-value">${normalizedCount(watches.length)} сер.</span></div><canvas class="chart-canvas" id="chart-monthly" role="img" aria-label="График просмотра по месяцам"></canvas></article>
        <article class="chart-card"><div class="chart-card-header"><div><h2>Накопительный прогресс</h2><p>Серии, просмотренные за выбранный период</p></div><span class="chart-value">↗</span></div><canvas class="chart-canvas" id="chart-cumulative" role="img" aria-label="График накопительного прогресса"></canvas></article>
        <article class="chart-card donut-card"><div class="chart-card-header"><div><h2>Распределение языков</h2><p>По количеству записей в истории</p></div></div><canvas class="chart-canvas" id="chart-languages" role="img" aria-label="Круговая диаграмма языков"></canvas><div class="donut-legend" id="language-legend"></div></article>
        <article class="chart-card"><div class="chart-card-header"><div><h2>Дни недели</h2><p>Когда ты чаще смотришь серии</p></div></div><canvas class="chart-canvas" id="chart-weekdays" role="img" aria-label="Просмотры по дням недели"></canvas></article>
        <article class="chart-card wide"><div class="chart-card-header"><div><h2>Просмотр по годам</h2><p>Все годы, попавшие в выбранный период</p></div></div><canvas class="chart-canvas" id="chart-years" role="img" aria-label="Количество просмотренных серий по годам"></canvas></article>
      </section>
      ${renderActivityCalendar(filterWatchesByLanguage(state.data.episodeWatches, state.statsLanguage).filter((watch) => withinPeriod(watch, state.statsPeriod)), 'Календарь активности', 'calendar-stats', state.statsLanguage)}
      <p class="control-hint" style="margin:12px 2px 0">Повторный просмотр — отдельная запись и учитывается в количестве серий и времени. Прогресс аниме считает уникальные номера серий.</p>`;
  }

  function renderActivityCalendar(watches, title, id, selectedLanguage = 'ALL') {
    const now = startOfToday();
    const start = new Date(now);
    start.setDate(start.getDate() - (26 * 7 + start.getDay()));
    const weeks = [];
    const counts = groupByDay(watches);
    for (let week = 0; week < 27; week += 1) {
      const dates = [];
      for (let day = 0; day < 7; day += 1) {
        const date = new Date(start);
        date.setDate(start.getDate() + week * 7 + day);
        dates.push(date);
      }
      weeks.push(dates);
    }
    const monthLabels = [];
    let lastMonth = -1;
    weeks.forEach((week, index) => {
      const month = week[0].getMonth();
      if (month !== lastMonth && (index === 0 || index - monthLabels[monthLabels.length - 1]?.index >= 2)) {
        monthLabels.push({ index, text: new Intl.DateTimeFormat('ru-RU', { month: 'short' }).format(week[0]) });
      }
      lastMonth = month;
    });
    const cells = weeks.map((week) => week.map((date) => {
      const key = localDayKey(date);
      const count = counts.get(key) || 0;
      const level = count === 0 ? 0 : count === 1 ? 1 : count === 2 ? 2 : count === 3 ? 3 : 4;
      const future = date > now ? ' future' : '';
      const label = `${formatDate(date)} · ${count} ${count === 1 ? 'серия' : 'серий'}`;
      return `<span class="activity-cell level-${level}${future}" title="${escapeHtml(label)}" aria-label="${escapeHtml(label)}"></span>`;
    }).join('')).join('');
    const filter = id === 'calendar-spanish'
      ? `<select class="select-field" aria-label="Фильтр календаря" data-calendar-language><option value="SPANISH" selected>🇪🇸 Испанский</option></select>`
      : `<select class="select-field" aria-label="Фильтр календаря" data-calendar-language><option value="ALL" ${selectedLanguage === 'ALL' ? 'selected' : ''}>Все языки</option><option value="SPANISH" ${selectedLanguage === 'SPANISH' ? 'selected' : ''}>🇪🇸 Испанский</option><option value="RUSSIAN" ${selectedLanguage === 'RUSSIAN' ? 'selected' : ''}>🇷🇺 Русский</option></select>`;
    return `<section class="activity-panel" id="${id}"><div class="activity-header"><div><h2 class="activity-title">${title}</h2><p class="activity-subtitle">За последние 6 месяцев · серия определяет интенсивность</p></div><div class="activity-controls">${filter}</div></div>
      <div class="activity-scroll"><div class="activity-months" style="grid-template-columns:repeat(${weeks.length},minmax(10px,1fr))">${monthLabels.map(({ index, text }) => `<span style="grid-column:${index + 1}">${escapeHtml(text)}</span>`).join('')}</div>
        <div class="activity-body"><div class="activity-weekdays"><span></span><span>Пн</span><span></span><span>Ср</span><span></span><span>Пт</span><span></span></div><div class="activity-grid" style="grid-template-columns:repeat(${weeks.length},minmax(10px,1fr))">${cells}</div></div></div>
      <div class="activity-legend"><span>Меньше</span>${[0, 1, 2, 3, 4].map((level) => `<span class="activity-cell level-${level}" aria-hidden="true"></span>`).join('')}<span>Больше</span></div></section>`;
  }

  function chartSeries() {
    const watches = getSelectedStatistics();
    const now = new Date();
    const monthCounts = groupByMonth(watches);
    const months = [];
    for (let offset = 11; offset >= 0; offset -= 1) {
      const date = new Date(now.getFullYear(), now.getMonth() - offset, 1);
      const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
      months.push({ key, label: formatMonth(date.getFullYear(), date.getMonth()), value: monthCounts.get(key) || 0, year: date.getFullYear(), month: date.getMonth() });
    }
    const firstKey = months[0].key;
    const baseline = watches.filter((watch) => {
      const date = new Date(watch.watchedAt);
      const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
      return key < firstKey;
    }).length;
    let cumulative = baseline;
    const cumulativeMonths = months.map((month) => ({ ...month, value: (cumulative += month.value) }));
    const weekdays = Array(7).fill(0);
    for (const watch of watches) {
      const weekday = new Date(watch.watchedAt).getDay();
      if (Number.isFinite(weekday)) weekdays[(weekday + 6) % 7] += 1;
    }
    const yearsMap = groupByYear(watches);
    const existingYears = [...yearsMap.keys()].filter(Number.isFinite);
    const firstYear = existingYears.length ? Math.max(Math.min(...existingYears), now.getFullYear() - 7) : now.getFullYear() - 4;
    const lastYear = Math.max(now.getFullYear(), existingYears.length ? Math.max(...existingYears) : now.getFullYear());
    const years = [];
    for (let year = firstYear; year <= lastYear; year += 1) years.push({ label: String(year), value: yearsMap.get(year) || 0 });
    const langTotals = {
      SPANISH: watches.filter((watch) => watch.watchLanguage === 'SPANISH').length,
      RUSSIAN: watches.filter((watch) => watch.watchLanguage === 'RUSSIAN').length
    };
    return { watches, months, cumulativeMonths, weekdays, years, langTotals };
  }

  // ---------- Anime detail page ----------
  function renderDetail(anime, userAnime) {
    const watches = getWatchesForAnime(anime.id);
    const seen = watchedEpisodeNumbers(watches).size;
    const total = Number(anime.totalEpisodes) || 0;
    const percent = total ? Math.min(100, Math.round(seen / total * 100)) : 0;
    const preferredLanguage = WATCH_LANGUAGES.has(userAnime.preferredLanguage) ? userAnime.preferredLanguage : state.defaultLanguage;
    const preferredAudio = AUDIO_LANGUAGES.has(userAnime.preferredAudio) ? userAnime.preferredAudio : (preferredLanguage === 'RUSSIAN' ? 'RUSSIAN' : 'SPANISH');
    const preferredSubtitle = SUBTITLE_LANGUAGES.has(userAnime.preferredSubtitle) ? userAnime.preferredSubtitle : 'NONE';
    const nextEpisodes = total ? findUnwatchedEpisodes(watches, total, 5).length : 1;
    const recent = [...watches].sort((a, b) => new Date(b.watchedAt) - new Date(a.watchedAt)).slice(0, 14);
    const languageCounts = ['SPANISH', 'RUSSIAN'].map((language) => ({ language, count: watches.filter((watch) => watch.watchLanguage === language).length }));
    const studios = Array.isArray(anime.studios) ? anime.studios : [];
    const genres = Array.isArray(anime.genres) ? anime.genres : [];
    const cover = anime.coverImage ? `<img src="${escapeHtml(anime.coverImage)}" alt="Обложка: ${escapeHtml(titleOf(anime))}" data-cover-image>` : '';
    const description = anime.description ? escapeHtml(stripHtml(anime.description)) : 'Описание не добавлено. Если аниме найдено через AniList, информация появится здесь.';
    return `<button class="back-link" type="button" data-action="back-library">← <span>Назад в библиотеку</span></button>
      <section class="detail-hero">
        <div class="detail-poster" style="background:${posterColor(titleOf(anime))}"><div class="poster-placeholder"><span>${escapeHtml(initialsOf(titleOf(anime)))}</span></div>${cover}</div>
        <div class="detail-content"><span class="eyebrow"><span class="eyebrow-dot"></span>${escapeHtml(anime.format || 'ANIME')} · ${escapeHtml(anime.year || 'год неизвестен')}</span><h1>${escapeHtml(titleOf(anime))}</h1>${anime.nativeTitle && anime.nativeTitle !== titleOf(anime) ? `<div class="detail-native">${escapeHtml(anime.nativeTitle)}</div>` : ''}
          <div class="detail-meta"><span>${total ? `${normalizedCount(total)} серий` : 'Серии не указаны'}</span><span>${escapeHtml(anime.status || 'Статус неизвестен')}</span>${studios.length ? `<span>${escapeHtml(studios.join(', '))}</span>` : ''}</div>
          <p class="detail-description">${description}</p>${genres.length ? `<div class="genre-list">${genres.slice(0, 10).map((genre) => `<span class="genre-tag">${escapeHtml(genre)}</span>`).join('')}</div>` : ''}
        </div>
      </section>
      <section class="detail-grid">
        <div class="panel detail-progress-panel"><div class="panel-title-row"><h2>Мой прогресс</h2><span class="language-tag">${languageName(preferredLanguage)} · далее</span></div>
          <div class="detail-progress-main"><div><strong>${normalizedCount(seen)}${total ? ` <span style="font-size:19px;color:var(--muted);font-weight:500">/ ${normalizedCount(total)}</span>` : ''}</strong><span>уникальных серий · ${normalizedCount(watches.length)} записей всего</span></div><span class="percentage">${total ? `${percent}%` : '—'}</span></div>
          <div class="progress-line detail-line"><span style="width:${percent}%"></span></div>
          <div style="display:flex;align-items:center;gap:9px;flex-wrap:wrap;color:var(--muted);font-size:10px"><span>${STATUS_TEXT[userAnime.status] || 'В планах'}</span><span>·</span><span>Начато ${formatDate(userAnime.startedAt, true)}</span>${userAnime.completedAt ? `<span>·</span><span>Завершено ${formatDate(userAnime.completedAt, true)}</span>` : ''}</div>
          <div class="detail-language-stats">${languageCounts.map(({ language, count }) => `<span class="detail-language-pill">${languageName(language)} · ${normalizedCount(count)} сер.</span>`).join('')}<span class="detail-language-pill">⏱ ${formatHours(totalMinutes(watches))}</span></div>
        </div>
        <div class="panel detail-controls-panel"><div class="panel-title-row"><h2>Отметить просмотр</h2><span style="color:var(--green);font-size:10px">Сохраняется сразу</span></div>
          <div class="form-row"><div class="form-field"><label class="form-label" for="watch-language">Язык просмотра</label><select id="watch-language" class="select-field" data-detail-pref="watchLanguage"><option value="SPANISH" ${preferredLanguage === 'SPANISH' ? 'selected' : ''}>🇪🇸 Испанский</option><option value="RUSSIAN" ${preferredLanguage === 'RUSSIAN' ? 'selected' : ''}>🇷🇺 Русский</option></select></div>
            <div class="form-field"><label class="form-label" for="anime-status">Статус</label><select id="anime-status" class="select-field" data-detail-status>${Object.entries(STATUS_TEXT).map(([value, label]) => `<option value="${value}" ${userAnime.status === value ? 'selected' : ''}>${label}</option>`).join('')}</select></div></div>
          <div class="form-row"><div class="form-field"><label class="form-label" for="audio-language">Аудио</label><select id="audio-language" class="select-field" data-detail-pref="audioLanguage">${[['SPANISH','🇪🇸 Испанский'],['RUSSIAN','🇷🇺 Русский'],['JAPANESE','🇯🇵 Японский'],['OTHER','Другое']].map(([value,label]) => `<option value="${value}" ${preferredAudio === value ? 'selected' : ''}>${label}</option>`).join('')}</select></div>
            <div class="form-field"><label class="form-label" for="subtitle-language">Субтитры</label><select id="subtitle-language" class="select-field" data-detail-pref="subtitleLanguage">${[['SPANISH','🇪🇸 Испанские'],['RUSSIAN','🇷🇺 Русские'],['NONE','Нет'],['OTHER','Другие']].map(([value,label]) => `<option value="${value}" ${preferredSubtitle === value ? 'selected' : ''}>${label}</option>`).join('')}</select></div></div>
          <div class="quick-buttons"><button class="button button-primary" type="button" data-action="mark-episodes" data-count="1" ${total && nextEpisodes === 0 ? 'disabled' : ''}>＋ 1 серия</button><button class="button" type="button" data-action="mark-episodes" data-count="5" ${total && nextEpisodes === 0 ? 'disabled' : ''}>＋ 5 серий</button><button class="button" type="button" data-action="mark-all" ${total && nextEpisodes === 0 ? 'disabled' : ''}>Всё</button></div>
          <p class="control-hint">Следующая серия автоматически отмечается выбранным языком. Пересмотры остаются отдельными записями.</p>
          <div class="watch-rewatch"><input class="field" type="number" min="1" ${total ? `max="${total}"` : ''} value="${Math.max(1, Math.min(total || seen || 1, seen || 1))}" aria-label="Номер серии для повтора" data-rewatch-episode><button class="button button-small" type="button" data-action="rewatch-episode">↻ Записать повтор</button></div>
          <div class="form-field" style="margin:13px 0 0"><label class="form-label" for="user-rating">Моя оценка</label><select id="user-rating" class="select-field" data-detail-rating><option value="" ${!userAnime.rating ? 'selected' : ''}>Без оценки</option>${Array.from({ length: 10 }, (_, index) => index + 1).map((rating) => `<option value="${rating}" ${Number(userAnime.rating) === rating ? 'selected' : ''}>${rating} / 10${rating === 10 ? ' · шедевр' : ''}</option>`).join('')}</select></div>
          <div class="form-field" style="margin:0"><label class="form-label" for="anime-notes">Заметки</label><textarea id="anime-notes" class="textarea-field" placeholder="Впечатления, новые слова…" data-detail-notes>${escapeHtml(userAnime.notes || '')}</textarea></div>
        </div>
      </section>
      <section class="panel history-panel"><div class="section-head"><div><h2 class="section-title">История просмотров</h2><p class="section-subtitle">Каждый эпизод и повтор сохранены отдельно${watches.length ? ` · ${normalizedCount(watches.length)} записей` : ''}</p></div></div>
        ${recent.length ? `<div class="history-table-wrap"><table class="history-table"><thead><tr><th>Серия</th><th>Язык просмотра</th><th>Аудио / субтитры</th><th>Дата</th></tr></thead><tbody>${recent.map((watch) => `<tr><td>Эпизод ${normalizedCount(watch.episodeNumber)}${watch.rewatch ? '<span class="rewatch-tag">↻ повтор</span>' : ''}</td><td><span class="watch-lang">${languageName(watch.watchLanguage)}</span></td><td>${audioName(watch.audioLanguage)} · ${subtitleName(watch.subtitleLanguage)}</td><td>${formatDate(watch.watchedAt, true)}</td></tr>`).join('')}</tbody></table></div>` : renderEmptyState('◷', 'Записей пока нет', 'Нажми «＋ 1 серия», чтобы начать вести историю просмотра.')}
      </section>`;
  }

  function findUnwatchedEpisodes(watches, total, limit = Infinity) {
    const seen = watchedEpisodeNumbers(watches);
    const missing = [];
    for (let number = 1; number <= total && missing.length < limit; number += 1) {
      if (!seen.has(number)) missing.push(number);
    }
    return missing;
  }

  async function recordEpisodes(animeId, episodeNumbers, explicitRewatch = false) {
    const user = getUserForAnime(animeId);
    const anime = getAnimeMap().get(String(animeId));
    if (!user || !anime) return;
    const watchLanguage = WATCH_LANGUAGES.has(user.preferredLanguage) ? user.preferredLanguage : state.defaultLanguage;
    const audioLanguage = AUDIO_LANGUAGES.has(user.preferredAudio) ? user.preferredAudio : (watchLanguage === 'RUSSIAN' ? 'RUSSIAN' : 'SPANISH');
    const subtitleLanguage = SUBTITLE_LANGUAGES.has(user.preferredSubtitle) ? user.preferredSubtitle : 'NONE';
    const existing = getWatchesForAnime(animeId);
    const seen = watchedEpisodeNumbers(existing);
    const now = new Date();
    const operations = [];
    const uniqueNewEpisodes = new Set(seen);
    for (const episodeNumber of episodeNumbers) {
      const number = Math.floor(Number(episodeNumber));
      if (!Number.isFinite(number) || number < 1 || (Number(anime.totalEpisodes) > 0 && number > Number(anime.totalEpisodes))) continue;
      const rewatch = explicitRewatch || seen.has(number);
      operations.push({ store: 'episodeWatches', value: {
        id: makeId('watch'), animeId: anime.id, userAnimeId: user.id,
        episodeNumber: number, watchedAt: now.toISOString(), watchLanguage,
        audioLanguage, subtitleLanguage, rewatch
      } });
      uniqueNewEpisodes.add(number);
    }
    if (!operations.length) return;
    const updatedUser = { ...user, updatedAt: now.toISOString() };
    if (!updatedUser.startedAt) updatedUser.startedAt = localDayKey(now);
    if (['PLANNING', 'PAUSED', 'DROPPED'].includes(updatedUser.status)) updatedUser.status = 'WATCHING';
    if (Number(anime.totalEpisodes) > 0 && uniqueNewEpisodes.size >= Number(anime.totalEpisodes)) {
      updatedUser.status = 'COMPLETED';
      updatedUser.completedAt = localDayKey(now);
    }
    operations.push({ store: 'userAnime', value: updatedUser });
    await dbWriteBatch(operations);
    await refreshData();
    render();
    const count = operations.length - 1;
    showToast(count === 1 ? `Серия ${episodeNumbers[0]} записана · ${languageName(watchLanguage)}` : `${normalizedCount(count)} серий записано · ${languageName(watchLanguage)}`);
  }

  // ---------- Settings, backup, import, demo ----------
  function renderSettings() {
    const animeCount = state.data.anime.length;
    const libraryCount = state.data.userAnime.length;
    const watchCount = state.data.episodeWatches.length;
    return `<div class="page-heading"><div><span class="eyebrow"><span class="eyebrow-dot"></span>Твоё пространство</span><h1>Настройки</h1><p class="page-description">Управляй резервными копиями и личными данными на этом устройстве.</p></div></div>
      <div class="settings-grid"><div class="settings-stack">
        <section class="panel settings-card"><h2>Резервная копия</h2><p>Экспортируй историю в JSON, чтобы сохранить её или перенести на другое устройство.</p>
          <div class="setting-row"><div class="setting-info"><strong>Export data</strong><span>Вся библиотека, история просмотров и настройки</span></div><button class="button button-small" type="button" data-action="export-data">↓ Экспорт</button></div>
          <div class="setting-row"><div class="setting-info"><strong>Import data</strong><span>Предварительный просмотр и безопасное объединение без дубликатов</span></div><button class="button button-small" type="button" data-action="trigger-import">↑ Импорт</button></div>
          <input class="hidden-file" id="import-file" type="file" accept="application/json,.json" aria-label="Выбрать файл резервной копии">
        </section>
        <section class="panel settings-card"><h2>Демо-данные</h2><p>Добавь 18 аниме, несколько месяцев истории, два языка просмотра и повторы, чтобы посмотреть на заполненную статистику.</p>
          <div class="setting-row"><div class="setting-info"><strong>Load demo data</strong><span>Добавляет примеры, не удаляя и не заменяя твою библиотеку</span></div><button class="button button-small" type="button" data-action="load-demo">✦ Загрузить</button></div>
        </section>
        <section class="panel settings-card"><h2>Удаление</h2><p>Очистка удалит аниме, пользовательскую библиотеку, историю и настройки из IndexedDB этого браузера.</p>
          <div class="setting-row"><div class="setting-info"><strong>Delete all data</strong><span>Действие необратимо. Сначала скачай резервную копию.</span></div><button class="button button-danger button-small" type="button" data-action="open-delete">Удалить данные</button></div>
        </section>
      </div>
      <div class="settings-stack">
        <section class="panel settings-card"><h2>Предпочтения</h2><p>Эти настройки хранятся только в локальной базе.</p>
          <div class="setting-row"><div class="setting-info"><strong>Язык по умолчанию</strong><span>Для нового аниме и быстрых отметок</span></div><select class="select-field" style="width:auto;min-width:145px" data-default-language><option value="SPANISH" ${state.defaultLanguage === 'SPANISH' ? 'selected' : ''}>🇪🇸 Испанский</option><option value="RUSSIAN" ${state.defaultLanguage === 'RUSSIAN' ? 'selected' : ''}>🇷🇺 Русский</option></select></div>
        </section>
        <section class="panel settings-card"><h2>Локальная база</h2><p>Все записи читаются и записываются в IndexedDB — серверная база не используется.</p>
          <div class="storage-summary"><div class="storage-cell"><strong>${normalizedCount(animeCount)}</strong><span>аниме</span></div><div class="storage-cell"><strong>${normalizedCount(libraryCount)}</strong><span>в библиотеке</span></div><div class="storage-cell"><strong>${normalizedCount(watchCount)}</strong><span>просмотров</span></div></div>
          <div class="about-privacy"><span>🔒</span><p>Данные не покидают браузер. Поиск в каталоге отправляет поисковый запрос напрямую в публичный AniList API; просмотр и статистика работают офлайн после загрузки приложения.</p></div>
        </section>
        <section class="panel settings-card"><h2>Установка и офлайн</h2><p>Приложение можно установить на Android из браузера. Оболочка кэшируется service worker на GitHub Pages и localhost. Открытие через file:// поддерживает локальную базу, но браузеры не разрешают service worker для такого адреса.</p><div class="setting-row"><div class="setting-info"><strong>Состояние сети</strong><span>${navigator.onLine ? 'Сейчас есть подключение' : 'Сейчас офлайн'}</span></div><span class="local-dot" style="background:${navigator.onLine ? 'var(--green)' : 'var(--yellow)'}"></span></div></section>
      </div></div>`;
  }

  function exportData() {
    const payload = {
      format: 'AnimeSpanishTrackerBackup', version: 1, exportedAt: new Date().toISOString(),
      anime: state.data.anime, userAnime: state.data.userAnime,
      episodeWatches: state.data.episodeWatches, settings: state.data.settings
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `anime-tracker-backup-${todayKey()}.json`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    showToast('Резервная копия JSON скачана.');
  }

  function validateBackup(payload) {
    if (!payload || typeof payload !== 'object') throw new Error('Файл не похож на резервную копию Anime Spanish Tracker.');
    for (const key of STORE_NAMES) if (!Array.isArray(payload[key])) throw new Error(`В резервной копии отсутствует список «${key}».`);
    return payload;
  }

  async function mergeBackup(payload) {
    validateBackup(payload);
    await refreshData();
    const existingAnimeById = new Map(state.data.anime.map((item) => [String(item.id), item]));
    const existingAnimeByAniList = new Map(state.data.anime.filter((item) => item.anilistId != null).map((item) => [String(item.anilistId), item]));
    const animeIdMap = new Map();
    const operations = [];

    for (const incoming of payload.anime) {
      if (!incoming || incoming.id == null) continue;
      const byId = existingAnimeById.get(String(incoming.id));
      const byAniList = incoming.anilistId != null ? existingAnimeByAniList.get(String(incoming.anilistId)) : null;
      const current = byId || byAniList;
      const targetId = current?.id ?? incoming.id;
      animeIdMap.set(String(incoming.id), targetId);
      const item = { ...current, ...incoming, id: targetId };
      if (!item.durationPerEpisode) item.durationPerEpisode = 24;
      if (!current || JSON.stringify(current) !== JSON.stringify(item)) operations.push({ store: 'anime', value: item });
    }

    const existingUsersByAnime = new Map(state.data.userAnime.map((user) => [String(user.animeId), user]));
    const existingUserIds = new Set(state.data.userAnime.map((user) => String(user.id)));
    const userIdMap = new Map();
    const mergedUsers = new Map(state.data.userAnime.map((item) => [String(item.id), item]));
    for (const incoming of payload.userAnime) {
      if (!incoming || incoming.id == null || incoming.animeId == null) continue;
      const mappedAnimeId = animeIdMap.get(String(incoming.animeId)) ?? incoming.animeId;
      const current = existingUsersByAnime.get(String(mappedAnimeId));
      const targetId = current?.id ?? (existingUserIds.has(String(incoming.id)) ? makeId('user-anime') : incoming.id);
      userIdMap.set(String(incoming.id), targetId);
      const item = { ...current, ...incoming, id: targetId, animeId: mappedAnimeId };
      mergedUsers.set(String(targetId), item);
      if (!current || JSON.stringify(current) !== JSON.stringify(item)) operations.push({ store: 'userAnime', value: item });
      existingUsersByAnime.set(String(mappedAnimeId), item);
      existingUserIds.add(String(targetId));
    }

    const existingWatchIds = new Set(state.data.episodeWatches.map((watch) => String(watch.id)));
    const watchSignatures = new Set(state.data.episodeWatches.map(watchSignature));
    let addedWatches = 0;
    for (const incoming of payload.episodeWatches) {
      if (!incoming || incoming.animeId == null || !Number(incoming.episodeNumber)) continue;
      const mappedAnimeId = animeIdMap.get(String(incoming.animeId)) ?? incoming.animeId;
      const mappedUserId = userIdMap.get(String(incoming.userAnimeId)) ?? incoming.userAnimeId;
      const watch = {
        ...incoming,
        id: incoming.id || makeId('watch'),
        animeId: mappedAnimeId,
        userAnimeId: mappedUserId,
        watchLanguage: WATCH_LANGUAGES.has(incoming.watchLanguage) ? incoming.watchLanguage : 'SPANISH',
        audioLanguage: AUDIO_LANGUAGES.has(incoming.audioLanguage) ? incoming.audioLanguage : 'OTHER',
        subtitleLanguage: SUBTITLE_LANGUAGES.has(incoming.subtitleLanguage) ? incoming.subtitleLanguage : 'OTHER',
        rewatch: Boolean(incoming.rewatch)
      };
      const signature = watchSignature(watch);
      if (existingWatchIds.has(String(watch.id)) || watchSignatures.has(signature)) continue;
      operations.push({ store: 'episodeWatches', value: watch });
      existingWatchIds.add(String(watch.id));
      watchSignatures.add(signature);
      addedWatches += 1;
    }

    const existingSettings = new Map(state.data.settings.map((item) => [String(item.id), item]));
    for (const incoming of payload.settings) {
      if (!incoming || incoming.id == null) continue;
      const item = { ...existingSettings.get(String(incoming.id)), ...incoming };
      operations.push({ store: 'settings', value: item });
    }
    await dbWriteBatch(operations);
    await refreshData();
    return { addedWatches, operations: operations.length };
  }

  function watchSignature(watch) {
    return [watch.animeId, watch.episodeNumber, watch.watchedAt, watch.watchLanguage, Boolean(watch.rewatch)].join('|');
  }

  function openImportModal(payload) {
    state.pendingImport = payload;
    state.modal = 'import';
    const animeCount = payload.userAnime.length || payload.anime.length;
    modalRoot.innerHTML = `<div class="modal-backdrop" data-modal-backdrop><section class="modal-card" role="dialog" aria-modal="true" aria-labelledby="import-title" style="max-width:460px"><header class="modal-header"><div><h2 id="import-title">Проверить импорт</h2><p>Файл готов к безопасному объединению с текущими данными.</p></div><button class="modal-close" type="button" data-action="close-modal" aria-label="Закрыть">×</button></header><div class="modal-body"><div class="import-summary"><strong>Найдено:</strong><br>${normalizedCount(animeCount)} аниме в библиотеке<br>${normalizedCount(payload.episodeWatches.length)} просмотров серий<br>${normalizedCount(payload.settings.length)} настроек</div><p class="control-hint">Совпадающие записи с теми же идентификаторами будут пропущены. Импорт объединит данные, а не очистит текущую базу.</p><div style="display:flex;justify-content:flex-end;gap:8px;margin-top:18px"><button class="button" type="button" data-action="close-modal">Отмена</button><button class="button button-primary" type="button" data-action="confirm-import">Импортировать</button></div></div></section></div>`;
  }

  async function performDelete() {
    await dbWriteBatch(STORE_NAMES.map((store) => ({ store, type: 'clear' })));
    state.modal = null;
    modalRoot.innerHTML = '';
    state.detailId = null;
    state.route = 'dashboard';
    state.defaultLanguage = 'SPANISH';
    await dbWriteBatch([{ store: 'settings', value: { id: 'preferences', value: { defaultLanguage: 'SPANISH' }, updatedAt: new Date().toISOString() } }]);
    await refreshData();
    navigate('dashboard');
    showToast('Локальные данные удалены.');
  }

  // ---------- Demo data ----------
  const DEMO_ANIME = [
    { slug: 'frieren', title: 'Frieren: Beyond Journey’s End', native: '葬送のフリーレン', year: 2023, total: 28, duration: 24, status: 'WATCHING', rating: 9, count: 20, days: 172, language: 'SPANISH', rewatch: [{ episode: 1, language: 'RUSSIAN', daysAgo: 28 }, { episode: 2, language: 'RUSSIAN', daysAgo: 27 }], genres: ['Приключения','Фэнтези','Драма'] },
    { slug: 'dungeon-meshi', title: 'Delicious in Dungeon', native: 'ダンジョン飯', year: 2024, total: 24, duration: 24, status: 'COMPLETED', rating: 9, count: 24, days: 124, language: 'SPANISH', genres: ['Приключения','Комедия','Фэнтези'] },
    { slug: 'spy-family', title: 'SPY x FAMILY', native: 'スパイファミリー', year: 2022, total: 37, duration: 24, status: 'WATCHING', rating: 8, count: 19, days: 109, language: 'RUSSIAN', rewatch: [{ episode: 1, language: 'SPANISH', daysAgo: 9 }], genres: ['Экшен','Комедия'] },
    { slug: 'one-piece', title: 'One Piece', native: 'ワンピース', year: 1999, total: 1100, duration: 24, status: 'WATCHING', rating: 10, count: 31, days: 166, language: 'SPANISH', genres: ['Приключения','Экшен'] },
    { slug: 'jujutsu-kaisen', title: 'Jujutsu Kaisen', native: '呪術廻戦', year: 2020, total: 47, duration: 24, status: 'PAUSED', rating: 8, count: 16, days: 95, language: 'RUSSIAN', genres: ['Экшен','Сверхъестественное'] },
    { slug: 'violet-evergarden', title: 'Violet Evergarden', native: 'ヴァイオレット・エヴァーガーデン', year: 2018, total: 13, duration: 24, status: 'COMPLETED', rating: 10, count: 13, days: 310, language: 'SPANISH', rewatch: [{ episode: 1, language: 'SPANISH', daysAgo: 18 }, { episode: 2, language: 'SPANISH', daysAgo: 17 }], genres: ['Драма','Фэнтези'] },
    { slug: 'steins-gate', title: 'Steins;Gate', native: 'シュタインズ・ゲート', year: 2011, total: 24, duration: 24, status: 'COMPLETED', rating: 10, count: 24, days: 430, language: 'RUSSIAN', genres: ['Научная фантастика','Триллер'] },
    { slug: 'haikyuu', title: 'Haikyu!!', native: 'ハイキュー!!', year: 2014, total: 85, duration: 24, status: 'WATCHING', rating: 9, count: 21, days: 80, language: 'SPANISH', genres: ['Спорт','Комедия'] },
    { slug: 'mob-psycho', title: 'Mob Psycho 100', native: 'モブサイコ100', year: 2016, total: 37, duration: 24, status: 'COMPLETED', rating: 9, count: 37, days: 350, language: 'SPANISH', genres: ['Экшен','Комедия'] },
    { slug: 'death-note', title: 'Death Note', native: 'デスノート', year: 2006, total: 37, duration: 23, status: 'COMPLETED', rating: 9, count: 37, days: 690, language: 'RUSSIAN', genres: ['Триллер','Сверхъестественное'] },
    { slug: 'chainsaw-man', title: 'Chainsaw Man', native: 'チェンソーマン', year: 2022, total: 12, duration: 24, status: 'COMPLETED', rating: 8, count: 12, days: 56, language: 'SPANISH', genres: ['Экшен','Ужасы'] },
    { slug: 'blue-lock', title: 'Blue Lock', native: 'ブルーロック', year: 2022, total: 24, duration: 24, status: 'PLANNING', rating: 0, count: 0, days: 42, language: 'SPANISH', genres: ['Спорт','Драма'] },
    { slug: 'bocchi', title: 'Bocchi the Rock!', native: 'ぼっち・ざ・ろっく！', year: 2022, total: 12, duration: 24, status: 'COMPLETED', rating: 9, count: 12, days: 210, language: 'SPANISH', genres: ['Музыка','Комедия'] },
    { slug: 'vinland-saga', title: 'Vinland Saga', native: 'ヴィンランド・サガ', year: 2019, total: 48, duration: 24, status: 'PAUSED', rating: 9, count: 25, days: 73, language: 'RUSSIAN', genres: ['Приключения','Драма'] },
    { slug: 'kaguya-sama', title: 'Kaguya-sama: Love Is War', native: 'かぐや様は告らせたい', year: 2019, total: 37, duration: 24, status: 'COMPLETED', rating: 9, count: 37, days: 290, language: 'SPANISH', genres: ['Комедия','Романтика'] },
    { slug: 'attack-on-titan', title: 'Attack on Titan', native: '進撃の巨人', year: 2013, total: 89, duration: 24, status: 'COMPLETED', rating: 10, count: 89, days: 520, language: 'RUSSIAN', genres: ['Экшен','Драма'] },
    { slug: 'apothecary-diaries', title: 'The Apothecary Diaries', native: '薬屋のひとりごと', year: 2023, total: 48, duration: 24, status: 'WATCHING', rating: 9, count: 15, days: 61, language: 'SPANISH', genres: ['Драма','Тайна'] },
    { slug: 'odd-taxi', title: 'ODDTAXI', native: 'オッドタクシー', year: 2021, total: 13, duration: 24, status: 'DROPPED', rating: 7, count: 5, days: 155, language: 'RUSSIAN', genres: ['Тайна','Драма'] }
  ];

  async function loadDemoData() {
    const now = new Date();
    const operations = [];
    for (const [index, item] of DEMO_ANIME.entries()) {
      const animeId = `demo-${item.slug}`;
      const userId = `demo-user-${item.slug}`;
      const created = new Date(now);
      created.setDate(created.getDate() - (item.days + 30));
      const firstWatch = new Date(now);
      firstWatch.setDate(firstWatch.getDate() - item.days);
      const anime = {
        id: animeId, anilistId: null, title: item.title, englishTitle: item.title, nativeTitle: item.native,
        description: `${item.title} — пример записи в демо-библиотеке Anime Spanish Tracker.`, coverImage: '', bannerImage: '',
        totalEpisodes: item.total, genres: item.genres, year: item.year, format: 'TV', status: 'FINISHED',
        studios: [], durationPerEpisode: item.duration
      };
      const user = {
        id: userId, animeId, status: item.status, rating: item.rating || null,
        startedAt: item.count ? localDayKey(firstWatch) : null,
        completedAt: item.status === 'COMPLETED' ? localDayKey(now) : null,
        notes: '', createdAt: created.toISOString(), updatedAt: now.toISOString(),
        preferredLanguage: item.language,
        preferredAudio: item.language,
        preferredSubtitle: item.language === 'SPANISH' ? 'SPANISH' : 'RUSSIAN'
      };
      operations.push({ store: 'anime', value: anime }, { store: 'userAnime', value: user });

      const groups = Math.max(1, Math.ceil(item.count / 2));
      for (let episode = 1; episode <= item.count; episode += 1) {
        const group = Math.floor((episode - 1) / 2);
        const daysAgo = groups <= 1 ? 0 : Math.max(0, Math.round(item.days - (item.days * group / (groups - 1))));
        const watchedAt = demoTimestamp(daysAgo, 17 + ((episode + index) % 6), (episode * 7 + index * 11) % 60);
        let language = item.language;
        if (item.slug === 'frieren' && episode <= 2) language = 'RUSSIAN';
        if (item.slug === 'spy-family' && episode % 5 === 0) language = 'SPANISH';
        if (item.slug === 'one-piece' && episode % 7 === 0) language = 'RUSSIAN';
        if (item.slug === 'jujutsu-kaisen' && episode % 6 === 0) language = 'SPANISH';
        const audio = language;
        const subtitle = language === 'SPANISH' ? (episode % 3 === 0 ? 'NONE' : 'SPANISH') : 'RUSSIAN';
        operations.push({ store: 'episodeWatches', value: {
          id: `demo-watch-${item.slug}-${episode}-main`, animeId, userAnimeId: userId,
          episodeNumber: episode, watchedAt, watchLanguage: language,
          audioLanguage: audio, subtitleLanguage: subtitle, rewatch: false
        } });
      }
      for (const [repeatIndex, repeat] of (item.rewatch || []).entries()) {
        operations.push({ store: 'episodeWatches', value: {
          id: `demo-watch-${item.slug}-${repeat.episode}-repeat-${repeatIndex + 1}`,
          animeId, userAnimeId: userId, episodeNumber: repeat.episode,
          watchedAt: demoTimestamp(repeat.daysAgo, 20 + repeatIndex, 14),
          watchLanguage: repeat.language, audioLanguage: repeat.language,
          subtitleLanguage: repeat.language, rewatch: true
        } });
      }
    }
    const preference = state.data.settings.find((item) => item.id === 'preferences');
    if (!preference) operations.push({ store: 'settings', value: { id: 'preferences', value: { defaultLanguage: state.defaultLanguage }, updatedAt: now.toISOString() } });
    const existingIds = new Map(STORE_NAMES.map((store) => [store, new Set(state.data[store].map((record) => String(record.id)))]));
    const additions = operations.filter((operation) => {
      const ids = existingIds.get(operation.store);
      const id = String(operation.value.id);
      if (ids.has(id)) return false;
      ids.add(id);
      return true;
    });
    await dbWriteBatch(additions);
    await refreshData();
    render();
    showToast(additions.length ? 'Демо-библиотека загружена: 18 аниме и история на двух языках.' : 'Демо-данные уже добавлены — существующие записи не изменены.');
  }

  function demoTimestamp(daysAgo, hour, minute) {
    const date = new Date();
    date.setDate(date.getDate() - daysAgo);
    date.setHours(hour, minute, 0, 0);
    return date.toISOString();
  }

  // ---------- AniList API and add flow ----------
  const ANILIST_QUERY = `query ($search: String) { Page(page: 1, perPage: 10) { media(search: $search, type: ANIME, isAdult: false, sort: SEARCH_MATCH) { id title { romaji english native userPreferred } description(asHtml: false) coverImage { large extraLarge medium } bannerImage episodes genres seasonYear format status duration studios(isMain: true) { nodes { name } } } } }`;

  async function searchAniList(query) {
    const clean = query.trim();
    if (clean.length < 2) {
      state.searchResults = [];
      state.searchMessage = 'Введи хотя бы два символа для поиска.';
      renderSearchResults();
      return;
    }
    state.searching = true;
    state.searchMessage = '';
    state.searchResults = [];
    renderSearchResults();
    try {
      const response = await fetch('https://graphql.anilist.co', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
        body: JSON.stringify({ query: ANILIST_QUERY, variables: { search: clean } })
      });
      if (!response.ok) throw new Error(response.status === 429 ? 'AniList временно ограничил частоту запросов. Попробуй позже.' : `AniList ответил с ошибкой (${response.status}).`);
      const payload = await response.json();
      if (payload.errors?.length) throw new Error(payload.errors[0].message || 'Не удалось выполнить поиск AniList.');
      state.searchResults = payload.data?.Page?.media || [];
      state.searchMessage = state.searchResults.length ? '' : 'Ничего не найдено. Попробуй другое название или добавь аниме вручную.';
    } catch (error) {
      state.searchResults = [];
      state.searchMessage = navigator.onLine
        ? `${error.message || 'Не удалось связаться с AniList.'} Можно добавить аниме вручную.`
        : 'Поиск AniList недоступен офлайн. Сохранённая библиотека и статистика продолжают работать.';
    } finally {
      state.searching = false;
      renderSearchResults();
    }
  }

  function renderAddModal() {
    state.modal = 'add';
    state.searchResults = [];
    state.searchMessage = '';
    state.manualOpen = false;
    modalRoot.innerHTML = `<div class="modal-backdrop" data-modal-backdrop><section class="modal-card" role="dialog" aria-modal="true" aria-labelledby="add-title"><header class="modal-header"><div><h2 id="add-title">Добавить аниме</h2><p>Ищи в каталоге AniList или создай запись вручную.</p></div><button class="modal-close" type="button" data-action="close-modal" aria-label="Закрыть">×</button></header>
      <div class="modal-body"><form class="search-form" data-form="anilist-search"><input class="field" type="search" name="query" id="anilist-search" placeholder="Например, Frieren…" autocomplete="off" required minlength="2"><button class="button button-primary" type="submit">⌕ Найти</button></form><div class="result-list" id="search-results" aria-live="polite"></div>
        <div class="modal-divider">или</div><button class="manual-toggle" type="button" data-action="toggle-manual">＋ Добавить без каталога</button>
        <form class="manual-form" id="manual-form" data-form="manual-anime"><div class="form-field"><label class="form-label" for="manual-title">Название *</label><input class="field" id="manual-title" name="title" placeholder="Название аниме" required maxlength="160"></div>
          <div class="form-row"><div class="form-field"><label class="form-label" for="manual-episodes">Всего серий</label><input class="field" id="manual-episodes" name="episodes" type="number" min="1" max="10000" placeholder="Например, 24"></div><div class="form-field"><label class="form-label" for="manual-year">Год</label><input class="field" id="manual-year" name="year" type="number" min="1900" max="2100" placeholder="2026"></div></div>
          <div class="form-row"><div class="form-field"><label class="form-label" for="manual-format">Формат</label><select class="select-field" id="manual-format" name="format"><option>TV</option><option>ONA</option><option>OVA</option><option>MOVIE</option><option>SPECIAL</option><option>OTHER</option></select></div><div class="form-field"><label class="form-label" for="manual-language">Язык просмотра по умолчанию</label><select class="select-field" id="manual-language" name="language"><option value="SPANISH" ${state.defaultLanguage === 'SPANISH' ? 'selected' : ''}>🇪🇸 Испанский</option><option value="RUSSIAN" ${state.defaultLanguage === 'RUSSIAN' ? 'selected' : ''}>🇷🇺 Русский</option></select></div></div>
          <div style="display:flex;justify-content:flex-end;margin-top:4px"><button class="button button-primary" type="submit">Добавить в библиотеку</button></div></form>
      </div></section></div>`;
    renderSearchResults();
    setTimeout(() => document.getElementById('anilist-search')?.focus(), 80);
  }

  function renderSearchResults() {
    const container = document.getElementById('search-results');
    if (!container || state.modal !== 'add') return;
    if (state.searching) {
      container.innerHTML = '<div class="results-message">Ищем в AniList…</div>';
      return;
    }
    if (!state.searchResults.length) {
      container.innerHTML = state.searchMessage ? `<div class="results-message">${escapeHtml(state.searchMessage)}</div>` : '';
      return;
    }
    container.innerHTML = state.searchResults.map((result) => {
      const title = result.title?.english || result.title?.romaji || result.title?.userPreferred || 'Без названия';
      const cover = result.coverImage?.medium || result.coverImage?.large || '';
      const meta = [result.seasonYear, result.episodes ? `${result.episodes} сер.` : null, result.format].filter(Boolean).join(' · ');
      const description = stripHtml(result.description || '');
      const existingAnime = state.data.anime.find((anime) => String(anime.anilistId) === String(result.id));
      const inLibrary = existingAnime && Boolean(getUserForAnime(existingAnime.id));
      return `<article class="anilist-result"><div class="result-cover">${cover ? `<img src="${escapeHtml(cover)}" alt="" loading="lazy" data-cover-image>` : ''}</div><div class="result-copy"><strong>${escapeHtml(title)}</strong><span>${escapeHtml(meta || 'AniList')}</span>${description ? `<p>${escapeHtml(description)}</p>` : ''}</div><button class="button ${inLibrary ? '' : 'button-primary'} button-small" type="button" data-action="add-anilist" data-id="${escapeHtml(result.id)}">${inLibrary ? 'Открыть' : '＋ Добавить'}</button></article>`;
    }).join('');
  }

  function mapAniListAnime(result) {
    return {
      id: `anilist-${result.id}`, anilistId: result.id,
      title: result.title?.romaji || result.title?.userPreferred || result.title?.english || 'Без названия',
      englishTitle: result.title?.english || result.title?.romaji || result.title?.userPreferred || 'Без названия',
      nativeTitle: result.title?.native || '', description: stripHtml(result.description || ''),
      coverImage: result.coverImage?.extraLarge || result.coverImage?.large || result.coverImage?.medium || '',
      bannerImage: result.bannerImage || '', totalEpisodes: Number(result.episodes) || null,
      genres: Array.isArray(result.genres) ? result.genres : [], year: result.seasonYear || null,
      format: result.format || 'OTHER', status: result.status || 'UNKNOWN',
      studios: result.studios?.nodes?.map((studio) => studio.name).filter(Boolean) || [],
      durationPerEpisode: Number(result.duration) || 24
    };
  }

  async function addAnimeToLibrary(anime, preferredLanguage = state.defaultLanguage) {
    const already = state.data.anime.find((item) => String(item.id) === String(anime.id) || (anime.anilistId != null && String(item.anilistId) === String(anime.anilistId)));
    const finalAnime = already ? { ...already, ...anime, id: already.id } : anime;
    let user = getUserForAnime(finalAnime.id);
    if (!user) {
      const now = new Date().toISOString();
      user = {
        id: makeId('user-anime'), animeId: finalAnime.id, status: 'PLANNING', rating: null,
        startedAt: null, completedAt: null, notes: '', createdAt: now, updatedAt: now,
        preferredLanguage: WATCH_LANGUAGES.has(preferredLanguage) ? preferredLanguage : state.defaultLanguage,
        preferredAudio: preferredLanguage, preferredSubtitle: 'NONE'
      };
    }
    const operations = [{ store: 'anime', value: finalAnime }, { store: 'userAnime', value: user }];
    await dbWriteBatch(operations);
    await refreshData();
    state.searchResults = [];
    state.modal = null;
    modalRoot.innerHTML = '';
    navigate(`anime/${encodeURIComponent(finalAnime.id)}`);
    showToast(already ? 'Аниме уже было в коллекции — открываю карточку.' : 'Аниме добавлено в библиотеку.');
  }

  // ---------- Canvas charts (no charting library) ----------
  function prepareCanvas(canvas) {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const ratio = Math.max(1, Math.min(2, window.devicePixelRatio || 1));
    canvas.width = Math.round(rect.width * ratio);
    canvas.height = Math.round(rect.height * ratio);
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, rect.width, rect.height);
    return { ctx, width: rect.width, height: rect.height };
  }

  function drawGrid(ctx, width, height, padding, maxValue) {
    const plotHeight = height - padding.top - padding.bottom;
    ctx.save();
    ctx.font = '9px system-ui, sans-serif';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let line = 0; line <= 3; line += 1) {
      const y = padding.top + plotHeight * line / 3;
      const value = Math.round(maxValue * (3 - line) / 3);
      ctx.strokeStyle = 'rgba(255,255,255,.07)';
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(padding.left, y); ctx.lineTo(width - padding.right, y); ctx.stroke();
      ctx.fillStyle = '#777684';
      ctx.fillText(String(value), padding.left - 7, y);
    }
    ctx.restore();
    return { plotHeight, plotWidth: width - padding.left - padding.right };
  }

  function drawRoundedBar(ctx, x, y, width, height, color, radius = 5) {
    if (height <= 0 || width <= 0) return;
    const r = Math.min(radius, width / 2, height / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + width, y, x + width, y + height, r);
    ctx.arcTo(x + width, y + height, x, y + height, r);
    ctx.arcTo(x, y + height, x, y, r);
    ctx.arcTo(x, y, x + width, y, r);
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
  }

  function drawBarChart(canvas, entries, options = {}) {
    const setup = prepareCanvas(canvas);
    if (!setup) return;
    const { ctx, width, height } = setup;
    const padding = { top: 12, right: 8, bottom: 27, left: 31 };
    const maxValue = Math.max(1, ...entries.map((entry) => entry.value));
    const { plotHeight, plotWidth } = drawGrid(ctx, width, height, padding, maxValue);
    const count = Math.max(entries.length, 1);
    const step = plotWidth / count;
    const barWidth = Math.max(4, Math.min(options.maxBarWidth || 25, step * (options.barRatio || .56)));
    const gradient = ctx.createLinearGradient(0, padding.top, 0, padding.top + plotHeight);
    gradient.addColorStop(0, options.color || '#c6a1ff');
    gradient.addColorStop(1, options.lowColor || '#715982');
    entries.forEach((entry, index) => {
      const valueHeight = entry.value / maxValue * plotHeight;
      const x = padding.left + step * index + (step - barWidth) / 2;
      const y = padding.top + plotHeight - valueHeight;
      drawRoundedBar(ctx, x, y, barWidth, valueHeight, gradient, 4);
      if (options.showValues && entry.value > 0) {
        ctx.fillStyle = '#c8c5d1'; ctx.font = '8px system-ui,sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
        ctx.fillText(String(entry.value), x + barWidth / 2, y - 3);
      }
      const skip = entries.length > 14 ? Math.ceil(entries.length / 12) : 1;
      if (index % skip === 0 || index === entries.length - 1) {
        ctx.fillStyle = '#858391'; ctx.font = '8px system-ui,sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
        ctx.fillText(entry.label, padding.left + step * index + step / 2, height - padding.bottom + 9);
      }
    });
  }

  function drawLineChart(canvas, entries) {
    const setup = prepareCanvas(canvas);
    if (!setup) return;
    const { ctx, width, height } = setup;
    const padding = { top: 12, right: 12, bottom: 27, left: 34 };
    const maxValue = Math.max(1, ...entries.map((entry) => entry.value));
    const { plotHeight, plotWidth } = drawGrid(ctx, width, height, padding, maxValue);
    const step = entries.length > 1 ? plotWidth / (entries.length - 1) : plotWidth;
    const points = entries.map((entry, index) => ({
      x: padding.left + step * index,
      y: padding.top + plotHeight - entry.value / maxValue * plotHeight,
      entry
    }));
    if (points.length) {
      const fill = ctx.createLinearGradient(0, padding.top, 0, padding.top + plotHeight);
      fill.addColorStop(0, 'rgba(189,154,255,.28)'); fill.addColorStop(1, 'rgba(189,154,255,0)');
      ctx.beginPath(); ctx.moveTo(points[0].x, padding.top + plotHeight);
      points.forEach((point) => ctx.lineTo(point.x, point.y));
      ctx.lineTo(points[points.length - 1].x, padding.top + plotHeight); ctx.closePath(); ctx.fillStyle = fill; ctx.fill();
      ctx.beginPath(); points.forEach((point, index) => index ? ctx.lineTo(point.x, point.y) : ctx.moveTo(point.x, point.y));
      ctx.strokeStyle = '#c6a1ff'; ctx.lineWidth = 2; ctx.lineJoin = 'round'; ctx.lineCap = 'round'; ctx.stroke();
      points.forEach((point) => { ctx.beginPath(); ctx.arc(point.x, point.y, 2.6, 0, Math.PI * 2); ctx.fillStyle = '#e0d0ff'; ctx.fill(); });
      const skip = entries.length > 12 ? Math.ceil(entries.length / 10) : 1;
      points.forEach((point, index) => {
        if (index % skip !== 0 && index !== entries.length - 1) return;
        ctx.fillStyle = '#858391'; ctx.font = '8px system-ui,sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
        ctx.fillText(point.entry.label, point.x, height - padding.bottom + 9);
      });
    }
  }

  function drawDonut(canvas, spanish, russian) {
    const setup = prepareCanvas(canvas);
    if (!setup) return;
    const { ctx, width, height } = setup;
    const total = spanish + russian;
    const radius = Math.min(width, height) * .34;
    const lineWidth = Math.max(13, Math.min(19, radius * .35));
    const cx = width / 2; const cy = height / 2;
    ctx.beginPath(); ctx.arc(cx, cy, radius, 0, Math.PI * 2); ctx.strokeStyle = 'rgba(255,255,255,.075)'; ctx.lineWidth = lineWidth; ctx.stroke();
    if (total) {
      let angle = -Math.PI / 2;
      for (const [value, color] of [[spanish, '#ff9a78'], [russian, '#9f8be8']]) {
        if (!value) continue;
        const end = angle + value / total * Math.PI * 2;
        ctx.beginPath(); ctx.arc(cx, cy, radius, angle, end); ctx.strokeStyle = color; ctx.lineWidth = lineWidth; ctx.lineCap = 'round'; ctx.stroke();
        angle = end;
      }
    }
    ctx.fillStyle = '#f4f2f8'; ctx.font = '800 20px Manrope,system-ui,sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(integerFormat.format(total), cx, cy - 2);
    ctx.fillStyle = '#92909f'; ctx.font = '9px system-ui,sans-serif'; ctx.fillText('серий', cx, cy + 16);
    const legend = document.getElementById('language-legend');
    if (legend) legend.innerHTML = `<div class="legend-row"><span class="legend-label"><i class="legend-dot" style="--legend-color:#ff9a78"></i>🇪🇸 Испанский</span><strong>${normalizedCount(spanish)} · ${total ? Math.round(spanish / total * 100) : 0}%</strong></div><div class="legend-row"><span class="legend-label"><i class="legend-dot" style="--legend-color:#9f8be8"></i>🇷🇺 Русский</span><strong>${normalizedCount(russian)} · ${total ? Math.round(russian / total * 100) : 0}%</strong></div>`;
  }

  function drawVisibleCharts() {
    const monthly = document.getElementById('chart-monthly');
    if (monthly) {
      const series = chartSeries();
      drawBarChart(monthly, series.months, { color: '#ffae8e', lowColor: '#644c52', maxBarWidth: 20 });
      drawLineChart(document.getElementById('chart-cumulative'), series.cumulativeMonths);
      drawDonut(document.getElementById('chart-languages'), series.langTotals.SPANISH, series.langTotals.RUSSIAN);
      drawBarChart(document.getElementById('chart-weekdays'), series.weekdays.map((value, index) => ({ label: ['Пн','Вт','Ср','Чт','Пт','Сб','Вс'][index], value })), { color: '#ad91ec', lowColor: '#554668', maxBarWidth: 31, barRatio: .48 });
      drawBarChart(document.getElementById('chart-years'), series.years, { color: '#87d5b1', lowColor: '#3c695b', maxBarWidth: 44, barRatio: .52, showValues: true });
    }
  }

  // ---------- UI actions and interaction ----------
  function showToast(message, error = false) {
    const toast = document.createElement('div');
    toast.className = `toast${error ? ' error' : ''}`;
    toast.innerHTML = `<span class="toast-icon">${error ? '!' : '✓'}</span><span>${escapeHtml(message)}</span>`;
    toastRoot.appendChild(toast);
    setTimeout(() => toast.remove(), 3900);
  }

  function closeModal() {
    state.modal = null;
    state.pendingImport = null;
    modalRoot.innerHTML = '';
  }

  function getFormValue(form, name) { return new FormData(form).get(name); }

  async function handleAction(button) {
    const action = button.dataset.action;
    try {
      if (action === 'open-add') renderAddModal();
      else if (action === 'close-modal') closeModal();
      else if (action === 'toggle-manual') {
        state.manualOpen = !state.manualOpen;
        document.getElementById('manual-form')?.classList.toggle('open', state.manualOpen);
        if (state.manualOpen) document.getElementById('manual-title')?.focus();
      } else if (action === 'add-anilist') {
        const selected = state.searchResults.find((item) => String(item.id) === String(button.dataset.id));
        if (!selected) return;
        const existing = state.data.anime.find((item) => String(item.anilistId) === String(selected.id));
        if (existing && getUserForAnime(existing.id)) {
          closeModal(); navigate(`anime/${encodeURIComponent(existing.id)}`);
        } else await addAnimeToLibrary(mapAniListAnime(selected));
      } else if (action === 'open-detail') {
        const card = button.closest('[data-id]') || button;
        navigate(`anime/${encodeURIComponent(card.dataset.id)}`);
      } else if (action === 'back-library') navigate('library');
      else if (action === 'mark-episodes') {
        const count = Number(button.dataset.count) || 1;
        const user = getUserForAnime(state.detailId);
        const anime = getAnimeMap().get(String(state.detailId));
        if (!user || !anime) return;
        const animeWatches = getWatchesForAnime(anime.id);
        const seenNumbers = [...watchedEpisodeNumbers(animeWatches)];
        const highestSeen = Math.max(0, ...seenNumbers);
        const missing = Number(anime.totalEpisodes) > 0
          ? findUnwatchedEpisodes(animeWatches, Number(anime.totalEpisodes), count)
          : Array.from({ length: count }, (_, index) => highestSeen + index + 1);
        if (!missing.length) { showToast('Все эпизоды уже отмечены. Запиши повтор по номеру серии ниже.', true); return; }
        await recordEpisodes(anime.id, missing, false);
      } else if (action === 'mark-all') {
        const anime = getAnimeMap().get(String(state.detailId));
        if (!anime?.totalEpisodes) { showToast('У этого аниме не указано общее число серий.', true); return; }
        const missing = findUnwatchedEpisodes(getWatchesForAnime(anime.id), Number(anime.totalEpisodes));
        if (!missing.length) { showToast('Все серии уже отмечены.', true); return; }
        if (missing.length > 60 && !window.confirm(`Добавить ${missing.length} отдельных записей просмотра?`)) return;
        await recordEpisodes(anime.id, missing, false);
      } else if (action === 'rewatch-episode') {
        const anime = getAnimeMap().get(String(state.detailId));
        const input = document.querySelector('[data-rewatch-episode]');
        const number = Number(input?.value);
        if (!anime || !Number.isInteger(number) || number < 1 || (anime.totalEpisodes && number > anime.totalEpisodes)) {
          showToast('Укажи существующий номер серии.', true); return;
        }
        if (!watchedEpisodeNumbers(getWatchesForAnime(anime.id)).has(number)) {
          showToast('Эта серия ещё не отмечена — используй «＋ 1 серия» для первого просмотра.', true); return;
        }
        await recordEpisodes(anime.id, [number], true);
      } else if (action === 'export-data') exportData();
      else if (action === 'trigger-import') document.getElementById('import-file')?.click();
      else if (action === 'confirm-import') {
        if (!state.pendingImport) return;
        const result = await mergeBackup(state.pendingImport);
        closeModal(); render();
        showToast(`Импорт завершён · добавлено ${normalizedCount(result.addedWatches)} новых просмотров.`);
      } else if (action === 'load-demo') {
        if (state.data.userAnime.length && !window.confirm('Демо-набор будет добавлен к текущей библиотеке, ничего не удалится. Продолжить?')) return;
        await loadDemoData();
      } else if (action === 'open-delete') renderDeleteModal();
      else if (action === 'confirm-delete') {
        const phrase = document.getElementById('delete-confirm-text')?.value.trim().toLocaleUpperCase('ru');
        const checked = document.getElementById('delete-confirm-check')?.checked;
        if (phrase !== 'УДАЛИТЬ' || !checked) return;
        await performDelete();
      }
    } catch (error) {
      console.error(error);
      showToast(error.message || 'Не удалось выполнить действие.', true);
    }
  }

  function renderDeleteModal() {
    state.modal = 'delete';
    modalRoot.innerHTML = `<div class="modal-backdrop" data-modal-backdrop><section class="modal-card" role="dialog" aria-modal="true" aria-labelledby="delete-title" style="max-width:460px"><header class="modal-header"><div><h2 id="delete-title">Удалить все данные?</h2><p>Действие необратимо — IndexedDB будет очищена.</p></div><button class="modal-close" type="button" data-action="close-modal" aria-label="Закрыть">×</button></header><div class="modal-body"><p class="control-hint" style="font-size:11px">Это первая проверка. Для второго подтверждения отметь флажок и введи слово <strong style="color:var(--danger)">УДАЛИТЬ</strong>.</p><label style="display:flex;align-items:center;gap:9px;margin-top:17px;color:#d4d1dc;font-size:11px"><input id="delete-confirm-check" type="checkbox"> Я понимаю, что восстановить данные без резервной копии нельзя</label><input id="delete-confirm-text" class="field confirm-input" type="text" placeholder="Введи: УДАЛИТЬ" autocomplete="off"><div style="display:flex;justify-content:flex-end;gap:8px;margin-top:18px"><button class="button" type="button" data-action="close-modal">Отмена</button><button class="button button-danger" type="button" data-action="confirm-delete" disabled>Удалить навсегда</button></div></div></section></div>`;
  }

  app.addEventListener('click', (event) => {
    const statusButton = event.target.closest('[data-library-status]');
    if (statusButton) {
      state.libraryStatus = statusButton.dataset.libraryStatus;
      render();
      return;
    }
    const routeTarget = event.target.closest('[data-route]');
    if (routeTarget && routeTarget.tagName !== 'A') {
      navigate(routeTarget.dataset.route);
      return;
    }
    const actionButton = event.target.closest('[data-action]');
    if (actionButton) handleAction(actionButton);
  });

  modalRoot.addEventListener('click', (event) => {
    const closeOnBackdrop = event.target.matches('[data-modal-backdrop]');
    if (closeOnBackdrop) closeModal();
    const button = event.target.closest('[data-action]');
    if (button) handleAction(button);
  });

  app.addEventListener('error', (event) => {
    if (event.target instanceof HTMLImageElement && event.target.matches('[data-cover-image]')) event.target.style.display = 'none';
  }, true);
  modalRoot.addEventListener('error', (event) => {
    if (event.target instanceof HTMLImageElement && event.target.matches('[data-cover-image]')) event.target.style.display = 'none';
  }, true);

  app.addEventListener('keydown', (event) => {
    const card = event.target.closest('.anime-card[data-action="open-detail"]');
    if (card && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault(); navigate(`anime/${encodeURIComponent(card.dataset.id)}`);
    }
  });

  app.addEventListener('input', (event) => {
    if (event.target.matches('[data-library-search]')) {
      state.libraryQuery = event.target.value;
      const results = document.getElementById('library-results');
      if (results) results.innerHTML = renderLibraryResults(getLibraryRecords());
    }
    if (event.target.id === 'anime-notes') {
      clearTimeout(event.target._saveTimer);
      const animeId = state.detailId;
      const notes = event.target.value;
      event.target._saveTimer = setTimeout(() => saveDetailField('notes', notes, animeId).catch((error) => showToast(error.message || 'Не удалось сохранить заметку.', true)), 450);
    }
  });

  app.addEventListener('change', async (event) => {
    const target = event.target;
    try {
      if (target.matches('[data-library-language]')) { state.libraryLanguage = target.value; render(); }
      else if (target.matches('[data-library-sort]')) { state.librarySort = target.value; render(); }
      else if (target.matches('[data-stats-language]')) { state.statsLanguage = target.value; render(); }
      else if (target.matches('[data-stats-period]')) { state.statsPeriod = target.value; render(); }
      else if (target.matches('[data-calendar-language]')) {
        state.calendarLanguage = target.value;
        if (state.route === 'stats') state.statsLanguage = target.value;
        render();
      } else if (target.matches('[data-detail-pref]')) {
        const field = target.dataset.detailPref;
        const property = field === 'watchLanguage' ? 'preferredLanguage' : field === 'audioLanguage' ? 'preferredAudio' : 'preferredSubtitle';
        await saveDetailField(property, target.value);
      } else if (target.matches('[data-detail-status]')) {
        const user = getUserForAnime(state.detailId);
        if (!user) return;
        const now = new Date();
        const updated = { ...user, status: target.value, updatedAt: now.toISOString() };
        if (target.value === 'WATCHING' && !updated.startedAt) updated.startedAt = localDayKey(now);
        if (target.value === 'COMPLETED' && !updated.completedAt) updated.completedAt = localDayKey(now);
        if (target.value !== 'COMPLETED') updated.completedAt = null;
        await dbWriteBatch([{ store: 'userAnime', value: updated }]); await refreshData(); render();
        showToast('Статус обновлён.');
      } else if (target.matches('[data-detail-rating]')) {
        await saveDetailField('rating', target.value ? Number(target.value) : null);
      } else if (target.matches('[data-default-language]')) {
        state.defaultLanguage = target.value;
        await dbWriteBatch([{ store: 'settings', value: { id: 'preferences', value: { defaultLanguage: target.value }, updatedAt: new Date().toISOString() } }]);
        await refreshData(); showToast('Язык по умолчанию сохранён.');
      } else if (target.id === 'import-file' && target.files?.[0]) {
        const file = target.files[0];
        const text = await file.text();
        const payload = validateBackup(JSON.parse(text));
        openImportModal(payload);
        target.value = '';
      }
    } catch (error) {
      console.error(error);
      showToast(error.message || 'Не удалось сохранить изменение.', true);
    }
  });

  modalRoot.addEventListener('submit', async (event) => {
    const form = event.target.closest('form[data-form]');
    if (!form) return;
    event.preventDefault();
    try {
      if (form.dataset.form === 'anilist-search') {
        await searchAniList(String(getFormValue(form, 'query') || ''));
      } else if (form.dataset.form === 'manual-anime') {
        const values = new FormData(form);
        const title = String(values.get('title') || '').trim();
        if (!title) return;
        const animeId = makeId('local-anime');
        const total = Number(values.get('episodes'));
        const anime = {
          id: animeId, anilistId: null, title, englishTitle: title, nativeTitle: '', description: '', coverImage: '', bannerImage: '',
          totalEpisodes: Number.isFinite(total) && total > 0 ? Math.floor(total) : null,
          genres: [], year: Number(values.get('year')) || null, format: String(values.get('format') || 'TV'), status: 'UNKNOWN', studios: [], durationPerEpisode: 24
        };
        await addAnimeToLibrary(anime, String(values.get('language') || state.defaultLanguage));
      }
    } catch (error) {
      console.error(error);
      showToast(error.message || 'Не удалось сохранить данные.', true);
    }
  });

  modalRoot.addEventListener('input', (event) => {
    if (event.target.id === 'delete-confirm-text' || event.target.id === 'delete-confirm-check') {
      const text = document.getElementById('delete-confirm-text')?.value.trim().toLocaleUpperCase('ru');
      const checked = document.getElementById('delete-confirm-check')?.checked;
      const button = modalRoot.querySelector('[data-action="confirm-delete"]');
      if (button) button.disabled = text !== 'УДАЛИТЬ' || !checked;
    }
  });

  async function saveDetailField(property, value, animeId = state.detailId) {
    const user = getUserForAnime(animeId);
    if (!user) return;
    const updated = { ...user, [property]: value, updatedAt: new Date().toISOString() };
    await dbWriteBatch([{ store: 'userAnime', value: updated }]);
    await refreshData();
    if (property !== 'notes') render();
    if (property === 'preferredLanguage') showToast(`Следующие серии будут отмечены: ${languageName(value)}.`);
    else if (property === 'rating') showToast('Оценка сохранена.');
  }

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && state.modal) closeModal();
  });
  window.addEventListener('hashchange', applyRouteFromHash);
  window.addEventListener('online', () => { if (state.route === 'settings') render(); });
  window.addEventListener('offline', () => { if (state.route === 'settings') render(); });
  window.addEventListener('resize', () => requestAnimationFrame(drawVisibleCharts));

  // ---------- Boot ----------
  async function init() {
    renderShell();
    try {
      state.db = await openDatabase();
      await refreshData();
      const prefs = state.data.settings.find((item) => item.id === 'preferences');
      if (!prefs) {
        await dbWriteBatch([{ store: 'settings', value: { id: 'preferences', value: { defaultLanguage: state.defaultLanguage }, updatedAt: new Date().toISOString() } }]);
        await refreshData();
      }
      applyRouteFromHash();
      if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
        navigator.serviceWorker.register('./service-worker.js').catch((error) => console.info('Service worker недоступен:', error.message));
      }
    } catch (error) {
      console.error(error);
      const main = document.getElementById('main-content');
      if (main) main.innerHTML = `<section class="panel panel-pad" style="margin-top:35px"><span class="eyebrow">Локальное хранилище</span><h1>Не удалось открыть базу</h1><p class="page-description">${escapeHtml(error.message || 'IndexedDB недоступен в этом браузере.')}<br><br>Попробуй открыть приложение в актуальном Chrome, Firefox или Edge. Для PWA используй HTTPS (GitHub Pages) либо localhost.</p><button class="button button-primary" type="button" onclick="location.reload()" style="margin-top:18px">Перезагрузить</button></section>`;
    }
  }

  init();
})();
