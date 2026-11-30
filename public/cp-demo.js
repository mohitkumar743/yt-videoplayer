/*!
 * CustomPlayer Landing Demo 1.0.0 - the local player for a YouTube link a visitor pastes.
 *
 * Markup: <section data-kp-demo ...> (see snippet.html). Loaded on the visitor's first
 * interaction with the demo (or when it scrolls into view with a remembered link), never before.
 *
 * - The player is the app's own player page (<app>/demo/play -> video/render.php) in an iframe,
 *   with a short-lived token from <app>/demo/token. A settings change loads a new frame behind
 *   the shown one and swaps when it is ready (no blank flash); a playing video continues.
 * - The last valid entry is kept in this browser: localStorage "kpdm" and cookie "kpdm"
 *   (Path=/, 7 days, SameSite=Lax, Secure): 1.<id>.<theme>.<rrggbb>.<0|1>.<unix time>. The app's
 *   Create page uses it once to fill its YouTube field (see the app's inc/demo.php).
 * - Analytics: dataLayer events valid_url_entered, theme_changed, color_changed, logo_toggled,
 *   cta_clicked. The video id and URL are never sent.
 * Config: window.KPDM {on, app, js, li} (printed by the plugin), data-* attributes on the root.
 */
(function () {
  'use strict';

  var KEY = 'kpdm';
  var WINDOW = 7 * 86400;
  var THEMES = ['wistia', 'vimeo', 'viddler', 'vzaar', 'tara'];
  var DEFAULTS = { theme: 'vimeo', color: 'b0ff00', logo: false };
  var RE_VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
  var RE_ENTRY = /^1\.([A-Za-z0-9_-]{11})\.(wistia|vimeo|viddler|vzaar|tara)\.([0-9a-f]{6})\.([01])\.(\d{10})$/;
  var DELAY = 300; // ms after the last settings change (dragging the colour)

  // State styles: added here, not in the page's CSS, so a CSS optimiser that only keeps rules
  // matching the page's HTML (WP Rocket's Remove Unused CSS) can't drop them.
  var CSS = '.kpd-frame-el{position:absolute;inset:0;width:100%;height:100%;border:0;display:block;background:#0A0B09;transition:opacity .25s ease}' +
    '.kpd-stage.is-live .kpd-empty{visibility:hidden}' +
    '.kpd-stage.is-loading .kpd-hint::after{content:"";display:inline-block;width:.9em;height:.9em;margin-left:.6em;vertical-align:-.1em;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;animation:kpd-spin .8s linear infinite}' +
    '@keyframes kpd-spin{to{transform:rotate(360deg)}}' +
    '@media (prefers-reduced-motion:reduce){.kpd-frame-el{transition:none}.kpd-stage.is-loading .kpd-hint::after{animation:none}}';

  function now() { return Math.floor(Date.now() / 1000); }

  function idFromUrl(s) {
    var raw = String(s || '').trim();
    if (!raw) return null;
    // Accept a bare YouTube ID as well as a URL copied from any common
    // YouTube surface. The production regex only handled four URL shapes,
    // which made valid /embed/, /v/, music.youtube.com and mobile links fail
    // before the local API was ever called.
    if (RE_VIDEO_ID.test(raw)) return raw;
    var candidate = raw;
    if (!/^[a-z][a-z\d+.-]*:\/\//i.test(candidate)) candidate = 'https://' + candidate;
    var parsed;
    try { parsed = new URL(candidate); } catch (e) { return null; }
    var host = String(parsed.hostname || '').toLowerCase().replace(/^www\./, '');
    var allowed = host === 'youtu.be' || host === 'youtube.com' || host === 'm.youtube.com'
      || host === 'music.youtube.com' || host === 'youtube-nocookie.com';
    if (!allowed) return null;
    var parts = parsed.pathname.split('/').filter(Boolean);
    var id = null;
    if (host === 'youtu.be') id = parts[0];
    else if (parts[0] === 'watch') id = parsed.searchParams.get('v');
    else if (['shorts', 'live', 'embed', 'v'].indexOf(parts[0]) >= 0) id = parts[1];
    return RE_VIDEO_ID.test(String(id || '')) ? id : null;
  }

  function parseEntry(v) {
    var m = typeof v === 'string' ? v.match(RE_ENTRY) : null;
    if (!m) return null;
    var ts = parseInt(m[5], 10);
    if (ts > now() + 300 || ts < now() - WINDOW) return null;
    return { v: m[1], theme: m[2], color: m[3], logo: m[4] === '1', ts: ts };
  }

  function formatEntry(d) {
    return ['1', d.v, d.theme, d.color, d.logo ? '1' : '0', d.ts].join('.');
  }

  function readCookie() {
    var m = document.cookie.match(/(?:^|;\s*)kpdm=([^;]*)/);
    return m ? decodeURIComponent(m[1]) : null;
  }

  function track(event, extra) {
    try {
      var o = { event: event, kp_component: 'landing_demo' };
      for (var k in extra) if (Object.prototype.hasOwnProperty.call(extra, k)) o[k] = extra[k];
      (window.dataLayer = window.dataLayer || []).push(o);
    } catch (e) { /* analytics must never break the demo */ }
  }

  function injectCss() {
    if (document.getElementById('kpd-state-css')) return;
    var st = document.createElement('style');
    st.id = 'kpd-state-css';
    st.textContent = CSS;
    document.head.appendChild(st);
  }

  /* ------------------------------------------------------------------ the component */

  function Demo(root) {
    var cfg = window.KPDM || {};
    this.root = root;
    this.enabled = cfg.on !== false;
    // The app's folder: the plugin's config, else the markup's; the other one is tried on a 404
    // (a page cached before /match was renamed to /watch).
    this.apps = uniq([cfg.app, root.getAttribute('data-app'), '/match/', '/watch/'].filter(Boolean));
    this.sampleUrl = root.getAttribute('data-sample-url') || '';
    this.el = {
      url: root.querySelector('[data-kpd-url]'),
      play: root.querySelector('[data-kpd-play]'),
      clear: root.querySelector('[data-kpd-clear]'),
      status: root.querySelector('[data-kpd-status]'),
      sample: root.querySelector('[data-kpd-sample]'),
      stage: root.querySelector('[data-kpd-stage]'),
      hint: root.querySelector('[data-kpd-hint]'),
      big: root.querySelector('[data-kpd-big]'),
      color: root.querySelector('[data-kpd-color]'),
      hex: root.querySelector('[data-kpd-hex]'),
      logo: root.querySelector('[data-kpd-logo]'),
      cta: root.querySelector('[data-kpd-cta]'),
      compare: root.querySelector('[data-kpd-compare]')
    };
    this.texts = {
      idle: this.el.status ? this.el.status.textContent : '',
      big: this.el.big ? this.el.big.textContent : 'No signal',
      hint: this.el.hint ? this.el.hint.textContent : ''
    };
    this.token = null;        // {v, token, exp}
    this.quality = {};        // id -> 'max' | 'hq'
    this.frames = [];         // [{id, el, ready}]
    this.n = 0;
    this.lastValid = null;    // id announced as valid_url_entered
    this.timer = null;
    this.urlTimer = null;
    this.state = { v: null, theme: DEFAULTS.theme, color: DEFAULTS.color, logo: DEFAULTS.logo };
    injectCss();
    this.bind();
    this.restore();
    this.readForm(); // anything typed or picked before this script ran
    this.onUrl(true);
    var q = window.KPDM_Q || [];
    window.KPDM_Q = { push: this.queued.bind(this) };
    for (var i = 0; i < q.length; i++) this.queued(q[i]);
  }

  function uniq(list) {
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var a = '/' + String(list[i]).replace(/^\/+|\/+$/g, '') + '/';
      if (/^\/[A-Za-z0-9_-]+\/$/.test(a) && out.indexOf(a) < 0) out.push(a);
    }
    return out;
  }

  Demo.prototype.queued = function (action) {
    if (action === 'sample') this.sample();
  };

  Demo.prototype.bind = function () {
    var self = this, el = this.el, root = this.root;
    if (el.url) {
      el.url.addEventListener('input', function () {
        clearTimeout(self.urlTimer);
        // A paste or a complete link shows at once; typing waits for a pause.
        var immediate = !!idFromUrl(el.url.value) || el.url.value === '';
        self.urlTimer = setTimeout(function () { self.onUrl(false); }, immediate ? 0 : 450);
      });
      el.url.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') { e.preventDefault(); clearTimeout(self.urlTimer); self.onUrl(false); }
      });
    }
    if (el.clear) {
      el.clear.addEventListener('click', function () {
        el.url.value = '';
        self.onUrl(false);
        el.url.focus();
      });
    }
    if (el.play) el.play.addEventListener('click', function () { self.play(); });
    if (el.sample) el.sample.addEventListener('click', function () { self.sample(); });
    root.querySelectorAll('input[name="kpd-theme"]').forEach(function (r) {
      r.addEventListener('change', function () {
        if (!r.checked) return;
        self.state.theme = r.value;
        track('theme_changed', { kp_theme: r.value });
        self.changed(true);
      });
    });
    root.querySelectorAll('input[name="kpd-swatch"]').forEach(function (r) {
      r.addEventListener('change', function () {
        if (!r.checked) return;
        self.setColor(r.value, true);
        track('color_changed', { kp_color: '#' + self.state.color });
      });
    });
    if (el.color) {
      el.color.addEventListener('input', function () {
        self.setColor(el.color.value, false);
        root.querySelectorAll('input[name="kpd-swatch"]').forEach(function (r) { r.checked = false; });
      });
      // "change" fires once the picker closes: one event, not one per drag step.
      el.color.addEventListener('change', function () { track('color_changed', { kp_color: '#' + self.state.color }); });
    }
    if (el.logo) {
      el.logo.addEventListener('change', function () {
        self.state.logo = !!el.logo.checked;
        el.logo.setAttribute('aria-checked', el.logo.checked ? 'true' : 'false');
        track('logo_toggled', { kp_logo: self.state.logo ? 'on' : 'off' });
        self.changed(true);
      });
    }
    if (el.cta) {
      el.cta.addEventListener('click', function () {
        if (self.state.v) self.save(); // the latest look goes with the visitor
        track('cta_clicked', { kp_cta: 'get_embed_code', kp_has_video: !!self.state.v });
      });
    }
    if (el.compare) el.compare.addEventListener('click', function () { track('cta_clicked', { kp_cta: 'compare_plans' }); });
  };

  /** Fields as they are now (the visitor may have used them before this script loaded). */
  Demo.prototype.readForm = function () {
    var root = this.root, st = this.state;
    var r = root.querySelector('input[name="kpd-theme"]:checked');
    if (r && THEMES.indexOf(r.value) >= 0) st.theme = r.value;
    if (this.el.color && /^#[0-9a-f]{6}$/i.test(this.el.color.value)) st.color = this.el.color.value.slice(1).toLowerCase();
    if (this.el.logo) {
      st.logo = !!this.el.logo.checked;
      this.el.logo.setAttribute('aria-checked', st.logo ? 'true' : 'false');
    }
    if (this.el.hex) this.el.hex.textContent = '#' + st.color.toUpperCase();
  };

  /** The remembered entry (this browser, last 7 days): fields only; nothing is written back. */
  Demo.prototype.restore = function () {
    var raw = null;
    try { raw = window.localStorage.getItem(KEY); } catch (e) { /* storage blocked */ }
    var d = parseEntry(raw) || parseEntry(readCookie());
    if (!d || !this.el.url || this.el.url.value.trim() !== '') return;
    this.el.url.value = 'https://www.youtube.com/watch?v=' + d.v;
    this.lastValid = d.v; // not a new entry: no valid_url_entered
    var r = this.root.querySelector('input[name="kpd-theme"][value="' + d.theme + '"]');
    if (r) r.checked = true;
    if (this.el.color) this.el.color.value = '#' + d.color;
    this.root.querySelectorAll('input[name="kpd-swatch"]').forEach(function (s) { s.checked = s.value.toLowerCase() === '#' + d.color; });
    if (this.el.logo) this.el.logo.checked = d.logo;
  };

  Demo.prototype.sample = function () {
    if (!this.el.url || !this.sampleUrl) return;
    track('cta_clicked', { kp_cta: 'sample_video' });
    this.el.url.value = this.sampleUrl;
    this.onUrl(false);
  };

  /** Load the typed URL and start playback when the player is already ready. */
  Demo.prototype.play = function () {
    var raw = this.el.url ? this.el.url.value.trim() : '';
    var id = idFromUrl(raw);
    if (!id) {
      this.onUrl(false);
      return;
    }
    this.onUrl(false);
    var frame = this.shownFrame();
    try {
      var kp = frame && frame.el && frame.el.contentWindow && frame.el.contentWindow.customplayer;
      if (kp && typeof kp.play === 'function') return kp.play();
      if (kp && kp.ytPlayer && typeof kp.ytPlayer.playVideo === 'function') return kp.ytPlayer.playVideo();
    } catch (e) { /* the frame may still be loading */ }
    this.load(true);
  };

  Demo.prototype.setColor = function (value, now) {
    var c = String(value || '').replace(/^#/, '').toLowerCase();
    if (!/^[0-9a-f]{6}$/.test(c)) return;
    this.state.color = c;
    if (this.el.color) this.el.color.value = '#' + c;
    if (this.el.hex) this.el.hex.textContent = '#' + c.toUpperCase();
    this.changed(now);
  };

  /** The link field changed (or the page started with a value). */
  Demo.prototype.onUrl = function (initial) {
    var raw = this.el.url ? this.el.url.value.trim() : '';
    if (this.el.clear) this.el.clear.hidden = raw === '';
    var id = idFromUrl(raw);
    if (!raw) {
      this.state.v = null;
      this.show('idle');
      this.clearFrames();
      return;
    }
    if (!id) {
      this.state.v = null;
      this.show('invalid');
      this.clearFrames();
      return;
    }
    var isNew = id !== this.state.v;
    this.state.v = id;
    if (id !== this.lastValid) {
      this.lastValid = id;
      track('valid_url_entered', {});
    }
    if (!initial || !this.restoredOnly()) this.save();
    // A new video, or the same one again after an error (nothing on screen): load it.
    if (isNew || (!this.shownFrame() && !this.pending)) this.load(true);
  };

  /** True while the field still holds the remembered entry untouched (it isn't written again). */
  Demo.prototype.restoredOnly = function () {
    var raw = null;
    try { raw = window.localStorage.getItem(KEY); } catch (e) {}
    var d = parseEntry(raw);
    var st = this.state;
    return !!d && d.v === st.v && d.theme === st.theme && d.color === st.color && d.logo === st.logo;
  };

  /** A setting changed: remember it and show it (a colour being dragged waits a moment). */
  Demo.prototype.changed = function (now) {
    if (!this.state.v) return;
    this.save();
    this.load(now);
  };

  Demo.prototype.save = function () {
    var st = this.state;
    if (!st.v) return;
    var value = formatEntry({ v: st.v, theme: st.theme, color: st.color, logo: st.logo, ts: now() });
    try { window.localStorage.setItem(KEY, value); } catch (e) {}
    document.cookie = KEY + '=' + value + '; Max-Age=' + WINDOW + '; Path=/; SameSite=Lax' + (location.protocol === 'https:' ? '; Secure' : '');
  };

  /* ------------------------------------------------------------------ messages */

  Demo.prototype.show = function (state, message) {
    var st = this.state, el = this.el;
    var texts = {
      idle: [this.texts.idle, this.texts.big, this.texts.hint],
      invalid: ['That link isn’t a supported YouTube URL. Use a youtube.com/watch, youtu.be, /shorts/ or /live/ link.', this.texts.big, 'Check the link and try again'],
      loading: ['Valid video · ID ' + st.v + '. Loading your player…', 'Tuning in', 'Loading the real player'],
      valid: ['Valid video · ID ' + st.v + '. Your player is live: press play.', '', ''],
      error: [message || 'The preview isn’t available right now. You can still get your embed code.', this.texts.big, message || 'Preview unavailable']
    }[state];
    this.root.setAttribute('data-kpd-state', state === 'loading' ? 'valid' : state);
    if (el.status && el.status.textContent !== texts[0]) el.status.textContent = texts[0];
    if (el.big && texts[1]) el.big.textContent = texts[1];
    if (el.hint && texts[2]) el.hint.textContent = texts[2];
    if (el.stage) {
      el.stage.classList.toggle('is-loading', state === 'loading');
      el.stage.classList.toggle('is-live', state === 'valid');
    }
  };

  /* ------------------------------------------------------------------ the player frames */

  Demo.prototype.clearFrames = function () {
    clearTimeout(this.timer);
    this.pending = null;
    this.frames.forEach(function (f) { f.el.remove(); });
    this.frames = [];
  };

  Demo.prototype.load = function (now) {
    var self = this;
    if (!this.enabled) { this.show('error'); return; }
    clearTimeout(this.timer);
    this.timer = setTimeout(function () { self.build(); }, now ? 0 : DELAY);
  };

  Demo.prototype.build = function () {
    var self = this, st = this.state, id = st.v;
    if (!id) return;
    var want = id + '|' + st.theme + '|' + st.color + '|' + (st.logo ? 1 : 0);
    var shown = this.shownFrame();
    if (this.pending === want) return; // already on its way
    if (shown && shown.key === want && !this.frames.some(function (f) { return !f.ready; })) return;
    this.pending = want;
    if (!shown || shown.v !== id) this.show('loading');
    Promise.all([this.getToken(id), this.thumbQuality(id)]).then(function (r) {
      if (self.pending !== want || self.state.v !== id) return; // something newer was asked for
      var q = new URLSearchParams({ v: id, theme: st.theme, color: st.color, logo: st.logo ? '1' : '0', q: r[1], tk: r[0].token });
      var prev = self.shownFrame();
      if (prev && prev.v === id) {
        var pos = positionOf(prev.el);
        if (pos.t > 0) q.set('t', String(pos.t));
        if (pos.playing) q.set('play', '1');
      }
      self.addFrame(r[0].app + 'demo/play?' + q.toString(), id, want);
    }).catch(function (err) {
      if (self.pending !== want) return;
      self.pending = null;
      self.fail(err && err.code);
    });
  };

  Demo.prototype.shownFrame = function () {
    for (var i = this.frames.length - 1; i >= 0; i--) if (this.frames[i].ready) return this.frames[i];
    return null;
  };

  Demo.prototype.addFrame = function (src, id, key, retried) {
    var self = this;
    var f = { id: ++this.n, v: id, key: key, ready: false, el: document.createElement('iframe') };
    f.el.className = 'kpd-frame-el';
    f.el.src = src;
    f.el.title = 'CustomPlayer live preview of your YouTube video';
    f.el.setAttribute('allow', 'autoplay; fullscreen; encrypted-media; picture-in-picture');
    f.el.setAttribute('allowfullscreen', '');
    f.el.setAttribute('referrerpolicy', 'same-origin');
    f.el.style.opacity = '0';
    f.el.style.zIndex = '1';
    f.el.addEventListener('load', function () { self.loaded(f, src, retried); });
    // At most one frame loading behind the one on screen.
    var shown = this.shownFrame();
    this.frames.filter(function (x) { return x !== shown; }).forEach(function (x) { x.el.remove(); });
    this.frames = (shown ? [shown] : []).concat([f]);
    this.el.stage.appendChild(f.el);
  };

  Demo.prototype.loaded = function (f, src, retried) {
    if (this.frames.indexOf(f) < 0) return;
    var err = frameError(f.el);
    if (err === 'expired' && !retried) {
      // The token ran out while the page stayed open: get a new one, once.
      var self = this;
      this.token = null;
      f.el.remove();
      this.frames = this.frames.filter(function (x) { return x !== f; });
      this.getToken(f.v).then(function (t) {
        self.addFrame(src.replace(/([?&])tk=[^&]*/, '$1tk=' + encodeURIComponent(t.token)), f.v, f.key, true);
      }).catch(function (e) { self.fail(e && e.code); });
      return;
    }
    if (err) {
      f.el.remove();
      this.frames = this.frames.filter(function (x) { return x !== f; });
      this.fail(err);
      return;
    }
    f.ready = true;
    f.el.style.opacity = '1';
    f.el.style.zIndex = '2';
    var self2 = this;
    // Older frames go once the new one shows.
    this.frames.forEach(function (x) { if (x !== f) x.el.remove(); });
    this.frames = [f];
    if (this.pending === f.key) this.pending = null;
    if (self2.state.v === f.v) this.show('valid');
  };

  Demo.prototype.fail = function (code) {
    var msg = {
      rate: 'That’s a lot of previews in a short time. Please try again in a few minutes.',
      off: 'The live preview isn’t available right now. You can still get your embed code.',
      expired: 'This preview has expired. Reload the page to see it again.'
    }[code] || 'The preview couldn’t load. Check your connection and try again.';
    if (code === 'off') this.enabled = false;
    this.clearFrames();
    this.show('error', msg);
  };

  /** The error a demo page reported (same origin), or null for a player. */
  function frameError(frame) {
    try {
      var doc = frame.contentDocument;
      // No readable page: the browser refused or failed to load it (offline, blocked).
      if (!doc || !doc.body || /^(about:blank|chrome-error:)/.test(doc.URL || '')) return 'bad';
      var err = doc.body.getAttribute('data-kpdm-error');
      if (err) return err;
      // Only the player page sets window.settings (video/render.php); anything else is an error page.
      return frame.contentWindow && frame.contentWindow.settings ? null : 'bad';
    } catch (e) {
      return 'bad'; // not this site's page (should never happen)
    }
  }

  /** Where the player in a frame is: { t, playing } (same origin, so the page can ask it). */
  function positionOf(frame) {
    try {
      var kp = frame && frame.contentWindow && frame.contentWindow.customplayer;
      if (kp && kp.engineReady && kp.ytPlayer && kp.ytPlayer.getCurrentTime) {
        return { t: Math.floor(kp.ytPlayer.getCurrentTime() || 0), playing: !!kp.isPlaying };
      }
    } catch (e) { /* not loaded yet */ }
    return { t: 0, playing: false };
  }

  /** A token for this video (reused while it has more than a minute left). */
  Demo.prototype.getToken = function (id) {
    var self = this, t = this.token;
    if (t && t.v === id && t.exp - now() > 60) return Promise.resolve(t);
    var apps = this.apps.slice();
    function attempt() {
      var app = apps.shift();
      return fetch(app + 'demo/token', {
        method: 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: { 'Content-Type': 'application/json', 'X-KPDM': '1' },
        body: JSON.stringify({ v: id })
      }).then(function (res) {
        // The app answers JSON; a 404 page that isn't JSON means there's no app in that folder
        // (e.g. /match renamed to /watch): try the next one. The app's own "off" is final.
        var json = /json/.test(res.headers.get('Content-Type') || '');
        if (res.status === 404 && !json && apps.length) return attempt();
        if (res.status === 429) throw { code: 'rate' };
        if (res.status === 404) throw { code: 'off' };
        if (!res.ok) throw { code: 'bad' };
        return res.json().then(function (j) {
          if (!j || typeof j.token !== 'string') throw { code: 'bad' };
          // The folder that answered is the one to use from now on.
          self.apps = [app].concat(self.apps.filter(function (a) { return a !== app; }));
          return (self.token = { v: id, token: j.token, exp: j.exp, app: app });
        });
      });
    }
    return attempt().catch(function (e) { throw (e && e.code) ? e : { code: 'net' }; });
  };

  /** 'max' when YouTube has the large thumbnail for this video (its placeholder is 120 px wide). */
  Demo.prototype.thumbQuality = function (id) {
    var cache = this.quality;
    if (cache[id]) return Promise.resolve(cache[id]);
    return new Promise(function (resolve) {
      var img = new Image(), done = false;
      function finish(q) { if (!done) { done = true; cache[id] = q; resolve(q); } }
      img.onload = function () { finish(img.naturalWidth > 120 ? 'max' : 'hq'); };
      img.onerror = function () { finish('hq'); };
      setTimeout(function () { finish('hq'); }, 1500);
      img.src = 'https://i.ytimg.com/vi/' + id + '/maxresdefault.jpg';
    });
  };

  /* ------------------------------------------------------------------ start */

  function start() {
    document.querySelectorAll('[data-kp-demo]').forEach(function (root) {
      if (!root.__kpd) root.__kpd = new Demo(root);
    });
  }
  window.KPDemo = { start: start, idFromUrl: idFromUrl, parseEntry: parseEntry, formatEntry: formatEntry };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();

