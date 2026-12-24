<?php
/**
 * Cacheable GET address for lazily-rendered terms.
 *
 * @package Beenacle\ElementorTaxonomyLoop
 */

namespace Beenacle\ElementorTaxonomyLoop;

use WP_REST_Request;
use WP_REST_Server;

if ( ! defined( 'ABSPATH' ) ) {
	exit; // Exit if accessed directly.
}

/**
 * Serves the same markup as the AJAX endpoint at a plain address.
 *
 * Page caches never store admin-ajax POSTs, but most store a GET without a query
 * string, so everything the request needs sits in the path. The last segment is a
 * version that changes with the term's content: it only gives new content a new
 * address and is never trusted for anything else.
 */
final class Rest_Handler {

	/**
	 * REST namespace.
	 */
	const REST_NAMESPACE = 'elementor-taxonomy-loop/v1';

	/**
	 * Register the route.
	 *
	 * @return void
	 */
	public static function register_routes() {
		register_rest_route(
			self::REST_NAMESPACE,
			'/term/(?P<post_id>\d+)/(?P<element_id>[A-Za-z0-9_-]+)/(?P<term_id>\d+)/(?P<version>[a-f0-9]+)',
			array(
				'methods'             => WP_REST_Server::READABLE,
				'callback'            => array( __CLASS__, 'handle' ),
				// Public read-only content; Ajax_Handler::get_term_html() checks the document.
				'permission_callback' => '__return_true',
			)
		);
	}

	/**
	 * Address of one term's markup.
	 *
	 * @param int    $post_id    Document the widget belongs to.
	 * @param string $element_id Elementor element ID of the widget.
	 * @param int    $term_id    Term to render.
	 * @param string $version    Content version.
	 * @return string
	 */
	public static function get_url( $post_id, $element_id, $term_id, $version ) {
		return rest_url(
			sprintf( '%s/term/%d/%s/%d/%s', self::REST_NAMESPACE, $post_id, rawurlencode( $element_id ), $term_id, $version )
		);
	}

	/**
	 * Handle a request.
	 *
	 * @param WP_REST_Request $request Request.
	 * @return array<string,string>|\WP_Error
	 */
	public static function handle( WP_REST_Request $request ) {
		$html = Ajax_Handler::get_term_html(
			absint( $request['post_id'] ),
			(string) $request['element_id'],
			absint( $request['term_id'] )
		);

		return is_wp_error( $html ) ? $html : array( 'html' => $html );
	}
}
