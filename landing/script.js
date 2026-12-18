(function () {
  var root = document.documentElement;
  var pinned = root.classList.contains('pinned');

  /* Theme */
  var toggle = document.getElementById('theme-toggle');
  function labelToggle() {
    toggle.setAttribute('aria-label', root.dataset.theme === 'light' ? 'Uključi tamnu temu' : 'Uključi svetlu temu');
  }
  /* Screenshots: the HTML holds the dark ones (the theme without JavaScript), at 1x and 2x. For the light theme
     the addresses are swapped, so only one image per card is downloaded (hidden lazy images may still be fetched). */
  var shots = document.querySelectorAll('img[data-shot]');
  function showShots() {
    var theme = root.dataset.theme === 'light' ? 'light' : 'dark';
    shots.forEach(function (img) {
      var base = 'assets/images/' + img.dataset.shot + '-' + theme;
      var srcset = base + '-1x.webp 1x, ' + base + '-2x.webp 2x';
      if (img.getAttribute('srcset') === srcset) return;
      img.setAttribute('srcset', srcset);
      img.setAttribute('src', base + '-1x.webp');
    });
  }
  labelToggle();
  showShots();
  toggle.addEventListener('click', function () {
    var next = root.dataset.theme === 'light' ? 'dark' : 'light';
    root.dataset.theme = next;
    labelToggle();
    showShots();
    try { localStorage.setItem('lagerko-theme', next); } catch (e) {}
  });

  if (!pinned) return;

  /* Header logo appears once the large one has left the screen */
  var top = document.querySelector('.top');
  var plays = document.querySelectorAll('[data-play]');
  if ('IntersectionObserver' in window) {
    new IntersectionObserver(function (entries) {
      top.classList.toggle('brand-away', !entries[0].isIntersecting);
    }, { rootMargin: '-' + top.offsetHeight + 'px 0px 0px' }).observe(document.getElementById('hero-brand'));

    /* Drawings play once, when they reach the screen */
    var playOnce = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        entry.target.classList.add('play');
        playOnce.unobserve(entry.target);
      });
    }, { threshold: .4 });
    plays.forEach(function (el) { playOnce.observe(el); });
  } else {
    top.classList.add('brand-away');
    plays.forEach(function (el) { el.classList.add('play'); });
  }

  /* Hero: one order comes in, once. The HTML already holds the end state. */
  var hero = document.getElementById('hero-demo');
  var num = hero.querySelector('.num');
  var delta = hero.querySelector('.delta');
  var sync = hero.querySelector('.sync');
  var syncText = hero.querySelector('.sync-text');
  var move = hero.querySelector('.move-new');
  var syncDone = syncText.textContent;
  var start = 31, end = 29;

  num.textContent = start;
  move.classList.add('pending');

  function countDown() {
    var t0 = performance.now();
    (function tick(now) {
      var t = Math.min((now - t0) / 500, 1);
      num.textContent = Math.round(start + (end - start) * (1 - Math.pow(1 - t, 3)));
      if (t < 1) requestAnimationFrame(tick);
    })(t0);
  }

  setTimeout(function () {
    delta.textContent = '−2';
    delta.classList.add('pop');
    countDown();
    move.classList.remove('pending');
    sync.classList.add('sending');
    syncText.textContent = 'Šalje se u prodavnicu';
    setTimeout(function () {
      sync.classList.remove('sending');
      syncText.textContent = syncDone;
    }, 1200);
  }, 1200);

  /* Excel scene: scroll position picks the step */
  var scene = document.getElementById('od-excela');
  var win = scene.querySelector('.win');
  var sheet = scene.querySelector('.sheet');
  var sheetName = scene.querySelector('.sheet-name');
  var sheetNote = scene.querySelector('.sheet-note');
  var heads = scene.querySelectorAll('.row.head .cell');
  var appLabels = Array.prototype.map.call(heads, function (c) { return c.textContent; });
  var appName = sheetName.textContent;
  var appNote = sheetNote.textContent;
  var excelLabels = ['A', 'B', 'C', 'D'];

  var rows = Array.prototype.map.call(scene.querySelectorAll('.row[data-raw]'), function (el) {
    var cells = el.querySelectorAll('.cell');
    return {
      el: el,
      cells: cells,
      raw: el.dataset.raw,
      rawq: el.dataset.rawq,
      dup: 'dup' in el.dataset,
      flag: 'flag' in el.dataset,
      name: cells[0].textContent,
      sku: cells[1].textContent,
      q: cells[2].textContent,
      status: cells[3].innerHTML
    };
  });

  function applySheet(i) {
    var isApp = i >= 2;
    win.classList.toggle('app', isApp);
    sheet.classList.toggle('flagging', i === 1);
    sheetName.textContent = isApp ? appName : 'lager_FINAL_novo(2).xlsx';
    sheetNote.textContent = isApp ? appNote : 'izmenjeno pre 3 nedelje';
    heads.forEach(function (c, n) {
      c.textContent = isApp ? (n === 3 && i < 4 ? '' : appLabels[n]) : excelLabels[n];
    });
    rows.forEach(function (r) {
      r.el.classList.toggle('gone', isApp && r.dup);
      r.el.classList.toggle('flag', r.flag && !isApp);
      r.cells[0].textContent = isApp && r.name ? r.name : r.raw;
      r.cells[1].textContent = isApp ? r.sku : '';
      r.cells[2].textContent = i >= 3 && r.q ? r.q : r.rawq;
      r.cells[3].innerHTML = i >= 4 ? r.status : '';
    });
  }

  /* Turn the static step list into one current step plus a rail */
  var list = scene.querySelector('.steps');
  var steps = Array.prototype.map.call(list.children, function (li) {
    return { title: li.querySelector('h3').textContent, text: li.querySelector('p').textContent, label: li.dataset.label };
  });
  var now = scene.querySelector('.copy-now');
  var stepCount = now.querySelector('.step-count');
  var stepTitle = now.querySelector('.step-title');
  var stepText = now.querySelector('.step-text');

  var rail = document.createElement('ol');
  rail.className = 'rail';
  rail.setAttribute('aria-label', 'Koraci');
  steps.forEach(function (s, i) {
    var li = document.createElement('li');
    var b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('aria-label', 'Korak ' + (i + 1) + ': ' + s.title);
    b.innerHTML = '<span></span><em></em>';
    b.querySelector('em').textContent = s.label;
    b.addEventListener('click', function () { jumpTo(i); });
    li.appendChild(b);
    rail.appendChild(li);
  });
  list.replaceWith(rail);
  now.hidden = false;
  var railButtons = rail.querySelectorAll('button');

  function headHeight() {
    return document.querySelector('.top').offsetHeight;
  }

  function range() {
    return scene.offsetHeight - scene.querySelector('.pin').offsetHeight;
  }

  function jumpTo(i) {
    var top = scene.getBoundingClientRect().top + window.scrollY - headHeight();
    window.scrollTo({ top: top + range() * (i + .5) / steps.length, behavior: 'smooth' });
  }

  var current = -1;
  function go(i) {
    var s = steps[i];
    current = i;
    stepCount.textContent = 'Korak ' + (i + 1) + ' od ' + steps.length;
    stepTitle.textContent = s.title;
    stepText.textContent = s.text;
    now.classList.remove('swap');
    void now.offsetWidth;
    now.classList.add('swap');
    railButtons.forEach(function (b, n) {
      b.classList.toggle('done', n < i);
      if (n === i) b.setAttribute('aria-current', 'step'); else b.removeAttribute('aria-current');
    });
    applySheet(i);
  }

  function onScroll() {
    var travelled = headHeight() - scene.getBoundingClientRect().top;
    var p = Math.max(0, Math.min(.9999, travelled / range()));
    var i = Math.floor(p * steps.length);
    if (i !== current) go(i);
  }

  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', onScroll);
  onScroll();
})();

/* Video "Kako radi". Without JavaScript it is a <video controls> with the chapters and the transcript as
   links to the video file at that moment. Here: a play button on the poster, a bar split into chapters,
   and the side lists, which seek and follow the video. Nothing loads before the click (preload="none"). */
(function () {
  var tour = document.querySelector('[data-tour]');
  if (!tour) return;
  var video = tour.querySelector('video');
  var play = tour.querySelector('.tour-play');
  var controls = tour.querySelector('.tour-controls');
  var toggle = tour.querySelector('.tour-toggle');
  var seek = tour.querySelector('.tour-seek');
  var segments = tour.querySelector('.tour-segments');
  var tip = tour.querySelector('.tour-tip');
  var time = tour.querySelector('.tour-time');
  var main = tour.querySelector('.tour-main');
  var tabs = tour.querySelector('.tour-tabs');
  var duration = parseFloat(tour.dataset.duration) || 0;

  function read(list) {
    return Array.prototype.map.call(tour.querySelectorAll(list + ' a[data-at]'), function (link) {
      return { at: parseFloat(link.dataset.at), link: link, name: link.lastElementChild.textContent };
    });
  }
  var chapters = read('#tour-chapters');
  var lines = read('#tour-text');

  function clock(s) {
    s = Math.max(0, Math.floor(s));
    return Math.floor(s / 60) + ':' + ('0' + (s % 60)).slice(-2);
  }
  function indexAt(list, t) {
    var found = -1;
    for (var i = 0; i < list.length; i++) if (list[i].at <= t + 0.05) found = i;
    return found;
  }

  video.removeAttribute('controls');
  play.hidden = false;
  controls.hidden = false;
  tabs.hidden = false;
  seek.max = duration;

  // One segment per chapter, as wide as the chapter is long (the end card belongs to the last one).
  var bars = chapters.map(function (chapter, i) {
    var end = i + 1 < chapters.length ? chapters[i + 1].at : duration;
    var segment = document.createElement('i');
    segment.style.flex = String(Math.max(0.5, end - chapter.at));
    var fill = document.createElement('b');
    segment.appendChild(fill);
    segments.appendChild(segment);
    return { start: chapter.at, end: end, fill: fill };
  });

  var active = { chapters: -1, lines: -1 };
  function mark(name, list, i) {
    if (active[name] === i) return;
    if (active[name] >= 0) list[active[name]].link.removeAttribute('aria-current');
    active[name] = i;
    if (i < 0) return;
    var link = list[i].link;
    link.setAttribute('aria-current', 'true');
    // Keeps the current line in view inside its list, without moving the page.
    var box = link.closest('.tour-list');
    if (box.offsetParent && (link.offsetTop < box.scrollTop || link.offsetTop + link.offsetHeight > box.scrollTop + box.clientHeight)) {
      box.scrollTo({ top: link.offsetTop - box.clientHeight / 3, behavior: 'smooth' });
    }
  }

  function update() {
    var t = video.currentTime;
    bars.forEach(function (bar) {
      bar.fill.style.width = Math.max(0, Math.min(1, (t - bar.start) / (bar.end - bar.start))) * 100 + '%';
    });
    seek.value = t;
    var c = indexAt(chapters, t);
    seek.setAttribute('aria-valuetext', clock(t) + (c >= 0 ? ', ' + chapters[c].name : ''));
    time.textContent = clock(t) + ' / ' + clock(duration);
    mark('chapters', chapters, c);
    mark('lines', lines, indexAt(lines, t));
  }

  function start() {
    play.hidden = true;
    var promise = video.play();
    if (promise) promise.catch(function () {});
  }
  function jump(t) {
    video.currentTime = t;
    update();
    start();
  }

  play.addEventListener('click', function () {
    start();
    toggle.focus();
  });
  video.addEventListener('click', function () {
    if (video.paused) start();
    else video.pause();
  });
  toggle.addEventListener('click', function () {
    if (video.paused) start();
    else video.pause();
  });
  video.addEventListener('play', function () {
    tour.classList.add('playing');
    toggle.setAttribute('aria-label', 'Pauziraj');
  });
  video.addEventListener('pause', function () {
    tour.classList.remove('playing');
    toggle.setAttribute('aria-label', 'Pusti');
  });
  video.addEventListener('timeupdate', update);
  video.addEventListener('seeked', update);
  video.addEventListener('loadedmetadata', function () {
    if (video.duration) seek.max = video.duration;
  });

  seek.addEventListener('input', function () {
    video.currentTime = parseFloat(seek.value);
    play.hidden = true;
    update();
  });
  seek.addEventListener('pointermove', function (e) {
    var box = seek.getBoundingClientRect();
    var t = Math.max(0, Math.min(1, (e.clientX - box.left) / box.width)) * duration;
    var c = indexAt(chapters, t);
    tip.textContent = clock(t) + (c >= 0 ? ' · ' + chapters[c].name : '');
    tip.style.left = Math.max(60, Math.min(box.width - 60, e.clientX - box.left)) + 'px';
  });

  chapters.concat(lines).forEach(function (item) {
    item.link.addEventListener('click', function (e) {
      e.preventDefault();
      jump(item.at);
    });
  });

  tabs.addEventListener('click', function (e) {
    var button = e.target.closest('button');
    if (!button) return;
    Array.prototype.forEach.call(tabs.querySelectorAll('button'), function (other) {
      var on = other === button;
      other.setAttribute('aria-pressed', String(on));
      document.getElementById(other.getAttribute('aria-controls')).hidden = !on;
    });
    // The newly shown list scrolls to where the video is.
    var name = button.getAttribute('aria-controls') === 'tour-text' ? 'lines' : 'chapters';
    var i = active[name];
    active[name] = -1;
    mark(name, name === 'lines' ? lines : chapters, i);
  });
  document.getElementById('tour-text').hidden = true;

  var full = tour.querySelector('.tour-full');
  if (!main.requestFullscreen) full.hidden = true;
  full.addEventListener('click', function () {
    if (document.fullscreenElement) document.exitFullscreen();
    else main.requestFullscreen();
  });

  update();
})();
