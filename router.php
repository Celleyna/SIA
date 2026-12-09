<?php
declare(strict_types=1);

$path = parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH);
if (str_starts_with($path, '/api/campact/')) {
    require __DIR__ . '/backend/api.php';
    return true;
}
if (in_array($path, [
    '/', '/index.html', '/app.js', '/campact-live.js', '/styles.css',
    '/assets/campact-logo.png', '/assets/campact-menu.svg',
    '/assets/pup-san-pedro-campus.jpg', '/assets/pup-san-pedro-seal.webp',
], true)) {
    return false;
}
http_response_code(404);
echo 'Not found';
return true;
