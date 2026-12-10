const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
test('CRM permissions, lead updates and webhook rejection', async t => {
 const app = express(); app.use(express.json());
 const messages = [];
 const crm = require('../crm')(app, { authRequired: (req,res,next) => { req.user = {role:'admin'}; next(); }, canAccess: req => req.headers.authorization === 'allowed', getDb: () => null, memoryAllowed: true,
 getEmployees: async () => [{id:'staff1',name:'Vali',telegramConnected:true}], sendReminder: async (id,text) => messages.push({id,text}) });
 const server = app.listen(0,'127.0.0.1'); await new Promise(r => server.once('listening',r)); t.after(() => new Promise(r => server.close(r)));
 const request = async (path,method='GET',body,auth='allowed') => { const r = await fetch(`http://127.0.0.1:${server.address().port}/api/crm${path}`,{method,headers:{authorization:auth,'Content-Type':'application/json'},body:body ? JSON.stringify(body):undefined}); return {status:r.status,body:await r.json().catch(()=>null)}; };
 assert.equal((await request('','GET',null,'denied')).status,403);
 assert.equal((await request('/leads','POST',{})).status,400);
 const created = await request('/leads','POST',{name:'Ali',phone:'+998901234567'}); assert.equal(created.status,201);
 assert.equal((await request('/leads/'+created.body.id,'PATCH',{status:'Bog‘lanildi',notes:'Qo‘ng‘iroq qilindi',owner:'Vali'})).status,200);
 const data = (await request('')).body; assert.equal(data.leads.length,1); assert.equal(data.leads[0].owner,'Vali');
 assert.equal((await request('/leads/'+created.body.id,'PATCH',{status:'invalid'})).status,400);
 assert.equal((await request('/meta/webhook')).status,403);
 assert.equal((await request('/channel')).status,403);
 const missing = await request('/check','POST');
 assert.equal(missing.status,400);
 assert.match(missing.body.error,/META_/);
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
