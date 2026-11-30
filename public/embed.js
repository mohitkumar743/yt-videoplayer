/*!
 * CustomPlayer embed helper
 * (c) CustomPlayer - local player runtime
 *
 * Lets embedded CustomPlayer videos fill the screen on devices without
 * native fullscreen support. Safe to include more than once per page.
 *
 * Usage: <script src="/watch/embed.js" async></script>
 */
(function () {
    'use strict';

    // Load only once, even if the snippet is pasted several times on one page.
    if (window.CustomPlayerEmbedHelper) {
        return;
    }

    // 2: iPhone swipe room on this page while a player fills the screen (the player then shows
    //    its "swipe up" hint; with version 1 it does not, because swiping would do nothing).
    var VERSION = 2;
    var NAMESPACE = 'customplayer';           // every message carries source: 'customplayer'
    var TOP_Z_INDEX = '2147483647';           // highest possible z-index
    // A CustomPlayer iframe src always contains /video/<36-character id>
    var PLAYER_SRC_PATTERN = /\/video\/[a-zA-Z0-9\-]{36}(?:[?#\/]|$)/;
    // A CustomPlayer playlist (v6): /video/playlist/<36-character id>. Its page speaks for the
    // player inside it (same messages), and tells this page how tall it is ("kp-pl-height").
    var PLAYLIST_SRC_PATTERN = /\/video\/playlist\/[a-f0-9\-]{36}(?:[?#\/]|$)/;

    // iPhone: no web API hides the browser's address bar; it collapses only when the page scrolls.
    // While a player fills the screen in landscape, this page gets some swipe room (see
    // "iPhone swipe room" below). Same numbers as the player (src/js/player.js, IOS_FS_*).
    var IS_IPHONE = /iPhone|iPod/i.test(navigator.userAgent);
    var IOS_SCROLL_SPACE_PX = 600;  // extra scrollable height below the page
    var IOS_ROOM_PX = 300;          // keep at least this much room above and below the resting point
    var IOS_EDGE_PX = 120;          // this close to either end: move back to the resting point
    var IOS_BARS_PX = 40;           // visible area this much shorter than the screen = bars showing
    var IOS_SETTLE_MS = 350;        // wait for the rotation / layout to settle before scrolling
    var IOS_RECENTER_MS = 250;      // quiet time after the last scroll before moving back

    // Everything we changed while an iframe is stretched, so we can undo it exactly.
    // null when nothing is stretched.
    var active = null;

    /* ------------------------------ helpers ------------------------------ */

    function isPlayerIframe(iframe) {
        var src = iframe.getAttribute('src') || '';
        return PLAYER_SRC_PATTERN.test(src) || PLAYLIST_SRC_PATTERN.test(src);
    }

    function isPlaylistIframe(iframe) {
        return PLAYLIST_SRC_PATTERN.test(iframe.getAttribute('src') || '');
    }

    // The origin the player inside this iframe runs on (e.g. http://127.0.0.1:3000,
    // or a customer's custom domain). Messages are only accepted from / sent to it.
    function iframeOrigin(iframe) {
        try {
            var a = document.createElement('a');
            a.href = iframe.getAttribute('src') || '';
            return a.protocol + '//' + a.host;
        } catch (err) {
            return null;
        }
    }

    /**
     * v15 (Heatmaps): how the visitor reached this page, as one digit the player sends with its
     * play: 1 direct, 2 search, 3 social, 4 referral, 5 email, 6 paid, 0 unknown. Only the digit
     * leaves this page: never the referrer, the address or anything about the visitor. A visitor
     * who moves on inside the site keeps the source they arrived with (this tab only).
     */
    function trafficSource() {
        try {
            var query = (window.location.search || '').toLowerCase();
            var medium = (/[?&]utm_medium=([^&#]*)/.exec(query) || [])[1] || '';
            var found = 0;
            if (/[?&](gclid|gbraid|wbraid|msclkid|ttclid|li_fat_id)=/.test(query) || /^(cpc|ppc|paid|display|cpm|banner|ad|ads|affiliate)/.test(medium)) {
                found = 6;
            } else if (/^(e-?mail|newsletter)/.test(medium)) {
                found = 5;
            } else if (/^social/.test(medium)) {
                found = 3;
            } else {
                var host = '';
                if (document.referrer) {
                    var a = document.createElement('a');
                    a.href = document.referrer;
                    host = (a.hostname || '').toLowerCase();
                }
                if (host && host !== window.location.hostname.toLowerCase()) {
                    if (/(^|\.)(google|bing|yahoo|duckduckgo|baidu|yandex|ecosia|startpage|qwant)\.|(^|\.)search\.brave\.com$/.test(host)) {
                        found = 2;
                    } else if (/(^|\.)(facebook|instagram|twitter|linkedin|youtube|tiktok|pinterest|reddit|threads|snapchat|whatsapp|telegram|tumblr|vk)\.|(^|\.)(t\.co|x\.com|lnkd\.in|fb\.me|youtu\.be|t\.me)$/.test(host)) {
                        found = 3;
                    } else if (/(^|\.)(mail|webmail|outlook|email)\./.test(host)) {
                        found = 5;
                    } else {
                        found = 4;
                    }
                } else if (!host) {
                    found = 1;
                }
            }
            // Inside the site: the source of the visit, remembered for this tab.
            try {
                var kept = window.sessionStorage.getItem('kp-src');
                if (found === 0 || (found === 1 && kept)) {
                    found = kept ? (parseInt(kept, 10) || 0) : 1;
                }
                window.sessionStorage.setItem('kp-src', String(found));
            } catch (err) {
                if (found === 0) found = 1; // no storage (private mode): arrived from the same site
            }
            return found >= 1 && found <= 6 ? found : 0;
        } catch (err) {
            return 0;
        }
    }
    var TRAFFIC_SOURCE = trafficSource();

    // Finds the <iframe> whose window sent a message.
    function findIframeByWindow(win) {
        var frames = document.getElementsByTagName('iframe');
        for (var i = 0; i < frames.length; i++) {
            if (frames[i].contentWindow === win) {
                return frames[i];
            }
        }
        return null;
    }

    function send(iframe, type, extra) {
        if (!iframe || !iframe.contentWindow) {
            return;
        }
        // src (v15, Heatmaps): how the visitor reached this page, as one digit (trafficSource()).
        var message = { source: NAMESPACE, type: type, version: VERSION, src: TRAFFIC_SOURCE };
        if (extra) {
            for (var key in extra) {
                if (Object.prototype.hasOwnProperty.call(extra, key)) {
                    message[key] = extra[key];
                }
            }
        }
        try {
            iframe.contentWindow.postMessage(message, iframeOrigin(iframe) || '*');
        } catch (err) {
            // iframe navigated away or not ready - nothing to do
        }
    }

    // Sets an inline style with !important and remembers the old value so restore() can undo it.
    function setStyle(element, property, value, saved) {
        saved.push({
            element: element,
            property: property,
            value: element.style.getPropertyValue(property),
            priority: element.style.getPropertyPriority(property)
        });
        element.style.setProperty(property, value, 'important');
    }

    function restore(saved) {
        // Undo in reverse order so a property changed twice ends at its original value.
        for (var i = saved.length - 1; i >= 0; i--) {
            var item = saved[i];
            if (item.value) {
                item.element.style.setProperty(item.property, item.value, item.priority);
            } else {
                item.element.style.removeProperty(item.property);
            }
        }
    }

    /**
     * position:fixed only covers the screen if no ancestor creates a new containing
     * block (transform, filter, contain, ...). Page builders and WordPress themes
     * often add those, so we neutralise them on the iframe's ancestors while
     * stretched, and lift ancestors that have their own z-index above the rest of
     * the page. Everything is restored on exit.
     */
    function neutraliseAncestors(iframe, saved) {
        var node = iframe.parentElement;
        while (node && node !== document.documentElement) {
            var cs = window.getComputedStyle(node);

            if (cs.transform && cs.transform !== 'none') {
                setStyle(node, 'transform', 'none', saved);
            }
            if (cs.filter && cs.filter !== 'none') {
                setStyle(node, 'filter', 'none', saved);
            }
            if (cs.perspective && cs.perspective !== 'none') {
                setStyle(node, 'perspective', 'none', saved);
            }
            if (cs.backdropFilter && cs.backdropFilter !== 'none') {
                setStyle(node, 'backdrop-filter', 'none', saved);
            }
            if (cs.webkitBackdropFilter && cs.webkitBackdropFilter !== 'none') {
                setStyle(node, '-webkit-backdrop-filter', 'none', saved);
            }
            if (cs.contain && cs.contain !== 'none') {
                setStyle(node, 'contain', 'none', saved);
            }
            if (cs.willChange && /transform|filter|perspective/.test(cs.willChange)) {
                setStyle(node, 'will-change', 'auto', saved);
            }
            // An ancestor with its own stacking context could sit below a sticky header.
            if (cs.position !== 'static' && cs.zIndex !== 'auto') {
                setStyle(node, 'z-index', TOP_Z_INDEX, saved);
            }

            node = node.parentElement;
        }
    }

    /* -------------------------- iPhone swipe room -------------------------- */

    /*
     * iPhone has no element fullscreen, so a stretched player still shows the browser's bars.
     * They only collapse when this page scrolls, and it cannot scroll while stretched (overflow
     * hidden). So, only on iPhone, in landscape, while a player is stretched:
     *   - this page may scroll again, with a spacer below it so there is always room;
     *   - it rests at the position it had before (at least IOS_ROOM_PX from either end);
     *   - when the bars show and the page is near either end, it moves back to that resting point,
     *     so the next swipe always has room (never to the very top: Safari shows its bars there).
     * The player covers the whole screen, so the page moving behind it is never visible.
     * Everything is undone when the phone turns back to portrait or the player is restored.
     */

    function isLandscape() {
        return window.innerWidth > window.innerHeight;
    }

    // iOS reports `screen` in portrait terms whatever the rotation.
    function iosBarsVisible() {
        var s = window.screen || {};
        var shortSide = Math.min(s.width || 0, s.height || 0);
        var longSide = Math.max(s.width || 0, s.height || 0);
        var full = isLandscape() ? shortSide : longSide;
        if (!full) {
            return false;
        }
        var vv = window.visualViewport;
        var visible = vv ? vv.height * (vv.scale || 1) : window.innerHeight;
        return full - visible > IOS_BARS_PX;
    }

    function maxScroll() {
        var scroller = document.scrollingElement || document.documentElement;
        return Math.max(0, scroller.scrollHeight - window.innerHeight);
    }

    function iosRestingPoint(max) {
        if (max < IOS_ROOM_PX * 2) {
            return Math.round(max / 2);
        }
        return Math.min(Math.max(active.scrollY, IOS_ROOM_PX), max - IOS_ROOM_PX);
    }

    function iosKeepRoom() {
        var ios = active && active.ios;
        if (!ios || ios.touching || !iosBarsVisible()) {
            return;
        }
        var max = maxScroll();
        if (max <= 0) {
            return;
        }
        var edge = Math.min(IOS_EDGE_PX, max / 4);
        var y = window.pageYOffset || 0;
        if (y < edge || y > max - edge) {
            window.scrollTo(active.scrollX, iosRestingPoint(max));
        }
    }

    function startIosSwipeRoom() {
        var html = document.documentElement;
        var body = document.body;
        if (!body) {
            return;
        }
        var ios = { saved: [], touching: false, settleTimer: null, recenterTimer: null };
        active.ios = ios;

        // Let the page scroll vertically again (the iframe still covers it).
        setStyle(html, 'overflow', 'hidden auto', ios.saved);
        if (html.style.getPropertyValue('overflow-y') !== 'auto') {
            setStyle(html, 'overflow', 'auto', ios.saved); // browsers without two-value overflow
        }
        setStyle(body, 'overflow', 'visible', ios.saved);

        var spacer = document.createElement('div');
        spacer.setAttribute('aria-hidden', 'true');
        spacer.setAttribute('data-kp-ios-spacer', '');
        // Taller than the screen even with the bars collapsed (100vh = the large viewport on iOS).
        spacer.style.cssText = 'display:block!important;position:static!important;float:none!important;'
            + 'flex:none!important;width:1px!important;height:calc(100vh + ' + IOS_SCROLL_SPACE_PX + 'px)!important;'
            + 'margin:0!important;padding:0!important;border:0!important;visibility:hidden!important;'
            + 'pointer-events:none!important;';
        body.appendChild(spacer);
        ios.spacer = spacer;

        ios.onScroll = function () {
            clearTimeout(ios.recenterTimer);
            ios.recenterTimer = setTimeout(iosKeepRoom, IOS_RECENTER_MS);
        };
        window.addEventListener('scroll', ios.onScroll);
        window.addEventListener('resize', ios.onScroll);
        if (window.visualViewport) {
            window.visualViewport.addEventListener('resize', ios.onScroll);
        }

        ios.settleTimer = setTimeout(function () {
            if (active && active.ios === ios && !ios.touching) {
                window.scrollTo(active.scrollX, iosRestingPoint(maxScroll()));
            }
        }, IOS_SETTLE_MS);
    }

    function stopIosSwipeRoom(state) {
        var ios = state.ios;
        if (!ios) {
            return;
        }
        state.ios = null;
        clearTimeout(ios.settleTimer);
        clearTimeout(ios.recenterTimer);
        window.removeEventListener('scroll', ios.onScroll);
        window.removeEventListener('resize', ios.onScroll);
        if (window.visualViewport) {
            window.visualViewport.removeEventListener('resize', ios.onScroll);
        }
        if (ios.spacer && ios.spacer.parentNode) {
            ios.spacer.parentNode.removeChild(ios.spacer);
        }
        restore(ios.saved);
    }

    // Called on enter and on every resize / rotation while a player is stretched.
    function updateIosSwipeRoom() {
        if (!active || !IS_IPHONE) {
            return;
        }
        var on = isLandscape();
        if (on === !!active.ios) {
            return;
        }
        if (on) {
            startIosSwipeRoom();
        } else {
            stopIosSwipeRoom(active);
            window.scrollTo(active.scrollX, active.scrollY);
        }
    }

    // Black browser bars while stretched (older Safari tints them with theme-color, newer ones
    // with the page's own background).
    function setIosBlackBars(state) {
        var html = document.documentElement;
        setStyle(html, 'background-color', '#000', state.saved);
        var meta = document.querySelector('meta[name="theme-color"]');
        state.themeMeta = meta;
        state.themeColor = meta ? meta.getAttribute('content') : null;
        if (!meta) {
            meta = document.createElement('meta');
            meta.setAttribute('name', 'theme-color');
            (document.head || html).appendChild(meta);
            state.themeMetaCreated = meta;
        }
        meta.setAttribute('content', '#000000');
    }

    function restoreIosBlackBars(state) {
        if (state.themeMetaCreated && state.themeMetaCreated.parentNode) {
            state.themeMetaCreated.parentNode.removeChild(state.themeMetaCreated);
        } else if (state.themeMeta && state.themeColor !== null) {
            state.themeMeta.setAttribute('content', state.themeColor);
        }
    }

    /* --------------------------- enter / exit --------------------------- */

    function enter(iframe) {
        if (active && active.iframe === iframe) {
            return; // already stretched
        }
        if (active) {
            exit(true); // another player was stretched - put it back first
        }

        var saved = [];
        var html = document.documentElement;
        var body = document.body;

        active = {
            iframe: iframe,
            saved: saved,
            scrollX: window.pageXOffset || 0,
            scrollY: window.pageYOffset || 0
        };

        neutraliseAncestors(iframe, saved);

        // Stretch the iframe over the visible screen.
        // (An iframe needs explicit width/height - top/right/bottom/left alone don't stretch it.)
        setStyle(iframe, 'position', 'fixed', saved);
        setStyle(iframe, 'top', '0', saved);
        setStyle(iframe, 'left', '0', saved);
        setStyle(iframe, 'right', 'auto', saved);
        setStyle(iframe, 'bottom', 'auto', saved);
        setStyle(iframe, 'width', '100%', saved);
        setStyle(iframe, 'height', '100%', saved);
        setStyle(iframe, 'min-width', '0', saved);
        setStyle(iframe, 'min-height', '0', saved);
        setStyle(iframe, 'max-width', 'none', saved);
        setStyle(iframe, 'max-height', 'none', saved);
        setStyle(iframe, 'aspect-ratio', 'auto', saved);
        setStyle(iframe, 'margin', '0', saved);
        setStyle(iframe, 'padding', '0', saved);
        setStyle(iframe, 'border', '0', saved);
        setStyle(iframe, 'transform', 'none', saved);
        setStyle(iframe, 'z-index', TOP_Z_INDEX, saved);
        setStyle(iframe, 'background', '#000', saved);
        setStyle(iframe, 'display', 'block', saved);

        // Stop the host page from scrolling behind the player.
        setStyle(html, 'overflow', 'hidden', saved);
        if (body) {
            setStyle(body, 'overflow', 'hidden', saved);
        }

        // iPhone: black bars, and swipe room in landscape (see "iPhone swipe room" above).
        if (IS_IPHONE) {
            setIosBlackBars(active);
            active.onResize = updateIosSwipeRoom;
            active.onRotate = function () {
                setTimeout(updateIosSwipeRoom, 300);
            };
            window.addEventListener('resize', active.onResize);
            window.addEventListener('orientationchange', active.onRotate);
            updateIosSwipeRoom();
        }

        send(iframe, 'kp-fs-entered');
    }

    /**
     * @param {boolean} notifyPlayer true when the exit started here (e.g. Esc on the host page),
     *                               so the player must be told to leave its fullscreen layout.
     */
    function exit(notifyPlayer) {
        if (!active) {
            return;
        }
        var current = active;
        active = null;

        if (current.onResize) {
            window.removeEventListener('resize', current.onResize);
            window.removeEventListener('orientationchange', current.onRotate);
        }
        stopIosSwipeRoom(current);
        if (IS_IPHONE) {
            restoreIosBlackBars(current);
        }
        restore(current.saved);
        window.scrollTo(current.scrollX, current.scrollY);

        if (notifyPlayer) {
            send(current.iframe, 'kp-fs-exited');
        }
    }

    /* ------------------------------ listeners ------------------------------ */

    window.addEventListener('message', function (event) {
        var data = event.data;
        if (!data || data.source !== NAMESPACE) {
            return;
        }

        // Only accept messages from a CustomPlayer iframe on this page, from its own origin.
        var iframe = findIframeByWindow(event.source);
        if (!iframe || !isPlayerIframe(iframe)) {
            return;
        }
        var expectedOrigin = iframeOrigin(iframe);
        if (expectedOrigin && event.origin !== expectedOrigin) {
            return;
        }

        switch (data.type) {
            case 'kp-hello':
                // The player asks whether this helper is here.
                send(iframe, 'kp-helper-ready');
                break;
            case 'kp-fs-enter':
                enter(iframe);
                break;
            case 'kp-pl-height':
                // A playlist's content height: the frame fits it at every width (not while it fills the screen).
                if (isPlaylistIframe(iframe) && typeof data.height === 'number' && isFinite(data.height)
                    && !(active && active.iframe === iframe)) {
                    iframe.style.setProperty('height', Math.max(150, Math.min(20000, Math.round(data.height))) + 'px');
                }
                break;
            case 'kp-fs-exit':
                // The player's own button / Esc inside the player: it already updated itself.
                if (active && active.iframe === iframe) {
                    exit(false);
                }
                break;
            case 'kp-touch-start':
            case 'kp-touch-end':
                // iPhone: a finger is on / off the stretched player. Never move the swipe room mid-swipe.
                if (active && active.iframe === iframe && active.ios) {
                    active.ios.touching = data.type === 'kp-touch-start';
                    if (!active.ios.touching) {
                        active.ios.onScroll();
                    }
                }
                break;
            case 'kp-debug':
                // The player's #kpdebug panel asks for this page's numbers (device testing only).
                if (active && active.iframe === iframe) {
                    send(iframe, 'kp-debug-status', {
                        status: {
                            scroll: Math.round(window.pageYOffset || 0),
                            max: maxScroll(),
                            swipe: !!active.ios,
                            bars: iosBarsVisible()
                        }
                    });
                }
                break;
        }
    });

    // Esc on the host page (desktop keyboards, iPad keyboards) leaves "fills the screen" mode.
    document.addEventListener('keydown', function (event) {
        if (active && (event.key === 'Escape' || event.keyCode === 27)) {
            exit(true);
        }
    });

    // Players that loaded before this script already said "hello" and got no answer,
    // so announce ourselves to every player iframe on the page now.
    function announce() {
        var frames = document.getElementsByTagName('iframe');
        for (var i = 0; i < frames.length; i++) {
            if (isPlayerIframe(frames[i])) {
                send(frames[i], 'kp-helper-ready');
            }
        }
    }

    window.CustomPlayerEmbedHelper = { version: VERSION, announce: announce };

    announce();
    if (document.readyState !== 'complete') {
        window.addEventListener('load', announce);
    }
})();

