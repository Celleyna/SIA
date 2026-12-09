<?php
$path=parse_url($_SERVER['REQUEST_URI'],PHP_URL_PATH);
if(str_starts_with($path,'/api/')){require __DIR__.'/public/api.php';return true;}
if(in_array($path,['/','/index.html','/app.js','/styles.css','/qr.js'],true))return false;
http_response_code(404);echo 'Not found';return true;
