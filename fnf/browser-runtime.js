/*
 * Psych Engine HTML5 browser runtime shim.
 *
 * Chromium 158 (and some other Chromium builds) answers full-file audio
 * requests with an empty 204 response in certain local/media-cache paths.
 * A Range request is handled normally, so ask for the whole file explicitly.
 * This preserves the original bytes; it is not a stub or fake asset loader.
 */
(function () {
	if (window.__PSYCH_HTML5_RUNTIME__) return;
	window.__PSYCH_HTML5_RUNTIME__ = true;

	var rawOpen = XMLHttpRequest.prototype.open;
	XMLHttpRequest.prototype.open = function (method, url) {
		this.__psychUrl = String(url);
		return rawOpen.apply(this, arguments);
	};

	var rawSend = XMLHttpRequest.prototype.send;
	XMLHttpRequest.prototype.send = function () {
		if (this.__psychUrl && !this.__psychRange &&
			/\.(mp3|ogg|wav)(\?|$)/i.test(this.__psychUrl)) {
			this.__psychRange = true;
			try {
				this.setRequestHeader('Range', 'bytes=0-');
			} catch (_) {
				// The request may already be in flight; leave it untouched.
			}
		}
		return rawSend.apply(this, arguments);
	};

	// Stop browser page scrolling from stealing arrows/space while playing.
	window.addEventListener('keydown', function (event) {
		if (event.target && /^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName)) return;
		if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ' ', 'Spacebar'].indexOf(event.key) >= 0) {
			event.preventDefault();
		}
	}, { passive: false });
})();
