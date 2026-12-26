/*!
 * MBG Puzzles - racing the computer (version 1.13).
 *
 * The same race as a live match against a person (js/app/match.js shows both), but the other
 * player is the phone itself, so it works without internet and needs no server. The computer
 * plays honestly: it does not know the answer, it only sees its own clues and guesses from them,
 * like a person. The level decides how well and how fast:
 *
 *   easy    forgets many of its clues and takes its time (about 40-60 s a try)
 *   medium  forgets a clue now and then, picks any answer that still fits (about 28-42 s a try)
 *   hard    uses every clue and picks the try that tells it most (about 17-27 s a try)
 *
 * Words: 4-8 letters as the player chooses (Korean in jamo) from js/app/match-words.js (everyday
 * words, never a word of the day). Numbers: 4-8 digits. 8 minutes, then a draw. For numbers the
 * computer does not list all 10^n answers (100 million for 8 digits): it builds answers that fit
 * its clues, digit by digit (fitting()).
 *
 * No DOM here: create() returns a match whose view() has the same shape as the server's
 * (server/match.js), so match.js shows it with the same code. Tested in tests/unit-tests.js.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.MBG = root.MBG || {};
  root.MBG.Bot = api;
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict';

  var LEVELS = {
    easy:   { first: [20000, 30000], each: [40000, 60000], remember: 0.55, pick: 'any' },
    medium: { first: [15000, 24000], each: [28000, 42000], remember: 0.85, pick: 'any' },
    hard:   { first: [10000, 15000], each: [17000, 27000], remember: 1, pick: 'best' }
  };
  var ORDER = ['easy', 'medium', 'hard'];
  var RULES = { countdownMs: 3500, limitMs: 8 * 60000, maxTries: 30, codeLength: 4, codeLengths: [4, 5, 6, 7, 8] };

  /** O / Q (the "?" clue) / X for each place: right place first, then right sign elsewhere. */
  function clues(secret, guess) {
    var out = new Array(guess.length), left = Object.create(null), i;
    for (i = 0; i < secret.length; i++) {
      if (guess[i] === secret[i]) out[i] = 'O';
      else { out[i] = 'X'; left[secret[i]] = (left[secret[i]] || 0) + 1; }
    }
    for (i = 0; i < guess.length; i++) {
      if (out[i] !== 'O' && left[guess[i]] > 0) { out[i] = 'Q'; left[guess[i]] -= 1; }
    }
    return out.join('');
  }

  function between(rnd, range) { return Math.round(range[0] + rnd() * (range[1] - range[0])); }
  function pickOne(rnd, list) { return list[Math.min(list.length - 1, Math.floor(rnd() * list.length))]; }
  function sample(rnd, list, n) {
    if (list.length <= n) return list.slice();
    var out = [], seen = Object.create(null);
    while (out.length < n) {
      var i = Math.floor(rnd() * list.length);
      if (!seen[i]) { seen[i] = 1; out.push(list[i]); }
    }
    return out;
  }
  var DIGITS = '0123456789'.split('');

  /** Does this answer give exactly these clues for every remembered try? */
  function fitsAll(c, known) {
    for (var i = 0; i < known.length; i++) if (clues(c, known[i].guess) !== known[i].clues) return false;
    return true;
  }

  /**
   * A random number of n digits that fits the remembered tries, built digit by digit: a right
   * place fixes a digit, a wrong place or "not there" rules it out at that place, and the clues
   * give at least / at most how many times a digit is in it. null if none is found quickly.
   */
  function fitting(n, known, rnd, tried) {
    var fixed = new Array(n), notAt = [], min = {}, max = {}, i, d;
    for (i = 0; i < n; i++) notAt.push({});
    known.forEach(function (h) {
      var seen = {}, out = {};
      h.guess.forEach(function (ch, j) {
        var k = h.clues.charAt(j);
        if (k === 'O') fixed[j] = ch; else notAt[j][ch] = 1;
        if (k === 'O' || k === 'Q') seen[ch] = (seen[ch] || 0) + 1;
        if (k === 'X') out[ch] = 1;
      });
      DIGITS.forEach(function (ch) {
        var c = seen[ch] || 0;
        if (c > (min[ch] || 0)) min[ch] = c;
        if (out[ch] && (max[ch] == null || c < max[ch])) max[ch] = c;
      });
    });
    var pick = new Array(n), count = {}, steps = 0, found = null;
    function need(from) {
      var sum = 0;
      DIGITS.forEach(function (ch) { var m = (min[ch] || 0) - (count[ch] || 0); if (m > 0) sum += m; });
      return sum <= n - from;
    }
    function go(at) {
      if (found || ++steps > 4000) return;
      if (at === n) {
        if (fitsAll(pick, known) && !(tried && tried[pick.join('')])) found = pick.slice();
        return;
      }
      var options = fixed[at] != null ? [fixed[at]] : DIGITS.filter(function (ch) { return !notAt[at][ch]; });
      for (var k = options.length - 1; k > 0; k--) { var r = Math.floor(rnd() * (k + 1)), x = options[k]; options[k] = options[r]; options[r] = x; }
      for (var o = 0; o < options.length && !found; o++) {
        d = options[o];
        if (max[d] != null && (count[d] || 0) >= max[d]) continue;
        pick[at] = d;
        count[d] = (count[d] || 0) + 1;
        if (need(at + 1)) go(at + 1);
        count[d] -= 1;
      }
    }
    go(0);
    return found;
  }

  /**
   * The computer's next try: from the answers that fit the clues it remembers. "best": among a
   * few that fit, the one whose clues would split the rest into the smallest groups (it learns
   * most from it, whatever the answer is).
   */
  function nextGuess(pool, history, level, rnd, digits) {
    var L = LEVELS[level] || LEVELS.medium;
    var known = history.filter(function () { return L.remember >= 1 || rnd() < L.remember; });
    if (digits) return nextNumber(digits, history, known, L, rnd);
    var fits = pool.filter(function (c) {
      for (var i = 0; i < known.length; i++) if (clues(c, known[i].guess) !== known[i].clues) return false;
      return true;
    });
    // tried words are never tried again
    var tried = Object.create(null);
    history.forEach(function (h) { tried[h.guess.join('')] = 1; });
    fits = fits.filter(function (c) { return !tried[c.join('')]; });
    if (!fits.length) fits = pool.filter(function (c) { return !tried[c.join('')]; });
    if (!fits.length) return null;
    if (L.pick !== 'best' || fits.length <= 2) return pickOne(rnd, fits);
    var tries = sample(rnd, fits, 24), against = sample(rnd, fits, 240), best = null, bestScore = Infinity;
    tries.forEach(function (g) {
      var groups = Object.create(null), worst = 0;
      against.forEach(function (s) { var k = clues(s, g); groups[k] = (groups[k] || 0) + 1; if (groups[k] > worst) worst = groups[k]; });
      var score = worst + (groups[new Array(g.length + 1).join('O')] ? -0.5 : 0);
      if (score < bestScore) { bestScore = score; best = g; }
    });
    return best;
  }

  /** The same for numbers, without a list: answers that fit are built by fitting(). */
  function nextNumber(n, history, known, L, rnd) {
    var tried = Object.create(null);
    history.forEach(function (h) { tried[h.guess.join('')] = 1; });
    var first = fitting(n, known, rnd, tried) || fitting(n, history, rnd, tried);
    if (!first) {
      for (var t = 0; t < 50; t++) {
        var any = []; for (var i = 0; i < n; i++) any.push(pickOne(rnd, DIGITS));
        if (!tried[any.join('')]) return any;
      }
      return null;
    }
    if (L.pick !== 'best') return first;
    var tries = [first], against = [], seen = Object.create(null);
    seen[first.join('')] = 1;
    for (var a = 0; a < 140; a++) {
      var c = fitting(n, known, rnd, tried);
      if (!c) break;
      against.push(c);
      if (tries.length < 16 && !seen[c.join('')]) { seen[c.join('')] = 1; tries.push(c); }
    }
    if (against.length < 3) return first;
    var best = first, bestScore = Infinity;
    tries.forEach(function (g) {
      var groups = Object.create(null), worst = 0;
      against.forEach(function (s) { var k = clues(s, g); groups[k] = (groups[k] || 0) + 1; if (groups[k] > worst) worst = groups[k]; });
      if (worst < bestScore) { bestScore = worst; best = g; }
    });
    return best;
  }

  /**
   * A new race. o: { game: 'word' | 'codebreaker', lang, level, words: [...] (normalized words of
   * the race; not needed for numbers), letters(word) -> [..], display(word) -> what players read,
   * classify(raw) -> { word } | { error }, now, rnd, oppName }.
   */
  function create(o) {
    var rnd = o.rnd || Math.random;
    var level = LEVELS[o.level] ? o.level : 'medium';
    var game = o.game === 'codebreaker' ? 'codebreaker' : 'word';
    var letters = o.letters || function (w) { return Array.from(String(w)); };
    var pool = null, secret, digits = 0;
    if (game === 'codebreaker') {
      digits = RULES.codeLengths.indexOf(Number(o.length)) !== -1 ? Number(o.length) : RULES.codeLength;
      secret = [];
      for (var i = 0; i < digits; i++) secret.push(pickOne(rnd, DIGITS));
    } else {
      pool = (o.words || []).map(letters).filter(function (a) { return a.length === (o.length || 5); });
      if (!pool.length) return null;
      secret = pickOne(rnd, pool);
    }
    // longer puzzles: a person takes longer for each try, and so does the computer
    var slow = 1 + 0.1 * Math.max(0, secret.length - 5);
    var created = o.now != null ? o.now : Date.now();
    var m = {
      id: 'bot-' + created.toString(36), kind: 'bot', game: game, lang: game === 'word' ? o.lang : '',
      level: level, length: secret.length, secret: secret, start: created + RULES.countdownMs, limit: RULES.limitMs,
      state: 'live', winner: null, why: null, ended: null,
      me: { tries: 0, clues: [], guesses: [], done: 0, doneAt: null },
      bot: { tries: 0, clues: [], guesses: [], history: [], done: 0, doneAt: null, nextAt: 0 },
      oppName: o.oppName || 'Computer'
    };
    m.bot.nextAt = m.start + Math.round(slow * between(rnd, LEVELS[level].first));

    function end(winner, why, at) { m.state = 'over'; m.winner = winner; m.why = why; m.ended = at; }

    /** The computer's tries that were due by now, and the end of the time. */
    function tick(now) {
      while (m.state === 'live' && !m.bot.done && m.bot.nextAt <= now && m.bot.nextAt <= m.start + m.limit) {
        var at = m.bot.nextAt;
        var g = nextGuess(pool, m.bot.history, level, rnd, digits);
        if (!g) { m.bot.done = 2; m.bot.doneAt = at; break; }
        var c = clues(secret, g);
        m.bot.history.push({ guess: g, clues: c });
        m.bot.guesses.push(g.join(''));
        m.bot.clues.push(c);
        m.bot.tries += 1;
        if (/^O+$/.test(c)) {
          m.bot.done = 1; m.bot.doneAt = at;
          if (!m.me.done) { m.me.done = 3; m.me.doneAt = at; }
          end(1, 'solved', at);
          break;
        }
        if (m.bot.tries >= RULES.maxTries) { m.bot.done = 3; m.bot.doneAt = at; break; }
        m.bot.nextAt = at + Math.round(slow * between(rnd, LEVELS[level].each));
      }
      if (m.state === 'live' && now > m.start + m.limit) {
        var t = m.start + m.limit;
        if (!m.me.done) { m.me.done = 3; m.me.doneAt = t; }
        if (!m.bot.done) { m.bot.done = 3; m.bot.doneAt = t; }
        end(2, 'time', t);
      }
      if (m.state === 'live' && m.bot.done && m.me.done) end(2, 'time', now);
    }

    function seconds(s) { return s.doneAt ? Math.round((s.doneAt - m.start) / 1000) : null; }

    /** The race as the server would show it (server/match.js view). */
    function view(now) {
      tick(now);
      var over = m.state === 'over';
      var word = m.secret.join('');
      return {
        ok: true, id: m.id, kind: 'bot', code: null, game: m.game, lang: m.lang, length: m.length, level: level,
        state: m.state, seat: 0, now: now, start: m.start, limit: m.limit,
        me: { name: '', country: '', tries: m.me.tries, done: m.me.done, clues: m.me.clues.slice(), guesses: m.me.guesses.slice(), seconds: seconds(m.me) },
        opp: { name: m.oppName, country: '', bot: true, level: level, tries: m.bot.tries, done: m.bot.done, clues: m.bot.clues.slice(),
          seconds: seconds(m.bot), guesses: over ? m.bot.guesses.slice() : undefined },
        winner: m.winner, why: m.why,
        secret: over ? word : null,
        word: over ? (o.display ? o.display(word) : word) : null
      };
    }

    function guess(raw, now) {
      tick(now);
      if (m.state !== 'live' || m.me.done) return Object.assign(view(now), { ok: false, error: 'over' });
      if (now < m.start) return Object.assign(view(now), { ok: false, error: 'not-started' });
      if (m.me.tries >= RULES.maxTries) return Object.assign(view(now), { ok: false, error: 'tries' });
      var c = o.classify ? o.classify(raw) : { word: String(raw) };
      if (!c || c.error) return Object.assign(view(now), { ok: false, error: (c && c.error) || 'invalid' });
      var g = letters(c.word);
      if (g.length !== m.length) return Object.assign(view(now), { ok: false, error: 'length' });
      var k = clues(secret, g);
      m.me.tries += 1;
      m.me.guesses.push(g.join(''));
      m.me.clues.push(k);
      if (/^O+$/.test(k)) {
        m.me.done = 1; m.me.doneAt = now;
        if (!m.bot.done) { m.bot.done = 3; m.bot.doneAt = now; }
        end(0, 'solved', now);
      } else if (m.me.tries >= RULES.maxTries) {
        m.me.done = 3; m.me.doneAt = now;
      }
      var v = view(now);
      v.clues = k;
      return v;
    }

    function leave(now) {
      tick(now);
      if (m.state === 'live') {
        m.me.done = 2; m.me.doneAt = now;
        end(1, 'left', now);
      }
      return view(now);
    }

    /** The answers of the server's endpoints, for match.js (find / poll / guess / leave). */
    function handle(path, body, now) {
      if (/\/guess$/.test(path)) return guess(body && body.guess, now);
      if (/\/leave$/.test(path)) return leave(now);
      return view(now);
    }

    return { view: view, guess: guess, leave: leave, handle: handle, tick: tick, _m: m };
  }

  function nextLevel(level) { var i = ORDER.indexOf(level); return i >= 0 && i < ORDER.length - 1 ? ORDER[i + 1] : null; }

  return { create: create, clues: clues, nextGuess: nextGuess, fitting: fitting, nextLevel: nextLevel, LEVELS: LEVELS, ORDER: ORDER, RULES: RULES };
});
