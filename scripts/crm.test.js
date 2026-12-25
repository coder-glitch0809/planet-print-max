const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
test('daily CRM totals separate arrival from sale and exclude incomplete prices', () => {
  const source = require('node:fs').readFileSync(require.resolve('../app.js'),'utf8');
  const elements = {crmDayMode:{value:'receivedDate'},crmTotals:{},crmDayNote:{}};
  const report = require('node:vm').runInNewContext(source.slice(source.indexOf('const crmSum ='),source.indexOf('function crmChangeDay'))+'\ncrmDailyReport',{crmEl:key=>elements[key]});
  const leads=[
    {id:1,receivedDate:'2026-12-21',saleDate:'2026-12-23',status:'Sotuv',costPrice:1000000,salePrice:1500000,profit:500000},
    {id:2,receivedDate:'2026-12-23',status:'Yangi'},
    {id:3,receivedDate:'2026-12-22',saleDate:'2026-12-23',status:'Sotuv',costPrice:2000000,profit:null}
  ];
  assert.deepEqual(report(leads,'2026-12-23').map(l=>l.id),[2]);
  assert.match(elements.crmTotals.innerHTML.replace(/\s/g,''),/Foyda<strong>500000/);
  assert.match(elements.crmDayNote.textContent,/1 ta sotuv/);
  elements.crmDayMode.value='saleDate';
  assert.deepEqual(report(leads,'2026-12-23').map(l=>l.id),[1,3]);
  assert.equal(report(leads,'2026-12-21').length,0);
});
test('CRM permissions, lead updates and webhook rejection', async t => {
 const app = express(); app.use(express.json());
 const messages = [];
 const crm = require('../crm')(app, { authRequired: (req,res,next) => { req.user = {role:'admin'}; next(); }, canAccess: req => req.headers.authorization === 'allowed', getDb: () => null, memoryAllowed: true,
 getEmployees: async () => [{id:'staff1',name:'Vali',telegramConnected:true}], sendReminder: async (id,text) => messages.push({id,text}) });
 const server = app.listen(0,'127.0.0.1'); await new Promise(r => server.once('listening',r)); t.after(() => new Promise(r => server.close(r)));
 const request = async (path,method='GET',body,auth='allowed') => { const r = await fetch(`http://127.0.0.1:${server.address().port}/api/crm${path}`,{method,headers:{authorization:auth,'Content-Type':'application/json'},body:body ? JSON.stringify(body):undefined}); return {status:r.status,body:await r.json().catch(()=>null)}; };
 assert.equal((await request('','GET',null,'denied')).status,403);
 assert.equal((await request('/leads','POST',{})).status,400);
 const created = await request('/leads','POST',{name:'Ali',source:'Target',notes:'Banner',phone:'+998901234567'}); assert.equal(created.status,201);
 assert.equal((await request('/leads/'+created.body.id,'PATCH',{status:'Bog‘lanildi',notes:'Qo‘ng‘iroq qilindi',owner:'Vali'})).status,200);
 const data = (await request('')).body; assert.equal(data.leads.length,1); assert.equal(data.leads[0].owner,'Vali');
 assert.equal((await request('/leads/'+created.body.id,'PATCH',{status:'invalid'})).status,400);
 assert.equal(data.leads[0].source,'Target');
 assert.equal((await request('/meta/webhook')).status,403);
 assert.equal((await request('/channel')).status,403);
 const missing = await request('/check','POST');
 assert.equal(missing.status,400);
 assert.match(missing.body.error,/META_/);
 const pulse = await request('/pulse'); assert.equal(pulse.status,200); assert.ok(pulse.body.at);
 const sync = await request('/sync','POST'); assert.equal(sync.status,200); assert.equal(sync.body.configured,false);
 assert.equal((await request('/leads/'+created.body.id,'PATCH',{status:'Yangi',followUpDate:'2026-02-30',ownerId:'staff1'})).status,400);
 assert.equal((await request('/leads/'+created.body.id,'PATCH',{status:'Yangi',followUpDate:'2020-01-01',ownerId:'missing'})).status,400);
 assert.equal((await request('/leads/'+created.body.id,'PATCH',{status:'Yangi',followUpDate:'2020-01-01',ownerId:'staff1'})).status,200);
 assert.equal((await crm.sendReminders()).sent,1);
 assert.equal(messages[0].id,'staff1'); assert.match(messages[0].text,/Ali/);
 assert.equal((await crm.sendReminders()).sent,0);
 await request('/leads/'+created.body.id,'PATCH',{status:'Yangi',followUpDate:'2020-01-02',ownerId:'staff1',followUpDone:true});
 assert.equal((await crm.sendReminders()).sent,0);
 await request('/leads/'+created.body.id,'PATCH',{status:'Yangi',followUpDate:'2999-01-01',ownerId:'staff1',followUpDone:false});
 assert.equal((await crm.sendReminders()).sent,0);
 const edit=body=>request('/leads/'+created.body.id,'PATCH',body);
 const read=async()=> (await request('')).body.leads[0];
 assert.equal((await edit({status:'Sotuv',costPrice:'1.000.000',salePrice:'1 500 000'})).status,200);
 const sold=await read();
 assert.equal(sold.profit,500000);
 assert.equal(sold.saleDate,data.today);
 assert.equal(sold.receivedDate,data.today);
 assert.equal((await edit({saleDate:'2026-02-30'})).status,400);
 assert.equal((await edit({salePrice:'12.34'})).status,400);
 await edit({salePrice:0});
 assert.equal((await read()).profit,-1000000);
 await edit({costPrice:''});
 assert.equal((await read()).profit,null);
 await edit({status:'Kutishda'});
 assert.equal((await read()).saleDate,'');
});

test('channel settings are encrypted, redacted and preserved on blank secret updates', async t => {
 let stored;
 const db = { collection: () => ({ doc: () => ({ get: async () => ({exists:!!stored,data:()=>stored}), set: async value => { stored = value; } }) }) };
 const app = express(); app.use(express.json());
 require('../crm')(app,{authRequired:(req,res,next)=>{req.user={role:'super_admin'};next();},canAccess:()=>true,getDb:()=>db,encryptionSecret:'isolated-channel-test-key'});
 const server = app.listen(0,'127.0.0.1'); await new Promise(r=>server.once('listening',r)); t.after(()=>new Promise(r=>server.close(r)));
 const request = async (method,body) => { const response = await fetch(`http://127.0.0.1:${server.address().port}/api/crm/channel`,{method,headers:{'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined}); return {status:response.status,body:await response.json()}; };
 const values={META_APP_ID:'123',META_PAGE_ID:'456',META_GRAPH_VERSION:'v27.0',META_APP_SECRET:'private-app-secret',META_PAGE_TOKEN:'private-page-token',META_VERIFY_TOKEN:'private-verify-token'};
 assert.equal((await request('PUT',values)).status,200);
 assert.ok(!JSON.stringify(stored).includes('private-'));
 const read = await request('GET'); assert.equal(read.body.secrets.META_PAGE_TOKEN,true); assert.ok(!JSON.stringify(read.body).includes('private-'));
 assert.equal((await request('PUT',{META_PAGE_TOKEN:'',META_PAGE_ID:'789'})).status,200);
 assert.equal((await request('GET')).body.values.META_PAGE_ID,'789');
 assert.equal((await request('GET')).body.secrets.META_PAGE_TOKEN,true);
});

test('three-field Meta setup discovers the page and keeps the verification token private and stable', async t=>{
  const app=express(), http=fetch;
  app.use(express.json());
  let stored;
  const db={collection:()=>({doc:()=>({get:async()=>({exists:!!stored,data:()=>stored}),set:async value=>{stored=value;}})})};
  require('../crm')(app,{authRequired:(req,res,next)=>{req.user={role:req.get('role')};next();},canAccess:()=>true,getDb:()=>db,encryptionSecret:'test'});
  const server=app.listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>server.close());
  const api=(path,method,body,role='super_admin')=>http('http://127.0.0.1:'+server.address().port+'/api/crm/'+path,{
    method,headers:{role,'Content-Type':'application/json'},body:JSON.stringify(body)});
  t.mock.method(global,'fetch',async(url,options)=>{
    assert.equal(url.hostname,'graph.facebook.com');
    assert.equal(url.pathname,'/v27.0/me');
    assert.ok(url.searchParams.get('appsecret_proof'));
    return Response.json(options.headers.Authorization==='Bearer good' ? {id:'789',category:'Print',name:'Test'} : {error:{code:190}});
  });
  const setup={setup:'leadgen',META_APP_ID:'123',META_APP_SECRET:'secret',META_PAGE_TOKEN:'good'};
  assert.equal((await api('channel','PUT',setup)).status,200);
  const settings=await (await api('channel','GET')).json();
  assert.equal(settings.values.META_PAGE_ID,'789');
  assert.deepEqual(settings.missing,[]);
  assert.equal((await api('channel/verify-token','POST',undefined,'manager')).status,403);
  const token=async()=> (await (await api('channel/verify-token','POST')).json()).token;
  const first=await token();
  assert.match(first,/^[a-f0-9]{64}$/);
  assert.ok(!JSON.stringify(settings).includes(first));
  assert.equal((await api('channel','PUT',{...setup,META_PAGE_TOKEN:'bad'})).status,502);
  assert.equal((await api('channel','PUT',{setup:'leadgen'})).status,200);
  assert.equal(await token(),first);
  assert.equal(await (await api('meta/webhook?hub.mode=subscribe&hub.verify_token='+first+'&hub.challenge=42','GET')).text(),'42');
});

test('website requests stay separate from manual CRM leads and notify Telegram', async t => {
  const notified = [];
  const app = express(); app.use(express.json());
  require('../crm')(app, {
    authRequired: (req, res, next) => { req.user = { role: 'super_admin' }; next(); },
    canAccess: () => true,
    getDb: () => null,
    memoryAllowed: true,
    notifyLead: async lead => notified.push(lead)
  });
  const server = app.listen(0, '127.0.0.1'); await new Promise(r => server.once('listening', r)); t.after(() => new Promise(r => server.close(r)));
  const base = `http://127.0.0.1:${server.address().port}/api/crm`;

  const bad = await fetch(`${base}/public-lead`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Ali', phone: '123' }) });
  assert.equal(bad.status, 400);

  const ok = await fetch(`${base}/public-lead`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Dilshod', phone: '+998901112233', workId: 'w1', workTitle: 'Hajmli harf', utmSource: 'meta', utmCampaign: 'spring' })
  });
  assert.equal(ok.status, 201);
  assert.equal(notified.length, 1);
  assert.equal(notified[0].name, 'Dilshod');
  assert.equal(notified[0].workTitle, 'Hajmli harf');
  assert.equal(notified[0].source, 'Sayt · Qilingan ishlar');

  assert.deepEqual((await (await fetch(base)).json()).leads, []);
  const inbox = await (await fetch(base+'/site-requests')).json();
  assert.equal(inbox.items[0].phone, '+998901112233');
  const cfg = await (await fetch(base+'/public-config')).json();
  assert.ok('pixelId' in cfg && 'contacts' in cfg);
});

test('portfolio CRUD and smart /go/:slug redirects', async t => {
  const app = express(); app.use(express.json());
  require('../site-funnel')(app, {
    authRequired: (req, res, next) => {
      if (req.headers.authorization !== 'allowed') return res.status(401).json({ error: 'auth' });
      req.user = { id: 'u1', username: 'Admin', role: 'admin' };
      next();
    },
    canAccess: () => true,
    getDb: () => null,
    memoryAllowed: true
  });
  const server = app.listen(0, '127.0.0.1'); await new Promise(r => server.once('listening', r)); t.after(() => new Promise(r => server.close(r)));
  const base = `http://127.0.0.1:${server.address().port}`;

  const unauth = await fetch(`${base}/api/portfolio`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'Test' }) });
  assert.equal(unauth.status, 401);

  const created = await fetch(`${base}/api/portfolio`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', authorization: 'allowed' },
    body: JSON.stringify({ title: 'Banner 3x6', category: 'Banner', dimensions: '3x6m', photos: ['https://example.com/a.jpg'] })
  });
  assert.equal(created.status, 201);
  const { item } = await created.json();

  const pubList = await (await fetch(`${base}/api/portfolio`)).json();
  assert.equal(pubList.items.length, 1);
  assert.equal(pubList.items[0].title, 'Banner 3x6');

  const redirRes = await fetch(`${base}/api/redirects`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', authorization: 'allowed' },
    body: JSON.stringify({ slug: 'banner', title: 'Banner aksiya', service: 'Banner', utmSource: 'meta', utmCampaign: 'ads1' })
  });
  assert.equal(redirRes.status, 201);

  const go = await fetch(`${base}/go/banner?fbclid=fb123`, { redirect: 'manual' });
  assert.equal(go.status, 302);
  const loc = go.headers.get('location');
  assert.match(loc, /service=Banner/);
  assert.match(loc, /ref=banner/);
  assert.match(loc, /fbclid=fb123/);

  const redirList = await (await fetch(`${base}/api/redirects`, { headers: { authorization: 'allowed' } })).json();
  assert.equal(redirList.redirects[0].clicks, 1);

  const del = await fetch(`${base}/api/portfolio/${item.id}`, { method: 'DELETE', headers: { authorization: 'allowed' } });
  assert.equal(del.status, 200);
});

test('Manual leads and explicit Telegram actions share the same CRM card', async t => {
  const env = {TELEGRAM_WEBHOOK_SECRET:'secret',TELEGRAM_BOT_TOKEN:'test'};
  for (const [k,v] of Object.entries(env)) {
    const prev = process.env[k];
    t.after(()=>{ if(prev===undefined) delete process.env[k]; else process.env[k]=prev; });
    process.env[k]=v;
  }
  const app = express(), sent = [];
  app.use(express.json());
  const user = {id:'a',username:'Ali',phone:'998901234567',role:'manager',permissions:['crm']};
  const authRequired = (req,res,next)=>{ req.user=user; next(); };
  const crm = require('../crm')(app,{authRequired,canAccess:()=>true,getDb:()=>null,memoryAllowed:true,
    getRecipients:()=>staff.crmRecipients(),deliverTask:(...args)=>staff.deliverCRMTask(...args),
    getEmployees:()=>staff.crmEmployees(),notifyLead:(...args)=>staff.sendCRMLeadNotification(...args)});
  const designer={id:'d',role:'designer',phone:'998901234560',username:'Nodira'};
  const worker={id:'w',role:'worker',phone:'998901234561',username:'Karim'};
  const staff = require('../telegram-staff').createTelegramStaff({app,crm,authRequired,superAdminRequired:authRequired,
    getFirestore:()=>null,memoryStore:{users:[user,designer,worker],telegramConfig:{groupChatId:'-10011'}},normalizeFinance:()=>({workers:[],founders:[]}),
    telegramApi:async(method,data)=>{sent.push({method,...data});return {};}});
  const server=app.listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>server.close());
  const api = (route,obj,method='POST')=>{
    const body=JSON.stringify(obj);
    return fetch('http://127.0.0.1:'+server.address().port+'/api/'+route,{method,body,headers:{
      'content-type':'application/json','X-Telegram-Bot-Api-Secret-Token':'secret'}});
  };
  const list=async()=> (await (await api('crm',undefined,'GET')).json()).leads;
  const tg=obj=>api('telegram/webhook',obj);
  const chat={id:7,type:'private'},from={id:7};
  await tg({message:{chat,from,contact:{user_id:7,phone_number:user.phone}}});
  assert.equal((await api('crm/leads',{name:'Ali',phone:'998901234567'})).status,201);
  const [initial]=await list();
  assert.equal(initial.source,'Qo‘lda');
  assert.equal(sent.filter(m=>m.reply_markup?.inline_keyboard).length,0);
  assert.equal((await api('crm/leads/'+initial.id+'/telegram-self',{accountId:'d'})).status,200);
  assert.equal(String(sent.at(-1).chat_id),'7');
  const buttons=sent.at(-1).reply_markup.inline_keyboard;
  const click=(button,id=7)=>tg({callback_query:{id:'1',from:{id},message:{chat:{id,type:'private'}},data:button.callback_data}});
  await click(buttons[0][1],9);
  assert.equal((await list())[0].status,'Yangi');
  await click(buttons[0][1]);
  assert.equal((await list())[0].status,'Gaplashilmadi');
  assert.equal((await api('crm/leads/'+initial.id,{status:'Yangi',revision:initial.revision},'PATCH')).status,409);
  await click(buttons[1][0]);
  await click(buttons[1][1]);
  await tg({message:{chat,from,text:'25.12.2099 14:30',reply_to_message:{from:{is_bot:true},text:sent.at(-1).text}}});
  const [scheduled]=await list();
  assert.equal(scheduled.status,'Kutishda');
  assert.equal(scheduled.followUpTime,'14:30');
  assert.equal(scheduled.ownerId,'a');
  assert.equal(scheduled.followUpDate,'2099-12-25');
  await click(buttons[0][0]);
  const [updated]=await list();
  assert.equal(updated.status,'Bog‘lanildi');
  assert.equal(updated.followUpDone,true);
  assert.equal(updated.history[0].via,'Telegram');
  await t.test('private CRM notes, approval, sale, search and chosen recipients only',async ()=>{
    for (const [id,person] of [[11,designer],[12,worker]]) {
      await tg({message:{chat:{id,type:'private'},from:{id},contact:{user_id:id,phone_number:person.phone}}});
    }
    async function enter(button,text,update_id) {
      await click(button);
      const message={chat,from,text,reply_to_message:{from:{is_bot:true},text:sent.at(-1).text}};
      await tg({message,update_id});
      await tg({message,update_id});
    }
    await enter(buttons[2][0],'Qizil fon',51);
    await enter(buttons[2][0],'Oq harflar',52);
    await enter(buttons[2][1],'Chilonzor',53);
    await enter(buttons[2][2],'3 × 2 m',54);
    await click(buttons[3][0]);
    const [approved]=await list();
    assert.equal(approved.notes,'Qizil fon\nOq harflar');
    assert.equal(approved.dimensions,'3 × 2 m');
    assert.equal(approved.address,'Chilonzor');
    assert.equal(approved.status,'Tasdiqlandi');
    await tg({message:{chat,from,text:'/tasdiq Chilonzor'}});
    assert.match(sent.at(-1).text,/Tasdiqlandi/);
    assert.equal((await api('crm/leads/'+approved.id+'/assign',{key:(await staff.crmRecipients())[0].key,revision:approved.revision})).status,400);
    await click(buttons[3][1]);
    const choice=sent.at(-1).reply_markup.inline_keyboard.flat();
    assert.equal(choice.length,2);
    const selected=choice.find(b=>b.text.includes('Nodira'));
    const jobs=()=>sent.filter(m=>m.text?.includes('Yangi topshiriq'));
    await click(selected,12);
    assert.equal(jobs().length,0);
    await click(selected);
    await click(selected);
    assert.deepEqual(jobs().map(m=>m.chat_id),['11']);
    assert.match(jobs()[0].text,/3 × 2 m/);
    const [sold]=await list();
    assert.equal(sold.status,'Sotuv');
    assert.equal(sold.tasks[0].state,'Yuborildi');
    await tg({message:{chat,from,text:'/sotuv Nodira'}});
    assert.match(sent.at(-1).text,/Nodira/);
    const people=await (await api('crm/recipients',undefined,'GET')).json();
    assert.ok(people.every(p=>!p.chatId));
    const key=people.find(p=>p.name==='Karim').key;
    assert.equal((await api('crm/leads/'+sold.id+'/assign',{key,revision:sold.revision})).status,200);
    assert.deepEqual(jobs().map(m=>m.chat_id),['11','12']);
    const latest=(await list())[0];
    assert.equal((await api('crm/leads/'+sold.id+'/assign',{key,revision:sold.revision})).status,409);
    t.mock.method(staff,'deliverCRMTask',async()=>{throw Error('offline');});
    assert.equal((await api('crm/leads/'+sold.id+'/assign',{key,revision:latest.revision})).status,502);
    const [failed]=await list();
    assert.equal(failed.tasks[0].state,'Yuborilmadi');
    assert.equal(failed.status,'Sotuv');
    assert.equal(sent.some(m=>String(m.chat_id).startsWith('-')),false);
  });
});

test('CRM reminders respect the Tashkent minute, rescheduling and closed sales',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2027-02-14T09:29:00Z')});
  const app=express(), actor={id:'a',username:'Ali'}, sent=[];
  app.use(express.json());
  const crm=require('../crm')(app,{authRequired:(req,res,next)=>{req.user=actor;next();},
    canAccess:()=>true,getDb:()=>null,memoryAllowed:true,getEmployees:async()=>[{id:'a',name:'Ali'}],
    sendReminder:async(id,text)=>sent.push({id,text})});
  const server=app.listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>server.close());
  const {id}=await (await fetch('http://127.0.0.1:'+server.address().port+'/api/crm/leads',{
    method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name:'Mijoz',phone:'998901234567'})
  })).json();
  const schedule={followUpDate:'2027-02-14',followUpTime:'14:30'};
  await crm.updateLead(id,schedule,actor,true);
  assert.equal((await crm.sendReminders()).sent,0);
  t.mock.timers.tick(60000);
  assert.equal((await crm.sendReminders()).sent,1);
  assert.match(sent[0].text,/14:30/);
  assert.equal((await crm.sendReminders()).sent,0);
  await crm.updateLead(id,{...schedule,followUpTime:'14:31'},actor,true);
  t.mock.timers.tick(60000);
  assert.equal((await crm.sendReminders()).sent,1);
  await crm.updateLead(id,{...schedule,followUpTime:'14:32'},actor,true);
  await crm.updateLead(id,{status:'Sotuv'},actor,true);
  t.mock.timers.tick(60000);
  assert.equal((await crm.sendReminders()).sent,0);
});

test('four simultaneous Meta ads keep separate attribution and notify only once per lead', async t => {
  const config={META_APP_ID:'1',META_PAGE_ID:'2',META_APP_SECRET:'test',META_PAGE_TOKEN:'test',META_VERIFY_TOKEN:'test',META_GRAPH_VERSION:'v27.0'};
  for (const [key,value] of Object.entries(config)) {
    const old=process.env[key];
    t.after(()=>{if(old===undefined) delete process.env[key]; else process.env[key]=old;});
    process.env[key]=value;
  }
  const app=express(), sent=[], request=fetch;
  app.use(express.json({verify:(req,res,b)=>{req.rawBody=b;}}));
  const crm=require('../crm')(app,{authRequired:(req,res,next)=>next(),canAccess:()=>true,getDb:()=>null,
    memoryAllowed:true,notifyLead:async l=>sent.push(l.id)});
  const server=app.listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>server.close());
  t.mock.method(global,'fetch',async url=>{
    assert.equal(url.hostname,'graph.facebook.com');
    const i=url.pathname.split('/').pop();
    return Response.json({platform:Number(i)%2?'ig':'fb',campaign_id:'8'+i,field_data:[{name:'full_name',values:['Test '+i]}]});
  });
  const send=i=>{
    const value={leadgen_id:String(i),form_id:'5'+i,ad_id:'7'+i};
    const body=JSON.stringify({object:'page',entry:[{id:'2',changes:[{field:'leadgen',value}]}]});
    const signature=require('crypto').createHmac('sha256','test').update(body).digest('hex');
    return request('http://127.0.0.1:'+server.address().port+'/api/crm/meta/webhook',
      {method:'POST',body,headers:{'content-type':'application/json','x-hub-signature-256':'sha256='+signature}});
  };
  const ids=[1,2,3,4];
  for (const r of await Promise.all([...ids,...ids].map(send))) assert.equal(r.status,200);
  assert.deepEqual(sent.sort(),ids.map(i=>'meta-'+i));
  const leads=await crm.listLeads();
  assert.equal(leads.length,4);
  for (const i of ids) {
    const lead=leads.find(l=>l.id==='meta-'+i);
    assert.deepEqual([lead.adId,lead.formId,lead.campaignId,lead.source],['7'+i,'5'+i,'8'+i,i%2?'Instagram Ads':'Facebook Ads']);
  }
});

test('Meta form import follows cursors and preserves edited Instagram leads', async t => {
  const alerts=[];
  const env={META_AD_ACCOUNT_ID:'act_99',META_ADS_TOKEN:'stats-test',META_APP_ID:'1',META_PAGE_ID:'2',META_APP_SECRET:'test',META_PAGE_TOKEN:'test',META_VERIFY_TOKEN:'test',META_GRAPH_VERSION:'v27.0'};
  for(const [key,value] of Object.entries(env)){
    const old=process.env[key];
    t.after(()=>{if(old===undefined) delete process.env[key]; else process.env[key]=old;});
    process.env[key]=value;
  }
  const app=express(); app.use(express.json());
  require('../crm')(app,{authRequired:(req,res,next)=>{req.user={role:'super_admin'};next();},canAccess:()=>true,getDb:()=>null,memoryAllowed:true,
    notifyLead:async l=>{alerts.push(l.id);return {sent:1,failed:0};}});
  const server=app.listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>server.close());
  const request=fetch;
  t.mock.method(global,'fetch',async url=>{
    assert.equal(url.hostname,'graph.facebook.com');
    if(url.pathname.endsWith('/act_99/campaigns')) return Response.json({data:[{id:'88',name:'Banner',insights:{data:[{actions:[{action_type:'lead',value:'7'}]}]}}]});
    if(url.pathname.endsWith('/2/leadgen_forms')) return Response.json({data:[{id:'3'}],paging:{next:'next',cursors:{after:'cursor'}}});
    assert.equal(url.pathname,'/v27.0/3/leads');
    assert.equal(url.searchParams.get('after'),'page2');
    assert.ok(url.searchParams.get('fields').includes('adset_id'));
    return Response.json({data:[
      {id:'4',platform:'ig',campaign_id:'88',campaign_name:'Banner',adset_id:'55',adset_name:'Toshkent',ad_id:'77',ad_name:'Video',field_data:[{name:'full_name',values:['Ali']}]},
      {id:'5',platform:'ig',is_organic:true,ad_id:'77',created_time:'2020-01-01T19:01:00Z'},
      {id:'6',platform:'fb',created_time:new Date(Date.now()-60000).toISOString()}
    ]});
  });
  const api=(route,body,method='POST')=>request('http://127.0.0.1:'+server.address().port+'/api/crm'+route,{method,headers:{'content-type':'application/json'},body:JSON.stringify(body)}).then(r=>r.json());
  assert.deepEqual(await api('/import',{}),{forms:['3'],next:'cursor'});
  const params={form:'3',after:'page2'};
  assert.equal((await api('/import',params)).added,3);
  await api('/leads/meta-4',{status:'Kutishda',notes:'Test'},'PATCH');
  assert.equal((await api('/import',params)).added,0);
  assert.deepEqual(alerts,['meta-6']);
  const {leads}=await api('',undefined,'GET');
  assert.equal(leads.find(l=>l.id==='meta-5').receivedDate,'2020-01-02');
  assert.equal(leads.length,3);
  const [paid]=leads.filter(l=>l.channel==='paid');
  assert.deepEqual(leads.map(l=>l.channel).sort(),['organic','paid','unknown']);
  assert.equal(paid.source,'Instagram Ads');
  assert.equal(paid.notes,'Test');
  assert.equal(paid.status,'Kutishda');
  assert.equal(paid.adSetName,'Toshkent');
  assert.equal(paid.adName,'Video');
  const summary=await api('/ads-summary',undefined,'GET');
  assert.equal(summary.campaigns[0].id,paid.campaignId);
  assert.equal(summary.campaigns[0].leads,'7');
});

test('CRM guide is limited to verified private CRM chats', () => {
  const {crmGuideChats,crmGuideText}=require('../telegram-staff');
  const users=['super_admin','manager','client','accountant','viewer','manager','manager','manager'].map((role,i)=>({
    role,id:'u'+i,phone:'99890000000'+i,permissions:[0,3].includes(i)?[]:'["crm"]'
  }));
  const links=users.map((u,i)=>({accountId:u.id,phone:u.phone,userId:String(10+i),chatId:String(10+i)}));
  links[4].chatId='-123';
  links[5].phone='998901234567';
  links[6].userId='99';
  links.pop();
  assert.deepEqual(crmGuideChats(users,links).chats,['10','11']);
  users[1].permissions=[];
  assert.deepEqual(crmGuideChats(users,links).chats,['10']);
  const guide=crmGuideText();
  assert.ok(guide.length<4000);
  assert.match(guide,/Lid qo‘shish/);
});

test('backup sync pulls recent Meta leads once, updates the live pulse and notifies only new leads', async t => {
  const config={META_APP_ID:'1',META_PAGE_ID:'2',META_APP_SECRET:'test',META_PAGE_TOKEN:'test',META_VERIFY_TOKEN:'test',META_GRAPH_VERSION:'v27.0'};
  for (const [key,value] of Object.entries(config)) {
    const old=process.env[key];
    t.after(()=>{if(old===undefined) delete process.env[key]; else process.env[key]=old;});
    process.env[key]=value;
  }
  const app=express(), alerts=[], request=fetch;
  app.use(express.json());
  const crm=require('../crm')(app,{authRequired:(req,res,next)=>{req.user={role:'manager'};next();},canAccess:()=>true,getDb:()=>null,memoryAllowed:true,
    notifyLead:async l=>{alerts.push(l.id);return {sent:1,failed:0};}});
  const server=app.listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>server.close());
  const filters=[];
  t.mock.method(global,'fetch',async url=>{
    assert.equal(url.hostname,'graph.facebook.com');
    if (url.pathname.endsWith('/2/leadgen_forms')) return Response.json({data:[{id:'3',status:'ACTIVE'},{id:'9',status:'ARCHIVED'}]});
    assert.equal(url.pathname,'/v27.0/3/leads');
    filters.push(JSON.parse(url.searchParams.get('filtering'))[0]);
    return Response.json({data:[{id:'11',platform:'ig',campaign_id:'88',created_time:new Date().toISOString(),
      field_data:[{name:'FULL_NAME',values:['Vali']},{name:'telefon_raqam',values:['+998901112233']}]}]});
  });
  const api=(route,method='GET')=>request('http://127.0.0.1:'+server.address().port+'/api/crm'+route,{method}).then(r=>r.json());
  const before=(await api('/pulse')).at;
  const first=await api('/sync','POST');
  assert.deepEqual([first.configured,first.added,first.forms],[true,1,1]);
  assert.equal(filters[0].field,'time_created');
  assert.equal((await crm.syncRecentLeads()).added,0);
  assert.deepEqual(alerts,['meta-11']);
  const pulse=await api('/pulse');
  assert.notEqual(pulse.at,before);
  assert.equal(pulse.lastLead.id,'meta-11');
  const {leads}=await api('');
  assert.deepEqual([leads[0].name,leads[0].phone,leads[0].source,leads[0].channel],['Vali','+998901112233','Instagram Ads','paid']);
});

test('a never-expiring System User token is exchanged for the page token on save', async t => {
  const app=express(), http=fetch;
  app.use(express.json());
  let stored;
  const db={collection:()=>({doc:()=>({get:async()=>({exists:!!stored,data:()=>stored}),set:async value=>{stored=value;}})})};
  require('../crm')(app,{authRequired:(req,res,next)=>{req.user={role:'super_admin'};next();},canAccess:()=>true,getDb:()=>db,encryptionSecret:'test'});
  const server=app.listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>server.close());
  const api=(path,method,body)=>http('http://127.0.0.1:'+server.address().port+'/api/crm/'+path,{method,headers:{'Content-Type':'application/json'},body:body&&JSON.stringify(body)});
  const seen=[];
  t.mock.method(global,'fetch',async(url,options)=>{
    assert.equal(url.hostname,'graph.facebook.com');
    seen.push([url.pathname,options.headers.Authorization]);
    if (url.pathname==='/v27.0/me') return url.searchParams.get('fields').includes('category') ? Response.json({error:{code:100}},{status:400}) : Response.json({id:'555',name:'LeadsSync'});
    if (url.pathname==='/v27.0/me/accounts') return Response.json({data:[{id:'789',name:'Planet',category:'Print',access_token:'page-from-system-user'}]});
    if (url.pathname==='/v27.0/789') return Response.json({id:'789',name:'Planet',subscribed_apps:{data:[{id:'123',subscribed_fields:['leadgen']}]}});
    return Response.json({error:{code:100}},{status:400});
  });
  const saved=await api('channel','PUT',{setup:'leadgen',META_APP_ID:'123',META_APP_SECRET:'secret',META_PAGE_TOKEN:'system-user-token'});
  assert.equal(saved.status,200);
  assert.equal((await (await api('channel','GET')).json()).values.META_PAGE_ID,'789');
  const check=await (await api('check','POST')).json();
  assert.equal(check.subscribed,true);
  assert.equal(seen.at(-1)[1],'Bearer page-from-system-user');
});
