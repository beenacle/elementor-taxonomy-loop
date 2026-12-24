/**
 * Fills in Taxonomy Loop terms that were deferred past first paint.
 *
 * Each stub asks the server for its own term as it scrolls into view. The request
 * carries only the document ID, the widget's element ID and the term ID — every
 * other setting is re-read server-side from the saved widget.
 *
 * With the "Placeholder cards" setting, a stub first shows one placeholder per post,
 * drawn from the shape of a card that is already on the page, so it takes up the
 * height the real cards will need. Those widgets load one term at a time.
 */
(function () {
	'use strict';

	var WIDGET_SELECTOR = '[data-taxonomy-loop-lazy="1"]';
	var STUB_SELECTOR = '[data-taxonomy-loop-stub="1"]';
	var ROOT_MARGIN = '200px 0px';
	var REQUEST_TIMEOUT = 30000;

	// How long a term has to stay in view before it loads, so jumping past one skips it.
	var SETTLE_DELAY = 150;

	// Elements initialised per task, so a long list never blocks scrolling.
	var INIT_BATCH = 150;

	// How many cards to look at when picking the one placeholders are modelled on.
	var SAMPLE_CARDS = 12;

	// Parts of a card a visitor does not see until they open something.
	var HIDDEN_PARTS = 'script, style, template, noscript, [aria-hidden="true"]:not(svg), [inert], .elementor-screen-only, .screen-reader-text';
	var MEDIA_PARTS = 'img, svg, video, iframe, canvas';

	var settings = window.ElementorTaxonomyLoop || {};

	function text( key, fallback ) {
		return ( settings.i18n && settings.i18n[ key ] ) || fallback;
	}

	/**
	 * Tell screen readers what happened, through the widget's own live region.
	 *
	 * @param {Element} stub    Stub the message is about.
	 * @param {string}  message Message with an optional %s for the term title.
	 */
	function announce( stub, message ) {
		var widget = stub.closest( WIDGET_SELECTOR );
		var region = widget && widget.querySelector( '.taxonomy-loop-status' );
		var section = stub.closest( '.taxonomy-posts' );
		var title = section && section.querySelector( '.term-title' );

		if ( region ) {
			region.textContent = message.replace( '%s', function () {
				return title ? title.textContent.trim() : '';
			} );
		}
	}

	/* ---- Placeholder cards ---- */

	function relativeBox( rect, card, radius ) {
		var left = Math.max( rect.left, card.left );
		var right = Math.min( rect.right, card.right );
		var top = Math.max( rect.top, card.top );
		var bottom = Math.min( rect.bottom, card.bottom );

		if ( right - left < 4 || bottom - top < 4 ) {
			return null;
		}

		return { x: left - card.left, y: top - card.top, w: right - left, h: bottom - top, r: radius };
	}

	/**
	 * The part of an image's box its picture covers, for images fitted inside a box.
	 *
	 * @param {Element}             media Image or other media element.
	 * @param {CSSStyleDeclaration} style Its computed style.
	 * @return {Object} Edges like a DOMRect.
	 */
	function pictureRect( media, style ) {
		var rect = media.getBoundingClientRect();
		var width = media.naturalWidth || parseFloat( media.getAttribute( 'width' ) );
		var height = media.naturalHeight || parseFloat( media.getAttribute( 'height' ) );

		if ( 'contain' !== style.objectFit || ! width || ! height ) {
			return rect;
		}

		var scale = Math.min( rect.width / width, rect.height / height );
		var insetX = ( rect.width - width * scale ) / 2;
		var insetY = ( rect.height - height * scale ) / 2;

		return { left: rect.left + insetX, right: rect.right - insetX, top: rect.top + insetY, bottom: rect.bottom - insetY };
	}

	/**
	 * List the visible images and lines of text in a card.
	 *
	 * @param {Element} card Rendered loop item.
	 * @return {Object[]} Boxes relative to the card.
	 */
	function measureCard( card ) {
		var cardRect = card.getBoundingClientRect();
		var boxes = [];

		function add( box ) {
			if ( box ) {
				boxes.push( box );
			}
		}

		function walk( node ) {
			if ( 3 === node.nodeType ) {
				if ( ! node.nodeValue.trim() ) {
					return;
				}

				var range = document.createRange();

				range.selectNodeContents( node );

				Array.prototype.forEach.call( range.getClientRects(), function ( line ) {
					var bar = line.height * 0.55;

					add( relativeBox( {
						left: line.left,
						right: line.right,
						top: line.top + ( line.height - bar ) / 2,
						bottom: line.top + ( line.height + bar ) / 2
					}, cardRect, 4 ) );
				} );
				return;
			}

			if ( 1 !== node.nodeType || node.matches( HIDDEN_PARTS ) ) {
				return;
			}

			var style = window.getComputedStyle( node );

			if ( 'none' === style.display || 'hidden' === style.visibility ) {
				return;
			}

			if ( node.matches( MEDIA_PARTS ) ) {
				add( relativeBox( pictureRect( node, style ), cardRect, parseFloat( style.borderTopLeftRadius ) || 4 ) );
				return;
			}

			Array.prototype.forEach.call( node.childNodes, walk );
		}

		walk( card );

		return boxes;
	}

	/**
	 * Turn a card already on the page into the look of the placeholders.
	 *
	 * @param {Element} widget Lazy widget.
	 * @return {Object|null} Grid and shape, or null when no card can be measured.
	 */
	function measureWidget( widget ) {
		var card = widget.querySelector( '.posts-list .e-loop-item' );
		var grid = card && card.closest( '.elementor-loop-container' );

		if ( ! grid || ! card.offsetWidth || ! card.offsetHeight ) {
			return null;
		}

		var gridStyle = window.getComputedStyle( grid );
		var boxes = [];
		var sample = card;

		// The fullest of the first few cards stands in for the rest.
		Array.prototype.slice.call( grid.querySelectorAll( '.e-loop-item' ), 0, SAMPLE_CARDS ).forEach( function ( candidate ) {
			var found = measureCard( candidate );

			if ( found.length > boxes.length ) {
				boxes = found;
				sample = candidate;
			}
		} );

		return {
			columns: 'grid' === gridStyle.display ? gridStyle.gridTemplateColumns.split( ' ' ).length : 1,
			columnGap: gridStyle.columnGap,
			rowGap: gridStyle.rowGap,
			width: sample.offsetWidth,
			height: sample.offsetHeight,
			boxes: boxes
		};
	}

	/**
	 * Draw the measured shape as a mask, so the colour stays a plain CSS property.
	 *
	 * @param {Object} look Result of measureWidget().
	 * @return {string} CSS url() value.
	 */
	function shapeMask( look ) {
		var rects = look.boxes.map( function ( box ) {
			return '<rect x="' + box.x.toFixed( 1 ) + '" y="' + box.y.toFixed( 1 ) + '" width="' + box.w.toFixed( 1 ) +
				'" height="' + box.h.toFixed( 1 ) + '" rx="' + box.r.toFixed( 1 ) + '"/>';
		} );
		var svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + look.width + ' ' + look.height +
			'" preserveAspectRatio="none">' + rects.join( '' ) + '</svg>';

		return 'url("data:image/svg+xml,' + encodeURIComponent( svg ) + '")';
	}

	function stylePlaceholders( widget ) {
		var look = measureWidget( widget );

		if ( ! look || ! look.boxes.length ) {
			return;
		}

		var mask = shapeMask( look );

		Array.prototype.forEach.call( widget.querySelectorAll( '.taxonomy-loop-placeholders' ), function ( placeholders ) {
			placeholders.style.setProperty( '--taxonomy-loop-columns', look.columns );
			placeholders.style.setProperty( '--taxonomy-loop-column-gap', look.columnGap );
			placeholders.style.setProperty( '--taxonomy-loop-row-gap', look.rowGap );
			placeholders.style.setProperty( '--taxonomy-loop-card-height', look.height + 'px' );
			placeholders.style.setProperty( '--taxonomy-loop-card-shape', mask );
		} );
	}

	function addPlaceholders( stub ) {
		var count = parseInt( stub.getAttribute( 'data-count' ), 10 ) || 0;
		var placeholders = document.createElement( 'div' );

		placeholders.className = 'taxonomy-loop-placeholders';
		placeholders.setAttribute( 'aria-hidden', 'true' );

		for ( var i = 0; i < count; i++ ) {
			placeholders.appendChild( document.createElement( 'span' ) );
		}

		stub.innerHTML = '';
		stub.appendChild( placeholders );
	}

	/**
	 * Keep a widget's placeholders in step with its real cards while the page settles
	 * (late stylesheets, fonts, rotation, resizing).
	 *
	 * @param {Element} widget Lazy widget using placeholder cards.
	 */
	function initPlaceholders( widget ) {
		var stubs = widget.querySelectorAll( STUB_SELECTOR );

		Array.prototype.forEach.call( stubs, addPlaceholders );
		stylePlaceholders( widget );

		var card = widget.querySelector( '.posts-list .e-loop-item' );
		var grid = card && card.closest( '.elementor-loop-container' );

		if ( ! grid || ! window.ResizeObserver ) {
			return;
		}

		var frame = 0;
		var observer = new ResizeObserver( function () {
			window.cancelAnimationFrame( frame );
			frame = window.requestAnimationFrame( function () {
				if ( widget.querySelector( '.taxonomy-loop-placeholders' ) ) {
					stylePlaceholders( widget );
				} else {
					observer.disconnect();
				}
			} );
		} );

		observer.observe( grid );
	}

	/* ---- Loading ---- */

	/**
	 * Boot the Elementor frontend handlers for elements that were just injected.
	 *
	 * @param {Element} container Element holding the new markup.
	 */
	function initElements( container ) {
		var handler = window.elementorFrontend && window.elementorFrontend.elementsHandler;

		// Lets Elementor's background lazy-loader pick up the new containers.
		document.dispatchEvent( new Event( 'elementor/lazyload/observe' ) );

		if ( ! handler || 'function' !== typeof handler.runReadyTrigger ) {
			return;
		}

		// Not the Loop Grid itself: its handler downloads every image in it to prepare for
		// masonry, which these grids never use, and that defeats lazy loading.
		var elements = container.querySelectorAll( '.elementor-element:not(.posts-list > .elementor-widget-loop-grid)' );

		function run( start ) {
			var end = Math.min( start + INIT_BATCH, elements.length );

			for ( var i = start; i < end; i++ ) {
				try {
					handler.runReadyTrigger( elements[ i ] );
				} catch ( error ) {
					// A single handler failing must not stop its siblings mounting.
				}
			}

			if ( end < elements.length ) {
				window.setTimeout( function () {
					run( end );
				} );
			}
		}

		run( 0 );
	}

	/**
	 * Fetch JSON and hand back the term's markup, or reject.
	 *
	 * @param {string} url     Address to call.
	 * @param {Object} options Options for fetch().
	 * @return {Promise<string>} Markup.
	 */
	function requestHtml( url, options ) {
		var controller = window.AbortController ? new AbortController() : null;
		var timer = window.setTimeout( function () {
			if ( controller ) {
				controller.abort();
			}
		}, REQUEST_TIMEOUT );

		if ( controller ) {
			options.signal = controller.signal;
		}

		return fetch( url, options )
			.then( function ( response ) {
				if ( ! response.ok ) {
					throw new Error( 'HTTP ' + response.status );
				}

				return response.json();
			} )
			.then( function ( payload ) {
				// admin-ajax wraps the markup in `data`, the REST route does not.
				var data = payload && payload.data ? payload.data : payload;

				if ( ! data || 'string' !== typeof data.html ) {
					throw new Error( 'Unexpected response' );
				}

				return data.html;
			} )
			.finally( function () {
				window.clearTimeout( timer );
			} );
	}

	function requestThroughAjax( stub, widget ) {
		var body = new URLSearchParams();

		body.append( 'action', settings.action || '' );
		body.append( 'post_id', widget.getAttribute( 'data-post-id' ) || '' );
		body.append( 'element_id', widget.getAttribute( 'data-element-id' ) || '' );
		body.append( 'term_id', stub.getAttribute( 'data-term-id' ) || '' );

		return requestHtml( settings.ajaxUrl, {
			method: 'POST',
			credentials: 'same-origin',
			headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
			body: body.toString()
		} );
	}

	/**
	 * Load a stub's term, preferring the cacheable address when the page offers one.
	 *
	 * @param {Element} stub Stub to fill.
	 * @return {Promise<string>} Markup.
	 */
	function requestTerm( stub ) {
		var widget = stub.closest( WIDGET_SELECTOR );
		var source = stub.getAttribute( 'data-src' );

		if ( ! widget || ! settings.ajaxUrl ) {
			return Promise.reject( new Error( 'Not configured' ) );
		}

		if ( ! source ) {
			return requestThroughAjax( stub, widget );
		}

		return requestHtml( source, { credentials: 'same-origin' } ).catch( function () {
			return requestThroughAjax( stub, widget );
		} );
	}

	function renderError( stub, retry ) {
		var paragraph = document.createElement( 'p' );
		var button = document.createElement( 'button' );

		paragraph.className = 'error-message';
		paragraph.textContent = text( 'error', 'Unable to load posts for this term.' ) + ' ';

		button.type = 'button';
		button.className = 'taxonomy-loop-retry';
		button.textContent = text( 'retry', 'Try again' );
		button.addEventListener( 'click', retry );

		paragraph.appendChild( button );
		stub.innerHTML = '';
		stub.appendChild( paragraph );
		stub.removeAttribute( 'aria-busy' );
		announce( stub, text( 'error', 'Unable to load posts for this term.' ) );
	}

	function renderLoading( stub, usesCards ) {
		stub.setAttribute( 'aria-busy', 'true' );

		if ( usesCards ) {
			addPlaceholders( stub );
			stylePlaceholders( stub.closest( WIDGET_SELECTOR ) );
			return;
		}

		var paragraph = document.createElement( 'p' );

		paragraph.className = 'taxonomy-loop-loading';
		paragraph.textContent = text( 'loading', 'Loading…' );
		stub.innerHTML = '';
		stub.appendChild( paragraph );
	}

	/**
	 * Watch one widget's stubs and load them as they come into view.
	 *
	 * @param {Element} widget Lazy widget.
	 */
	function initWidget( widget ) {
		var usesCards = 'cards' === widget.getAttribute( 'data-placeholder' );
		var visible = [];
		var loading = 0;
		var settling = 0;

		function forget( stub ) {
			visible = visible.filter( function ( other ) {
				return other !== stub;
			} );
		}

		function load( stub ) {
			loading++;
			forget( stub );
			observer.unobserve( stub );
			announce( stub, text( 'loadingTerm', 'Loading %s' ) );

			requestTerm( stub )
				.then( function ( html ) {
					stub.innerHTML = html;
					stub.removeAttribute( 'data-taxonomy-loop-stub' );
					stub.removeAttribute( 'aria-busy' );
					announce( stub, text( 'loadedTerm', '%s loaded' ) );
					initElements( stub );
				} )
				.catch( function () {
					renderError( stub, function () {
						renderLoading( stub, usesCards );
						// Keep keyboard focus here: the button it was on is gone.
						stub.setAttribute( 'tabindex', '-1' );
						stub.focus( { preventScroll: true } );
						load( stub );
					} );
				} )
				.then( function () {
					loading--;
					// Two frames: the observer has to report the new layout first, because a
					// loaded term can push the next one far out of view.
					window.requestAnimationFrame( function () {
						window.requestAnimationFrame( loadNext );
					} );
				} );
		}

		function loadNext() {
			// Placeholder cards load one term at a time; the plain text line keeps
			// loading everything in view, since its short stubs often sit together.
			while ( visible.length && ( ! usesCards || ! loading ) ) {
				load( usesCards ? nearest() : visible[ 0 ] );
			}
		}

		/**
		 * The visible stub closest to the middle of the screen.
		 *
		 * @return {Element} Stub to load next.
		 */
		function nearest() {
			var middle = window.innerHeight / 2;

			function distance( stub ) {
				var rect = stub.getBoundingClientRect();

				return Math.max( rect.top - middle, middle - rect.bottom, 0 );
			}

			return visible.reduce( function ( best, stub ) {
				return distance( stub ) < distance( best ) ? stub : best;
			} );
		}

		if ( usesCards ) {
			initPlaceholders( widget );
		}

		var observer = new IntersectionObserver(
			function ( entries ) {
				entries.forEach( function ( entry ) {
					forget( entry.target );

					if ( entry.isIntersecting ) {
						visible.push( entry.target );
					}
				} );

				window.clearTimeout( settling );
				settling = window.setTimeout( loadNext, usesCards ? SETTLE_DELAY : 0 );
			},
			{
				root: null,
				rootMargin: ROOT_MARGIN,
				threshold: 0
			}
		);

		Array.prototype.forEach.call( widget.querySelectorAll( STUB_SELECTOR ), function ( stub ) {
			observer.observe( stub );
		} );
	}

	function init() {
		Array.prototype.forEach.call( document.querySelectorAll( WIDGET_SELECTOR ), initWidget );
	}

	if ( 'loading' === document.readyState ) {
		document.addEventListener( 'DOMContentLoaded', init );
	} else {
		init();
	}
})();
