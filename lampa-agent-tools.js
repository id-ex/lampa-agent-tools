/*
 * Lampa Agent Tools — инструменты Lampa для любых ИИ-агентов и скриптов. Вместо снимков экрана — дерево текстом:
 * заголовки, кнопки, карточки, поля с номерами; нажатие по номеру, ввод текста, библиотека, места остановки
 * и запуск серии одной командой. Описание и договор: https://github.com/id-ex/lampa-agent-tools, для агента — команда help.
 * Опирается только на саму Lampa, поэтому не зависит от сборки и источников: строку серии узнаёт
 * по отметке просмотра (data-hash), которую Lampa считает одинаково для всех.
 * Выполняет только команды из списка COMMANDS, присланный код — никогда.
 */
(function () {
  'use strict';
  if (window.LampaAgentTools) return;
  window.LampaAgentTools = {};
  // адреса агентов: ?agent=… в ссылке на плагин (можно несколько), иначе тот же адрес этого устройства или домашней сети, что отдал плагин
  var LOCAL = /^https?:\/\/(127\.0\.0\.1|localhost|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+)(:\d+)?(?=\/)/, src = document.currentScript && document.currentScript.src || '';
  function addresses(url) {
    const list = (url.split('?')[1] || '').split('&').filter(x => x.indexOf('agent=') === 0).map(x => decodeURIComponent(x.slice(6)));
    return list.length ? list : LOCAL.test(url) ? [LOCAL.exec(url)[0] + '/lampa'] : [];
  }
  var DONE = 90, MEMORY = 'lampa_agent_tools';
  // playing — что сообщил плеер, pressed — последняя нажатая кнопка источника, goal — начатый, но не доведённый до картинки запуск
  var L = null, playing = null, pressed = '', goal = null;

  // ── Мелочи
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const soon = (start, ms, none) => new Promise(r => { const t = setTimeout(() => r(none), ms); try { start(v => { clearTimeout(t); r(v); }, () => { clearTimeout(t); r(none); }); } catch (e) { clearTimeout(t); r(none); } });
  const until = async (f, ms) => { for (const end = Date.now() + ms; ;) { const v = f(); if (v) return v; if (Date.now() > end) return null; await wait(250); } };
  const plain = s => String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const squeeze = s => String(s || '').replace(/\s+/g, ' ').trim();
  const text = e => squeeze(e.innerText);
  const visible = e => e.offsetParent !== null && e.getClientRects().length > 0;
  const all = (root, sel) => Array.from(root.querySelectorAll(sel));
  const clock = s => { s = Math.round(s || 0); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60; return (h ? h + ':' + ('0' + m).slice(-2) : m) + ':' + ('0' + s % 60).slice(-2); };
  const isTv = c => !!(c.original_name || c.name || c.number_of_seasons || c.first_air_date);
  const name = c => (isTv(c) ? c.name || c.title : c.title || c.name) || c.original_title || c.original_name; // сериалу Lampa порой дописывает чужой title
  const key = c => (isTv(c) ? 'tv' : 'movie') + c.id;
  const today = () => new Date().toISOString().slice(0, 10);
  const favorite = type => { try { return L.Favorite.get({ type: type }) || []; } catch (e) { return []; } };
  const memory = () => { try { return JSON.parse(localStorage.getItem(MEMORY) || '{}'); } catch (e) { return {}; } };

  /** Дождаться, пока f() перестанет меняться на quiet мс (но не дольше ms). Возвращает последнее значение. */
  async function calm(f, quiet, ms) {
    let was = f(), since = Date.now();
    for (const end = Date.now() + ms; Date.now() < end && Date.now() - since < quiet; ) {
      await wait(150);
      const now = f();
      if (now !== was) { was = now; since = Date.now(); }
    }
    return was;
  }

  // ── Просмотренное: отметки Lampa и что включать дальше
  const hash = (c, s, e) => String(L.Utils.hash(isTv(c) ? [s, s > 10 ? ':' : '', e, c.original_name || c.original_title].join('') : c.original_title || c.original_name));
  function marks() {
    let file = 'file_view';
    if (L.Timeline.filename) file = L.Timeline.filename();
    else if (L.Account && L.Account.Permit && L.Account.Permit.sync) file += '_' + L.Account.Permit.account.profile.id;
    return L.Storage.get(file, '{}') || {};
  }
  const mark = v => typeof v === 'number' ? { percent: v, time: 0, duration: 0, updated: 0 } : v;
  /** Серии с отметкой по порядку; у фильма — одна запись. */
  function seen(c, base) {
    const out = [];
    const add = (s, e) => { const v = mark(base[hash(c, s, e)]); if (v && v.percent) out.push({ s: s, e: e, percent: v.percent, time: v.time || 0, duration: v.duration || 0, updated: v.updated || 0 }); };
    if (!isTv(c)) add(0, 0);
    else for (let s = 1, n = c.number_of_seasons || 12; s <= n; s++) for (let e = 1, m = 60; e <= m; e++) { const k = out.length; add(s, e); if (out.length > k && e > m - 10) m += 50; }
    return out;
  }
  const last = list => list.reduce((a, b) => !a || b.updated > a.updated || b.updated === a.updated ? b : a, null);
  const progress = v => v.percent >= DONE ? 'досмотрено' : v.time ? 'остановлено на ' + clock(v.time) + (v.duration ? ' из ' + clock(v.duration) : '') : v.percent + '%';
  const place = v => v.s ? v.s + ' сезон ' + v.e + ' серия' : '';

  async function episodes(c, season) {
    const r = await soon((ok, no) => L.Api.seasons(c, [season], ok, no), 10000, null);
    const list = r && r[season] && r[season].episodes || [];
    return list.map(e => ({ s: season, e: e.episode_number, name: e.name, date: e.air_date || '' }));
  }
  /** Что включить дальше: недосмотренное — с того же места, досмотренное — следующая вышедшая. */
  async function next(c) {
    const v = last(seen(c, marks()));
    if (!isTv(c)) return { s: 0, e: 0, from: v && v.percent < DONE ? v.time : 0, again: !!v && v.percent >= DONE };
    if (!v) return { s: 1, e: 1, from: 0, first: true };
    if (v.percent < DONE) return { s: v.s, e: v.e, from: v.time };
    const now = await episodes(c, v.s);
    let n = now.find(x => x.e === v.e + 1);
    if (!n && now.length) {
      n = (await episodes(c, v.s + 1)).find(x => x.e === 1);
      if (!n) return { over: true, after: v };
    }
    if (!n) return { s: v.s, e: v.e + 1, from: 0, guess: true }; // списка серий нет: сеть или не TMDB
    if (n.date > today() || !n.date) return { soon: n.date || 'дата неизвестна', s: n.s, e: n.e, after: v };
    return { s: n.s, e: n.e, from: 0, name: n.name };
  }

  // ── Карточки: своё, поиск, краткий вид
  const TYPES = { history: 'history', bookmarks: 'book', like: 'like', later: 'wath', watching: 'look', watched: 'viewed', planned: 'scheduled', paused: 'continued', dropped: 'thrown' };
  function brief(c, base) {
    const o = { id: key(c), title: name(c), type: isTv(c) ? 'сериал' : 'фильм' }, year = String(c.release_date || c.first_air_date || c.release_year || '').slice(0, 4);
    if (year) o.year = year;
    if (+c.vote_average) o.rating = +(+c.vote_average).toFixed(1);
    const v = base && last(seen(c, base));
    if (v) o.last = [place(v), progress(v)].filter(Boolean).join(', ');
    return o;
  }
  function mine() {
    const ids = {}, out = [];
    ['history', 'look', 'wath', 'book', 'like', 'scheduled', 'continued', 'viewed'].forEach(t => favorite(t).forEach(c => { if (!ids[key(c)]) { ids[key(c)] = 1; out.push(c); } }));
    return out;
  }
  const names = c => [c.title, c.name, c.original_title, c.original_name].map(plain).filter(Boolean);
  async function find(q) {
    const r = await soon(ok => L.Api.search({ query: encodeURIComponent(q) }, ok), 15000, null);
    if (!r) throw new Error('поиск Lampa не ответил');
    return [].concat(r.tv && r.tv.results || [], r.movie && r.movie.results || []).sort((a, b) => (b.vote_count || 0) - (a.vote_count || 0));
  }
  /** Карточка по id или названию: сперва своё, потом поиск. Неясно — ошибка со списком, а не догадка. */
  async function card(o) {
    const own = mine(), here = L.Activity.active();
    if (o.id) {
      const m = /^(tv|movie)(\d+)$/.exec(o.id);
      if (!m) throw new Error('id выглядит как tv71712 или movie603');
      const c = own.find(x => key(x) === o.id) || here && [here.movie, here.card].find(x => x && x.id && key(x) === o.id);
      if (c) return c;
      const f = await soon((ok, no) => L.Api.full({ id: +m[2], method: m[1], source: 'tmdb', card: { id: +m[2] } }, ok, no), 15000, null);
      const got = f && (f.movie || f.tv);
      if (!got) throw new Error('карточка ' + o.id + ' не открылась');
      return got;
    }
    if (!o.title) {
      const c = favorite('history')[0];
      if (!c) throw new Error('история пуста: назови, что включить');
      return c;
    }
    const q = plain(o.title), pick = list => {
      const same = list.filter(c => names(c).indexOf(q) >= 0);
      return same.length ? same : list.filter(c => names(c).some(n => (' ' + n + ' ').indexOf(' ' + q + ' ') >= 0));
    };
    const mineSame = pick(own);
    if (mineSame.length === 1) return mineSame[0];
    if (mineSame.length > 1) throw new Error('в библиотеке несколько похожих, уточни id: ' + JSON.stringify(mineSame.slice(0, 6).map(c => brief(c, marks()))));
    const found = await find(o.title), same = pick(found);
    // одноимённая безвестная короткометражка не должна мешать
    if (same.length === 1 || same.length > 1 && (same[0].vote_count || 0) > 20 * ((same[1].vote_count || 0) + 1)) return same[0];
    if (!found.length) throw new Error('Lampa ничего не нашла по «' + o.title + '»');
    throw new Error('точного совпадения нет или их несколько, уточни id: ' + JSON.stringify((same.length ? same : found).slice(0, 6).map(c => brief(c))));
  }

  // ── Слои: только здесь решается, что сейчас перед человеком
  // Закрытый список Lampa не удаляет, а задвигает за край, и в разметке он выглядит видимым. Поэтому открыт слой или нет,
  // спрашиваем у самой Lampa, а кнопки берём только у верхнего слоя. Остальной код разметку поверх страницы не ищет.
  const on = flag => document.body.classList.contains(flag);
  const find1 = sel => () => document.querySelector(sel);
  const page = () => { const a = L.Activity.active(); if (!a || !a.activity) return null; const r = a.activity.render(); return r[0] || r; };
  const video = find1('.player video');
  const layer = (name, root, more) => Object.assign({ name: name, root: root, open: () => !!root() }, more);
  /** Окно, о котором мы не знаем: страница расширений или окно чужого плагина. Лежит прямо в body, заметного размера и с кнопками. */
  const ignored = new WeakSet(); // то, что не закрывается: не окно, а украшение поверх страницы
  function stranger() {
    const ours = LAYERS.map(l => l.root !== stranger && l.root()).concat(document.querySelector('.head')).filter(Boolean);
    return Array.from(document.body.children).filter(e => {
      if (ignored.has(e) || ours.some(x => e.contains(x))) return false;
      const b = e.getBoundingClientRect(), w = Math.min(b.right, innerWidth) - Math.max(b.left, 0), h = Math.min(b.bottom, innerHeight) - Math.max(b.top, 0);
      return w > 0 && h > 0 && w * h > innerWidth * innerHeight / 4 && all(e, '.selector').some(visible);
    }).pop();
  }
  const LAYERS = [
    layer('список', find1('.selectbox'), { open: () => on('selectbox--open'), title: '.selectbox__title', close: () => L.Select.close() }),
    layer('ввод', find1('.settings-input'), { title: '.settings-input__title' }),
    layer('окно', () => all(document, '.modal').filter(e => !e.classList.contains('hide')).pop(), { title: '.modal__title', close: () => L.Modal.close() }),
    layer('поиск', find1('.search-box, .search')),
    layer('другое окно', stranger),
    layer('плеер', find1('.player'), { open: () => { try { return !!L.Player.opened(); } catch (e) { return !!video(); } }, close: () => L.Player.close() }),
    layer('настройки', find1('.settings'), { open: () => on('settings--open') }),
    layer('меню', find1('.menu'), { open: () => on('menu--open'), close: () => L.Controller.toggle('content') }),
    layer('страница', page, { open: () => true })
  ];
  const playerOpen = () => LAYERS.find(l => l.name === 'плеер').open();
  const top = () => LAYERS.find(l => l.open());
  const isPage = at => at.name === 'страница';
  /** Всё, что можно нажать в слое. */
  function items(at) {
    const root = at.root(), list = root ? all(root, '.selector').filter(visible) : [];
    return isPage(at) ? list.concat(all(document, '.head .selector').filter(visible)) : list;
  }
  const heading = at => { const e = at.title && at.root().querySelector(at.title); return e ? text(e) : ''; };
  const chosen = e => ['selected', 'picked', 'selectbox-item--checked'].some(x => e.classList.contains(x)) && !e.classList.contains('nomark');
  const enter = e => { try { L.Controller.focus(e); } catch (x) { /* не беда: нажатие сработает и без фокуса */ } L.Utils.trigger(e, 'hover:enter'); };
  /** Отпечаток экрана: по нему видно, подействовало ли нажатие. Фокус не в счёт. */
  function shape() {
    const at = top(), a = L.Activity.active() || {};
    return [at.name, a.component, a.title, heading(at)].concat(items(at).map(e => (chosen(e) ? '+' : '') + e.textContent)).join('|');
  }
  /** Сделать и дождаться, пока экран сменится и успокоится. false — ничего не изменилось. */
  async function act(f) {
    const was = shape();
    f();
    await until(() => shape() !== was, 2500);
    return await calm(shape, 600, 5000) !== was;
  }
  /** Убрать всё, что лежит поверх страницы: запуск начинается с чистого места. */
  async function clear() {
    for (let i = 0; i < 12; i++) {
      const at = top();
      if (isPage(at)) return;
      if (i > 2 && at.root === stranger) { ignored.add(at.root()); continue; }
      if (at.close) at.close(); else L.Controller.back();
      await wait(500);
    }
    throw new Error('не закрывается ' + top().name + ' «' + heading(top()) + '»');
  }
  /** Поле ввода верхнего слоя: системное или клавиатура самой Lampa. */
  function field() {
    const root = top().root(), own = root && root.querySelector('.simple-keyboard-input');
    if (own) return {
      e: own, value: own.value,
      set: v => { own.value = v; own.dispatchEvent(new Event('input', { bubbles: true })); },
      enter: () => { const k = new Event('keyup', { bubbles: true }); k.keyCode = 13; own.dispatchEvent(k); }
    };
    const keys = root && root.querySelector('.simple-keyboard'), board = (window.SimpleKeyboardInstances || {}).simpleKeyboard, shown = root && root.querySelector('.search__input');
    if (!keys || !board) return null;
    return {
      e: keys, value: shown && shown.classList.contains('filled') ? text(shown) : '', // как видит человек: пароль Lampa прячет звёздочками
      set: v => { board.setInput(v); board.options.onChange(v); },
      enter: () => board.options.onKeyPress('{ENTER}')
    };
  }

  // ── Экран текстом: дерево вместо снимка, как его видят агенты в браузере
  // Номер даётся элементу один раз и живёт, пока жив он сам: по старому номеру нельзя нажать что-то другое.
  const numbers = new WeakMap();
  let count = 0;
  const number = e => { if (!numbers.has(e)) numbers.set(e, ++count); return numbers.get(e); };
  /** Кнопки-значки: надписи нет нигде, даже спрятанной. */
  const ICONS = {
    'open--search': 'Поиск', 'open--settings': 'Настройки', 'open--notice': 'Уведомления', 'notice--icon': 'Уведомления', 'open--profile': 'Профиль', 'open--broadcast': 'Открыть на другом устройстве', 'full--screen': 'На весь экран',
    'head-backward': 'Назад', 'filter--back': 'Назад', 'filter--search': 'Искать по другому названию', 'explorer-card__head-img': 'Открыть карточку', 'search__mic': 'Голосовой ввод', 'simple-keyboard-mic': 'Голосовой ввод',
    'button--play': 'Смотреть', 'button--book': 'В закладки', 'button--rating': 'Оценить', 'button--options': 'Другие действия',
    'player-panel__timeline': 'Полоса времени', 'player-panel__playpause': 'Пауза или продолжить', 'player-panel__next': 'Следующая серия', 'player-panel__prev': 'Предыдущая серия', 'player-panel__rprev': 'Перемотать назад', 'player-panel__rnext': 'Перемотать вперёд',
    'player-panel__playlist': 'Список серий', 'player-panel__subs': 'Субтитры', 'player-panel__tracks': 'Звуковые дорожки', 'player-panel__quality': 'Качество', 'player-panel__settings': 'Настройки плеера', 'player-panel__fullscreen': 'На весь экран', 'player-panel__pip': 'Картинка в картинке', 'player-panel__share': 'Поделиться'
  };
  /** Надпись: видимая, спрятанная стилем, подсказка, имя значка, а в крайнем случае — класс: молча не пропускаем ничего. */
  function parts(e) {
    const seen = String(e.innerText || '').split(/\n+/).map(squeeze).filter(x => x && x !== '●');
    if (seen.length) return seen;
    const icon = Object.keys(ICONS).find(x => e.classList.contains(x));
    // видимого текста нет: элемент за краем экрана или надпись убрана стилем. Но то, что Lampa спрятала классом hide, — неправда («Отключено» у включённого)
    const hidden = [];
    for (const w = document.createTreeWalker(e, NodeFilter.SHOW_TEXT); w.nextNode(); ) {
      const t = squeeze(w.currentNode.nodeValue);
      if (t && t !== '●' && !w.currentNode.parentElement.closest('.hide')) hidden.push(t);
    }
    return hidden.length ? hidden : [e.getAttribute('title') || e.getAttribute('aria-label') || icon && ICONS[icon] || 'значок ' + (e.id || e.className.replace(/\b(selector|focus|binded|button|layer--\w+)(?=\s|$)/g, '').trim().split(/\s+/)[0])];
  }
  const label = e => parts(e).join(' · ').slice(0, 200);
  /** Элемент одной строкой: [номер] вид: надпись (состояние). */
  function describe(e, base) {
    const is = c => e.classList.contains(c), c = e.card_data, line = e.querySelector('.time-line[data-hash]'), state = [];
    const inner = sel => { const x = e.querySelector(sel); return x ? text(x) : ''; };
    let kind = 'кнопка', t = '';
    if (c && c.id && name(c) && !c.gender && !c.profile_path) {
      const b = brief(c, base);
      kind = 'карточка';
      t = [b.title, b.type, b.year, b.rating].filter(Boolean).join(', ') + ', id ' + b.id;
      if (b.last) state.push(b.last);
    } else if (is('settings-param')) {
      const type = e.getAttribute('data-type'), value = inner('.settings-param__value'), about = inner('.settings-param__descr');
      kind = type === 'toggle' ? 'переключатель' : type === 'input' ? 'поле' : type === 'select' ? 'параметр' : 'кнопка';
      t = (inner('.settings-param__name') || label(e)) + (value ? ' = ' + value : '') + (about ? ' — ' + about.slice(0, 120) : '');
    } else if (is('selectbox-item')) kind = 'пункт';
    else if (is('menu__item') || is('settings-folder')) kind = 'раздел';
    else if (is('torrent-item')) kind = 'раздача';
    else if (line) {
      const v = mark(base[line.getAttribute('data-hash')]);
      kind = 'видео';
      if (v && v.percent) state.push(progress(v));
    }
    if (chosen(e)) state.push('выбрано');
    if (is('focus')) state.push('в фокусе');
    return '[' + number(e) + '] ' + kind + ': ' + (t || label(e)) + (state.length ? ' (' + state.join(', ') + ')' : '');
  }
  /** Слой сверху вниз, как его читает человек: «# заголовок», текст и элементы. */
  function tree(at) {
    const out = [], base = marks(), input = field();
    let run = [];
    const flush = () => { const t = run.join(' · ').slice(0, 400); run = []; if (/[\p{L}\p{N}]/u.test(t) && out[out.length - 1] !== t) out.push(t); };
    const walk = node => node.childNodes.forEach(n => {
      if (n.nodeType === 3) { const t = squeeze(n.nodeValue); if (t && t !== '●') run.push(t); return; }
      if (n.nodeType !== 1 || /^(script|style|svg|img|video|canvas)$/i.test(n.tagName) || !n.getClientRects().length) return;
      if (input && n === input.e) { flush(); out.push('[' + number(n) + '] поле: «' + input.value + '» — текст вводит команда type'); return; }
      if (n.classList.contains('search__input') || at.title && n.matches(at.title)) return; // уже сказано: значение поля, название слоя
      if (n.classList.contains('selector')) { flush(); out.push(describe(n, base)); if (n.querySelector('.selector')) walk(n); return; }
      if (/(^|[\s_-])title(\s|$)/.test(n.className) && !n.querySelector('.selector') && text(n)) { flush(); out.push('# ' + text(n).slice(0, 200)); return; }
      walk(n);
    });
    if (at.root()) walk(at.root());
    flush();
    if (isPage(at)) { out.push('# Шапка'); all(document, '.head .selector').filter(visible).forEach(e => out.push(describe(e, base))); }
    return out;
  }
  function player() {
    const v = video(), o = playing ? Object.assign({}, playing) : {};
    if (v) { o.position = clock(v.currentTime); if (isFinite(v.duration)) o.length = clock(v.duration); o.state = v.paused ? 'пауза' : 'играет'; }
    return o;
  }
  /** «Пусто», «Ошибка» — то, что источник пишет вместо списка. */
  function trouble() {
    const root = page(), e = root && all(root, '[class*="empty"], [class*="error"]').filter(x => visible(x) && text(x) && !x.closest('.selector'))[0];
    return e ? text(e).slice(0, 200) : '';
  }
  function screen(o) {
    const at = top(), a = L.Activity.active() || {}, c = a.component === 'full' ? a.card : a.movie, q = plain(o && o.find), from = Math.max(1, o && o.from || 1), limit = o && o.limit || 100;
    const out = { page: a.title || c && c.id && name(c) || a.component || '' };
    if (c && c.id) out.card = brief(c, marks());
    if (!isPage(at)) out.over = at.name;
    if (heading(at)) out.title = heading(at);
    if (playerOpen()) out.player = player();
    const lines = tree(at).filter(x => !q || plain(x).indexOf(q) >= 0);
    out.view = lines.slice(from - 1, from - 1 + limit);
    if (from - 1 + limit < lines.length) out.more = 'ещё ' + (lines.length - from + 1 - limit) + ' строк: screen с from: ' + (from + limit);
    return out;
  }
  /** Элемент по номеру из дерева или по надписи. Неясно — ошибка с тем, что есть, а не нажатие наугад. */
  function pick(o) {
    const at = top(), input = field(), list = items(at).concat(input ? [input.e] : []);
    if (o.n) {
      const e = list.find(x => numbers.get(x) === +o.n);
      if (!e) throw new Error('элемента ' + o.n + ' на экране уже нет, вот новый экран: ' + JSON.stringify(screen({ limit: 60 })));
      return e;
    }
    const q = plain(o.text);
    if (!q) throw new Error('нужен n — номер из screen — или text — надпись');
    const names = e => parts(e).concat(label(e), e.card_data ? name(e.card_data) || '' : '').map(plain);
    const exact = list.filter(e => names(e).indexOf(q) >= 0), near = exact.length ? exact : list.filter(e => plain(label(e)).indexOf(q) >= 0);
    if (!near.length) throw new Error('«' + o.text + '» на экране нет, вот что есть: ' + JSON.stringify(screen({ limit: 60 })));
    if (!exact.length && near.length > 1) throw new Error('подходит несколько, уточни номер: ' + JSON.stringify(near.slice(0, 12).map(e => describe(e, marks()))));
    return near[0];
  }

  // ── Источники: кнопки, которые добавили в карточку установленные плагины
  const CORE = /button--(play|book|rating|reaction|subscribe|options|priority)|view--trailer|shots/;
  const sign = b => Array.from(b.classList).filter(x => !/^(focus|hide|selector|full-start__button|hover)$/.test(x)).sort().join('.') + '|' + String(b.textContent || '').replace(/\s+/g, ' ').trim();
  function sources() {
    const root = page(), ids = {};
    return !root ? [] : all(root, '.full-start__button').filter(b => {
      const id = sign(b);
      if (CORE.test(b.className) || ids[id]) return false;
      return ids[id] = true;
    });
  }
  const title = b => String(b.textContent || '').replace(/\s+/g, ' ').trim() + (/lampac/.test(b.className) ? ' (Lampac)' : /online_mod/.test(b.className) ? ' (Online Mod)' : '');
  const torrent = b => /torrent/.test(b.className);
  /** Прежний источник этой карточки, затем последний удачный, затем вынесенный самим человеком наверх; торренты — в конце. */
  function order(c, want) {
    const list = sources(), m = memory();
    if (want) {
      const q = plain(want), hit = list.filter(b => plain(title(b)).indexOf(q) >= 0);
      if (!hit.length) throw new Error('нет источника «' + want + '»; есть: ' + list.map(title).join(', '));
      return hit;
    }
    const weight = b => { const id = sign(b); return id === m[key(c)] ? 0 : id === m.last ? 1 : torrent(b) ? 9 : visible(b) ? 2 : 3; };
    return list.map((b, i) => [weight(b), i, b]).sort((x, y) => x[0] - y[0] || x[1] - y[1]).map(x => x[2]);
  }
  // ── Запуск: от карточки до картинки
  async function open(c) {
    await clear();
    const a = L.Activity.active();
    if (!(a && a.component === 'full' && a.card && key(a.card) === key(c))) {
      const go = Object.assign({}, c, { source: c.source || 'tmdb' });
      if (L.Router && L.Router.call) L.Router.call('full', go);
      else L.Activity.push({ url: '', component: 'full', id: c.id, method: isTv(c) ? 'tv' : 'movie', card: go, source: go.source });
    }
    const ok = await until(() => { const n = L.Activity.active(); return n && n.component === 'full' && n.card && key(n.card) === key(c) && page() && page().querySelector('.full-start__button'); }, 20000);
    if (!ok) throw new Error('карточка «' + name(c) + '» не открылась');
    await wait(600);
    await calm(() => sources().length, 600, 3000); // плагины добавляют свои кнопки чуть позже
  }

  const season = s => { const m = /(?:^|\s)(\d+)\s*(?:сезон|season)|(?:сезон|season)\s*(\d+)/i.exec(s); return m ? +(m[1] || m[2]) : 0; };
  /** Что ответить на открывшийся список. Пусто — ответа не знаем. Каждый ответ даём один раз, чтобы не ходить по кругу. */
  function answer(at, g) {
    const list = items(at), did = g.did;
    if (!did.resume && list.length === 2 && /\d:\d\d/.test(text(list[0]))) { did.resume = true; return list[g.from ? 0 : 1]; } // «Продолжить с …?» спрашивает сама Lampa
    if (!g.s || did.season) return null;
    const group = did.filter && !did.group && list.find(e => /^\s*(сезон|season)/i.test(text(e)) && !chosen(e));
    if (group) { did.group = true; return group; }
    const hit = list.find(e => season(text(e)) === g.s);
    if (hit) did.season = true;
    return hit || null;
  }
  /** Что нажать на странице или в окне, чтобы приблизиться к серии. Пусто — ждём, пока загрузится. */
  function step(at, g) {
    const list = items(at), did = g.did, id = hash(g.card, g.s, g.e);
    const rows = list.filter(e => e.querySelector('.time-line[data-hash]')), hit = rows.filter(e => e.querySelector('.time-line').getAttribute('data-hash') === id);
    if (hit.length) { did.row = true; const e = hit.find(x => x.classList.contains('focus')) || hit[0]; g.row = text(e).slice(0, 120); return e; }
    if (!g.s) return null;
    const folder = !did.folder && list.find(e => season(text(e)) === g.s && !/сери|episode/i.test(text(e)) && !/filter/.test(e.className));
    if (folder) { did.folder = true; return folder; }
    const filter = !did.filter && rows.length && list.find(e => e.classList.contains('filter--filter'));
    if (filter) { did.filter = true; return filter; }
    return null;
  }
  /**
   * Ведёт запуск g к картинке: на каждом шаге смотрит на верхний слой и делает одно действие.
   * Не дольше g.until: агент ждёт ответа не вечно.
   * «playing» — идёт, «ask» — нужен выбор, которого мы не знаем, «none» — серии здесь нет, «silent» — нажали, а видео не пошло.
   */
  async function walk(g) {
    let end = Math.min(g.until, Date.now() + 25000), empty = 0, closed = 0, starting = false;
    const start = () => { if (!starting) { starting = true; end = Math.min(g.until, Date.now() + 45000); } };
    if (g.did.row) start();
    for (; Date.now() < end; await wait(300)) {
      if (playing && playing.external) return 'playing';
      const at = top();
      if (at.name === 'плеер') {
        start();
        const v = video();
        if (v && v.duration > 0 && v.readyState >= 2) return 'playing';
      } else if (at.name === 'список') {
        const e = answer(at, g);
        if (e) enter(e);
        else if (g.did.filter && !g.did.row && closed++ < 4) at.close(); // этот фильтр открыли мы сами; выбрав сезон, он показывается снова
        else return 'ask';
        await wait(700);
      } else if (!g.did.row && at.root()) {
        const e = step(at, g);
        if (e) { enter(e); if (g.did.row) start(); await wait(700); continue; }
        if (at.name === 'окно' && items(at).length || at.root().querySelector('.torrent-item')) return 'ask';
        if (isPage(at) && trouble() && L.Activity.active().component !== 'full') { if (++empty > 3) return 'none'; await wait(900); } else empty = 0;
      }
    }
    return starting ? 'silent' : 'none';
  }
  /** Поставить на нужное место: источник мог начать со своего. */
  async function position(g) {
    await wait(2500);
    const late = top().name === 'список' && answer(top(), g); // «Продолжить с …?» приходит и поверх начавшегося видео
    if (late) { enter(late); await wait(1000); }
    const v = video();
    if (v && Math.abs(v.currentTime - g.from) > 45 && g.from < v.duration - 30) { if (L.PlayerVideo && L.PlayerVideo.to) L.PlayerVideo.to(g.from); else v.currentTime = g.from; await wait(1500); }
  }
  /** Пройти путь и рассказать, чем кончилось. */
  async function finish(g) {
    const how = await walk(g), out = { playing: how === 'playing', title: name(g.card), source: g.source };
    if (g.s) { out.season = g.s; out.episode = g.e; }
    if (g.name) out.name = g.name;
    if (g.row) out.row = g.row;
    if (g.failed.length) out.missing_in = g.failed;
    if (how === 'playing') {
      if (playing && playing.external) return Object.assign(out, { player: 'внешний', from: clock(g.from) });
      await position(g);
      const v = video();
      return Object.assign(out, v ? { from: clock(v.currentTime), length: clock(v.duration) } : { playing: false, why: 'плеер закрылся' });
    }
    if (how === 'ask') { goal = g; g.asked = shape(); return Object.assign(out, { why: 'источник спрашивает: выбери через press по номеру, дальше до видео доведу сам', screen: screen({ limit: 60 }) }); }
    const noty = document.querySelector('.noty--visible');
    return Object.assign(out, { failed: true, why: (how === 'silent' ? 'видео пока не началось, может ещё загружаться: проверь через player' : 'серии в списке нет') + (trouble() || noty ? ': ' + (trouble() || text(noty)) : ''), screen: screen({ limit: 40 }) });
  }
  async function play(o) {
    const begun = Date.now();
    const c = await card(o), t = o.season || o.episode ? { s: o.season || (last(seen(c, marks())) || { s: 1 }).s, e: o.episode || 1 } : await next(c);
    if (t.over) return { playing: false, title: name(c), why: 'всё вышедшее просмотрено, последняя — ' + place(t.after) };
    if (t.soon) return { playing: false, title: name(c), why: place(t.after) + ' досмотрена, следующая (' + place(t) + ') ещё не вышла', date: t.soon };
    if (o.season || o.episode) { const v = mark(marks()[hash(c, t.s, t.e)]); t.from = v && v.percent < DONE ? v.time || 0 : 0; }
    if (o.start) t.from = 0;
    await open(c);
    const list = order(c, o.source), failed = [], shown = {}, end = begun + 90000;
    if (!list.length) throw new Error('в карточке нет ни одного источника: в Lampa не установлен плагин для просмотра');
    for (const b of list) {
      if (Date.now() > end) break;
      if (failed.length) await open(c);
      const button = sources().find(x => sign(x) === sign(b));
      if (!button) continue;
      const g = { card: c, s: t.s, e: t.e, from: t.from || 0, name: t.name, source: title(b), failed: failed, did: {}, until: begun + 135000 };
      playing = null;
      pressed = sign(button);
      L.Utils.trigger(button, 'hover:enter');
      await until(() => L.Activity.active().component !== 'full' || !isPage(top()), 4000);
      const at = L.Activity.active();
      if (at.component !== 'full') {
        if (shown[at.component]) continue; // вторая кнопка того же плагина
        shown[at.component] = true;
        g.source = at.title || g.source;
      }
      const out = await finish(g);
      if (!out.failed) return out;
      failed.push(g.source + ' — ' + out.why);
    }
    return { playing: false, title: name(c), want: place(t), why: 'ни один источник не дал: ' + failed.join('; '), screen: screen({ limit: 40 }) };
  }

  // ── Команды: описание для агента (его отдаёт help) и код — рядом
  const S = 'string', N = 'integer', B = 'boolean';
  const param = (type, description, more) => Object.assign({ type: type, description: description }, more);
  const WHICH = { title: param(S, 'название, как сказал человек'), id: param(S, 'id из прошлого ответа, точнее названия: tv71712, movie603') };
  const COMMANDS = {
    help: {
      about: 'Этот список команд со схемами параметров.',
      run: async () => ({
        about: 'Управление Lampa текстом, снимки экрана не нужны. Посмотреть фильм или сериал — сразу play. Остальное — как в браузере: screen даёт дерево окна, у каждого элемента номер в [скобках], press нажимает по номеру и возвращает новое дерево.',
        commands: Object.keys(COMMANDS).map(k => ({ name: k, description: COMMANDS[k].about, parameters: { type: 'object', properties: COMMANDS[k].params || {}, required: COMMANDS[k].need || [] } }))
      })
    },
    play: {
      about: 'Включить фильм или серию одним вызовом: сам открывает карточку, находит источник, серию и место. Без season и episode — место остановки или следующая вышедшая серия, без title и id — последнее из истории. Если источник спросил то, чего плагин не знает, вернёт screen: ответь один раз через press, до видео он доведёт сам.',
      params: Object.assign({}, WHICH, { season: param(N, 'сезон'), episode: param(N, 'серия'), start: param(B, 'с начала, а не с сохранённого места'), source: param(S, 'часть названия источника, если нужен определённый') }),
      run: play
    },
    player: {
      about: 'Плеер Lampa: что играет, позиция, длина. С параметрами — перемотать или управлять; возвращает, что стало.',
      params: { to: param('number', 'перейти на секунду'), by: param('number', 'сдвинуть на столько секунд, назад — с минусом'), act: param(S, 'действие', { enum: ['play', 'pause', 'next', 'previous'] }) },
      run: async o => {
        const v = video(), pv = L.PlayerVideo || {}, list = L.PlayerPlaylist || {};
        if (!playerOpen() || !v) return { open: false };
        const was = v.currentTime, seek = o.to != null || o.by != null;
        if (seek) {
          const end = isFinite(v.duration) ? v.duration - 3 : Infinity, t = Math.max(0, Math.min(end, o.to != null ? +o.to : was + +o.by)), paused = v.paused;
          if (pv.to) pv.to(t); else v.currentTime = t;
          if (paused && o.act !== 'play') pv.pause ? pv.pause() : v.pause();
          await until(() => !v.seeking && v.readyState > 2, 12000);
        }
        if (o.act === 'pause') pv.pause ? pv.pause() : v.pause();
        if (o.act === 'play') pv.play ? pv.play() : v.play();
        if (o.act === 'next' || o.act === 'previous') {
          const go = o.act === 'next' ? list.next : list.prev;
          if (!go) throw new Error('эта сборка Lampa не умеет переключать серии командой');
          const src = v.currentSrc;
          go();
          if (!await until(() => { const n = video(); return n && n.currentSrc !== src && n.duration > 0; }, 15000)) throw new Error('другая серия не включилась: возможно, эта последняя в списке');
        }
        await wait(400);
        const out = Object.assign({ open: true }, player());
        if (seek) out.was = clock(was);
        return out;
      }
    },
    library: {
      about: 'Списки человека: что смотрят и где остановились, новые и будущие серии, закладки, рекомендации.',
      params: { what: param(S, 'какой список, по умолчанию continue', { enum: ['continue', 'new', 'upcoming', 'recommendations'].concat(Object.keys(TYPES)) }), limit: param(N, 'сколько карточек, обычно 15') },
      run: async o => {
        const base = marks(), n = Math.min(40, o.limit || 15), what = o.what || 'continue';
        if (what === 'continue') return favorite('history').map(c => [c, last(seen(c, base))]).filter(x => x[1] && (isTv(x[0]) || x[1].percent < DONE)).sort((a, b) => b[1].updated - a[1].updated).slice(0, n).map(x => brief(x[0], base));
        if (what === 'recommendations') { const r = L.Recomends && L.Recomends.get ? [].concat(L.Recomends.get('tv').slice(0, n), L.Recomends.get('movie').slice(0, n)) : []; return r.map(c => brief(c)); }
        if (what === 'new' || what === 'upcoming') {
          const day = today(), from = new Date(Date.now() - 45 * 864e5).toISOString().slice(0, 10), out = [];
          for (const c of mine().filter(isTv)) {
            const list = (L.TimeTable && L.TimeTable.get(c) || []).filter(e => e.air_date), v = last(seen(c, base));
            if (what === 'upcoming') { const e = list.find(x => x.air_date > day); if (e) out.push([e.air_date, Object.assign(brief(c, base), { next: place({ s: e.season_number, e: e.episode_number }), date: e.air_date })]); continue; }
            const fresh = list.filter(e => e.air_date <= day && e.air_date >= from && !(mark(base[hash(c, e.season_number, e.episode_number)]) || {}).percent);
            if (fresh.length) { const e = fresh[fresh.length - 1]; out.push([e.air_date, Object.assign(brief(c, base), { unseen: fresh.length, latest: place({ s: e.season_number, e: e.episode_number }), date: e.air_date, started: !!v })]); }
          }
          out.sort((a, b) => what === 'new' ? a[0] < b[0] ? 1 : -1 : a[0] < b[0] ? -1 : 1);
          return out.slice(0, n).map(x => x[1]);
        }
        if (!TYPES[what]) throw new Error('what: continue, new, upcoming, recommendations, ' + Object.keys(TYPES).join(', '));
        return favorite(TYPES[what]).slice(0, n).map(c => brief(c, base));
      }
    },
    show: {
      about: 'Карточка без показа на экране: описание, что смотреть дальше, серии сезона с отметками.',
      params: Object.assign({}, WHICH, { season: param(N, 'сезон, по умолчанию текущий') }),
      run: async o => {
        const c = await card(o), base = marks(), list = seen(c, base), out = brief(c, base);
        if (c.overview) out.about = String(c.overview).slice(0, 400);
        out.lists = Object.keys(TYPES).filter(k => k !== 'history' && favorite(TYPES[k]).some(x => key(x) === key(c)));
        if (!isTv(c)) return out;
        const t = await next(c), season = o.season || t.s || (t.after || {}).s || 1;
        out.next = t.over ? 'всё вышедшее просмотрено' : t.soon ? place(t) + ' выйдет ' + t.soon : place(t) + (t.from ? ' с ' + clock(t.from) : '');
        if (c.number_of_seasons) out.seasons = c.number_of_seasons;
        out.watched = {};
        list.forEach(v => { if (v.percent >= DONE) out.watched[v.s] = (out.watched[v.s] || 0) + 1; });
        out.season = season;
        out.episodes = (await episodes(c, season)).map(e => { const v = list.find(x => x.s === e.s && x.e === e.e); return e.e + '. ' + e.name + ' — ' + (v ? progress(v) : !e.date || e.date > today() ? 'выйдет ' + (e.date || 'неизвестно когда') : 'не смотрели'); });
        return out;
      }
    },
    search: {
      about: 'Найти фильм или сериал по названию, на экране ничего не меняется.',
      params: { title: param(S, 'название'), limit: param(N, 'сколько карточек, обычно 8') }, need: ['title'],
      run: async o => { const base = marks(); return (await find(o.title)).slice(0, Math.min(20, o.limit || 8)).map(c => brief(c, base)); }
    },
    open: {
      about: 'Открыть карточку на экране и назвать её источники.',
      params: WHICH,
      run: async o => { const c = await card(o); await open(c); return Object.assign(brief(c, marks()), { opened: true, sources: sources().map(title) }); }
    },
    screen: {
      about: 'Что сейчас на экране, деревом сверху вниз: «# заголовок», текст, «[номер] вид: надпись (состояние)». Открытое поверх страницы (over: список, ввод, окно, поиск, плеер, настройки, меню) показывается вместо неё, как и видит человек.',
      params: { find: param(S, 'только строки с этим текстом'), from: param(N, 'с какой строки, если прошлый ответ кончился на more'), limit: param(N, 'сколько строк, обычно 100') },
      run: async o => screen(o)
    },
    press: {
      about: 'Нажать элемент и получить новый экран. changed: false — нажатие ничего не изменило, повторять незачем.',
      params: { n: param(N, 'номер из screen'), text: param(S, 'или надпись'), hold: param(B, 'долгое нажатие: меню действий') },
      run: async (o, g) => {
        const e = pick(o);
        if (g && g.asked === shape()) { // ответ на вопрос, на котором остановился play
          g.until = Date.now() + 30000;
          enter(e);
          await wait(700);
          const out = await finish(g);
          delete out.failed;
          return out;
        }
        return after(() => o.hold ? L.Utils.trigger(e, 'hover:long') : enter(e));
      }
    },
    type: {
      about: 'Ввести текст в открытое поле (поиск, настройки) вместо прежнего. enter — сразу подтвердить.',
      params: { text: param(S, 'текст целиком'), enter: param(B, 'подтвердить') }, need: ['text'],
      run: async o => {
        const f = field();
        if (!f) throw new Error('поле ввода не открыто: сначала нажми его');
        return after(() => { f.set(String(o.text)); if (o.enter) setTimeout(f.enter, 300); }, 1500);
      }
    },
    key: {
      about: 'Кнопка пульта — для того, что не нажать по номеру: сдвинуть фокус и подгрузить следующие ряды (down), открыть боковое меню (menu).',
      params: { key: param(S, 'кнопка', { enum: ['up', 'down', 'left', 'right', 'ok', 'hold', 'back', 'menu'] }), times: param(N, 'сколько раз, до 20') }, need: ['key'],
      run: async o => {
        const C = L.Controller, f = { ok: () => C.enter(), hold: () => C.long(), back: () => C.back(), menu: () => C.toggle('menu') }[o.key] || (['up', 'down', 'left', 'right'].indexOf(o.key) >= 0 ? () => C.move(o.key) : null);
        if (!f) throw new Error('key: ' + COMMANDS.key.params.key.enum.join(', '));
        for (let i = Math.min(20, o.times || 1); i > 1; i--) { f(); await wait(200); }
        const was = focused();
        return after(f, 0, () => focused() !== was);
      }
    },
    back: { about: 'Назад: закрыть верхнее окно или вернуться на прошлую страницу.', run: async () => after(() => L.Controller.back()) }
  };
  const focused = () => { const e = items(top()).find(x => x.classList.contains('focus')); return e ? number(e) : 0; };
  /** Сделать и показать, что стало. pause — подождать ответа сети, moved — чем ещё могло закончиться, кроме смены экрана. */
  async function after(f, pause, moved) {
    let changed = await act(f);
    if (pause) { await wait(pause); await calm(shape, 600, 4000); }
    changed = changed || !!moved && moved();
    return Object.assign(changed ? {} : { changed: false }, screen());
  }

  // ── Что запускал сам человек: чтобы продолжать в том же источнике
  function watch() {
    window.addEventListener('hover:enter', e => { const b = e.target && e.target.closest && e.target.closest('.full-start__button'); if (b && !CORE.test(b.className)) pressed = sign(b); }, true);
    const on = external => data => {
      const a = L.Activity.active() || {}, c = data && data.card || a.movie || a.card;
      playing = { title: String(data && data.title || '').replace(/<[^>]+>/g, '').slice(0, 120), external: external };
      if (!c || !c.id || !pressed) return;
      const m = memory(), ids = Object.keys(m).filter(k => k !== 'last');
      if (ids.length > 300) delete m[ids[0]];
      delete m[key(c)];
      m[key(c)] = m.last = pressed;
      localStorage.setItem(MEMORY, JSON.stringify(m));
    };
    L.Player.listener.follow('start', on(false));
    L.Player.listener.follow('external', on(true));
    L.Player.listener.follow('destroy', () => { playing = null; });
  }

  // ── Связь с агентом
  async function execute(order) {
    const c = order && Object.prototype.hasOwnProperty.call(COMMANDS, order.do) && COMMANDS[order.do];
    if (!c) throw new Error('нет такой команды; есть: ' + Object.keys(COMMANDS).join(', '));
    const lost = (c.need || []).filter(k => order[k] == null);
    if (lost.length) throw new Error('не хватает: ' + lost.map(k => k + ' — ' + c.params[k].description).join('; '));
    const g = goal; // ответ на вопрос play действует, только пока на экране тот же вопрос
    if (['screen', 'help', 'library', 'show', 'search'].indexOf(order.do) < 0) goal = null;
    return c.run(order, g);
  }
  // экран один, а агентов может быть несколько: поручения выполняются по очереди
  let turn = Promise.resolve();
  const run = order => { const job = turn.then(() => execute(order)); turn = job.catch(() => {}); return job; };
  async function loop(agent) {
    let out = {};
    for (;;) {
      let got;
      try { got = await (await fetch(agent, { method: 'POST', body: JSON.stringify(out) })).json(); } catch (e) { await wait(3000); continue; } // агент перезапускается
      out = {};
      if (!got.id) continue;
      try {
        out = { id: got.id, data: await run(got.order) };
      } catch (e) { out = { id: got.id, error: String(e && e.message || e).slice(0, 1500) }; }
    }
  }
  (async function () {
    L = await until(() => window.Lampa && (window.appready || document.querySelector('.activity--active, .activity')) && window.Lampa.Activity && window.Lampa.Activity.active() && window.Lampa, 180000);
    if (!L) return;
    await wait(500);
    // из кэша Lampa запускает плагин без адреса — тогда он есть в её списке расширений
    const saved = () => { try { return (L.Plugins.get() || []).map(p => String(p.url || p)).find(u => /lampa-agent-tools|:9127\/lampa\.js/.test(u)) || ''; } catch (e) { return ''; } };
    const local = addresses(src), agents = local.length ? local : addresses(saved());
    window.LampaAgentTools.run = run;
    watch();
    (agents.length ? agents : ['http://127.0.0.1:9127/lampa']).forEach(loop);
  })();
})();
