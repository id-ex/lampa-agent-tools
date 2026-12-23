/*
 * Lampa Agent Tools — инструменты Lampa для ИИ-агентов и скриптов: библиотека, места остановки, серии,
 * рекомендации, экран текстом и запуск одной командой. Описание и договор: https://github.com/id-ex/lampa-agent-tools
 * Опирается только на саму Lampa, поэтому не зависит от сборки и источников: строку серии узнаёт
 * по отметке просмотра (data-hash), которую Lampa считает одинаково для всех.
 * Настройки, аккаунт и закладки не трогает; выполняет только команды из списка DO, присланный код — никогда.
 */
(function () {
  'use strict';
  if (window.LampaAgentTools) return;
  window.LampaAgentTools = {};
  // адрес агента: ?agent=… в ссылке на плагин, иначе тот же адрес этого устройства или домашней сети, что отдал плагин
  var LOCAL = /^https?:\/\/(127\.0\.0\.1|localhost|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+)(:\d+)?(?=\/)/, src = document.currentScript && document.currentScript.src || '';
  function address(url) {
    const m = /[?&]agent=([^&]+)/.exec(url);
    if (m) return decodeURIComponent(m[1]);
    return LOCAL.test(url) ? LOCAL.exec(url)[0] + '/lampa' : '';
  }
  var AGENT = '';
  var DONE = 90, MEMORY = 'lampa_agent_tools';
  var L = null, playing = null, pressed = '';

  // ── мелочи
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const soon = (start, ms, none) => new Promise(r => { const t = setTimeout(() => r(none), ms); try { start(v => { clearTimeout(t); r(v); }, () => { clearTimeout(t); r(none); }); } catch (e) { clearTimeout(t); r(none); } });
  const until = async (f, ms) => { for (const end = Date.now() + ms; ;) { const v = f(); if (v) return v; if (Date.now() > end) return null; await wait(250); } };
  const plain = s => String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-яіїєґ0-9]+/gi, ' ').trim();
  const text = e => String(e.innerText || '').replace(/\s+/g, ' ').trim();
  const visible = e => e.offsetParent !== null && e.getClientRects().length > 0;
  const all = (root, sel) => Array.from(root.querySelectorAll(sel));
  const clock = s => { s = Math.round(s || 0); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60; return (h ? h + ':' + ('0' + m).slice(-2) : m) + ':' + ('0' + s % 60).slice(-2); };
  const enter = e => { try { L.Controller.focus(e); } catch (x) { /* не беда: нажатие сработает и без фокуса */ } L.Utils.trigger(e, 'hover:enter'); };
  const isTv = c => !!(c.original_name || c.name || c.number_of_seasons || c.first_air_date);
  const name = c => c.title || c.name || c.original_title || c.original_name;
  const key = c => (isTv(c) ? 'tv' : 'movie') + c.id;
  const today = () => new Date().toISOString().slice(0, 10);
  const page = () => { const a = L.Activity.active(); if (!a || !a.activity) return null; const r = a.activity.render(); return r[0] || r; };
  const favorite = type => { try { return L.Favorite.get({ type: type }) || []; } catch (e) { return []; } };
  const memory = () => { try { return JSON.parse(localStorage.getItem(MEMORY) || '{}'); } catch (e) { return {}; } };

  // ── что просмотрено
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

  // ── карточки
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

  // ── экран
  const selects = () => all(document, '.selectbox-item').filter(visible);
  const modals = () => all(document, '.modal .selector').filter(visible);
  const opened = () => { try { return !!L.Player.opened(); } catch (e) { return !!document.querySelector('.player video'); } };
  const video = () => document.querySelector('.player video');
  function buttons() {
    if (selects().length) return selects();
    if (modals().length) return modals();
    if (opened()) return all(document, '.player .selector').filter(visible);
    const root = page(), menu = document.body.classList.contains('menu--open') ? all(document, '.menu .selector').filter(visible) : [];
    return menu.concat(root ? all(root, '.selector').filter(visible) : [], all(document, '.head .selector').filter(visible));
  }
  function label(e) {
    const c = e.card_data || e.data && e.data.card, t = text(e) || e.getAttribute('title') || e.getAttribute('aria-label') || '';
    const known = { 'button--play': 'Смотреть', 'button--book': 'В закладки', 'button--rating': 'Оценить', 'open--search': 'Поиск', 'open--settings': 'Настройки', 'open--notice': 'Уведомления', 'filter--search': 'Искать по другому названию' };
    const k = Object.keys(known).find(x => e.classList.contains(x));
    return (t || c && name(c) || k && known[k] || '').slice(0, 140);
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
  function screen() {
    const a = L.Activity.active() || {}, o = { page: a.title || a.component || '' }, c = a.component === 'full' ? a.card : a.movie;
    if (c && c.id) o.card = brief(c, marks());
    if (opened()) o.player = player();
    const ask = document.querySelector('.selectbox__title');
    if (selects().length && ask) o.menu = text(ask);
    if (trouble()) o.message = trouble();
    const list = [];
    buttons().forEach((e, i) => { const t = label(e); if (t && list.length < 80) list.push((i + 1) + ': ' + t + (e.classList.contains('focus') ? ' [в фокусе]' : '')); });
    o.items = list;
    return o;
  }

  // ── источники: кнопки, которые добавили в карточку установленные плагины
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
  /** Открытый чужим плагином список: дойти до строки нужной серии. Возвращает строку, 'ask' или null. */
  async function row(c, t, ms) {
    const id = hash(c, t.s, t.e), tried = {};
    const season = s => { const m = /(?:^|\s)(\d+)\s*(?:сезон|season)|(?:сезон|season)\s*(\d+)/i.exec(s); return m ? +(m[1] || m[2]) : 0; };
    for (const end = Date.now() + ms; Date.now() < end; await wait(300)) {
      if (opened()) return 'playing';
      const menu = selects();
      if (menu.length) {
        const hit = menu.find(e => season(text(e)) === t.s && t.s && !tried['m' + text(e)]);
        if (hit) { tried['m' + text(hit)] = 1; enter(hit); await wait(700); continue; }
        const group = tried.filter && !tried.group && menu.find(e => /сезон|season/i.test(text(e)));
        if (group) { tried.group = 1; enter(group); await wait(700); continue; }
        return 'ask';
      }
      const root = page();
      if (!root) continue;
      const items = all(root, '.selector').filter(visible), rows = items.filter(e => e.querySelector('.time-line[data-hash]'));
      const hit = rows.filter(e => e.querySelector('.time-line').getAttribute('data-hash') === id);
      if (hit.length) return hit.find(e => e.classList.contains('focus')) || hit[0];
      if (!t.s) continue;
      const folder = items.find(e => season(text(e)) === t.s && !/сери|episode/i.test(text(e)) && !/filter/.test(e.className));
      if (folder && !tried.folder) { tried.folder = 1; enter(folder); await wait(700); continue; }
      const filter = rows.length && items.find(e => e.classList.contains('filter--filter'));
      if (filter && !tried.filter) { tried.filter = 1; enter(filter); await wait(700); }
      if (!rows.length && trouble() && L.Activity.active().component !== 'full') { if (tried.empty > 2) return null; tried.empty = (tried.empty || 0) + 1; await wait(900); } else tried.empty = 0;
    }
    return null;
  }
  async function open(c) {
    const a = L.Activity.active();
    if (opened()) { L.Player.close(); await wait(800); }
    if (!(a && a.component === 'full' && a.card && key(a.card) === key(c))) {
      const go = Object.assign({}, c, { source: c.source || 'tmdb' });
      if (L.Router && L.Router.call) L.Router.call('full', go);
      else L.Activity.push({ url: '', component: 'full', id: c.id, method: isTv(c) ? 'tv' : 'movie', card: go, source: go.source });
    }
    const ok = await until(() => { const n = L.Activity.active(); return n && n.component === 'full' && page() && page().querySelector('.full-start__button'); }, 20000);
    if (!ok) throw new Error('карточка «' + name(c) + '» не открылась');
    await wait(1200); // плагины добавляют свои кнопки чуть позже
  }
  async function play(o) {
    const c = await card(o), t = o.season || o.episode ? { s: o.season || (last(seen(c, marks())) || { s: 1 }).s, e: o.episode || 1 } : await next(c);
    if (t.over) return { playing: false, title: name(c), why: 'всё вышедшее просмотрено, последняя — ' + place(t.after) };
    if (t.soon) return { playing: false, title: name(c), why: place(t.after) + ' досмотрена, следующая (' + place(t) + ') ещё не вышла', date: t.soon };
    if (o.season || o.episode) { const v = mark(marks()[hash(c, t.s, t.e)]); t.from = v && v.percent < DONE ? v.time || 0 : 0; }
    if (o.start) t.from = 0;
    await open(c);
    const list = order(c, o.source), failed = [], shown = {}, end = Date.now() + 90000;
    if (!list.length) throw new Error('в карточке нет ни одного источника: в Lampa не установлен плагин для просмотра');
    for (const b of list) {
      if (Date.now() > end) break;
      let label = title(b);
      if (failed.length) await open(c);
      const button = sources().find(x => sign(x) === sign(b));
      if (!button) continue;
      playing = null;
      pressed = sign(button);
      L.Utils.trigger(button, 'hover:enter');
      await until(() => L.Activity.active().component !== 'full' || opened() || selects().length, 4000);
      const at = L.Activity.active();
      if (at.component !== 'full') {
        if (shown[at.component]) continue; // вторая кнопка того же плагина
        shown[at.component] = 1;
        label = at.title || label;
      }
      const r = await row(c, t, 25000);
      if (r === 'ask') return { playing: false, title: name(c), source: label, why: 'источник спрашивает, выбери нужное через press', screen: screen() };
      if (!r) {
        if (torrent(b) && !trouble()) return { playing: false, title: name(c), want: place(t), source: label, why: 'это торренты: выбери раздачу через press', screen: screen() };
        failed.push(label + (trouble() ? ' — ' + trouble() : ' — серии в списке нет'));
        continue;
      }
      const line = r === 'playing' ? '' : text(r).slice(0, 120);
      if (r !== 'playing') enter(r);
      return await started(c, t, label, line, failed);
    }
    return { playing: false, title: name(c), want: place(t), why: 'ни один источник не дал: ' + failed.join('; '), screen: screen() };
  }
  /** Дождаться картинки и поставить на нужное место. */
  async function started(c, t, source, line, failed) {
    const out = { playing: false, title: name(c), source: source, row: line };
    if (t.s) { out.season = t.s; out.episode = t.e; }
    if (t.name) out.name = t.name;
    if (failed.length) out.missing_in = failed;
    let resumed = false;
    for (const end = Date.now() + 45000; Date.now() < end; await wait(300)) {
      if (playing && playing.external) return Object.assign(out, { playing: true, player: 'внешний', from: clock(t.from) });
      const menu = selects(), v = video();
      if (menu.length) {
        // «Продолжить с …?» — это вопрос самой Lampa, ответ мы знаем
        if (!resumed && /\d:\d\d/.test(text(menu[0])) && menu.length === 2) { resumed = true; enter(menu[t.from ? 0 : 1]); await wait(500); continue; }
        return Object.assign(out, { why: 'нужно выбрать, через press', screen: screen() });
      }
      if (!opened() || !v || !(v.duration > 0) || v.readyState < 2) continue;
      await wait(2500);
      const now = video();
      if (!now) continue;
      if (Math.abs(now.currentTime - t.from) > 45 && t.from < now.duration - 30) { if (L.PlayerVideo && L.PlayerVideo.to) L.PlayerVideo.to(t.from); else now.currentTime = t.from; await wait(1500); }
      return Object.assign(out, { playing: true, from: clock(now.currentTime), length: clock(now.duration) });
    }
    const noty = document.querySelector('.noty--visible, .noty');
    return Object.assign(out, { why: 'видео не началось за 45 секунд' + (noty && visible(noty) ? ': ' + text(noty) : ''), screen: screen() });
  }

  // ── поручения
  const DO = {
    async library(o) {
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
    },
    async show(o) {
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
    },
    async search(o) { const base = marks(); return (await find(o.title)).slice(0, Math.min(20, o.limit || 8)).map(c => brief(c, base)); },
    async open(o) { const c = await card(o); await open(c); return Object.assign(brief(c, marks()), { opened: true, sources: sources().map(title) }); },
    play: play,
    async screen() { return screen(); },
    async press(o) {
      const list = buttons(), q = plain(o.text), e = o.n ? list[o.n - 1] : list.find(x => plain(label(x)) === q) || list.find(x => q && plain(label(x)).indexOf(q) >= 0);
      if (!e) throw new Error('такого на экране нет: ' + JSON.stringify(screen().items));
      enter(e);
      await wait(2500);
      return screen();
    },
    /** Плеер Lampa: что играет, перемотка в секундах (to, by), act — play, pause, next, previous. */
    async player(o) {
      const v = video(), pv = L.PlayerVideo || {}, list = L.PlayerPlaylist || {};
      if (!opened() || !v) return { open: false };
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
    },
    async back() { L.Controller.back(); await wait(1200); return screen(); }
  };

  // ── что запускал сам человек: чтобы продолжать в том же источнике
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
  async function run(order) {
    if (!order || !Object.prototype.hasOwnProperty.call(DO, order.do)) throw new Error('нет такой команды; есть: ' + Object.keys(DO).join(', '));
    return DO[order.do](order);
  }
  async function loop() {
    let out = {};
    for (;;) {
      let got;
      try { got = await (await fetch(AGENT, { method: 'POST', body: JSON.stringify(out) })).json(); } catch (e) { await wait(3000); continue; } // агент перезапускается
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
    AGENT = address(src) || address(saved()) || 'http://127.0.0.1:9127/lampa';
    window.LampaAgentTools.run = run;
    watch();
    loop();
  })();
})();
