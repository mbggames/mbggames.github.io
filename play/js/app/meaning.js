/*!
 * MBG Puzzles - "What does it mean?" (version 1.12).
 *
 * After a word puzzle is solved or shown, the player can open the word's page on Wiktionary, the
 * free dictionary of Wikimedia, in the language of the game when it has the word, otherwise on
 * the English Wiktionary at that language's part of the page (#German, #Korean ...).
 * Nothing is sent before the player taps the button; then the word goes to Wikimedia (their
 * privacy policy applies), and the page opens in the browser.
 *
 * Words in the game are kept without capitals (German nouns are written with one on Wiktionary:
 * Haus) and Korean in letters (ㅅㅏㄱㅗㅏ -> 사과), so a few spellings are tried, and a search
 * whose title is the same word for the game (same letters after the game's normalize) counts too.
 */
(function (root, factory) {
  var api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.MBG = root.MBG || {};
  root.MBG.Meaning = api;
})(typeof self !== 'undefined' ? self : globalThis, function (root) {
  'use strict';

  /** The Wiktionary of each game language (Bosnian: the Serbo-Croatian one) and its English section. */
  var SITES = { en: ['en'], sq: ['sq'], bs: ['sh', 'hr', 'sr'], de: ['de'], es: ['es'], fr: ['fr'], tr: ['tr'], pl: ['pl'],
    pt: ['pt'], ar: ['ar'], ko: ['ko'] };
  var SECTION = { en: 'English', sq: 'Albanian', bs: 'Serbo-Croatian', de: 'German', es: 'Spanish', fr: 'French',
    tr: 'Turkish', pl: 'Polish', pt: 'Portuguese', ar: 'Arabic', ko: 'Korean' };
  var TIMEOUT_MS = 6000;

  function capital(w, lang) {
    try { return w.charAt(0).toLocaleUpperCase(lang) + w.slice(1); } catch (e) { return w.charAt(0).toUpperCase() + w.slice(1); }
  }
  /** Spellings to try, most likely first. */
  function spellings(word, lang) {
    var w = String(word || '').trim();
    var low;
    try { low = w.toLocaleLowerCase(lang); } catch (e) { low = w.toLowerCase(); }
    var list = lang === 'de' ? [capital(low, lang), low] : [low, capital(low, lang)];
    return list.filter(function (s, i) { return s && list.indexOf(s) === i; });
  }
  function pageUrl(site, title, section) {
    return 'https://' + site + '.m.wiktionary.org/wiki/' + encodeURIComponent(title.replace(/ /g, '_')) + (section ? '#' + encodeURIComponent(section) : '');
  }

  function getJson(fetchFn, url) {
    var ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, TIMEOUT_MS) : null;
    return fetchFn(url, ctrl ? { signal: ctrl.signal } : undefined).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }).then(function (j) { clearTimeout(timer); return j; }, function (e) { clearTimeout(timer); throw e; });
  }

  /** The first of the titles that has a page on that Wiktionary, or null. */
  function firstPage(fetchFn, site, titles) {
    var url = 'https://' + site + '.wiktionary.org/w/api.php?action=query&format=json&formatversion=2&origin=*&redirects=1&titles=' +
      encodeURIComponent(titles.join('|'));
    return getJson(fetchFn, url).then(function (j) {
      var pages = (j && j.query && j.query.pages) || [];
      var have = {};
      pages.forEach(function (p) { if (p && !p.missing && !p.invalid && p.title) have[p.title] = true; });
      // a redirect or a normalised title (first letter) leads to the page that exists
      var map = {};
      ((j && j.query && j.query.normalized) || []).concat((j && j.query && j.query.redirects) || []).forEach(function (n) { map[n.from] = n.to; });
      for (var i = 0; i < titles.length; i++) {
        var t = titles[i], seen = 0;
        while (map[t] && seen++ < 3) t = map[t];
        if (have[t]) return t;
      }
      return null;
    });
  }

  /** A search on that Wiktionary; a title that is the same word for the game (accents etc.) counts. */
  function searchPage(fetchFn, site, word, same) {
    var url = 'https://' + site + '.wiktionary.org/w/api.php?action=opensearch&format=json&origin=*&namespace=0&limit=8&search=' +
      encodeURIComponent(word);
    return getJson(fetchFn, url).then(function (j) {
      var titles = (j && j[1]) || [];
      for (var i = 0; i < titles.length; i++) if (same(titles[i])) return titles[i];
      return null;
    });
  }

  /**
   * Finds the page of a word: Promise of { url, site, title } or null (none found or no connection).
   * opts.normalize(word, lang): the game's own normalize (same word = same letters);
   * opts.fetch: for tests.
   */
  function lookup(word, lang, opts) {
    opts = opts || {};
    var fetchFn = opts.fetch || (typeof fetch === 'function' ? fetch.bind(root) : null);
    if (!fetchFn || !word) return Promise.resolve(null);
    var norm = opts.normalize || function (w) { return String(w).toLowerCase(); };
    var target = norm(word, lang);
    var same = function (title) { try { return norm(title, lang) === target; } catch (e) { return false; } };
    var titles = spellings(word, lang);
    var sites = (SITES[lang] || []).slice();
    var steps = [];
    sites.forEach(function (site) {
      steps.push(function () { return firstPage(fetchFn, site, titles).then(function (t) { return t && { url: pageUrl(site, t), site: site, title: t }; }); });
    });
    if (lang !== 'en') {
      steps.push(function () {
        return firstPage(fetchFn, 'en', titles).then(function (t) { return t && { url: pageUrl('en', t, SECTION[lang]), site: 'en', title: t }; });
      });
    }
    // Last: a search (French école for ecole, Arabic with or without hamza, …)
    sites.slice(0, 1).concat(lang !== 'en' ? ['en'] : []).forEach(function (site) {
      steps.push(function () {
        return searchPage(fetchFn, site, word, same).then(function (t) {
          return t && { url: pageUrl(site, t, site === 'en' && lang !== 'en' ? SECTION[lang] : ''), site: site, title: t };
        });
      });
    });
    var i = 0;
    var next = function () {
      if (i >= steps.length) return Promise.resolve(null);
      var step = steps[i++];
      return step().then(function (r) { return r || next(); }, function () { return next(); });
    };
    return next();
  }

  /** Opens a page in the browser (Android: the app hands the address to the phone's browser). */
  function openUrl(url) {
    try { root.open(url, '_blank', 'noopener'); } catch (e) { root.location.href = url; }
  }

  /**
   * A "What does it mean?" button: btn is a <button>; getWord() -> {word, lang} at the moment of
   * the tap (word as players read it: 사과, not ㅅㅏㄱㅗㅏ); say(text) shows a short message.
   */
  function wire(btn, getWord, say, t, normalize) {
    if (!btn || btn.dataset.meaning) return;
    btn.dataset.meaning = '1';
    btn.addEventListener('click', function () {
      var w = getWord();
      if (!w || !w.word || btn.disabled) return;
      btn.disabled = true;
      say(t('meaning.looking'));
      lookup(w.word, w.lang, { normalize: normalize }).then(function (r) {
        btn.disabled = false;
        if (r) { say(''); openUrl(r.url); } else say(t('meaning.none'));
      });
    });
  }

  return { lookup: lookup, wire: wire, openUrl: openUrl, spellings: spellings, pageUrl: pageUrl, SITES: SITES, SECTION: SECTION };
});
