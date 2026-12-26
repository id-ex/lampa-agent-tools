// Испытания на настоящей Lampa в Chrome: node tests/run.mjs [часть названия]. PLUGIN=файл — проверить другую версию, SHOTS=папка — снимки.
// Lampa скачивается с GitHub при первом запуске и остаётся в кэше; TMDB и источник — учебные, сеть больше не нужна.
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url)), CACHE = join(homedir(), '.cache/lampa-agent-tools'), LAMPA = 'https://raw.githubusercontent.com/yumata/lampa/main/';
const PLUGIN = process.env.PLUGIN || join(HERE, '../lampa-agent-tools.js'), PORT = 20000 + Math.floor(Math.random() * 20000), HOME = `http://127.0.0.1:${PORT}`;
const wait = ms => new Promise(r => setTimeout(r, ms));
mkdirSync(CACHE, { recursive: true });
// в кэш — через временный файл: прогонов может быть несколько сразу
const VIDEO = join(CACHE, 'video.mp4'), PART = `${process.pid}.part`;
if (!existsSync(VIDEO)) {
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=s=320x180:r=5:d=600', '-pix_fmt', 'yuv420p', '-g', '25', '-movflags', '+faststart', '-f', 'mp4', VIDEO + PART]);
  renameSync(VIDEO + PART, VIDEO);
}

// ── учебный TMDB
const TV = { id: 71712, name: 'Хороший доктор', original_name: 'The Good Doctor', number_of_seasons: 3, number_of_episodes: 30, first_air_date: '2017-09-25', vote_average: 8.4, vote_count: 9000, overview: 'Врач.', genres: [], production_companies: [], production_countries: [], seasons: [1, 2, 3].map(n => ({ season_number: n, episode_count: 10, name: 'Сезон ' + n })) };
const FILM = { id: 360920, title: 'Гринч', original_title: 'The Grinch', release_date: '2018-11-08', vote_average: 6.9, vote_count: 4000, overview: 'Гринч.', genres: [], production_companies: [], production_countries: [], runtime: 85 };
function tmdb(url) {
  const p = new URL(url).pathname, s = /\/tv\/71712\/season\/(\d+)$/.exec(p);
  if (s) return +s[1] > 3 ? null : { season_number: +s[1], episodes: Array.from({ length: 10 }, (_, i) => ({ season_number: +s[1], episode_number: i + 1, name: 'Серия ' + (i + 1), air_date: '2018-01-0' + (i % 9 + 1) })) };
  if (/\/tv\/71712$/.test(p)) return TV;
  if (/\/movie\/360920$/.test(p)) return FILM;
  if (/\/search\//.test(p)) return { results: /\/movie$/.test(p) ? [FILM] : [TV], total_results: 1, total_pages: 1 };
  if (/\/(discover|trending)\/|\/(popular|now_playing|top_rated|upcoming)$/.test(p)) return { results: Array.from({ length: 6 }, (_, i) => ({ ...FILM, id: 1000 + i, title: 'Фильм ' + i, original_title: 'Film ' + i })), total_pages: 1 };
  return { results: [], cast: [], crew: [], backdrops: [], posters: [], keywords: [] };
}

// ── сервер: Lampa из кэша, расширение, источник и «агент», за поручениями к которому ходит расширение
let orders = [], answers = new Map(), number = 0;
const TYPES = { js: 'text/javascript', css: 'text/css', html: 'text/html', json: 'application/json', svg: 'image/svg+xml', mp4: 'video/mp4', png: 'image/png', woff2: 'font/woff2' };
async function file(path) {
  if (path === '/plugin.js') return readFileSync(PLUGIN);
  if (path === '/source.js') return readFileSync(join(HERE, 'source.js'));
  if (path === '/video.mp4') return readFileSync(VIDEO);
  const name = normalize(path === '/' ? '/index.html' : path).slice(1), at = join(CACHE, 'lampa', name);
  if (existsSync(at)) return readFileSync(at);
  const r = await fetch(LAMPA + name);
  if (!r.ok) return null;
  mkdirSync(dirname(at), { recursive: true });
  const b = Buffer.from(await r.arrayBuffer());
  writeFileSync(at + PART, b);
  renameSync(at + PART, at);
  return b;
}
const server = createServer(async (q, r) => {
  const path = decodeURIComponent(new URL(q.url, HOME).pathname);
  if (path === '/lampa') {
    let body = '';
    for await (const c of q) body += c;
    const got = JSON.parse(body || '{}');
    if (got.id) { answers.get(got.id)?.(got); answers.delete(got.id); }
    for (let i = 0; i < 50 && !orders.length && !q.destroyed; i++) await wait(100);
    return r.end(JSON.stringify(orders.shift() || {}));
  }
  if (path === '/blank') { r.setHeader('Content-Type', 'text/html'); return r.end('<!doctype html>'); }
  const b = await file(path).catch(() => null);
  if (!b) { if (process.env.DEBUG) console.log('    404', path); r.statusCode = 404; return r.end(); }
  const range = /bytes=(\d+)-(\d*)/.exec(q.headers.range || ''), head = { 'Content-Type': TYPES[path.split('.').pop()] || (path === '/' ? 'text/html' : 'application/octet-stream'), 'Accept-Ranges': 'bytes' };
  if (!range) { r.writeHead(200, head); return r.end(b); }
  const from = +range[1], to = range[2] ? +range[2] : b.length - 1;
  r.writeHead(206, { ...head, 'Content-Range': `bytes ${from}-${to}/${b.length}` });
  r.end(b.subarray(from, to + 1));
}).listen(PORT, '127.0.0.1');
const lampa = (order, ms = 150000) => new Promise((ok, no) => {
  const id = ++number, t = setTimeout(() => no(new Error('нет ответа: ' + JSON.stringify(order))), ms);
  answers.set(id, a => { clearTimeout(t); a.error ? no(new Error(a.error)) : ok(a.data); });
  orders.push({ id, order });
});

// ── браузер
const chrome = spawn(process.env.CHROME || 'google-chrome-stable', ['--headless=new', '--no-sandbox', '--mute-audio', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--autoplay-policy=no-user-gesture-required', `--remote-debugging-port=${PORT + 1}`, `--user-data-dir=${mkdtempSync(join(tmpdir(), 'lat-'))}`, '--window-size=1280,720', 'about:blank'], { stdio: 'ignore' });
let target;
for (let i = 0; i < 80 && !target; i++) { await wait(250); try { target = (await (await fetch(`http://127.0.0.1:${PORT + 1}/json`)).json()).find(t => t.type === 'page'); } catch { /* ещё запускается */ } }
const ws = new WebSocket(target.webSocketDebuggerUrl), waiting = new Map();
let calls = 0;
await new Promise(r => { ws.onopen = r; });
const send = (method, params = {}) => new Promise(r => { const id = ++calls; waiting.set(id, r); ws.send(JSON.stringify({ id, method, params })); });
ws.onmessage = m => {
  const d = JSON.parse(m.data);
  if (d.id) { waiting.get(d.id)?.(d); waiting.delete(d.id); return; }
  if (process.env.DEBUG && d.method === 'Runtime.exceptionThrown') console.log('    !', d.params.exceptionDetails.exception?.description?.slice(0, 300));
  if (process.env.DEBUG && d.method === 'Runtime.consoleAPICalled') console.log('    ·', d.params.args.map(a => a.value ?? a.description).join(' ').slice(0, 200));
  if (d.method !== 'Fetch.requestPaused') return;
  const { requestId, request } = d.params;
  if (request.url.startsWith('http://127.0.0.1:') || !/^https?:/.test(request.url)) return void send('Fetch.continueRequest', { requestId });
  const api = /\/3\/(tv|movie|search|discover|trending|person)/.test(request.url), data = api ? tmdb(request.url) : null; // остальные серверы Lampa «не отвечают»
  if (process.env.DEBUG) console.log('    →', request.url.slice(0, 160));
  send('Fetch.fulfillRequest', { requestId, responseCode: data ? 200 : 404, responseHeaders: [{ name: 'Access-Control-Allow-Origin', value: '*' }, { name: 'Content-Type', value: 'application/json' }], body: Buffer.from(JSON.stringify(data || {})).toString('base64') });
};
const js = async expression => { const r = (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result; if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result.value; };
async function until(what, ms = 30000) { for (const end = Date.now() + ms; Date.now() < end; await wait(200)) if (await js('!!(' + what + ')').catch(() => false)) return; throw new Error('не дождались: ' + what); }
await send('Page.enable'); await send('Runtime.enable'); await send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });

const KEY = (s, e) => `Lampa.Utils.hash([${s}, ${s > 10 ? "':'" : "''"}, ${e}, 'The Good Doctor'].join(''))`;
/** Чистая Lampa: история с «Хорошим доктором», отметки marks — [сезон, серия, процент, секунда]; fake — поведение источника. */
async function fresh(marks, fake = {}) {
  orders = []; answers.clear();
  await send('Page.navigate', { url: HOME + '/blank' }); await wait(200);
  await js(`localStorage.clear(); Object.entries(${JSON.stringify({ language: 'ru', tmdb_lang: 'ru', player: 'inner', player_timecode: 'continue', source: 'tmdb', plugins: JSON.stringify(['/source.js', `/plugin.js?agent=${HOME}/lampa&agent=http://127.0.0.1:${PORT + 2}/lampa`].map(p => ({ url: HOME + p, status: 1, name: p }))) })}).forEach(([k, v]) => localStorage.setItem(k, v))`);
  await send('Page.navigate', { url: HOME + '/' });
  await until('window.appready && window.LampaAgentTools && window.LampaAgentTools.run && Lampa.Activity.active()', 60000);
  await js(`window.FAKE = ${JSON.stringify(fake)}; Lampa.Storage.set('player_timecode', ${JSON.stringify(fake.timecode || 'continue')}); Lampa.Storage.set('keyboard_type', ${JSON.stringify(fake.keyboard || 'lampa')}); Lampa.Favorite.add('history', ${JSON.stringify(TV)}); ${marks.map(([s, e, percent, time]) => `Lampa.Timeline.update({ hash: ${KEY(s, e)}, percent: ${percent}, time: ${time}, duration: 600 });`).join('')} 1`);
}
const ghost = () => js(`new Promise(r => { Lampa.Select.show({ title: 'Сортировать', items: ['Zetflix', 'HDrezka', 'Alloha'].map(t => ({ title: t })), onSelect: () => { window.GHOST = 1; }, onBack: () => Lampa.Controller.toggle('content') }); setTimeout(() => { Lampa.Select.close(); setTimeout(r, 500, 1); }, 500); })`);

// ── испытания
let bad = 0;
const is = (what, got, want) => { if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${what}: ${JSON.stringify(got)} вместо ${JSON.stringify(want)}`); };
const plays = (r, s, e) => { if (!r.playing) throw new Error('не играет: ' + JSON.stringify(r).slice(0, 700)); is('серия', [r.season, r.episode], [s, e]); };
const seen = [[2, 8, 97, 590]];
const bare = line => line.replace(/^\[\d+\] /, '').replace(/, в фокусе\)|\(в фокусе\)/, x => x[0] === ',' ? ')' : '').trim();
const num = (s, what) => { const l = s.view.find(x => /^\[/.test(x) && x.includes(what)); if (!l) throw new Error(`на экране нет «${what}»: ${JSON.stringify(s.view)}`); return +/^\[(\d+)/.exec(l)[1]; };
const has = (s, ...lines) => lines.forEach(l => { if (!s.view.some(x => l instanceof RegExp ? l.test(x) : bare(x) === l)) throw new Error(`на экране нет «${l}»:\n      ${s.view.join('\n      ')}`); });
const fails = async (order, like) => { const e = await lampa(order).then(d => 'без ошибки: ' + JSON.stringify(d), e => e.message); if (!like.test(e)) throw new Error('ошибка не та: ' + e.slice(0, 600)); };
const TESTS = {
  'продолжить: следующая серия, сезон через фильтр': async () => { await fresh(seen); plays(await lampa({ do: 'play', title: 'Хороший доктор' }), 2, 9); is('ролик', /2x9/.test((await lampa({ do: 'screen' })).player.title), true); },
  'закрытый список не принимается за вопрос': async () => {
    await fresh(seen, { season: 2 }); await ghost();
    const s = await lampa({ do: 'screen' });
    if (JSON.stringify(s).includes('Zetflix')) throw new Error('screen показывает закрытый список');
    plays(await lampa({ do: 'play', title: 'Хороший доктор' }), 2, 9);
    is('нажат закрытый список', await js('window.GHOST || 0'), 0);
  },
  'три запуска подряд без перезапуска': async () => { await fresh(seen, {}); for (const e of [3, 5, 7]) plays(await lampa({ do: 'play', title: 'Хороший доктор', season: 3, episode: e }), 3, e); },
  'недосмотренная — с той же секунды': async () => { await fresh([[1, 4, 40, 240]]); const r = await lampa({ do: 'play', title: 'Хороший доктор' }); plays(r, 1, 4); if (!/^4:0\d$/.test(r.from)) throw new Error('место: ' + r.from); },
  'открытый человеком список не мешает': async () => {
    await fresh(seen, { season: 2 });
    await js(`Lampa.Select.show({ title: 'Действие', items: [{ title: 'Раз' }, { title: 'Два' }], onBack: () => Lampa.Controller.toggle('content') }); 1`); await wait(400);
    const s = await lampa({ do: 'screen' }); is('слой', [s.over, s.title, s.view.map(bare)], ['список', 'Действие', ['пункт: Раз', 'пункт: Два']]);
    plays(await lampa({ do: 'play', title: 'Хороший доктор' }), 2, 9);
  },
  'источник спросил — после ответа доводит до видео': async () => {
    await fresh(seen, { voice: true });
    const r = await lampa({ do: 'play', title: 'Хороший доктор' }); is('вопрос', [r.playing, r.screen.title, r.screen.view.length], [false, 'Перевод', 3]);
    plays(await lampa({ do: 'press', text: 'LostFilm' }), 2, 9); is('перевод', await js('window.VOICE'), 'LostFilm');
  },
  'ответ на вопрос не тянется дольше 40 секунд': async () => {
    await fresh(seen, { voice: true, silent: 'fake' }); await lampa({ do: 'play', title: 'Хороший доктор' });
    const r = await lampa({ do: 'press', text: 'LostFilm' }, 40000); is('итог', [r.playing, /проверь через player/.test(r.why)], [false, true]);
  },
  'вопрос о качестве после серии': async () => { await fresh(seen, { season: 2, quality: true }); const r = await lampa({ do: 'play', title: 'Хороший доктор' }); is('вопрос', r.screen?.title, 'Качество'); plays(await lampa({ do: 'press', n: num(r.screen, '1080p') }), 2, 9); },
  'вопрос закрыли — ответ уже не запускает': async () => {
    await fresh(seen, { voice: true }); await lampa({ do: 'play', title: 'Хороший доктор' });
    const s = await lampa({ do: 'back' }); is('слой', s.over, undefined);
    if (s.view.some(i => i.includes('LostFilm'))) throw new Error('список остался');
  },
  'источник пуст — берёт запасной': async () => { await fresh(seen, { empty: 'fake', spare: true }); const r = await lampa({ do: 'play', title: 'Хороший доктор' }); plays(r, 2, 9); is('источник', r.source, 'Запасной'); },
  'видео не пошло — берёт запасной': async () => { await fresh(seen, { silent: 'fake', spare: true }); const r = await lampa({ do: 'play', title: 'Хороший доктор' }); plays(r, 2, 9); is('источник', [r.source, r.missing_in.length], ['Запасной', 1]); },
  'на вопрос «Продолжить с…?» отвечает сам': async () => { await fresh([[1, 4, 40, 240]], { timecode: 'ask' }); const r = await lampa({ do: 'play' }); plays(r, 1, 4); if (!/^4:\d\d$/.test(r.from)) throw new Error('место: ' + r.from); is('слой', (await lampa({ do: 'screen' })).over, 'плеер'); },
  'с начала, хотя место есть': async () => { await fresh([[1, 4, 40, 240]]); const r = await lampa({ do: 'play', start: true }); plays(r, 1, 4); if (!/^0:\d\d$/.test(r.from)) throw new Error('место: ' + r.from); },
  'внешний плеер': async () => { await fresh(seen, { external: true }); const r = await lampa({ do: 'play' }); plays(r, 2, 9); is('плеер', r.player, 'внешний'); },
  'бесполезное нажатие так и называется': async () => {
    await fresh(seen, { season: 2, silent: 'fake' }); await lampa({ do: 'open', title: 'Хороший доктор' });
    await js(`Lampa.Activity.push({ url: '', title: 'Учебный', component: 'fake', movie: ${JSON.stringify(TV)}, page: 1 }); 1`); await wait(2000);
    is('changed', (await lampa({ do: 'press', n: num(await lampa({ do: 'screen' }), '4 серия') })).changed, false);
  },
  'фильм': async () => { await fresh([]); const r = await lampa({ do: 'play', title: 'Гринч' }); is('играет', [r.playing, r.title], [true, 'Гринч']); },
  'плеер: пауза и перемотка': async () => { await fresh(seen, { season: 2 }); await lampa({ do: 'play' }); const p = await lampa({ do: 'player', to: 300, act: 'pause' }); is('плеер', [p.open, p.state, /^5:0\d$/.test(p.position)], [true, 'пауза', true]); },
  'библиотека, карточка, поиск': async () => {
    await fresh(seen); is('library', (await lampa({ do: 'library' })).map(c => c.last), ['2 сезон 8 серия, досмотрено']);
    const s = await lampa({ do: 'show', title: 'Хороший доктор' }); is('show', [s.next, s.season, s.episodes.length], ['2 сезон 9 серия', 2, 10]);
    is('search', (await lampa({ do: 'search', title: 'Гринч' })).some(c => c.id === 'movie360920'), true);
  },
  'дерево: главная — ряды с названиями, карточки с id, кнопки-значки': async () => {
    await fresh(seen); await wait(1500); const s = await lampa({ do: 'screen' });
    has(s, '# Сейчас смотрят', 'карточка: Фильм 0, фильм, 2018, 6.9, id movie1000', 'кнопка: Поиск', 'кнопка: Настройки', 'кнопка: Уведомления');
    const down = await lampa({ do: 'key', key: 'down', times: 3 }); is('фокус сдвинулся', down.changed, undefined); if (down.view.length <= s.view.length) throw new Error('следующие ряды не подгрузились');
  },
  'дерево: карточка — текст, скрытые надписи, меню действий': async () => {
    await fresh(seen); await lampa({ do: 'open', title: 'Хороший доктор' }); const s = await lampa({ do: 'screen' });
    is('страница', [s.page, s.card.last], ['Хороший доктор', '2 сезон 8 серия, досмотрено']);
    has(s, '# Хороший доктор', /Сезоны: 3/, 'кнопка: Смотреть', 'кнопка: Избранное', 'кнопка: Реакции', '# Подробно', /Дата релиза/);
    const f = await lampa({ do: 'press', text: 'Избранное' }); is('список', f.over, 'список'); if (!f.view.every(x => /^(\[\d+\] пункт|#)/.test(x))) throw new Error('в списке не только пункты: ' + f.view.join('; '));
  },
  'дерево: источник — серии с отметками': async () => {
    await fresh(seen, { season: 2 }); await lampa({ do: 'play' }); await lampa({ do: 'back' }); await wait(1500); const s = await lampa({ do: 'screen' });
    is('слой', s.over, undefined); has(s, /видео: 8 серия, сезон 2 \(досмотрено/, /видео: 10 серия, сезон 2/, /кнопка: Фильтр/);
    is('отбор', (await lampa({ do: 'screen', find: '8 серия' })).view.length, 1);
    const part = await lampa({ do: 'screen', limit: 5 }); is('порция', [part.view.length, /from: 6$/.test(part.more)], [5, true]); is('дальше', (await lampa({ do: 'screen', from: 6 })).view[0], s.view[5]);
  },
  'настройки: переключатель и поле ввода': async () => {
    await fresh(seen); await wait(800); let s = await lampa({ do: 'press', text: 'Настройки' }); is('слой', s.over, 'настройки'); has(s, 'раздел: Плеер');
    s = await lampa({ do: 'press', text: 'Плеер' }); has(s, /^\[\d+\] переключатель: Нормализация звука = Нет — /, /параметр: Тайм-код = Продолжить/);
    s = await lampa({ do: 'press', n: num(s, 'Нормализация') }); is('changed', s.changed, undefined); has(s, /переключатель: Нормализация звука = Да/);
    s = await lampa({ do: 'back' }); s = await lampa({ do: 'press', text: 'TorrServer' }); const n = num(s, '] поле:');
    s = await lampa({ do: 'press', n }); is('слой', s.over, 'ввод'); if (s.view.length > 6) throw new Error('клавиатура по буквам: ' + s.view.length);
    s = await lampa({ do: 'type', text: '192.168.1.7:8090', enter: true }); is('слой', s.over, 'настройки'); has(s, /поле: .*192\.168\.1\.7:8090/);
  },
  'страница расширений и чужое окно': async () => {
    await fresh(seen, { season: 2 }); await wait(800); await lampa({ do: 'press', text: 'Настройки' }); await lampa({ do: 'press', text: 'Расширения' }); await wait(1500);
    const s = await lampa({ do: 'screen' }); is('слой', s.over, 'другое окно'); has(s, /Добавить плагин/, /source\.js/); is('закрылось', (await lampa({ do: 'back' })).view.some(x => /source\.js/.test(x)), false);
    await js(`document.body.insertAdjacentHTML('beforeend', '<div style="position:fixed;inset:0;z-index:99"><div class="selector">Купи слона</div><div class="selector" style="visibility:hidden"><span>За краем</span><span class="hide">Отключено</span></div></div>'); 1`);
    has(await lampa({ do: 'screen' }), 'кнопка: Купи слона', 'кнопка: За краем'); plays(await lampa({ do: 'play', title: 'Хороший доктор' }), 2, 9);
  },
  'поиск: ввести слово и открыть найденное': async () => {
    await fresh(seen); await wait(800); let s = await lampa({ do: 'press', text: 'Поиск' }); is('слой', s.over, 'поиск'); has(s, /поле: «»/);
    s = await lampa({ do: 'type', text: 'Гринч' }); has(s, /поле: «Гринч»/); s = await lampa({ do: 'press', n: num(s, 'movie360920') }); await wait(1500);
    is('карточка', (await lampa({ do: 'screen' })).card?.id, 'movie360920');
  },
  'то же с системным полем ввода': async () => { await fresh(seen, { keyboard: 'integrate' }); await wait(800); await lampa({ do: 'press', text: 'Поиск' }); const s = await lampa({ do: 'type', text: 'Гринч' }); has(s, /поле: «Гринч»/, /movie360920/); },
  'боковое меню': async () => { await fresh(seen); await wait(800); const s = await lampa({ do: 'key', key: 'menu' }); is('слой', s.over, 'меню'); has(s, 'раздел: История'); const h = await lampa({ do: 'press', text: 'История' }); is('слой', h.over, undefined); await wait(1000); has(await lampa({ do: 'screen' }), /Хороший доктор, сериал, 2017, 8.4, id tv71712 \(2 сезон 8 серия, досмотрено/); },
  'старый номер не нажимает чужое': async () => { await fresh(seen); await wait(800); const s = await lampa({ do: 'screen' }), n = num(s, 'movie1000'); await lampa({ do: 'open', title: 'Хороший доктор' }); await fails({ do: 'press', n }, /^элемента \d+ на экране уже нет.*Хороший доктор/); },
  'неясная надпись — список похожих': async () => { await fresh(seen); await lampa({ do: 'open', title: 'Хороший доктор' }); await fails({ do: 'press', text: 'Серия' }, /^подходит несколько.*Серия 10/); await fails({ do: 'press', text: 'Ничего такого' }, /на экране нет, вот что есть/); },
  'help описывает все команды': async () => { await fresh([]); const h = await lampa({ do: 'help' }); is('команды', h.commands.map(c => c.name).join(' '), 'help play player library show search open screen press type key back'); is('схема', h.commands.every(c => c.description && c.parameters.type === 'object'), true); },
  'поручения разных агентов — по очереди': async () => { await fresh(seen, { season: 2 }); const r = await js(`Promise.all([LampaAgentTools.run({ do: 'play' }), LampaAgentTools.run({ do: 'screen' }), LampaAgentTools.run({ do: 'player' })])`); plays(r[0], 2, 9); is('после запуска', [r[1].over, r[2].open], ['плеер', true]); },
  'второй агент — по MCP': async () => {
    await fresh(seen, { season: 2 });
    const py = spawn('python3', [join(HERE, '../example/agent.py'), '--mcp', '--port', String(PORT + 2)], { stdio: ['pipe', 'pipe', 'inherit'] }), got = [];
    let rest = ''; py.stdout.on('data', d => { rest += d; const l = rest.split('\n'); rest = l.pop(); got.push(...l.map(x => JSON.parse(x))); });
    const rpc = async (id, method, params) => { py.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); for (let i = 0; i < 600; i++) { const a = got.find(x => x.id === id); if (a) return a.result; await wait(100); } throw new Error('MCP молчит: ' + method); };
    try {
      is('имя', (await rpc(1, 'initialize', { protocolVersion: '2025-06-18' })).serverInfo.name, 'lampa'); py.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
      is('инструмент', (await rpc(2, 'tools/list')).tools.map(t => t.name), ['lampa']);
      const call = async (id, args) => { const r = await rpc(id, 'tools/call', { name: 'lampa', arguments: args }); return r.isError ? r : JSON.parse(r.content[0].text); };
      plays(await call(3, { do: 'play', params: { title: 'Хороший доктор' } }), 2, 9);
      is('первый агент видит то же', (await lampa({ do: 'player' })).open, true);
      is('ошибка', (await call(4, { do: 'press', params: { n: 99999 } })).isError, true);
    } finally { py.kill(); }
  },
  'неизвестная команда и нехватка параметров': async () => { await fresh([]); await fails({ do: 'eval' }, /^нет такой команды/); await fails({ do: 'type' }, /^не хватает: text/); await fails({ do: 'press' }, /^нужен n/); }
};
for (const [name, test] of Object.entries(TESTS)) {
  if (process.argv[2] && !name.includes(process.argv[2])) continue;
  const t = Date.now();
  try { await test(); console.log(`✓ ${name} (${((Date.now() - t) / 1000).toFixed(1)} с)`); } catch (e) { bad++; console.log(`✗ ${name} (${((Date.now() - t) / 1000).toFixed(1)} с)\n    ${e.message}`); }
  if (process.env.SHOTS) { mkdirSync(process.env.SHOTS, { recursive: true }); writeFileSync(join(process.env.SHOTS, name.replace(/[^а-яa-z0-9]+/gi, '-') + '.png'), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64')); }
}
chrome.kill(); server.close(); process.exit(bad ? 1 : 0);
