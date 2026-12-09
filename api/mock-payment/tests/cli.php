<?php
// CLI-only bridge for isolated tests where HTTP networking is unavailable.
if (PHP_SAPI !== 'cli') exit(1);
$_SERVER['REQUEST_URI']=$argv[1];
$_SERVER['REQUEST_METHOD']=$argv[2];
$_SERVER['HTTP_AUTHORIZATION']=$argv[3]?'Bearer '.$argv[3]:'';
$_SERVER['HTTP_IDEMPOTENCY_KEY']=$argv[4];
register_shutdown_function(function(){fwrite(STDERR,(string)(http_response_code()?:200));});
require __DIR__.'/../public/api.php';
