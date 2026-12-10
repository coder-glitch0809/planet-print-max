const crypto = require('crypto');
module.exports = function registerCRM(app, { authRequired, canAccess, getDb, memoryAllowed }) {
  const memory = new Map();
  const statuses = ['Yangi', 'Bog‘lanildi', 'Taklif yuborildi', 'Sotuv', 'Rad etildi'];
  const env = () => process.env;
  const guard = (req, res, next) => canAccess(req, 'crm') && req.user.role !== 'client' ? next() : res.status(403).json({ error: 'CRM uchun ruxsat kerak' });
  const wrap = fn => async (req, res) => { try { await fn(req, res); } catch { res.status(503).json({ error: 'CRM yoki Meta bilan aloqa xatosi. Qayta urinib ko‘ring.' }); } };
  const collection = () => { const db = getDb(); if (!db && !memoryAllowed) throw Error('Database unavailable'); return db?.collection('crm_leads'); };
  async function save(id, value, create = false) {
    const col = collection();
    if (col) {
      if (create) { try { await col.doc(id).create(value); } catch (e) { if (e.code !== 6 && e.code !== 'already-exists') throw e; } }
      else await col.doc(id).update(value);
    } else if (!create || !memory.has(id)) memory.set(id, { ...memory.get(id), ...value });
  }
  async function graph(id, fields) {
    if (!/^v\d+\.\d+$/.test(env().META_GRAPH_VERSION || '')) throw Error('Version required');
    const url = new URL(`https://graph.facebook.com/${env().META_GRAPH_VERSION}/${encodeURIComponent(id)}`);
    url.searchParams.set('fields', fields);
    const response = await fetch(url, { headers: { Authorization: `Bearer ${env().META_PAGE_TOKEN}` }, signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw Error('Meta error');
    return response.json();
  }
  app.get('/api/crm', authRequired, guard, wrap(async (_req, res) => {
    const col = collection();
    const leads = col ? (await col.orderBy('createdAt', 'desc').limit(500).get()).docs.map(d => ({ ...d.data(), id: d.id })) : [...memory.values()].sort((a,b) => b.createdAt.localeCompare(a.createdAt));
    res.json({ leads, statuses, configured: ['META_PAGE_TOKEN','META_PAGE_ID','META_APP_SECRET','META_VERIFY_TOKEN','META_GRAPH_VERSION'].every(k => !!env()[k]), pageId: env().META_PAGE_ID || '', accountId: env().META_AD_ACCOUNT_ID || '' });
  }));
  app.post('/api/crm/check', authRequired, guard, wrap(async (_req, res) => {
    const page = await graph(env().META_PAGE_ID, 'id,name,subscribed_apps');
    const subscribed = (page.subscribed_apps?.data || []).some(a => a.id === env().META_APP_ID && a.subscribed_fields?.includes('leadgen'));
    res.json({ name: page.name, subscribed });
  }));
  app.post('/api/crm/leads', authRequired, guard, wrap(async (req, res) => {
    const name = String(req.body.name || '').trim().slice(0,120), phone = String(req.body.phone || '').trim().slice(0,40);
    if (!name || !phone) return res.status(400).json({ error: 'Ism va telefon kerak' });
    const id = crypto.randomUUID();
    await save(id, { id, name, phone, status: statuses[0], source: 'Qo‘lda', notes: '', owner: '', createdAt: new Date().toISOString() }, true);
    res.status(201).json({ id });
  }));
  app.patch('/api/crm/leads/:id', authRequired, guard, wrap(async (req, res) => {
    if (!/^[\w-]{1,100}$/.test(req.params.id) || !statuses.includes(req.body.status)) return res.status(400).json({ error: 'Noto‘g‘ri lid yoki holat' });
    const col = collection();
    if (col ? !(await col.doc(req.params.id).get()).exists : !memory.has(req.params.id)) return res.status(404).json({ error: 'Lid topilmadi' });
    await save(req.params.id, { status: req.body.status, notes: String(req.body.notes || '').slice(0,2000), owner: String(req.body.owner || '').slice(0,120), updatedAt: new Date().toISOString() });
    res.json({ ok: true });
  }));
  app.get('/api/crm/meta/webhook', (req, res) => {
    if (env().META_VERIFY_TOKEN && req.query['hub.mode'] === 'subscribe' && req.query['hub.verify_token'] === env().META_VERIFY_TOKEN) return res.type('text').send(String(req.query['hub.challenge'] || ''));
    res.sendStatus(403);
  });
  app.post('/api/crm/meta/webhook', wrap(async (req, res) => {
    if (!env().META_APP_SECRET || !req.rawBody) return res.sendStatus(503);
    const expected = 'sha256=' + crypto.createHmac('sha256', env().META_APP_SECRET).update(req.rawBody).digest('hex');
    const actual = String(req.headers['x-hub-signature-256'] || '');
    if (actual.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(actual), Buffer.from(expected))) return res.sendStatus(403);
    for (const entry of req.body.entry || []) {
      if (String(entry.id) !== env().META_PAGE_ID) continue;
      for (const change of entry.changes || []) {
        if (change.field !== 'leadgen') continue;
        const id = String(change.value?.leadgen_id || '');
        if (!/^\d+$/.test(id)) return res.sendStatus(400);
        const lead = await graph(id, 'created_time,field_data,ad_id,form_id');
        const fields = Object.fromEntries((lead.field_data || []).map(f => [f.name, (f.values || []).join(', ')]));
        await save(`meta-${id}`, { id: `meta-${id}`, name: fields.full_name || [fields.first_name, fields.last_name].filter(Boolean).join(' ') || 'Meta lid', phone: fields.phone_number || '', email: fields.email || '', source: 'Meta Lead Ads', adId: lead.ad_id || '', formId: lead.form_id || '', status: statuses[0], owner: '', notes: '', createdAt: lead.created_time ? new Date(lead.created_time).toISOString() : new Date().toISOString() }, true);
      }
    }
    res.json({ ok: true });
  }));
};
