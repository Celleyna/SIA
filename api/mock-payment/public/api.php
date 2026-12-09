<?php
declare(strict_types=1);
// Standalone simulation. All amounts are integer demo credits; never real currency.
require dirname(__DIR__).'/database/postgres.php';

class DemoWalletApiError extends RuntimeException {}

function fail(int $status, string $message): never {
    throw new DemoWalletApiError($message, $status);
}
function token(string $prefix): string { return $prefix . bin2hex(random_bytes(12)); }
function amount(mixed $n): int {
    if (!is_int($n) || $n < 1 || $n > 1000000) fail(422,'Amount must be 1–1,000,000 whole demo credits.');
    return $n;
}
function body(): array {
    static $raw=null;
    $raw??=(string)file_get_contents(PHP_SAPI==='cli'?'php://stdin':'php://input',false,null,0,16385);
    if (strlen($raw)>16384) fail(413,'Request too large.');
    $v=json_decode($raw,true);
    if (!is_array($v) || !str_starts_with(ltrim($raw),'{')) fail(400,'Expected JSON object.'); // arrays like [] are not objects
    return $v;
}
function db(callable $fn, ?array $scope=null, bool $write=true): mixed {
    if (demoWalletUsesPostgres()) return demoWalletPostgresTransaction($fn,$scope,$write);
    $path=getenv('MOCK_WALLET_DATA') ?: dirname(__DIR__).'/data';
    if (!is_dir($path) && !mkdir($path,0700,true) && !is_dir($path)) fail(500,'Storage unavailable.');
    $lock=fopen($path.'/wallet.lock','c');
    if (!$lock || !flock($lock,LOCK_EX)) fail(500,'Storage unavailable.');
    try {
        $file=$path.'/wallet.json';
        $state=is_file($file)?json_decode(file_get_contents($file),true,512,JSON_THROW_ON_ERROR):['wallets'=>[],'transactions'=>[],'requests'=>[],'keys'=>[]];
        $before=$state;
        $result=$fn($state);
        if ($state!==$before) {
            $temp=tempnam($path,'wallet-');
            if (!$temp || file_put_contents($temp,json_encode($state,JSON_THROW_ON_ERROR))===false || !rename($temp,$file)) throw new RuntimeException('Storage write failed.');
        }
        return $result;
    } finally { flock($lock,LOCK_UN); fclose($lock); }
}
require dirname(__DIR__).'/accounts.php';

function auth(array $s): string {
    $h=$_SERVER['HTTP_AUTHORIZATION']??'';
    $sessionKey=accountSessionKey($h);
    if ($sessionKey!==null) {
        $session=$s['sessions'][$sessionKey]??null;
        if ($session && $session['expires']>time()) return $session['wallet'];
        fail(401,'Session expired. Sign in again.');
    }
    if (!preg_match('/^Bearer (demo_[a-f0-9]{24})$/D',$h,$m)) fail(401,'Demo wallet token required.');
    $hash=hash('sha256',$m[1]);
    foreach($s['wallets'] as $id=>$w) if(isset($w['hash'])&&hash_equals($w['hash'],$hash)) return $id;
    fail(401,'Invalid demo wallet token.');
}
function wallet(array $w): array { unset($w['hash']); return $w; }
function txn(array &$s,string $kind,string $from,string $to,int $n,?string $request=null): array {
    $id=token('sim_');
    $t=['reference'=>$id,'type'=>$kind,'from'=>$from,'to'=>$to,'amount'=>$n,'unit'=>'DEMO_CREDITS','status'=>'succeeded','request'=>$request,'created_at'=>gmdate('c'),'simulation'=>true];
    $s['transactions'][$id]=$t; return $t;
}
function idempotent(array &$s,string $id,array $payload,callable $action): array {
    $key=$_SERVER['HTTP_IDEMPOTENCY_KEY']??'';
    if (!preg_match('/^[A-Za-z0-9_-]{8,100}$/D',$key)) fail(422,'Idempotency-Key header required (8–100 characters).');
    $key=$id.':'.$key; $digest=hash('sha256',json_encode($payload,JSON_THROW_ON_ERROR));
    if(isset($s['keys'][$key])) {
        if($s['keys'][$key]['digest']!==$digest) fail(409,'Idempotency key reused with different input.');
        return $s['keys'][$key]['result'];
    }
    $result=$action(); $s['keys'][$key]=['digest'=>$digest,'result'=>$result]; return $result;
}
function transfer(array &$s,string $from,string $to,int $n,?string $request=null): array {
    if($from===$to || !isset($s['wallets'][$to])) fail(422,'Choose a different existing demo wallet.');
    if($s['wallets'][$from]['balance']<$n) fail(409,'Insufficient demo credits.');
    if($s['wallets'][$to]['balance']>1000000000-$n) fail(409,'Recipient credit limit reached.');
    $s['wallets'][$from]['balance']-=$n; $s['wallets'][$to]['balance']+=$n;
    return txn($s,$request?'payment':'transfer',$from,$to,$n,$request);
}
/** Which ledger rows can this call touch? Lets the PostgreSQL store load a few rows instead of the whole ledger. */
function walletScope(string $method,string $route): array {
    $scope=[];
    $h=$_SERVER['HTTP_AUTHORIZATION']??'';
    if (($sessionKey=accountSessionKey($h))!==null) $scope['session']=$sessionKey;
    elseif (preg_match('/^Bearer (demo_[a-f0-9]{24})$/D',$h,$m)) $scope['legacy_hash']=hash('sha256',$m[1]);
    $key=$_SERVER['HTTP_IDEMPOTENCY_KEY']??'';
    if (preg_match('/^[A-Za-z0-9_-]{8,100}$/D',$key)) $scope['idem']=$key;
    try { $input=$method==='POST'?body():[]; } catch (DemoWalletApiError) { $input=[]; } // the handler reports bad input
    if ($method==='POST' && str_starts_with($route,'api/accounts/')) {
        $name=$input['username']??null;
        if (is_string($name)) $scope['account']='user:'.strtolower($name);
    } elseif ($method==='GET') {
        if ($route==='api/transactions') $scope['list_transactions']=true;
        elseif ($route==='api/requests') $scope['list_requests']=true;
        elseif (preg_match('#^api/transactions/(sim_[a-f0-9]{24})$#D',$route,$m)) $scope['transaction']=$m[1];
        elseif (preg_match('#^api/requests/(qr_[a-f0-9]{24})$#D',$route,$m)) $scope['request']=$m[1];
    } elseif ($method==='POST') {
        if ($route==='api/transfers' && is_string($input['recipient']??null)) $scope['wallets']=[$input['recipient']];
        if (in_array($route,['api/payments','api/cancel'],true) && is_string($input['code']??null)) $scope['request']=$input['code'];
    }
    return $scope;
}
header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');
$method=$_SERVER['REQUEST_METHOD']; $route=trim(parse_url($_SERVER['REQUEST_URI'],PHP_URL_PATH),'/');
try {
if ($route==='api/health' && $method==='GET') {
    if (demoWalletUsesPostgres()) demoWalletPostgres()->query('SELECT 1 FROM demowallet.wallets LIMIT 1');
    echo json_encode(['status'=>'ok','simulation'=>true,'storage'=>demoWalletUsesPostgres()?'postgresql':'json']);
    exit;
}
$result=db(function(array &$s) use($method,$route){
    if ($method==='POST' && str_starts_with($route,'api/accounts/')) {
        return accountAction($s, $route);
    }
    if($route==='api/wallets' && $method==='POST'){
        $b=body(); $name=$b['name']??null;
        if(!is_string($name)||strlen(trim($name))<1||strlen($name)>80) fail(422,'Enter a demo display name (1–80 bytes).');
        $id=token('w_'); $t=token('demo_');
        $s['wallets'][$id]=['id'=>$id,'name'=>trim($name),'balance'=>0,'hash'=>hash('sha256',$t)];
        http_response_code(201); return ['wallet'=>wallet($s['wallets'][$id]),'token'=>$t];
    }
    $id=auth($s);
    if($route==='api/me' && $method==='GET')return wallet($s['wallets'][$id]);
    if($route==='api/transactions' && $method==='GET')return array_values(array_reverse(array_filter($s['transactions'],fn($t)=>$t['from']===$id||$t['to']===$id)));
    if(preg_match('#^api/transactions/(sim_[a-f0-9]{24})$#D',$route,$m)&&$method==='GET'){
        $t=$s['transactions'][$m[1]]??null;
        if(!$t||($t['from']!==$id&&$t['to']!==$id)) fail(404,'Receipt not found.'); return $t;
    }
    if($route==='api/requests' && $method==='GET')return array_values(array_reverse(array_filter($s['requests'],fn($r)=>$r['merchant']===$id)));
    if(preg_match('#^api/requests/(qr_[a-f0-9]{24})$#D',$route,$m)&&$method==='GET'){
        $r=$s['requests'][$m[1]]??null;if(!$r)fail(404,'Request not found.');
        return $r+['merchant_name'=>$s['wallets'][$r['merchant']]['name']];
    }
    if($method!=='POST')fail(404,'Endpoint not found.');
    $b=body();
    return idempotent($s,$id,['route'=>$route,'body'=>$b],function()use(&$s,$id,$route,$b){
        switch($route){
        case 'api/cash-in':
            $n=amount($b['amount']??null);
            if($s['wallets'][$id]['balance']>1000000000-$n)fail(409,'Wallet credit limit reached.');
            $s['wallets'][$id]['balance']+=$n; return txn($s,'cash_in','DEMO_FAUCET',$id,$n);
        case 'api/transfers':
            $to=$b['recipient']??null;if(!is_string($to))fail(422,'Recipient wallet ID required.');
            return transfer($s,$id,$to,amount($b['amount']??null));
        case 'api/requests':
            $n=amount($b['amount']??null);$code=token('qr_');
            return $s['requests'][$code]=['code'=>$code,'merchant'=>$id,'amount'=>$n,'status'=>'pending','created_at'=>gmdate('c'),'simulation'=>true];
        case 'api/payments':
            $code=$b['code']??null;if(!is_string($code)||!isset($s['requests'][$code]))fail(404,'Payment request not found.');
            $r=$s['requests'][$code];if($r['status']!=='pending')fail(409,'Request already paid or cancelled.');
            $t=transfer($s,$id,$r['merchant'],$r['amount'],$code);
            $s['requests'][$code]['status']='paid';$s['requests'][$code]['reference']=$t['reference'];return $t;
        case 'api/cancel':
            $code=$b['code']??null;if(!is_string($code)||!isset($s['requests'][$code])||$s['requests'][$code]['merchant']!==$id)fail(404,'Request not found.');
            if($s['requests'][$code]['status']!=='pending')fail(409,'Request is not pending.');
            $s['requests'][$code]['status']='cancelled';return $s['requests'][$code];
        default: fail(404,'Endpoint not found.');
        }
    });
}, demoWalletUsesPostgres()?walletScope($method,$route):null, $method!=='GET');
echo json_encode($result,JSON_THROW_ON_ERROR);
} catch (DemoWalletApiError $error) {
    http_response_code($error->getCode());
    echo json_encode(['error'=>$error->getMessage()]);
} catch (DemoWalletUnavailable $error) {
    error_log($error->getMessage().' '.($error->getPrevious()?->getMessage()??''));
    header('Retry-After: 2');
    http_response_code(503);
    echo json_encode(['error'=>'DemoWallet is busy or temporarily unavailable. Please try again in a moment.']);
} catch (Throwable $error) {
    error_log($error->getMessage());
    http_response_code(500);
    echo json_encode(['error'=>'Simulation storage error.']);
}

