/* Учебный источник для испытаний: устроен как обычные онлайн-плагины — кнопка в карточке, фильтр с сезонами, список источников, строки с отметками. */
(function () {
  'use strict';
  const set = () => window.FAKE || {}; // что в этот раз делает источник: season, voice, quality, jam — ошибка, пока не нажать «назад», silent и empty (имя страницы), external, folders — папками, как Lumio
  function Page(object) {
    const files = new Lampa.Explorer(object), filter = new Lampa.Filter(object), scroll = new Lampa.Scroll({ mask: true, over: true });
    const movie = object.movie, tv = !!movie.number_of_seasons, name = movie.original_name || movie.original_title;
    let dub = 'LostFilm', season = set().season || 1, level = 0, voice = '';
    const back = () => { if (jam) { jam = false; draw(); } else if (set().folders && level > 0) { level--; draw(); } else Lampa.Activity.backward(); };
    const start = () => {
      Lampa.Controller.add('content', { toggle: () => { Lampa.Controller.collectionSet(scroll.render(), files.render()); Lampa.Controller.collectionFocus(false, scroll.render()); }, up: () => Navigator.move('up'), down: () => Navigator.move('down'), back: back });
      Lampa.Controller.toggle('content');
    };
    const run = (title, hash) => {
      if (set().silent === object.component) return;
      if (set().external) return Lampa.Player.listener.send('external', { title: title });
      Lampa.Player.play({ title: title, url: location.origin + (set().stub === object.component ? '/stub.mp4' : '/video.mp4'), timeline: Lampa.Timeline.view(hash) });
      Lampa.Player.playlist([]);
    };
    // Как настоящий Lumio 26.12.2026: сезон → озвучки → серии на одной странице, без отметок Lampa; «назад» рисует прежний список заново
    const folders = () => {
      const row = (lines, go) => { const f = $('<div class="selector fake-folder">' + lines.map(t => '<div>' + t + '</div>').join('') + '</div>'); f.on('hover:enter', go); scroll.append(f); };
      const into = () => { level++; draw(); };
      if (level === 0) [1, 2].forEach(n => row([n + ' сезон', 'Zetflix'], () => { season = n; into(); }));
      else if (level === 1) ['(UK) DUB | Официальный', 'MVO | RuDub', 'DUB | Movie Dubbing'].forEach((v, i) => row(i && !voice ? [v] : [v, '10 из 10 серий'], /* счёт серий Lumio дописывает позже */ () => { voice = window.VOICE = v; into(); }));
      else for (let e = 1; e <= 10; e++) row(['S' + season, 'E' + ('0' + e).slice(-2), e + ' серия', '1080p, 720p, 480p, 360p', 'HD'], () => run(name + ' ' + season + 'x' + e + ' ' + voice, Lampa.Utils.hash([season, season > 10 ? ':' : '', e, name].join(''))));
      filter.set('filter', []);
      filter.set('sort', ['Zetflix', 'VeoVeo'].map(t => ({ title: t })));
      start();
    };
    let jam = set().jam;
    const draw = () => {
      scroll.clear();
      if (jam) { scroll.append($('<div class="lumio-empty"><div class="lumio-empty__title">Ошибка</div><div>Нет соединения с сервером</div></div>')); start(); return; }
      if (set().folders) return folders();
      if (set().empty === object.component) { scroll.append($('<div class="online-empty"><div class="online-empty__title">Здесь пусто</div></div>')); return; }
      for (let e = 1; e <= (tv ? 10 : 1); e++) {
        const hash = Lampa.Utils.hash(tv ? [season, season > 10 ? ':' : '', e, name].join('') : name);
        const row = $('<div class="selector fake-row"><div>' + (tv ? e + ' серия, сезон ' + season + (set().voices ? ' ' + dub : '') : movie.title) + '</div></div>');
        row.append(Lampa.Timeline.render(Lampa.Timeline.view(hash)));
        row.on('hover:enter', () => {
          const go = () => run(name + ' ' + season + 'x' + e + (set().voices ? ' ' + dub : ''), hash);
          if (set().quality) Lampa.Select.show({ title: 'Качество', items: [{ title: '1080p' }, { title: '720p' }], onSelect: go, onBack: start });
          else go();
        });
        scroll.append(row);
      }
      filter.set('filter', tv ? [{ title: 'Сбросить фильтр', reset: true }, { title: 'Сезон', subtitle: 'Сезон ' + season, items: [1, 2, 3].map(n => ({ title: 'Сезон ' + n, n: n, selected: n === season })) }].concat(set().voices ? { title: 'Перевод', subtitle: dub, items: ['LostFilm', 'NewStudio'].map(v => ({ title: v, voice: v, selected: v === dub })) } : []) : []);
      filter.set('sort', ['Раз', 'Два', 'Три'].map(t => ({ title: t })));
      start();
    };
    this.create = () => {
      filter.onSelect = (type, a, b) => { if (type === 'filter' && b) { if (b.voice) dub = window.VOICE = b.voice; else season = b.n; setTimeout(draw, 300); } else if (type === 'sort') window.SORTED = (window.SORTED || 0) + 1; };
      filter.onBack = start;
      files.appendHead(filter.render());
      files.appendFiles(scroll.render());
      const load = () => setTimeout(draw, set().folders ? 5000 : 600);
      if (set().folders) setTimeout(() => { scroll.clear(); scroll.append($('<div class="lumio-empty"><div class="lumio-empty__title">Ошибка</div><div>Нет соединения с сервером</div></div>')); }, 2500); // так бывает посреди поиска
      if (set().folders) scroll.append($('<div class="lumio-empty nexus-loader"><div class="nexus-loader__status" role="status"><div class="nexus-loader__title">Ищем доступные источники</div></div><div class="selector">Подключить VIP</div></div>'));
      if (set().voice) setTimeout(() => Lampa.Select.show({ title: 'Перевод', items: ['LostFilm', 'NewStudio', 'Кубик'].map(t => ({ title: t })), onSelect: a => { window.VOICE = a.title; load(); }, onBack: start }), 300);
      else load();
      return this.render();
    };
    this.render = () => files.render();
    this.start = () => { if (Lampa.Activity.active().activity === this.activity) start(); };
    this.pause = this.stop = () => {};
    this.destroy = () => { scroll.destroy(); files.destroy(); filter.destroy(); };
  }
  /* Незнакомый источник: ни Explorer, ни Filter, ни отметок; своя разметка, английские надписи, каждая папка — новая страница. */
  function Alien(object) {
    const at = object.at || [], movie = object.movie, html = $('<div class="zz-root"></div>'), scroll = new Lampa.Scroll({ mask: true, over: true });
    const open = name => Lampa.Activity.push({ url: '', title: object.title, component: 'alien', movie: movie, at: at.concat(name), page: 1 });
    const row = (a, b, go) => { const e = $('<div class="zz-row selector"><b>' + a + '</b><i>' + b + '</i></div>'); e.on('hover:enter', go); scroll.append(e); };
    const start = () => { Lampa.Controller.add('content', { toggle: () => { Lampa.Controller.collectionSet(scroll.render()); Lampa.Controller.collectionFocus(false, scroll.render()); }, up: () => Navigator.move('up'), down: () => Navigator.move('down'), back: () => Lampa.Activity.backward() }); Lampa.Controller.toggle('content'); };
    this.create = () => {
      html.append(scroll.render());
      setTimeout(() => {
        if (at.length === 0) ['English', 'Studio X'].forEach(t => row(t, '3 seasons', () => open(t)));
        else if (at.length === 1) [1, 2, 3].forEach(n => row('Season ' + n, '10 episodes', () => open('Season ' + n)));
        else for (let e = 1; e <= 10; e++) row('Episode ' + e, 'Part ' + e, () => Lampa.Player.play({ title: at.join(' / ') + ' / ' + e, url: location.origin + '/video.mp4' }));
        this.start();
      }, 900);
      return this.render();
    };
    this.render = () => html;
    this.start = () => { if (Lampa.Activity.active().activity === this.activity) start(); };
    this.pause = this.stop = () => {};
    this.destroy = () => { scroll.destroy(); html.remove(); };
  }
  function init() {
    Lampa.Component.add('alien', Alien);
    ['fake', 'spare'].forEach(id => Lampa.Component.add(id, Page));
    Lampa.Listener.follow('full', e => {
      if (e.type !== 'complite') return;
      const add = (id, title) => {
        const b = $('<div class="full-start__button selector view--online ' + id + '--button"><span>' + title + '</span></div>');
        b.on('hover:enter', () => Lampa.Activity.push({ url: '', title: title, component: id, movie: e.data.movie, page: 1 }));
        e.object.activity.render().find('.full-start__button').last().after(b);
      };
      add(set().alien ? 'alien' : 'fake', set().alien ? 'Чужой' : 'Учебный');
      if (set().spare) add('spare', 'Запасной');
      if (set().twin) { // как у Lumio в ByLampa: рабочая кнопка вынесена наверх, а выше по разметке спрятан неработающий двойник
        const box = e.object.activity.render(), real = box.find('.fake--button').first(), dead = $('<div class="full-start__button selector view--online fake--button old"><span>Учебный</span></div>');
        dead.on('hover:enter', () => { window.DEAD = 1; });
        box.find('.buttons--container').prepend(dead);
        box.find('.button--play').after(real);
      }
    });
  }
  if (window.appready) init(); else Lampa.Listener.follow('app', e => { if (e.type === 'ready') init(); });
})();
