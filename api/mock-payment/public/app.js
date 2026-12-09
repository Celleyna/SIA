'use strict';
const $=id=>document.getElementById(id);let token=sessionStorage.getItem('demo-wallet-token')||'', me=null, pending=null;
const format=n=>Number(n).toLocaleString('en-US')+' DC';
function status(message,error=false){const target=$('dashboard').hidden?$('onboard-status'):$('status');target.textContent=message;if(target.id==='status')target.className=error?'error':''}
// Every call has a 15 s deadline. State changes carry an Idempotency-Key, so a timed-out one is safe to retry
// with the SAME key (generated once per user action by the caller); reads are retried once automatically.
async function api(path,body,key){const headers={Accept:'application/json'};if(token)headers.Authorization='Bearer '+token;const writing=body!==undefined;if(writing){headers['Content-Type']='application/json';headers['Idempotency-Key']=key||crypto.randomUUID()}
 for(let attempt=0;;attempt++){const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),15000);
  try{const r=await fetch('/api/'+path,{method:writing?'POST':'GET',headers,body:writing?JSON.stringify(body):undefined,signal:controller.signal});
   const data=await r.json().catch(()=>({}));
   if(!r.ok){if(attempt===0&&(!writing||headers['Idempotency-Key'])&&[502,503,504].includes(r.status)){await new Promise(done=>setTimeout(done,600));continue}throw Object.assign(Error(data.error||'Request failed'),{status:r.status})}
   return data}
  catch(error){if(error.status)throw error;if(attempt===0){await new Promise(done=>setTimeout(done,600));continue}
   throw Object.assign(Error(error.name==='AbortError'?'DemoWallet is taking too long to respond. Please try again.':'Could not reach DemoWallet. Check your connection and try again.'),{status:0})}
  finally{clearTimeout(timer)}}}
function safe(fn,onError=err=>status(err.message,true)){return async e=>{if(e)e.preventDefault();try{await fn(e)}catch(err){onError(err)}}}
function form(id,fn,onError){$(id).addEventListener('submit',safe(async e=>{const f=e.currentTarget,b=f.querySelector('button');b.disabled=true;try{await fn(Object.fromEntries(new FormData(f)))}finally{b.disabled=false}},onError))}
function clearLogin(){token='';sessionStorage.removeItem('demo-wallet-token')}
function login(t){token=t;sessionStorage.setItem('demo-wallet-token',t);return refresh()}
function showReceipt(t){$('receipt-text').textContent='SIMULATION ONLY\nReference: '+t.reference+'\nType: '+t.type+'\nAmount: '+format(t.amount)+'\nStatus: '+t.status+'\nDate: '+t.created_at+'\nFrom: '+t.from+'\nTo: '+t.to;$('receipt').showModal()}
function entry(container,title,subtitle,button,handler){const el=document.createElement('div');el.className='entry';const info=document.createElement('div');const strong=document.createElement('strong');strong.textContent=title;const small=document.createElement('small');small.textContent=subtitle;info.append(strong,small);el.append(info);if(button){const b=document.createElement('button');b.textContent=button;b.onclick=safe(handler);el.append(b)}container.append(el)}
async function refresh(){me=await api('me');$('onboard').hidden=true;$('dashboard').hidden=false;$('name').textContent=me.name;$('balance').textContent=format(me.balance);$('wallet-id').value=me.id;
 const legacy=token.startsWith('demo_');$('legacy-access').hidden=!legacy;$('token').value=legacy?token:'';
 const [tx,req]=await Promise.all([api('transactions'),api('requests')]);$('history').replaceChildren();$('requests').replaceChildren();
 if(!tx.length)$('history').textContent='No transactions yet.';for(const t of tx)entry($('history'),(t.to===me.id?'+':'−')+format(t.amount),t.type+' · '+new Date(t.created_at).toLocaleString(),'Receipt',()=>showReceipt(t));
 if(!req.length)$('requests').textContent='No requests yet.';for(const r of req){entry($('requests'),format(r.amount),r.status+' · '+r.code,r.status==='pending'?'Show QR':null,()=>{panel('receive');showQR(r)});if(r.status==='pending')entry($('requests'),'Cancel this request',r.code,'Cancel',()=>review('Cancel request','This code will no longer be payable.',()=>api('cancel',{code:r.code})))}
}
function panel(id){document.querySelectorAll('nav button').forEach(b=>{b.classList.toggle('active',b.dataset.panel===id);$(b.dataset.panel).hidden=b.dataset.panel!==id})}
document.querySelectorAll('nav button').forEach(b=>b.onclick=()=>panel(b.dataset.panel));panel('fund');
function showQR(r){const box=$('qr-result');box.replaceChildren();const p=document.createElement('p');p.textContent=format(r.amount)+' · Simulation only';const field=document.createElement('input');field.readOnly=true;field.value=r.code;field.setAttribute('aria-label','Payment code');const qr=document.createElement('div');qr.innerHTML=qrSvg(r.code);const button=document.createElement('button');button.textContent='Copy payment code';button.onclick=safe(()=>navigator.clipboard.writeText(r.code));box.append(p,qr,field,button)}
const reviewDialog = $('review');
const reviewError = $('review-error');
const confirmButton = $('confirm');
const dismissButton = $('dismiss');

function review(title, description, action) {
  $('review-title').textContent = title;
  $('review-text').textContent = description;
  reviewError.textContent = '';
  pending = action;
  reviewDialog.showModal();
}

confirmButton.onclick = safe(async () => {
  confirmButton.disabled = true;
  dismissButton.disabled = true;
  reviewError.textContent = '';

  let result;
  try {
    result = await pending();
    reviewDialog.close();
  } catch (error) {
    reviewError.textContent = error.message;
    return;
  } finally {
    confirmButton.disabled = false;
    dismissButton.disabled = false;
  }

  await refresh();
  status('Simulation completed.');
  if (result.reference) showReceipt(result);
});

reviewDialog.addEventListener('cancel', event => {
  if (confirmButton.disabled) event.preventDefault();
});
$('dismiss').onclick=()=>$('review').close();$('close-receipt').onclick=()=>$('receipt').close();
form('create', async input => {
  const account = await api('accounts/register', input);
  $('create').reset();
  await login(account.token);
  status('Demo account created.');
});
form('sign-in', async input => {
  const account = await api('accounts/login', input);
  $('sign-in').reset();
  await login(account.token);
  status('Signed in.');
});
form('restore', async input => {
  try {
    await login(input.token.trim());
    $('restore').reset();
    status('Wallet opened.');
  } catch (error) {
    if (error.status === 401) clearLogin();
    throw error;
  }
});
form('link-account', async input => {
  $('link-status').textContent = '';
  const account = await api('accounts/link', input);
  $('link-account').reset();
  await login(account.token);
  status('You can now sign in with your username and password.');
}, error => { $('link-status').textContent = error.message; });
form('cash',async b=>{const amount=Number(b.amount),key=crypto.randomUUID();review('Add demo credits',format(amount),()=>api('cash-in',{amount},key))});
form('transfer',async b=>{const amount=Number(b.amount),recipient=b.recipient.trim(),key=crypto.randomUUID();review('Review transfer',format(amount)+' to '+recipient,()=>api('transfers',{amount,recipient},key))});
form('request',async b=>{const r=await api('requests',{amount:Number(b.amount)});showQR(r);await refresh();status('Payment request generated.')});
async function lookup(code){const r=await api('requests/'+encodeURIComponent(code.trim()));if(r.status!=='pending')throw Error('Request is '+r.status);const key=crypto.randomUUID();review('Review demo payment',format(r.amount)+' to '+r.merchant_name,()=>api('payments',{code:r.code},key))}
form('lookup',async b=>lookup(b.code));
$('scan').onchange=safe(async()=>{if(!('BarcodeDetector' in window))throw Error('QR image scanning is not supported in this browser. Paste the payment code instead.');const file=$('scan').files[0];if(!file)return;const bitmap=await createImageBitmap(file);try{const codes=await new BarcodeDetector({formats:['qr_code']}).detect(bitmap);if(!codes.length)throw Error('No QR code found.');await lookup(codes[0].rawValue)}finally{bitmap.close()}});
$('logout').onclick = safe(async () => {
  $('logout').disabled = true;
  try {
    if (token.startsWith('session_')) await api('accounts/logout', {});
    clearLogin();
    location.reload();
  } finally {
    $('logout').disabled = false;
  }
});
$('copy-id').onclick=safe(async()=>{await navigator.clipboard.writeText(me.id);status('Wallet ID copied.')});$('reveal').onclick=()=>{$('token').type=$('token').type==='password'?'text':'password'};
if(token)refresh().catch(error=>{if(error.status===401)clearLogin();status(error.message,true)});
