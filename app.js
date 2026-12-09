'use strict';
const root=document.querySelector('#app');
const roles={
 Student:{title:"Student's Request",subtitle:"Monitor your submitted requests, payments, and updates",stats:['Active requests','Awaiting payment','Ready for pickup'],pages:['Dashboard','New request','My requests','Payments']},
 Accounting:{title:'Accounting Office',subtitle:'Monitor payments and issue official receipts',stats:['Pending verification','Verified today','Needs reconciliation'],pages:['Dashboard','Payments','Verify payments','Transaction history']},
 Registrar:{title:'Registrar Office',subtitle:'Process document requests and release documents',stats:['New requests','Awaiting payment verification','In processing','Ready for release'],pages:['Dashboard','Document requests','Processing','Release','Exceptions']},
 Admin:{title:'Administration',subtitle:'Monitor users, transactions, and system activity',stats:['Active users','Requests this month','Payments recorded','Flagged events'],pages:['Dashboard','User management','Transaction monitoring','Announcements','Audit logs','Integration status']}
};
let role=null,page='Dashboard';
function element(tag,props={},...children){const el=document.createElement(tag);for(const [key,value] of Object.entries(props)){if(key==='class')el.className=value;else if(key.startsWith('on'))el.addEventListener(key.slice(2),value);else if(value!==false)el.setAttribute(key,value===true?'':value)}el.append(...children);return el}
const b=(label,fn,cls='',disabled=false)=>element('button',{type:'button',class:cls,onclick:fn,disabled},label);
const brand=(variant='')=>element('div',{class:variant?'brand '+variant:'brand'},element('img',{
 src:'assets/campact-logo.png',alt:'CAMPACT · PUP San Pedro Campus',width:564,height:376
}));
const notice=()=>element('div',{class:'notice',role:'status'},'Frontend preview only. Backend connectivity is pending; no records are loaded or saved.');
function accessScreen(screen, card) {
  root.replaceChildren(element('section', {class: 'welcome ' + screen}, brand('access-brand'), card));
}
function welcome() {
  const connected = typeof campactConnection !== 'undefined' && campactConnection.ready;
  const choose = selected => connected ? showLiveLogin(selected) : login(selected);
  accessScreen('role-picker', element('div', {class: 'login-card'},
    element('img', {class: 'campus-seal', src: 'assets/pup-san-pedro-seal.webp', alt: 'PUP San Pedro Campus seal', width: 240, height: 240}),
    element('h1', {}, 'Welcome!'), element('p', {}, 'Please select your role.'),
    element('div', {class: 'roles'}, ...Object.keys(roles).map(selected => b(selected, () => choose(selected)))),
    element('small', {class: 'access-note'}, connected ? 'For demo only' : 'For design preview only')));
}
function signInCard(selected, ...children) {
  const description = selected === 'Student' ? 'Enter your student number and password.' : 'Enter your employee ID and password.';
  accessScreen('sign-in-screen', element('div', {class: 'login-card'},
    element('div', {class: 'sign-in-controls'}, element('span', {class: 'sign-in-role'}, selected),
      b('← Back', welcome, 'secondary')),
    element('h1', {}, 'Log in'), element('p', {}, description), ...children));
}
function login(r){const form=element('form',{class:'form'});form.append(element('label',{},r==='Student'?'Student number':'Employee ID',element('input',{disabled:true,autocomplete:'off',placeholder:'Backend unavailable'})),element('label',{},'Password',element('input',{type:'password',disabled:true,autocomplete:'off'})),b('Log in',()=>{},'',true),b('Forgot password',()=>{},'secondary',true),b('Open interface preview',()=>{role=r;page='Dashboard';render()},'secondary'));signInCard(r,notice(),form)}
function panel(title,...children){return element('section',{class:'panel'},element('h2',{},title),...children)}
function empty(label){return element('div',{class:'empty'},label||'No data available until backend integration.')}
function dashboardStats(labels, values = []) {
  return element('div', {class: 'stats'}, ...labels.map((label, index) =>
    element('div', {class: 'stat'}, element('span', {}, label), element('strong', {}, String(values[index] ?? '—')))));
}
function dashboardShell({config, page, identity, navigate, exit, content, subtitle}) {
  const navigationId = 'campact-navigation';
  const toggle = element('button', {type: 'button', class: 'menu-toggle', 'aria-label': 'Open menu',
    'aria-expanded': 'false', 'aria-controls': navigationId}, element('img', {src: 'assets/campact-menu.svg', width: 36, height: 36, alt: ''}));
  const close = b('Close menu', () => setMenu(false), 'secondary');
  const nav = element('nav', {'aria-label': 'Main navigation'},
    ...config.pages.map(label => element('button', {type: 'button', onclick: () => navigate(label),
      class: label === page ? 'active' : '', 'aria-current': label === page ? 'page' : false}, label)));
  const aside = element('aside', {hidden: true, id: navigationId, onkeydown: event => {
    if (event.key === 'Escape') setMenu(false);
  }}, brand(), element('div', {}, identity), close, nav, exit);
  const backdrop = element('div', {class: 'menu-backdrop', hidden: true, onclick: () => setMenu(false)});
  function setMenu(open) {
    aside.hidden = backdrop.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
    (open ? close : toggle).focus();
  }
  toggle.addEventListener('click', () => setMenu(aside.hidden));
  const header = element('header', {class: 'role-header'}, toggle,
    element('h1', {}, page === 'Dashboard' ? config.title : page));
  if (subtitle) header.append(element('p', {}, subtitle));
  root.replaceChildren(element('div', {class: 'shell'}, header, content, backdrop, aside));
}
function navigate(p){page=p;render()}
function render(){const config=roles[role];const content=element('div',{class:'content'},notice());if(page==='Dashboard'){content.append(dashboardStats(config.stats));const title={Student:'My recent requests',Accounting:'Payments',Registrar:'Needs action',Admin:'Requests by status'}[role];content.append(panel(title,empty()),panel(role==='Admin'?'Integration status':'Announcements',empty('Pending backend data.')))}else if(page==='New request'){content.append(panel('Request a document',element('div',{class:'form'},element('label',{},'Document type',element('select',{disabled:true},element('option',{},'Awaiting document catalog'))),element('label',{},'Purpose',element('textarea',{disabled:true,rows:3})),b('Submit request',()=>{},'',true))))}else if(page==='Payments'&&role==='Student'){content.append(panel('Pay now',element('p',{class:'muted'},'Payment methods will be enabled when the backend supports them.'),element('label',{},'Payment method',element('select',{disabled:true},element('option',{},'Select payment method'))),element('div',{class:'actions'},b('Pay now',()=>{},'',true),b('Cancel',()=>navigate('Dashboard'),'secondary'))))}else if(page==='Processing'){content.append(panel('Processing checklist',...['Records verified','Clearance confirmed','Document printed and signed'].map(t=>element('label',{},t,element('input',{type:'checkbox',disabled:true}))),b('Mark ready for release',()=>{},'',true)))}else{content.append(panel(page,empty(),element('p',{class:'muted'},'Actions remain disabled until their backend contracts are available.')))}
 dashboardShell({config,page,identity:role+' portal',navigate,exit:b('Close preview',()=>{role=null;welcome()},'secondary'),content,subtitle:config.subtitle});
}
welcome();
