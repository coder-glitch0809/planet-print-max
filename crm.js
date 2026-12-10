const crypto = require('crypto');
module.exports = function registerCRM(app, { authRequired, canAccess, getDb, memoryAllowed, encryptionSecret, getEmployees = async () => [], sendReminder }) {
  const memory = new Map();
  const statuses = ['Yangi', 'Bog‘lanildi', 'Taklif yuborildi', 'Sotuv', 'Rad etildi'];
  const context = new (require('async_hooks').AsyncLocalStorage)();
  const env = () => context.getStore() || process.env;
  const keys = ['META_APP_ID','META_APP_SECRET','META_PAGE_ID','META_PAGE_TOKEN','META_VERIFY_TOKEN','META_GRAPH_VERSION','META_AD_ACCOUNT_ID'];
  const required = keys.filter(k => k !== 'META_AD_ACCOUNT_ID');
  const secretKeys = ['META_APP_SECRET','META_PAGE_TOKEN','META_VERIFY_TOKEN'];
  const cipherKey = () => {
    if (!encryptionSecret) throw Error('Encryption unavailable');
    return crypto.createHash('sha256').update(encryptionSecret).digest();
  };
  function encrypt(value) {
    const iv = crypto.randomBytes(12), cipher = crypto.createCipheriv('aes-256-gcm', cipherKey(), iv);
    const data = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
    return { iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') };
  }
  function decrypt(value) {
    const cipher = crypto.createDecipheriv('aes-256-gcm', cipherKey(), Buffer.from(value.iv, 'base64'));
    cipher.setAuthTag(Buffer.from(value.tag, 'base64'));
    return JSON.parse(Buffer.concat([cipher.update(Buffer.from(value.data, 'base64')), cipher.final()]).toString('utf8'));
  }
  app.use('/api/crm', async (_req, res, next) => {
    try {
      const db = getDb();
      const doc = db ? await db.collection('crm_private').doc('meta').get() : null;
      const saved = doc?.exists ? decrypt(doc.data()) : {};
      context.run({ ...process.env, ...saved }, next);
    } catch { res.status(503).json({ error: 'Kanal sozlamalarini o‘qib bo‘lmadi. Baza va server shifrlash kalitini tekshiring.' }); }
  });
  const guard = (req, res, next) => canAccess(req, 'crm') && req.user.role !== 'client' ? next() : res.status(403).json({ error: 'CRM uchun ruxsat kerak' });
  const wrap = fn => async (req, res) => { try { await fn(req, res); } catch(e) { res.status(e.publicStatus || 503).json({ error: e.publicMessage || 'CRM yoki Meta bilan aloqa xatosi. Qayta urinib ko‘ring.' }); } };
  const fail = (message, status = 400) => { throw Object.assign(new Error(message), { publicMessage: message, publicStatus: status }); };
  const admin = (req,res,next) => req.user.role === 'super_admin' ? next() : res.status(403).json({ error: 'Kanalni faqat superadmin sozlaydi' });
  app.get('/api/crm/channel', authRequired, guard, admin, wrap(async (_req,res) => {
    res.json({ values: Object.fromEntries(keys.filter(k => !secretKeys.includes(k)).map(k => [k,env()[k] || ''])), secrets: Object.fromEntries(secretKeys.map(k => [k,!!env()[k]])), missing: required.filter(k => !env()[k]) });
  }));
  app.put('/api/crm/channel', authRequired, guard, admin, wrap(async (req,res) => {
    const db = getDb();
    if (!db) fail('Kanalni saqlash uchun Firebase bazasi ulangan bo‘lishi kerak.',503);
    const values = Object.fromEntries(keys.map(k => [k, String(req.body[k] || env()[k] || '').trim()]));
    if (required.some(k => !values[k])) fail('Majburiy maydonlarni to‘ldiring: ' + required.filter(k => !values[k]).join(', '));
    if (!/^v\d+\.\d+$/.test(values.META_GRAPH_VERSION)) fail('API versiyasi v27.0 kabi formatda bo‘lishi kerak.');
    if (!['META_APP_ID','META_PAGE_ID'].every(k => /^\d+$/.test(values[k]))) fail('App ID va Page ID faqat raqamlardan iborat bo‘lsin.');
    if (keys.some(k => values[k].length > 4096)) fail('Maydon qiymati juda uzun.');
    await db.collection('crm_private').doc('meta').set(encrypt(values));
    res.json({ ok: true });
  }));
  const collection = () => { const db = getDb(); if (!db && !memoryAllowed) throw Error('Database unavailable'); return db?.collection('crm_leads'); };
  const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tashkent', year:'numeric',month:'2-digit',day:'2-digit' }).format(new Date());
  const claims = new Set();
  async function sendReminders() {
    const col = collection(), day = today();
    const leads = col ? (await col.where('followUpDate', '<=', day).get()).docs.map(d => ({...d.data(),id:d.id})) : [...memory.values()];
    let sent = 0, failed = 0;
    for (const lead of leads) {
      if (!lead.followUpDate || lead.followUpDate > day || !lead.ownerId || lead.followUpDone || ['Sotuv','Rad etildi'].includes(lead.status)) continue;
      const key = crypto.createHash('sha256').update([lead.id,lead.ownerId,lead.followUpDate,lead.followUpVersion || ''].join('|')).digest('hex');
      const ref = getDb()?.collection('crm_reminders').doc(key);
      try {
        if (ref) { try { await ref.create({ createdAt: new Date().toISOString(), leadId: lead.id }); } catch(e) { if (e.code === 6 || e.code === 'already-exists') continue; throw e; } }
        else { if (claims.has(key)) continue; claims.add(key); }
        try {
          if (!sendReminder) throw Error('Telegram unavailable');
          await sendReminder(lead.ownerId, `CRM: qayta bog‘lanish\n${lead.name}\nTelefon: ${lead.phone || '-'}\nSana: ${lead.followUpDate}\n${lead.notes || ''}`);
          sent++;
        } catch(e) { if (ref) await ref.delete(); else claims.delete(key); throw e; }
      } catch { failed++; }
    }
    return {sent,failed};
  }
  async function save(id, value, create = false) {
    const col = collection();
    if (col) {
      if (create) { try { await col.doc(id).create(value); } catch (e) { if (e.code !== 6 && e.code !== 'already-exists') throw e; } }
      else await col.doc(id).update(value);
    } else if (!create || !memory.has(id)) memory.set(id, { ...memory.get(id), ...value });
  }
  async function graph(id, fields, subscribe = false) {
    const missing = required.filter(k => !env()[k]);
    if (missing.length) fail('Meta kanali sozlanmagan. Yetishmayapti: ' + missing.join(', '));
    if (!/^v\d+\.\d+$/.test(env().META_GRAPH_VERSION || '')) fail('Meta Graph API versiyasi noto‘g‘ri.');
    const url = new URL(`https://graph.facebook.com/${env().META_GRAPH_VERSION}/${encodeURIComponent(id)}${subscribe ? '/subscribed_apps' : ''}`);
    url.searchParams.set('fields', fields);
    const response = await fetch(url, { method: subscribe ? 'POST' : 'GET', headers: { Authorization: `Bearer ${env().META_PAGE_TOKEN}`, ...(subscribe ? {'Content-Type':'application/x-www-form-urlencoded'} : {}) }, ...(subscribe ? { body: 'subscribed_fields=leadgen' } : {}), signal: AbortSignal.timeout(10000) });
    const data = await response.json();
    if (!response.ok || data.error) {
      const code = Number(data.error?.code);
      fail(code === 190 ? 'Meta tokeni yaroqsiz yoki muddati tugagan. Yangi Page Access Token kiriting.' : [10,200].includes(code) ? 'Meta ruxsati yetarli emas: leads_retrieval va pages_manage_metadata hamda sahifaga kirishni tekshiring.' : `Meta so‘rovni rad etdi (kod ${code || response.status}). Page ID, App ID va token shu sahifaga tegishli ekanini tekshiring.`, 502);
    }
    return data;
  }
  app.post('/api/crm/channel/subscribe', authRequired, guard, admin, wrap(async (_req,res) => {
    const result = await graph(env().META_PAGE_ID, 'id', true);
    if (!result.success) fail('Meta obunani tasdiqlamadi.',502);
    res.json({ ok: true });
  }));
  app.get('/api/crm', authRequired, guard, wrap(async (_req, res) => {
    const col = collection();
    const leads = col ? (await col.orderBy('createdAt', 'desc').limit(500).get()).docs.map(d => ({ ...d.data(), id: d.id })) : [...memory.values()].sort((a,b) => b.createdAt.localeCompare(a.createdAt));
    const employees = await getEmployees();
    res.json({ leads, statuses, employees, today: today(), configured: required.every(k => !!env()[k]), pageId: env().META_PAGE_ID || '', accountId: env().META_AD_ACCOUNT_ID || '' });
  }));
  app.post('/api/crm/check', authRequired, guard, wrap(async (_req, res) => {
    const page = await graph(env().META_PAGE_ID, 'id,name,subscribed_apps{id,subscribed_fields}');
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
    const current = col ? (await col.doc(req.params.id).get()).data() : memory.get(req.params.id);
    const ownerId = String(req.body.ownerId ?? current.ownerId ?? '');
    const followUpDate = String(req.body.followUpDate ?? current.followUpDate ?? '');
    const employee = ownerId ? (await getEmployees()).find(u => u.id === ownerId) : null;
    if (ownerId && !employee) fail('Mas’ul xodim topilmadi yoki CRM ruxsati yo‘q.');
    if (followUpDate && (!/^\d{4}-\d{2}-\d{2}$/.test(followUpDate) || !Number.isFinite(Date.parse(followUpDate)) || new Date(followUpDate).toISOString().slice(0,10) !== followUpDate)) fail('Qayta bog‘lanish sanasi noto‘g‘ri.');
    if (followUpDate && !ownerId) fail('Eslatma uchun mas’ul xodimni tanlang.');
    const done = req.body.followUpDone === undefined ? !!current.followUpDone : req.body.followUpDone === true || req.body.followUpDone === 'on';
    const changed = ownerId !== (current.ownerId || '') || followUpDate !== (current.followUpDate || '') || (current.followUpDone && !done);
    await save(req.params.id, { status: req.body.status, notes: String(req.body.notes || '').slice(0,2000), owner: employee?.name || String(req.body.owner || '').slice(0,120), ownerId, followUpDate, followUpDone: done,
      followUpVersion: changed ? crypto.randomUUID() : current.followUpVersion || '', updatedAt: new Date().toISOString() });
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
  return { sendReminders };
};
