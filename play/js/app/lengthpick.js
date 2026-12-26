/*!
 * MBG Puzzles - "How many digits?" / "How many letters?" (version 1.13.1).
 *
 * Before a match against a person, a friend challenge or a race against the computer, the
 * player chooses the length: 4 to 8 digits, or 4 to 8 letters (Arabic 4 to 6, like its words of
 * the day; Korean letters are jamo). A small sheet with one big button per length; the last
 * choice of each game is marked and kept (prefs.matchLength). Used by the home screen
 * (js/app/home.js) and the match screen (js/app/match.js).
 */
(function (root, factory) {
  var api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.MBG = root.MBG || {};
  root.MBG.LengthPick = api;
})(typeof self !== 'undefined' ? self : globalThis, function (root) {
  'use strict';

  // The same lengths as server/match-words.js and js/app/match-words.js (checked by a test).
  var CODE = [4, 5, 6, 7, 8];
  var WORD = { ar: [4, 5, 6] };
  var WORD_ALL = [4, 5, 6, 7, 8];
  var USUAL = { codebreaker: 4, word: 5 };

  function lengths(game, lang) { return game === 'codebreaker' ? CODE.slice() : (WORD[lang] || WORD_ALL).slice(); }

  function prefsOf(shell) { try { return (shell && shell.getPrefs && shell.getPrefs()) || {}; } catch (e) { return {}; } }
  /** The length last chosen for this game (and language), or the usual one. */
  function saved(shell, game, lang) {
    var p = prefsOf(shell), m = p.matchLength || {};
    var n = Number(m[game]);
    return lengths(game, lang).indexOf(n) !== -1 ? n : USUAL[game];
  }
  function save(shell, game, n) {
    try {
      var p = prefsOf(shell);
      p.matchLength = Object.assign({}, p.matchLength || {});
      p.matchLength[game] = n;
      shell.store.setItem(shell.KEYS.prefs, JSON.stringify(p));
    } catch (e) { /* ignore */ }
  }

  /**
   * Opens the sheet. o: { shell, game, lang, note }. Resolves with the length, or null when the
   * player closes it. The chosen length is kept for next time.
   */
  function open(o) {
    var shell = o.shell, t = shell.t, doc = root.document;
    var game = o.game === 'codebreaker' ? 'codebreaker' : 'word';
    var list = lengths(game, o.lang), current = saved(shell, game, o.lang);
    return new Promise(function (resolve) {
      var d = doc.createElement('dialog');
      d.className = 'dlg sheet lenpick';
      d.setAttribute('aria-labelledby', 'lenTitle');
      var body = doc.createElement('div');
      body.className = 'dlg-body';
      var h = doc.createElement('h2');
      h.id = 'lenTitle';
      h.textContent = t(game === 'codebreaker' ? 'len.digits' : 'len.letters');
      body.appendChild(h);
      if (o.note) {
        var p = doc.createElement('p');
        p.className = 'muted';
        p.textContent = o.note;
        body.appendChild(p);
      }
      var row = doc.createElement('div');
      row.className = 'len-row';
      var answer = null;
      list.forEach(function (n) {
        var b = doc.createElement('button');
        b.type = 'button';
        b.className = 'len-b' + (n === current ? ' on' : '');
        b.textContent = String(n);
        b.setAttribute('aria-label', t(game === 'codebreaker' ? 'vs.codeSub' : 'vs.wordSub', { n: n, lang: '' }).replace(/\s*·\s*$/, ''));
        if (n === current) b.setAttribute('aria-current', 'true');
        b.addEventListener('click', function () { answer = n; d.close(); });
        row.appendChild(b);
      });
      body.appendChild(row);
      var actions = doc.createElement('div');
      actions.className = 'dlg-actions';
      var cancel = doc.createElement('button');
      cancel.type = 'button';
      cancel.className = 'btn ghost';
      cancel.textContent = t('m.cancel');
      cancel.addEventListener('click', function () { d.close(); });
      actions.appendChild(cancel);
      body.appendChild(actions);
      d.appendChild(body);
      d.addEventListener('click', function (e) { if (e.target === d) d.close(); });   // a tap outside closes it
      d.addEventListener('close', function () {
        d.remove();
        if (answer != null) save(shell, game, answer);
        resolve(answer);
      });
      doc.body.appendChild(d);
      try { d.showModal(); } catch (e) { d.setAttribute('open', ''); }
      var on = row.querySelector('.len-b.on') || row.firstChild;
      if (on) try { on.focus(); } catch (e) { /* ignore */ }
    });
  }

  return { open: open, lengths: lengths, saved: saved, save: save, USUAL: USUAL };
});
