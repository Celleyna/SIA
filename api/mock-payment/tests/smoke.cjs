const assert=require('node:assert/strict');
const base=process.env.MOCK_WALLET_URL||'http://127.0.0.1:8765';
const cli=process.argv.includes('--cli');
const {spawnSync}=require('node:child_process');
const path=require('node:path');
const dataDir=path.join(__dirname,'.data',crypto.randomUUID());
async function req(path,token,body,expected=200,key=crypto.randomUUID()){
 if(cli){
  const result=spawnSync('php',[require('node:path').join(__dirname,'cli.php'),'/api/'+path,body===undefined?'GET':'POST',token||'',key],{input:body===undefined?'':JSON.stringify(body),encoding:'utf8',env:{...process.env,MOCK_WALLET_DATA:dataDir}});
  assert.equal(result.status,0,result.stderr);const data=JSON.parse(result.stdout);assert.equal(Number(result.stderr),expected,JSON.stringify(data));return data;
 }
 const r=await fetch(base+'/api/'+path,{method:body===undefined?'GET':'POST',headers:{...(token?{Authorization:'Bearer '+token}:{}),...(body===undefined?{}:{'Content-Type':'application/json','Idempotency-Key':key})},body:body===undefined?undefined:JSON.stringify(body)});
 const data=await r.json();assert.equal(r.status,expected,JSON.stringify(data));return data;
}
(async()=>{
 await req('health');await req('me',null,undefined,401);
 const a=await req('wallets',null,{name:'Test payer'},201),b=await req('wallets',null,{name:'Test merchant'},201),c=await req('wallets',null,{name:'Test outsider'},201);
 const key=crypto.randomUUID();
 const cash=await req('cash-in',a.token,{amount:500},200,key);
 assert.equal((await req('cash-in',a.token,{amount:500},200,key)).reference,cash.reference);
 await req('cash-in',a.token,{amount:501},409,key);
 await req('cash-in',a.token,{amount:-2},422);
 await req('transfers',a.token,{recipient:b.wallet.id,amount:600},409);
 await req('transfers',a.token,{recipient:a.wallet.id,amount:1},422);
 await req('transfers',a.token,{recipient:b.wallet.id,amount:50});
 const p=await req('requests',b.token,{amount:125});
 assert.equal((await req('requests/'+p.code,a.token)).merchant_name,'Test merchant');
 const payKey=crypto.randomUUID(),t=await req('payments',a.token,{code:p.code},200,payKey);
 assert.equal((await req('payments',a.token,{code:p.code},200,payKey)).reference,t.reference);
 await req('payments',a.token,{code:p.code},409);
 assert.equal((await req('me',a.token)).balance,325);
 assert.equal((await req('me',b.token)).balance,175);
 assert.equal((await req('transactions/'+t.reference,b.token)).status,'succeeded');
 await req('transactions/'+t.reference,c.token,undefined,404);
 const cancelled=await req('requests',b.token,{amount:10});
 await req('cancel',a.token,{code:cancelled.code},404);
 await req('cancel',b.token,{code:cancelled.code});
 await req('payments',a.token,{code:cancelled.code},409);
 assert.equal((await req('transactions',a.token)).length,3);
 const credentials={username:'DemoPayer_'+crypto.randomUUID().slice(0,8),password:'demo-test-password'};
 const linked=await req('accounts/link',a.token,credentials);
 assert.equal(linked.wallet.id,a.wallet.id);
 assert.equal((await req('me',linked.token)).balance,325);
 assert.equal((await req('transactions',linked.token)).length,3);
 await req('me',a.token,undefined,401);
 await req('accounts/login',null,{...credentials,password:'wrong-password'},401);
 await req('accounts/register',null,{name:'Duplicate',...credentials,username:credentials.username.toLowerCase()},409);
 const otherSession=await req('accounts/login',null,{...credentials,username:credentials.username.toUpperCase()});
 await req('accounts/logout',linked.token,{});
 await req('me',linked.token,undefined,401);
 assert.equal((await req('me',otherSession.token)).id,a.wallet.id);
 const account=await req('accounts/register',null,{...credentials,username:credentials.username+'_new',name:'New account'},201);
 assert.equal((await req('me',account.token)).balance,0);
 if(!cli)assert.equal((await fetch(base+'/data/wallet.json')).status,404);
 if(!cli)assert.equal((await fetch(base+'/')).status,200);
 console.log('PASS: account registration, sign-in, sign-out, existing wallet conversion, cash-in, idempotency, transfers, validation, QR payment, double-pay rejection, balances, receipt privacy, cancellation, and history. HTTP route tests run only without --cli.');
})().catch(e=>{console.error(e);process.exitCode=1});

