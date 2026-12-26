/* Учебный источник для испытаний: устроен как обычные онлайн-плагины — кнопка в карточке, фильтр с сезонами, список источников, строки с отметками. */
(function () {
  'use strict';
  const set = () => window.FAKE || {}; // что в этот раз делает источник: season, voice, quality, silent и empty (имя страницы), external
  function Page(object) {
    const files = new Lampa.Explorer(object), filter = new Lampa.Filter(object), scroll = new Lampa.Scroll({ mask: true, over: true });
    const movie = object.movie, tv = !!movie.number_of_seasons, name = movie.original_name || movie.original_title;
    let season = set().season || 1;
    const start = () => {
      Lampa.Controller.add('content', { toggle: () => { Lampa.Controller.collectionSet(scroll.render(), files.render()); Lampa.Controller.collectionFocus(false, scroll.render()); }, up: () => Navigator.move('up'), down: () => Navigator.move('down'), back: () => Lampa.Activity.backward() });
      Lampa.Controller.toggle('content');
    };
    const run = (title, hash) => {
      if (set().silent === object.component) return;
      if (set().external) return Lampa.Player.listener.send('external', { title: title });
      Lampa.Player.play({ title: title, url: location.origin + '/video.mp4', timeline: Lampa.Timeline.view(hash) });
      Lampa.Player.playlist([]);
    };
    const draw = () => {
      scroll.clear();
      if (set().empty === object.component) { scroll.append($('<div class="online-empty"><div class="online-empty__title">Здесь пусто</div></div>')); return; }
      for (let e = 1; e <= (tv ? 10 : 1); e++) {
        const hash = Lampa.Utils.hash(tv ? [season, season > 10 ? ':' : '', e, name].join('') : name);
        const row = $('<div class="selector fake-row"><div>' + (tv ? e + ' серия, сезон ' + season : movie.title) + '</div></div>');
        row.append(Lampa.Timeline.render(Lampa.Timeline.view(hash)));
        row.on('hover:enter', () => {
          const go = () => run(name + ' ' + season + 'x' + e, hash);
          if (set().quality) Lampa.Select.show({ title: 'Качество', items: [{ title: '1080p' }, { title: '720p' }], onSelect: go, onBack: start });
          else go();
        });
        scroll.append(row);
      }
      filter.set('filter', tv ? [{ title: 'Сбросить фильтр', reset: true }, { title: 'Сезон', subtitle: 'Сезон ' + season, items: [1, 2, 3].map(n => ({ title: 'Сезон ' + n, n: n, selected: n === season })) }] : []);
      filter.set('sort', ['Раз', 'Два', 'Три'].map(t => ({ title: t })));
      start();
    };
    this.create = () => {
      filter.onSelect = (type, a, b) => { if (type === 'filter' && b) { season = b.n; setTimeout(draw, 300); } else if (type === 'sort') window.SORTED = (window.SORTED || 0) + 1; };
      filter.onBack = start;
      files.appendHead(filter.render());
      files.appendFiles(scroll.render());
      const load = () => setTimeout(draw, 600);
      if (set().voice) setTimeout(() => Lampa.Select.show({ title: 'Перевод', items: ['LostFilm', 'NewStudio', 'Кубик'].map(t => ({ title: t })), onSelect: a => { window.VOICE = a.title; load(); }, onBack: start }), 300);
      else load();
      return this.render();
    };
    this.render = () => files.render();
    this.start = () => { if (Lampa.Activity.active().activity === this.activity) start(); };
    this.pause = this.stop = () => {};
    this.destroy = () => { scroll.destroy(); files.destroy(); filter.destroy(); };
  }
  function init() {
    ['fake', 'spare'].forEach(id => Lampa.Component.add(id, Page));
    Lampa.Listener.follow('full', e => {
      if (e.type !== 'complite') return;
      const add = (id, title) => {
        const b = $('<div class="full-start__button selector view--online ' + id + '--button"><span>' + title + '</span></div>');
        b.on('hover:enter', () => Lampa.Activity.push({ url: '', title: title, component: id, movie: e.data.movie, page: 1 }));
        e.object.activity.render().find('.full-start__button').last().after(b);
      };
      add('fake', 'Учебный');
      if (set().spare) add('spare', 'Запасной');
    });
  }
  if (window.appready) init(); else Lampa.Listener.follow('app', e => { if (e.type === 'ready') init(); });
})();
