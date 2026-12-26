/*!
 * MBG Puzzles - playing against a person (version 1.12), the screen of match.html.
 *
 *   match.html?game=word|codebreaker      a live match: look for a player now (server/match.js)
 *   match.html                             the same, choosing Words or Numbers first
 *   match.html?mode=friend                 challenge a friend: start one, enter a code, your challenges
 *   match.html?id=…                        back to a match of this phone
 *   match.html?game=…&bot=easy|medium|hard  a race against the computer (1.13, js/app/bot.js):
 *                                          on the phone only, no internet needed
 *
 * The server judges every try (the answer never comes to the phone before the end) and the phone
 * asks for news every 2 seconds in a live match. Words are in the language of the app.
 * Nothing here needs a plan or credits.
 */
(function (root) {
  'use strict';
  var MBG = root.MBG, Shell = MBG.Shell, World = MBG.World, Account = MBG.Account;
  var E = MBG.Engine, WI = MBG.I18n, H = MBG.Hangul;
  var BASE = String(MBG.WORLD_URL || '').replace(/\/+$/, '');
  var STORE_URL = 'https://play.google.com/store/apps/details?id=com.mbggames.puzzles';
  var KEY = 'MBG.App.matches';
  var POLL = { live: 2000, waiting: 3000, friend: 15000, retry: 3500 };
  var NOBODY_AFTER = 45000;
  var KEEP_CHALLENGE_MS = 8 * 86400000;

  var lang = Shell.getLang();
  var doc = root.document;
  function $(id) { return doc.getElementById(id); }
  function t(key, params) { return Shell.t(key, params); }
  function el(tag, cls, text) {
    var n = doc.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function btn(cls, text, fn) {
    var b = el('button', 'btn ' + cls, text);
    b.type = 'button';
    if (fn) b.addEventListener('click', fn);
    return b;
  }
  function up(s) {
    s = String(s).replace(/ß/g, 'ẞ');
    try { return s.toLocaleUpperCase(lang); } catch (e) { return s.toUpperCase(); }
  }
  function mmss(ms) {
    var s = Math.max(0, Math.ceil(ms / 1000));
    return Math.floor(s / 60) + ':' + ('0' + (s % 60)).slice(-2);
  }

  /* ------------------------------------------------------------ saved --- */
  function readSaved() {
    var s = null;
    try { s = JSON.parse(root.localStorage.getItem(KEY) || 'null'); } catch (e) { /* ignore */ }
    if (!s || typeof s !== 'object') s = {};
    var now = Date.now();
    s.friend = (Array.isArray(s.friend) ? s.friend : []).filter(function (c) { return c && c.id && now - (c.at || 0) < KEEP_CHALLENGE_MS; });
    return s;
  }
  function writeSaved(s) { try { root.localStorage.setItem(KEY, JSON.stringify(s)); } catch (e) { /* full or private */ } }
  function rememberChallenge(m) {
    var s = readSaved();
    if (!s.friend.some(function (c) { return c.id === m.id; })) {
      s.friend.unshift({ id: m.id, code: m.code, game: m.game, lang: m.lang, length: m.length, at: Date.now() });
      s.friend = s.friend.slice(0, 20);
    }
    writeSaved(s);
  }
  function forgetChallenge(id) {
    var s = readSaved();
    s.friend = s.friend.filter(function (c) { return c.id !== id; });
    writeSaved(s);
  }

  /* ---------------------------------------------------------- server --- */
  var noSession = false;
  /** Who is playing: an account (its session) or this install (the world list's id and name). */
  function identity() {
    var session = !noSession && Account && Account.session ? Account.session() : null;
    if (session) return { session: session, body: {} };
    var id = World && World.identity ? World.identity() : null;
    if (!id) return null;
    var body = { player: id.player, secret: id.secret };
    var u = Shell.getUser();
    if (u && u.mode === 'registered' && u.name && World.joined && World.joined(u.name)) body.name = u.name;
    return { session: null, body: body };
  }
  function api(path, extra, opts) {
    // a race against the computer: the phone answers itself (js/app/bot.js)
    if (botRace && /^\/api\/match\//.test(path)) return Promise.resolve(botRace.handle(path, extra || {}, Date.now()));
    var who = identity();
    if (!BASE || !who) return Promise.resolve({ ok: false, error: 'offline' });
    var body = Object.assign({}, who.body, extra || {});
    var ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, 12000) : null;
    var o = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
    if (who.session) o.headers.Authorization = 'Bearer ' + who.session;
    if (ctrl) o.signal = ctrl.signal;
    if (opts && opts.keepalive) o.keepalive = true;
    return fetch(BASE + path, o).then(function (r) {
      return r.json().catch(function () { return { ok: false, error: 'server' }; }).then(function (j) { j.status = r.status; return j; });
    }).then(function (j) {
      clearTimeout(timer);
      // an old account session: play as this install instead, once
      if (j && !j.ok && j.error === 'session' && who.session && !noSession) { noSession = true; return api(path, extra, opts); }
      return j;
    }, function () { clearTimeout(timer); return { ok: false, error: 'offline' }; });
  }

  /* ------------------------------------------------------------ state --- */
  var view = 'pick';          // pick | search | play | over | friend
  var cur = null;             // the match as the server last showed it
  var skew = 0;               // server time - phone time
  var pollTimer = null, tickTimer = null;
  var searchSince = 0, searchGame = null, searchLength = 0;
  var sending = false, shownTries = -1, shownSecret = false;
  var leavingPage = false;
  var botRace = null, botLevel = 'medium';

  function serverNow() { return Date.now() + skew; }
  function stopPoll() { clearTimeout(pollTimer); pollTimer = null; }
  function schedulePoll(ms) {
    stopPoll();
    pollTimer = setTimeout(function () {
      if (!cur || !cur.id) return;
      api('/api/match/poll', { id: cur.id }).then(handle);
    }, ms);
  }

  /* ---------------------------------------------------------- refs --- */
  var app = $('app'), panel = $('panel'), log = $('log'), historyEl = $('history');
  var form = $('entryForm'), input = $('guess'), counter = $('counter'), hint = $('hint');
  var actions = $('actions'), players = $('players'), clock = $('clock');
  var countdown = $('countdown');

  /* ---------------------------------------------- sounds (1.13.1) --- */
  // The same sounds as the games, with the same settings (Sound on/off and Key sounds, shared by
  // both games): keys while typing, the clues of every try, a soft knock when the other player
  // tries, a knock each second of the 3-2-1, and the win sound at the end.
  var audio = null;
  (function () {
    if (!MBG.Audio || !MBG.Audio.AudioService) return;
    var p = Shell.getPrefs() || {};
    var keys = ['wood', 'phone', 'same', 'off'].indexOf(p.keySound) !== -1 ? p.keySound : 'wood';
    if (keys === 'phone' && !p.keyChosen) keys = 'wood';
    var files = { hit0: 'sounds/hit0.wav', hit1: 'sounds/hit1.wav', win1: 'sounds/win1.wav', win2: 'sounds/win2.wav',
      win3: 'sounds/win3.wav', win4: 'sounds/win4.wav', win5: 'sounds/win5.wav' };
    try { audio = new MBG.Audio.AudioService(files, { enabled: p.sound !== false, spacing: 210, keys: keys }).init(); } catch (e) { audio = null; }
  })();
  function sound(fn) { if (audio) { try { fn(audio); } catch (e) { /* a sound never stops the game */ } } }
  doc.addEventListener('pointerdown', function () { sound(function (a) { a.unlock(); }); }, true);
  doc.addEventListener('keydown', function () { sound(function (a) { a.unlock(); }); }, true);
  doc.addEventListener('visibilitychange', function () { sound(function (a) { a.setHidden(doc.hidden); }); });
  var heardOpp = 0, heardMine = 0, lastCount = -1, heardEnd = false;
  /** The sounds for what changed since the last news of the match. */
  function soundsFor(m) {
    var me = m.me || {}, opp = m.opp;
    var mine = (me.clues || []).length;
    if (mine > heardMine && heardMine >= 0) {
      var c = me.clues[mine - 1], g = me.guesses[mine - 1];
      sound(function (a) { a.playKeyFeedback(c.replace(/Q/g, '?').split(''), lettersOf(g, m.game)); });
    }
    heardMine = mine;
    var theirs = opp ? opp.tries || 0 : 0;
    if (theirs > heardOpp) sound(function (a) { a.keyTone('0'); });
    heardOpp = theirs;
    if (m.state === 'over' && !heardEnd) {
      heardEnd = true;
      var wait = 230 * (m.length || 5) + 150;
      setTimeout(function () {
        if (m.winner === m.seat) sound(function (a) { a.playWin(m.kind === 'bot' ? ({ easy: 10000, medium: 25000, hard: 50000 })[m.level] || 25000 : 50000); });
        else if (m.winner === 2) sound(function (a) { a.playFeedback(['?']); });
        else sound(function (a) { a.playFeedback(['?', '?']); });
      }, wait);
    }
  }

  function say(text) {
    hint.textContent = text || '';
    hint.hidden = !text;
  }
  var toastTimer = null;
  function toast(text) {
    var n = $('toast');
    n.textContent = text;
    n.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { n.hidden = true; }, 2600);
  }
  function confirmBox(title, text, ok, cancel) {
    return new Promise(function (resolve) {
      var d = $('dlgConfirm');
      $('cfTitle').textContent = title;
      $('cfText').textContent = text;
      $('cfOk').textContent = ok;
      $('cfCancel').textContent = cancel;
      var done = function () { d.removeEventListener('close', done); resolve(d.returnValue === 'ok'); };
      d.addEventListener('close', done);
      d.returnValue = '';
      try { d.showModal(); } catch (e) { resolve(root.confirm(title + '\n' + text)); }
    });
  }

  /** "Words · 6 letters · English", "Numbers · 4 digits" (1.13.1: with the length). */
  function gameLabel(game, l, n) {
    if (game === 'word') return t('vs.word') + ' · ' + (n ? t('vs.wordSub', { n: n, lang: Shell.langName(l || lang) }) : Shell.langName(l || lang));
    return t('vs.code') + (n ? ' · ' + t('vs.codeSub', { n: n }) : '');
  }
  /** The length for this game: asked in a sheet (js/app/lengthpick.js), the last one marked. */
  function askLength(game, note) {
    if (!MBG.LengthPick) return Promise.resolve(game === 'codebreaker' ? 4 : 5);
    return MBG.LengthPick.open({ shell: Shell, game: game, lang: lang, note: note });
  }
  function lastLength(game) { return MBG.LengthPick ? MBG.LengthPick.saved(Shell, game, lang) : (game === 'codebreaker' ? 4 : 5); }
  function setTitle(main, sub) {
    $('appName').textContent = main;
    $('appBy').textContent = sub || '';
    doc.title = main + ' · MBG Puzzles';
  }
  function show(v) {
    view = v;
    app.setAttribute('data-view', v);
    var playing = v === 'play';
    form.hidden = !playing;
    actions.hidden = !playing;
    players.hidden = !(v === 'play' || v === 'over');
    clock.hidden = !(v === 'play');
    if (v !== 'play') countdown.hidden = true;
    historyEl.classList.toggle('mx-free', v === 'pick' || v === 'search' || v === 'friend');
  }

  /* ---------------------------------------------------------- tiles --- */
  function lettersOf(word, game) { return game === 'codebreaker' ? String(word).split('') : E.letters(word); }
  function tileRow(word, clues, game, wl, attempt, small, noMarks) {
    var row = el('div', 'guess' + (small ? ' mx-mini' : '') + (/^O+$/.test(clues || '') ? ' won' : ''));
    var letters = word ? lettersOf(word, game) : String(clues).split('').map(function () { return ''; });
    row.style.setProperty('--len', letters.length);
    var num = el('span', 'attempt', attempt != null ? String(attempt) : '');
    num.setAttribute('aria-hidden', 'true');
    var tiles = el('div', 'tiles');
    tiles.setAttribute('aria-hidden', 'true');
    letters.forEach(function (ch, i) {
      var f = clues ? clues.charAt(i) : '';
      var cls = f === 'O' ? 'o' : f === 'Q' ? 'q' : f === 'X' ? 'x' : 'plain';
      var tile = el('span', 'tile ' + cls);
      tile.appendChild(el('span', 'ch', ch ? up(ch) : ''));
      tile.appendChild(el('span', 'mk', f && !noMarks ? (f === 'Q' ? '?' : f) : ''));
      tiles.appendChild(tile);
    });
    // Korean: the tiles of a syllable stay together, and the word in syllables beside them
    var ko = game === 'word' && wl === 'ko' && H && word;
    if (ko) {
      var ends = {}, at = 0;
      H.syllableSizes(word).forEach(function (n) { at += n; ends[at - 1] = true; });
      Array.prototype.forEach.call(tiles.children, function (tile, i) { if (ends[i] && i < tiles.children.length - 1) tile.classList.add('syl-end'); });
    }
    row.appendChild(num);
    row.appendChild(tiles);
    if (ko) {
      row.classList.add('ko');
      var c = el('span', 'syl', H.compose(word));
      c.setAttribute('aria-hidden', 'true');
      row.appendChild(c);
    }
    if (word && clues && !noMarks) row.appendChild(el('span', 'sr-only', (attempt || '') + ' ' + up(word) + ': ' + clues.replace(/Q/g, '?').split('').join(' ')));
    return row;
  }

  /* ---------------------------------------------------------- views --- */
  function showPick() {
    botRace = null;
    stopPoll();
    cur = null;
    show('pick');
    setTitle(t('vs.title'));
    panel.textContent = '';
    log.textContent = '';
    var card = el('div', 'mx-card');
    card.appendChild(el('h2', null, t('vs.title')));
    card.appendChild(el('p', 'muted', t('vs.text')));
    card.appendChild(gameButtons(function (g) {
      askLength(g, t('len.same')).then(function (n) { if (n) find(g, n); });
    }));
    panel.appendChild(card);
  }
  /** Two big buttons: Words (in the app language) and Numbers. */
  function gameButtons(fn) {
    var wrap = el('div', 'mx-games');
    [['word', 'q', t('vs.word'), t('vs.wordSub', { n: lastLength('word'), lang: Shell.langName(lang) })],
      ['codebreaker', 'o', t('vs.code'), t('vs.codeSub', { n: lastLength('codebreaker') })]].forEach(function (g) {
      var b = el('button', 'mx-game');
      b.type = 'button';
      var ic = el('span', 'mt ' + g[1], g[0] === 'word' ? (lang === 'ko' ? '가' : lang === 'ar' ? 'ك' : 'A') : '7');
      ic.setAttribute('aria-hidden', 'true');
      var tx = el('span', 'mx-game-text');
      tx.appendChild(el('strong', null, g[2]));
      tx.appendChild(el('span', null, g[3]));
      b.appendChild(ic);
      b.appendChild(tx);
      b.addEventListener('click', function () { fn(g[0]); });
      wrap.appendChild(b);
    });
    return wrap;
  }

  /* --------------------------------------------- live: look for a player --- */
  var searchTick = null;
  function find(game, length) {
    botRace = null;
    searchGame = game;
    searchLength = length || lastLength(game);
    searchSince = Date.now();
    cur = null;
    shownTries = -1; shownSecret = false;
    show('search');
    setTitle(t('vs.title'), gameLabel(game, lang, searchLength));
    log.textContent = '';
    panel.textContent = '';
    var card = el('div', 'mx-card mx-search');
    var spin = el('div', 'mx-spin');
    spin.setAttribute('aria-hidden', 'true');
    ['o', 'q', 'x'].forEach(function (c) { spin.appendChild(el('span', 'mt ' + c)); });
    card.appendChild(spin);
    card.appendChild(el('h2', null, t('m.searching')));
    card.appendChild(el('p', 'muted', gameLabel(game, lang, searchLength)));
    var waited = el('p', 'mx-waited');
    card.appendChild(waited);
    var nobody = el('div', 'mx-nobody');
    nobody.hidden = true;
    nobody.appendChild(el('p', null, t('m.nobody')));
    var alt = el('div', 'mx-alt');
    alt.appendChild(btn('ghost', t('friend.title'), function () { leaveSearch().then(function () { go('match.html?mode=friend'); }); }));
    alt.appendChild(btn('ghost', t('b.race'), function () { leaveSearch().then(function () { startBot(game, savedLevel(), searchLength); }); }));
    nobody.appendChild(alt);
    card.appendChild(nobody);
    card.appendChild(btn('ghost mx-cancel', t('m.cancel'), function () { leaveSearch().then(function () { Shell.goHome(); }); }));
    panel.appendChild(card);
    clearInterval(searchTick);
    var tick = function () {
      var ms = Date.now() - searchSince;
      waited.textContent = t('m.waited', { s: Math.floor(ms / 1000) });
      nobody.hidden = ms < NOBODY_AFTER;
    };
    tick();
    searchTick = setInterval(tick, 1000);
    api('/api/match/find', { game: game, lang: game === 'word' ? lang : '', length: searchLength }).then(handle);
  }
  function leaveSearch() {
    clearInterval(searchTick);
    stopPoll();
    var m = cur;
    cur = null;
    if (m && m.state === 'waiting') return api('/api/match/leave', { id: m.id }, { keepalive: true });
    return Promise.resolve();
  }
  function go(page) {
    leavingPage = true;
    try { root.sessionStorage.setItem('MBG.App.nav', '1'); } catch (e) { /* ignore */ }
    root.location.href = page;
  }

  /* --------------------------------------------- race the computer (1.13) --- */
  function savedLevel() {
    var l = (Shell.getPrefs() || {}).botLevel;
    return MBG.Bot && MBG.Bot.LEVELS[l] ? l : 'medium';
  }
  function saveLevel(l) {
    try {
      var prefs = Shell.getPrefs() || {};
      prefs.botLevel = l;
      Shell.store.setItem(Shell.KEYS.prefs, JSON.stringify(prefs));
    } catch (e) { /* ignore */ }
  }
  function levelName(l) { return t('b.' + l); }
  function digitsOnly(raw) {
    return String(raw || '').replace(/[\u0660-\u0669]/g, function (d) { return String(d.charCodeAt(0) - 0x0660); })
      .replace(/[\u06F0-\u06F9]/g, function (d) { return String(d.charCodeAt(0) - 0x06F0); }).replace(/\s+/g, '');
  }
  function startBot(game, level, length) {
    stopPoll();
    clearInterval(searchTick);
    clearInterval(tickTimer);
    if (!MBG.Bot) { toast(t('m.error')); return; }
    botLevel = MBG.Bot.LEVELS[level] ? level : savedLevel();
    saveLevel(botLevel);
    var n = Number(length) || lastLength(game);
    var lists = MBG.MatchWords ? MBG.MatchWords.words[lang] || {} : {};
    if (game === 'word' && !lists[n]) n = 5;
    var words = game === 'word' ? String(lists[n] || '').split(' ').filter(Boolean) : null;
    botRace = MBG.Bot.create({
      game: game, lang: lang, level: botLevel, words: words, length: n,
      letters: function (w) { return E.letters(w); },
      display: function (w) { return up(E.display(w, lang)); },
      classify: function (raw) {
        if (game === 'codebreaker') {
          var d = digitsOnly(raw);
          return /^\d+$/.test(d) && d.length === n ? { word: d } : { error: 'digits' };
        }
        var c = E.classifyGuess(raw, { length: n, lang: lang });
        return c.kind === 'guess' ? { word: c.word } : { error: c.kind === 'invalid' ? c.reason : 'alpha' };
      },
      oppName: t('b.name')                   // the level is in the title
    });
    if (!botRace) { toast(t('m.error')); Shell.goHome(); return; }
    cur = null;
    view = 'pick';
    handle(botRace.view(Date.now()));
  }

  /* ------------------------------------------------------ the answers --- */
  function handle(res) {
    if (leavingPage) return;
    if (!res || !res.ok) {
      if (res && res.id) take(res);           // a refused try still shows the match
      var err = res ? res.error : 'offline';
      if (err === 'offline' || err === 'server') {
        if (view === 'search' || view === 'play' || (view === 'over' && cur && cur.state !== 'over')) {
          toast(t('m.offline'));
          if (cur && cur.id) schedulePoll(POLL.retry);
          else if (view === 'search') setTimeout(function () { if (view === 'search' && !cur) api('/api/match/find', { game: searchGame, lang: searchGame === 'word' ? lang : '', length: searchLength }).then(handle); }, POLL.retry);
        } else toast(t('m.offline'));
        return;
      }
      if (err === 'rate') { toast(t('m.rate')); if (cur && cur.id) schedulePoll(POLL.friend); return; }
      if (err === 'match') { if (cur) forgetChallenge(cur.id); cur = null; toast(t('m.error')); showFriendOrPick(); return; }
      if (err === 'code') { say(''); toast(t('f.badCode')); return; }
      if (err === 'full') { toast(t('f.full')); return; }
      if (res && res.id) return;               // over / not-started: the match itself is on screen
      toast(t('m.error'));
      return;
    }
    take(res);
  }
  function showFriendOrPick() { if (view === 'friend' || (cur && cur.kind === 'friend')) showFriend(); else showPick(); }

  /** Shows the match the server sent. */
  function take(m) {
    var first = !cur || cur.id !== m.id;
    cur = m;
    skew = m.now - Date.now();
    if (m.kind === 'friend') rememberChallenge(m);
    if (m.state === 'waiting') {
      if (view !== 'search') find(m.game, m.length);
      schedulePoll(POLL.waiting);
      return;
    }
    clearInterval(searchTick);
    var mine = m.me || {};
    var finished = m.state === 'over' || (m.kind === 'friend' && mine.done > 0);
    if (first) { log.textContent = ''; shownTries = -1; shownSecret = false; heardOpp = (m.opp && m.opp.tries) || 0; heardMine = ((m.me && m.me.clues) || []).length; heardEnd = m.state === 'over'; }
    soundsFor(m);
    setTitle(m.kind === 'friend' ? t('friend.title') : m.kind === 'bot' ? t('b.title') : t('vs.title'),
      gameLabel(m.game, m.lang, m.length) + (m.kind === 'bot' ? ' · ' + levelName(m.level) : ''));
    paintPlayers(m);
    paintBoard(m);
    if (!finished) {
      if (view !== 'play') { show('play'); paintFriendCode(m); prepareInput(m); }
      startTick();
      schedulePoll(m.kind === 'live' ? POLL.live : m.kind === 'bot' ? 1000 : POLL.friend);
    } else {
      show('over');
      paintResult(m);
      if (m.state !== 'over') schedulePoll(POLL.friend);    // a friend challenge: waiting for the friend
      else stopPoll();
    }
  }

  function paintPlayers(m) {
    var me = m.me || {}, opp = m.opp;
    var myFlag = $('meFlag'), oppFlag = $('oppFlag');
    myFlag.textContent = ''; oppFlag.textContent = '';
    if (m.kind === 'bot') myFlag.textContent = '🙂';
    else if (World && World.flag) myFlag.appendChild(World.flag(me.country || ''));
    $('meName').textContent = me.name || t('m.you');
    $('meTries').textContent = t('m.tries', { n: me.tries || 0 });
    if (opp) {
      if (opp.bot) oppFlag.textContent = '🤖';
      else if (World && World.flag) oppFlag.appendChild(World.flag(opp.country || ''));
      $('oppName').textContent = opp.name || t('m.player');
      $('oppTries').textContent = opp.done === 1 ? '✓ ' + t('m.tries', { n: opp.tries }) : t('m.tries', { n: opp.tries || 0 });
    } else {
      $('oppName').textContent = m.kind === 'friend' ? t('f.sWaiting') : t('m.player');
      $('oppTries').textContent = '';
    }
    // the other player's clues, without their letters: the last three rows
    var box = $('oppClues');
    box.textContent = '';
    var rows = opp && opp.clues ? opp.clues.slice(-3) : [];
    rows.forEach(function (c) { box.appendChild(tileRow('', c, m.game, m.lang, null, true)); });
    $('sideOpp').classList.toggle('done', !!(opp && opp.done === 1));
  }

  function paintBoard(m) {
    var me = m.me || {};
    var guesses = me.guesses || [], clues = me.clues || [];
    if (guesses.length === shownTries) return;
    for (var i = Math.max(0, shownTries); i < guesses.length; i++) {
      var row = tileRow(guesses[i], clues[i], m.game, m.lang, i + 1);
      if (shownTries >= 0) row.classList.add('mx-new');
      log.appendChild(row);
    }
    shownTries = guesses.length;
    historyEl.scrollTop = historyEl.scrollHeight;
  }

  function paintFriendCode(m) {
    panel.textContent = '';
    if (m.kind !== 'friend' || !m.code) return;
    var card = el('div', 'mx-card mx-code');
    var line = el('div', 'mx-codeline');
    line.appendChild(el('span', 'muted', t('f.yourCode')));
    line.appendChild(el('strong', 'mx-codetext', m.code));
    card.appendChild(line);
    card.appendChild(shareRow(m));
    if (m.seat === 0 && !(m.me && m.me.tries)) card.appendChild(el('p', 'muted small', t('f.timeNote')));
    panel.appendChild(card);
  }
  function shareText(m) {
    return t('f.shareText', { game: m.game === 'word' ? t('vs.word') + ', ' + Shell.langName(m.lang) : t('vs.code'), code: m.code, url: STORE_URL });
  }
  function shareRow(m) {
    var row = el('div', 'mx-share');
    var text = shareText(m);
    row.appendChild(btn('submit small', t('f.share'), function () {
      if (root.navigator && typeof root.navigator.share === 'function') {
        root.navigator.share({ text: text }).catch(function () { /* closed */ });
        return;
      }
      copy(text);
    }));
    var wa = el('a', 'btn ghost small mx-wa', 'WhatsApp');
    wa.href = 'https://wa.me/?text=' + encodeURIComponent(text);
    wa.target = '_blank';
    wa.rel = 'noopener';
    row.appendChild(wa);
    return row;
  }
  function copy(text) {
    var done = function () { toast(t('f.copied')); };
    if (root.navigator && root.navigator.clipboard && root.navigator.clipboard.writeText) {
      root.navigator.clipboard.writeText(text).then(done, function () { fallbackCopy(text); done(); });
    } else { fallbackCopy(text); done(); }
  }
  function fallbackCopy(text) {
    var ta = el('textarea');
    ta.value = text;
    ta.style.position = 'fixed'; ta.style.opacity = '0';
    doc.body.appendChild(ta);
    ta.select();
    try { doc.execCommand('copy'); } catch (e) { /* ignore */ }
    ta.remove();
  }

  /* ----------------------------------------------------- the clock --- */
  function startTick() {
    clearInterval(tickTimer);
    var tick = function () {
      if (!cur || view !== 'play') { clearInterval(tickTimer); return; }
      var now = serverNow();
      var start = cur.start || 0;
      if ((cur.kind === 'live' || cur.kind === 'bot') && now < start) {
        countdown.hidden = false;
        $('cdFound').textContent = cur.kind === 'bot' ? t('b.ready') : t('m.found');
        var sec = Math.ceil((start - now) / 1000);
        if (sec !== lastCount) { lastCount = sec; sound(function (a) { a.keyTone(String(Math.min(9, sec))); }); }
        $('cdNum').textContent = String(sec);
        $('cdText').textContent = gameLabel(cur.game, cur.lang, cur.length);
        input.disabled = true;
      } else {
        if (!countdown.hidden) {
          countdown.hidden = true; input.disabled = false; focusInput();
          lastCount = -1;
          sound(function (a) { a.playKeyFeedback(['O'], ['5']); });       // go!
        }
        input.disabled = false;
      }
      var left = start + cur.limit - now;
      clock.textContent = mmss(Math.min(cur.limit, left));
      clock.classList.toggle('low', left < 60000);
      if (left <= 0 && !pollTimer) schedulePoll(300);
    };
    tick();
    tickTimer = setInterval(tick, 250);
  }

  /* ----------------------------------------------------- typing --- */
  function prepareInput(m) {
    input.value = '';
    say('');
    var n = m.length;
    input.setAttribute('inputmode', m.game === 'codebreaker' ? 'numeric' : 'text');
    input.placeholder = m.game === 'codebreaker' ? t('m.typeCode', { n: n }) : t('m.typeWord', { n: n });
    input.dir = m.game === 'word' && MBG.AppText.RTL.indexOf(m.lang) !== -1 ? 'rtl' : 'ltr';
    $('promptLabel').textContent = input.placeholder;
    updateCounter();
    focusInput();
  }
  function focusInput() { if (!input.disabled) { try { input.focus({ preventScroll: true }); } catch (e) { /* ignore */ } } }
  function countOf(raw) {
    if (!cur) return 0;
    if (cur.game === 'codebreaker') return String(raw).replace(/\s+/g, '').length;
    try { return E.letters(E.normalize(raw, cur.lang)).length; } catch (e) { return String(raw).length; }
  }
  function updateCounter() {
    if (!cur) return;
    var n = countOf(input.value);
    counter.textContent = n ? n + '/' + cur.length : '';
    counter.classList.toggle('full', n === cur.length);
  }
  input.addEventListener('input', function (e) {
    updateCounter();
    if (!hint.hidden) say('');
    if (e && typeof e.inputType === 'string' && /^insert/.test(e.inputType)) {
      var chars = Array.from(input.value.slice(0, Math.max(1, input.selectionStart || input.value.length)));
      var last = chars[chars.length - 1];
      if (last && /\S/.test(last)) sound(function (a) { a.unlock(); a.keyTone(last); });
    }
  });

  /** A problem with the try before it is sent (the server checks again), or null. */
  function problem(raw) {
    var n = cur.length;
    if (cur.game === 'codebreaker') return /^\d+$/.test(String(raw).replace(/\s+/g, '')) && String(raw).replace(/\s+/g, '').length === n ? null : t('m.badNumber', { n: n });
    var c = E.classifyGuess(raw, { length: n, lang: cur.lang });
    if (c.kind === 'guess') return null;
    if (c.kind === 'invalid') return WI.t(cur.lang, 'warn.' + c.reason, { got: c.got, length: n, word: c.word });
    return WI.t(cur.lang, 'warn.alpha');
  }

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    if (!cur || view !== 'play' || sending || input.disabled) return;
    var raw = input.value.trim();
    if (!raw) { say(cur.game === 'codebreaker' ? t('m.badNumber', { n: cur.length }) : WI.t(cur.lang, 'warn.empty', { length: cur.length })); return; }
    var p = problem(raw);
    if (p) { say(p); return; }
    sending = true;
    $('btnSend').disabled = true;
    api('/api/match/guess', { id: cur.id, guess: raw }).then(function (res) {
      sending = false;
      $('btnSend').disabled = false;
      if (res && res.ok) { input.value = ''; updateCounter(); say(''); }
      else if (res && (res.error === 'length' || res.error === 'alpha' || res.error === 'hangul' || res.error === 'digits' || res.error === 'invalid')) {
        say(cur.game === 'codebreaker' ? t('m.badNumber', { n: cur.length }) : WI.t(cur.lang, 'warn.' + (res.error === 'invalid' ? 'alpha' : res.error), { got: countOf(raw), length: cur.length, word: raw }));
      }
      handle(res);
      if (view === 'play') focusInput();
    });
  });

  $('btnGiveUp').addEventListener('click', giveUp);
  function giveUp() {
    if (!cur || view !== 'play') return Promise.resolve(true);
    return confirmBox(t('m.giveUpQ'), cur.kind !== 'friend' ? t('m.giveUpText') : '', t('m.giveUp'), t('m.keep')).then(function (yes) {
      if (!yes) { focusInput(); return false; }
      return api('/api/match/leave', { id: cur.id }).then(function (res) { handle(res); return true; });
    });
  }

  /* ------------------------------------------------------ the result --- */
  function paintResult(m) {
    clearInterval(tickTimer);
    panel.textContent = '';
    var me = m.me || {}, opp = m.opp;
    var card = el('div', 'mx-card mx-result');
    var title, why = '', cls = 'draw';
    var oppName = opp && opp.name ? opp.name : t('m.player');
    if (m.state === 'over') {
      if (m.winner === 2) title = t('m.draw');
      else if (m.winner === m.seat) { title = t('m.won'); cls = 'won'; }
      else { title = t('m.lost'); cls = 'lost'; }
      if (m.why === 'solved') why = m.winner === m.seat ? t('m.whyFirstMe') : t('m.whyFirstOpp', { name: oppName });
      else if (m.why === 'left') why = m.winner === m.seat ? t('m.whyLeftOpp', { name: oppName }) : t('m.whyLeftMe');
      else if (m.why === 'time') why = t('m.whyTime');
    } else {
      title = me.done === 1 ? '✓ ' + t('m.tries', { n: me.tries }) : t('m.notFound');
      why = t('f.waitFriend');
      cls = 'wait';
    }
    card.classList.add(cls);
    card.appendChild(el('h2', 'mx-banner', title));
    if (why) card.appendChild(el('p', 'mx-why', why));
    if (m.kind === 'friend') card.appendChild(compareLines(m));
    if (m.secret) {
      card.appendChild(el('p', 'mx-answer-k muted', t('m.answer')));
      var ans = tileRow(m.secret, new Array(lettersOf(m.secret, m.game).length + 1).join('O'), m.game, m.lang, null, false, true);
      ans.classList.add('mx-answer');
      card.appendChild(ans);
      if (m.game === 'word') card.appendChild(meaningButton(m));
    }
    if (m.kind === 'friend' && m.code && m.state !== 'over') card.appendChild(shareRow(m));
    // a race against the computer: how it played (a little demo of the game)
    if (m.kind === 'bot' && opp && opp.guesses && opp.guesses.length) {
      var how = el('div', 'mx-botrows');
      how.appendChild(el('p', 'mx-answer-k muted', t('b.tries')));
      opp.guesses.forEach(function (g, i) { how.appendChild(tileRow(g, opp.clues[i], m.game, m.lang, i + 1)); });
      card.appendChild(how);
    }
    var row = el('div', 'mx-again');
    row.appendChild(btn('ghost', t('m.home'), function () { Shell.goHome(); }));
    var up1 = m.kind === 'bot' && m.winner === m.seat && MBG.Bot ? MBG.Bot.nextLevel(m.level) : null;
    if (up1) row.appendChild(btn('ghost', t('b.next', { level: levelName(up1) }), function () { startBot(m.game, up1, m.length); }));
    row.appendChild(btn('submit', m.kind === 'friend' ? t('friend.title') : t('m.again'), function () {
      if (m.kind === 'friend') showFriend(); else if (m.kind === 'bot') startBot(m.game, m.level, m.length); else find(m.game, m.length);
    }));
    card.appendChild(row);
    panel.appendChild(card);
    historyEl.scrollTop = 0;
  }
  function compareLines(m) {
    var box = el('div', 'mx-compare');
    var line = function (who, s) {
      var r = el('div', 'mx-cl');
      r.appendChild(el('span', null, who));
      var what = !s ? t('f.sWaiting') : s.done === 1 ? t('m.tries', { n: s.tries }) + (s.seconds != null ? ' · ' + mmss(s.seconds * 1000) : '')
        : s.done ? t('m.notFound') : t('f.sPlaying');
      r.appendChild(el('strong', null, what));
      return r;
    };
    box.appendChild(line(t('m.you'), m.me));
    box.appendChild(line(m.opp && m.opp.name ? m.opp.name : t('m.player'), m.opp));
    return box;
  }
  function meaningButton(m) {
    var wrap = el('div', 'mx-meaning');
    var b = btn('ghost small', '📖 ' + t('meaning.btn'));
    var note = el('span', 'muted small');
    wrap.appendChild(b);
    wrap.appendChild(note);
    if (MBG.Meaning) {
      MBG.Meaning.wire(b, function () { return { word: m.word ? String(m.word).toLocaleLowerCase(m.lang) : E.display(m.secret, m.lang), lang: m.lang }; },
        function (s) { note.textContent = s; }, t, function (w, l) { return E.normalize(w, l); });
    }
    return wrap;
  }

  /* --------------------------------------------------- friend challenges --- */
  function showFriend() {
    botRace = null;
    stopPoll();
    clearInterval(tickTimer);
    cur = null;
    show('friend');
    setTitle(t('friend.title'));
    log.textContent = '';
    panel.textContent = '';
    var card = el('div', 'mx-card');
    card.appendChild(el('h2', null, t('friend.title')));
    card.appendChild(el('p', 'muted', t('f.lede')));
    card.appendChild(el('h3', null, t('f.new')));
    card.appendChild(gameButtons(function (g) {
      askLength(g, t('len.friend')).then(function (n) {
        if (n) api('/api/match/challenge', { game: g, lang: g === 'word' ? lang : '', length: n }).then(handle);
      });
    }));
    panel.appendChild(card);

    var join = el('div', 'mx-card');
    join.appendChild(el('h3', null, t('f.haveCode')));
    var row = el('form', 'mx-join');
    var lbl = el('label', 'sr-only', t('f.code'));
    lbl.setAttribute('for', 'joinCode');
    var code = el('input', 'textfield ac-code');
    code.id = 'joinCode';
    code.maxLength = 8;
    code.autocomplete = 'off';
    code.setAttribute('autocapitalize', 'characters');
    code.setAttribute('spellcheck', 'false');
    code.placeholder = 'ABC234';
    var go2 = btn('submit', t('f.join'));
    go2.type = 'submit';
    row.appendChild(lbl);
    row.appendChild(code);
    row.appendChild(go2);
    row.addEventListener('submit', function (e) {
      e.preventDefault();
      var c = code.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (c.length !== 6) { toast(t('f.badCode')); return; }
      api('/api/match/join', { code: c }).then(handle);
    });
    join.appendChild(row);
    panel.appendChild(join);

    var saved = readSaved().friend.slice(0, 10);
    if (saved.length) {
      var list = el('div', 'mx-card mx-list');
      list.appendChild(el('h3', null, t('f.mine')));
      saved.forEach(function (c) {
        var item = el('button', 'mx-item');
        item.type = 'button';
        item.appendChild(el('strong', 'mx-codetext', c.code || '······'));
        var tx = el('span', 'mx-item-text');
        tx.appendChild(el('span', null, gameLabel(c.game, c.lang, c.length)));
        var st = el('span', 'muted', '…');
        tx.appendChild(st);
        item.appendChild(tx);
        item.appendChild(el('span', 'mx-open', t('f.open')));
        item.addEventListener('click', function () { openMatch(c.id); });
        list.appendChild(item);
        api('/api/match/poll', { id: c.id }).then(function (m) {
          if (!m || !m.ok) { if (m && m.error === 'match') { forgetChallenge(c.id); item.remove(); } else st.textContent = ''; return; }
          st.textContent = statusOf(m);
        });
      });
      panel.appendChild(list);
    }
  }
  function statusOf(m) {
    if (m.state === 'over') return m.winner === 2 ? t('m.draw') : m.winner === m.seat ? t('m.won') : t('m.lost');
    if (!(m.me && m.me.done)) return t('f.sYourTurn');
    return m.opp ? t('f.sPlaying') : t('f.sWaiting');
  }
  function openMatch(id) {
    botRace = null;
    cur = null;
    api('/api/match/poll', { id: id }).then(function (res) {
      if (res && !res.ok && res.error === 'match') { forgetChallenge(id); toast(t('m.error')); showFriend(); return; }
      handle(res);
    });
  }

  /* ------------------------------------------------------ leaving --- */
  function back() {
    if (view === 'search') { leaveSearch().then(function () { Shell.goHome(); }); return; }
    if (view === 'play' && cur && (cur.kind === 'live' || cur.kind === 'bot') && cur.state === 'live') {
      giveUp().then(function (left) { if (left) Shell.goHome(); });
      return;
    }
    Shell.goHome();
  }
  $('btnHome').addEventListener('click', back);
  Shell.setBackHandler(back);
  root.addEventListener('pagehide', function () {
    leavingPage = true;
    if (cur && cur.state === 'waiting') api('/api/match/leave', { id: cur.id }, { keepalive: true });
  });
  // Back in the app after a while: ask for news at once.
  doc.addEventListener('visibilitychange', function () {
    if (doc.visibilityState === 'visible' && cur && cur.id && (view === 'play' || view === 'search' || (view === 'over' && cur.state !== 'over'))) schedulePoll(0);
  });

  /* ------------------------------------------------------ start --- */
  function start() {
    Shell.applyLook();
    doc.documentElement.lang = lang;
    doc.documentElement.dir = MBG.AppText.RTL.indexOf(lang) !== -1 ? 'rtl' : 'ltr';
    $('btnSend').textContent = t('m.send');
    $('btnGiveUp').textContent = t('m.giveUp');
    var q;
    try { q = new URLSearchParams(root.location.search); } catch (e) { q = { get: function () { return null; } }; }
    var bot = q.get('bot'), g0 = q.get('game'), n0 = Number(q.get('length')) || 0;
    if (bot && (g0 === 'word' || g0 === 'codebreaker')) { startBot(g0, bot, n0); return; }
    if (!BASE || !World || !World.identity || !World.identity()) {
      show('pick');
      setTitle(t('vs.title'));
      var card = el('div', 'mx-card');
      card.appendChild(el('h2', null, t('vs.title')));
      card.appendChild(el('p', 'muted', t('vs.needNet')));
      card.appendChild(btn('submit', t('m.home'), function () { Shell.goHome(); }));
      panel.appendChild(card);
      return;
    }
    var id = q.get('id'), game = q.get('game'), mode = q.get('mode');
    if (id && /^[0-9a-f]{24}$/.test(id)) openMatch(id);
    else if (mode === 'friend') showFriend();
    else if (game === 'word' || game === 'codebreaker') find(game, n0);
    else showPick();
  }
  start();

  MBG.Match = { _state: function () { return { view: view, cur: cur, bot: botRace ? botRace._m : null }; } };
})(typeof self !== 'undefined' ? self : globalThis);
