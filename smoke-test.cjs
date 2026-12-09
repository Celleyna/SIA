const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
class E{constructor(t){this.tag=t;this.children=[];this.attrs={};this.handlers={};this.className=''}append(...a){this.children.push(...a)}replaceChildren(...a){this.children=a}setAttribute(k,v){this.attrs[k]=v;if(k==='hidden')this.hidden=true}addEventListener(k,v){this.handlers[k]=v}insertBefore(a,b){this.children.splice(this.children.indexOf(b),0,a)}focus(){}}
const root=new E('main');const context={document:{querySelector:()=>root,createElement:t=>new E(t)}};vm.createContext(context);vm.runInContext(fs.readFileSync(__dirname+'/app.js','utf8'),context);
const walk=(e)=>typeof e==='string'?[]:[e,...e.children.flatMap(walk)];
const buttons=()=>walk(root).filter(e=>e.tag==='button');
const click=label=>{
  const button=buttons().find(e=>e.attrs['aria-label']===label||e.children.join('')===label);
  assert(button,label);
  assert(!('disabled' in button.attrs),label);
  button.handlers.click();
};
for(const [role,pages] of Object.entries({
  Student:['New request','My requests','Payments'],
  Accounting:['Payments','Verify payments','Transaction history'],
  Registrar:['Document requests','Processing','Release','Exceptions'],
  Admin:['User management','Transaction monitoring','Announcements','Audit logs','Integration status'],
})){
  click(role);
  assert.equal(buttons().find(e=>e.children[0]==='Log in').attrs.disabled,'');
  click('Open interface preview');
  const drawer=()=>walk(root).find(e=>e.tag==='aside');
  assert.equal(drawer().hidden,true);
  click('Open menu');
  assert.equal(drawer().hidden,false);
  click('Close menu');
  assert.equal(drawer().hidden,true);
  for(const page of [...pages,'Dashboard']){
    click('Open menu');
    click(page);
    assert.equal(drawer().hidden,true);
    assert.equal(buttons().find(e=>e.children[0]===page).attrs['aria-current'],'page');
  }
  click('Open menu');
  click('Close preview');
  console.log(role+' navigation passed');
}
