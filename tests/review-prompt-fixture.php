<?php
// Test fixtures for the local browser and ZIP upgrade checks.
if (PHP_SAPI !== 'cli' || !defined('AUTHOR_CHAT_SYNTHETIC_TESTS') || !AUTHOR_CHAT_SYNTHETIC_TESTS ||
    !defined('AUTHOR_CHAT_INTEGRATION_ALLOWED') || !AUTHOR_CHAT_INTEGRATION_ALLOWED || DB_HOST !== 'tests-mysql' ||
    !preg_match('~^http://localhost:(8909|8919|8929)(/|$)~', get_option('siteurl'))) {
    exit(2);
}

global $wpdb;
$admin = get_user_by('login', 'qa-admin');
$key = 'acppauthorchat_review_prompt_' . $admin->ID;
$command = $args[0] ?? '';
if ($command === 'legacy' || $command === 'updated') {
    require_once ABSPATH . 'wp-admin/includes/plugin.php';
    $version = get_plugin_data(WP_PLUGIN_DIR . '/author-chat/acppauthorchat-author-chat.php')['Version'];
    $expected = $command === 'legacy' ? '2.1.2' : '2.1.3';
    if ($version !== $expected || get_option($key) !== false || get_option('author_chat_db_version') !== '2.0') {
        throw new RuntimeException('Package version, schema version or initial review state is incorrect.');
    }
    if ($command === 'legacy') {
        wp_set_current_user($admin->ID);
        $room = acppauthorchat_create_room(bin2hex(random_bytes(16)));
        if (is_wp_error($room) || is_wp_error(acppauthorchat_store_message($room['chat_room_id'], "Review upgrade test 😀\nLegacy history"))) {
            throw new RuntimeException('Could not seed historical Author Chat data.');
        }
        update_option('author_chat_settings_interval', 6);
    }
    $snapshot = array();
    foreach (array('author_chat', 'author_chat_room_participants', 'author_chat_rooms') as $suffix) {
        $snapshot[$suffix] = $wpdb->get_results($wpdb->prepare('SELECT * FROM %i ORDER BY 1', $wpdb->prefix . $suffix), ARRAY_A);
    }
    $snapshot['interval'] = (int) get_option('author_chat_settings_interval');
    if ($command === 'legacy') {
        update_option('acpp_test_review_upgrade_snapshot', $snapshot, false);
    } elseif (get_option('acpp_test_review_upgrade_snapshot') !== $snapshot) {
        throw new RuntimeException('The ZIP upgrade changed chat data or settings.');
    }
    echo "PASS: {$version} package, chat data, schema and untouched review state.\n";
} elseif ($command === 'seed') {
    $visits = (int) ($args[1] ?? 0);
    $age = (int) ($args[2] ?? 0);
    if ($visits === 0) {
        delete_option($key);
    } else {
        update_option($key, (time() - $age) . ':' . $visits, false);
    }
    update_user_meta($admin->ID, 'locale', $args[3] ?? 'en_US');
} elseif ($command === 'state') {
    echo wp_json_encode(get_option($key));
} elseif ($command === 'secondary') {
    $user = get_user_by('login', 'qa-second');
    if (!$user) {
        $id = wp_insert_user(array('user_login' => 'qa-second', 'user_pass' => 'author-chat-test-only', 'user_email' => 'second@example.test', 'role' => 'administrator'));
        if (is_wp_error($id)) {
            throw new RuntimeException($id->get_error_message());
        }
        $user = get_user_by('id', $id);
    }
    $second_key = 'acppauthorchat_review_prompt_' . $user->ID;
    delete_option($second_key);
    if (($args[1] ?? '') === 'author') {
        $user->set_role('author');
        update_option($second_key, (time() - 8 * DAY_IN_SECONDS) . ':2', false);
    } else {
        $user->set_role('administrator');
    }
    echo $second_key;
} else {
    exit(2);
}
