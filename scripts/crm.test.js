const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
test('CRM permissions, lead updates and webhook rejection', async t => {
 const app = express(); app.use(express.json());
 require('../crm')(app, { authRequired: (req,res,next) => { req.user = {role:'admin'}; next(); }, canAccess: req => req.headers.authorization === 'allowed', getDb: () => null, memoryAllowed: true });
 const server = app.listen(0,'127.0.0.1'); await new Promise(r => server.once('listening',r)); t.after(() => new Promise(r => server.close(r)));
 const request = async (path,method='GET',body,auth='allowed') => { const r = await fetch(`http://127.0.0.1:${server.address().port}/api/crm${path}`,{method,headers:{authorization:auth,'Content-Type':'application/json'},body:body ? JSON.stringify(body):undefined}); return {status:r.status,body:await r.json().catch(()=>null)}; };
 assert.equal((await request('','GET',null,'denied')).status,403);
 assert.equal((await request('/leads','POST',{})).status,400);
 const created = await request('/leads','POST',{name:'Ali',phone:'+998901234567'}); assert.equal(created.status,201);
 assert.equal((await request('/leads/'+created.body.id,'PATCH',{status:'Bog‘lanildi',notes:'Qo‘ng‘iroq qilindi',owner:'Vali'})).status,200);
 const data = (await request('')).body; assert.equal(data.leads.length,1); assert.equal(data.leads[0].owner,'Vali');
 assert.equal((await request('/leads/'+created.body.id,'PATCH',{status:'invalid'})).status,400);
 assert.equal((await request('/meta/webhook')).status,403);
});
