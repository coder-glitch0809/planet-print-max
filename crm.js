const crypto = require('crypto');
module.exports = function registerCRM(app, { authRequired, canAccess, getDb, memoryAllowed, encryptionSecret, getEmployees = async () => [], sendReminder, notifyLead, getRecipients = async () => [], deliverTask }) {
  const memory = new Map();
  const statuses = ['Yangi', 'Gaplashilmadi', 'Kutishda', 'Bog‘lanildi', 'Taklif yuborildi', 'Tasdiqlandi', 'Sotuv', 'Rad etildi'];
  const context = new (require('async_hooks').AsyncLocalStorage)();
  const env = () => context.getStore() || process.env;
  const required = ['META_APP_ID','META_APP_SECRET','META_PAGE_ID','META_PAGE_TOKEN','META_VERIFY_TOKEN','META_GRAPH_VERSION'];
  const optionalKeys = ['META_ADS_TOKEN','META_INSTAGRAM_ID','META_AD_ACCOUNT_ID','META_PIXEL_ID','META_CAPI_TOKEN','SITE_TELEGRAM_URL','SITE_WHATSAPP_URL','SITE_PHONE','SITE_INSTAGRAM_URL'];
  const keys = [...required, ...optionalKeys];
  const secretKeys = ['META_ADS_TOKEN','META_APP_SECRET','META_PAGE_TOKEN','META_VERIFY_TOKEN','META_CAPI_TOKEN'];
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
    if (keys.some(k => values[k].length > 4096)) fail('Maydon qiymati juda uzun.');
    const simple = req.body.setup === 'leadgen';
    if (simple) {
      if (!/^\d+$/.test(values.META_APP_ID) || !values.META_APP_SECRET || !values.META_PAGE_TOKEN) fail('App ID, App Secret va Page Access Token kiriting.');
      if (env().META_APP_ID && env().META_APP_ID !== values.META_APP_ID && (!req.body.META_APP_SECRET?.trim() || !req.body.META_PAGE_TOKEN?.trim())) fail('Yangi ilova uchun ikkala kalitni qayta kiriting.');
      values.META_GRAPH_VERSION ||= 'v27.0';
      values.META_VERIFY_TOKEN ||= crypto.randomBytes(32).toString('hex');
      let page, pageError;
      // Sahifa tokeni bo‘lsa /me sahifani qaytaradi. Foydalanuvchi/System User tokenida
      // "category" maydoni yo‘q va Meta 100-kodli xato beradi — bu holda sahifani /me/accounts dan olamiz.
      try { page = await context.run(values, () => graph('me','id,name,category')); }
      catch (e) { pageError = e; page = {}; }
      if (!page.category) {
        try { await context.run(values, () => graph('me','id,name')); }
        catch (e) { throw pageError || e; }
        // System User (yoki foydalanuvchi) tokeni berilgan: undan sahifa tokenini olamiz.
        // Muddatsiz System User tokenidan olingan sahifa tokeni ham muddatsiz bo‘ladi.
        const pages = (await context.run(values, () => graph('me','id,name,category,access_token',false,'/accounts'))).data || [];
        const previous = String(env().META_PAGE_ID || '');
        page = pages.find(p => String(p.id) === previous && p.access_token) || (pages.length === 1 ? pages[0] : null);
        if (!page) fail(pages.length ? 'Token bir nechta sahifaga ega. Kerakli sahifaning Page Access Tokenini kiriting.' : 'Tokenga Facebook sahifasi biriktirilmagan. Business sozlamalarida tizim foydalanuvchisiga sahifani biriktiring.');
        values.META_PAGE_TOKEN = String(page.access_token || '');
        if (!values.META_PAGE_TOKEN) fail('Sahifa tokeni olinmadi. pages_show_list va pages_read_engagement ruxsatlarini tekshiring.');
      }
      if (!/^\d+$/.test(page.id)) fail('Facebook sahifasi topilmadi. Page Access Tokenni tekshiring.');
      values.META_PAGE_ID = String(page.id);
    }
    if (values.META_AD_ACCOUNT_ID && !/^(act_)?\d+$/.test(values.META_AD_ACCOUNT_ID)) fail('Ads hisob ID noto‘g‘ri.');
    if (values.META_INSTAGRAM_ID && !/^\d{1,24}$/.test(values.META_INSTAGRAM_ID)) fail('Instagram ID raqam bo‘lishi kerak.');
    if (required.some(k => !values[k])) fail('Majburiy maydonlarni to‘ldiring: ' + required.filter(k => !values[k]).join(', '));
    if (!/^v\d+\.\d+$/.test(values.META_GRAPH_VERSION)) fail('API versiyasi v27.0 kabi formatda bo‘lishi kerak.');
    if (!['META_APP_ID','META_PAGE_ID'].every(k => /^\d+$/.test(values[k]))) fail('App ID va Page ID faqat raqamlardan iborat bo‘lsin.');
    await db.collection('crm_private').doc('meta').set(encrypt(values));
    res.json({ ok: true });
  }));
  app.post('/api/crm/channel/verify-token', authRequired, guard, admin, wrap(async (_req,res) => {
    if (!env().META_VERIFY_TOKEN) fail('Avval Meta sozlamalarini saqlang.');
    res.set('Cache-Control','no-store').json({token:env().META_VERIFY_TOKEN});
  }));
  const requests = new Map();
  const collection = (name = 'crm_leads') => { const db = getDb(); if (!db && !memoryAllowed) throw Error('Database unavailable'); return db?.collection(name); };
  // Real vaqt: har qanday lid o‘zgarishida "pulse" yangilanadi, brauzer uni tez-tez tekshiradi.
  let pulseMemory = { at: '', lastLead: null };
  async function touch(lead) {
    const value = { at: new Date().toISOString(), ...(lead ? { lastLead: { id: lead.id, name: lead.name || '', source: lead.source || '', createdAt: lead.createdAt || '' } } : {}) };
    pulseMemory = { ...pulseMemory, ...value };
    await getDb()?.collection('crm_state').doc('pulse').set(value, { merge: true }).catch(() => {});
  }
  async function readPulse() {
    const doc = await getDb()?.collection('crm_state').doc('pulse').get();
    return doc?.exists ? { at: '', lastLead: null, ...doc.data() } : pulseMemory;
  }
  async function loadEnv() {
    const db = getDb();
    const doc = db ? await db.collection('crm_private').doc('meta').get() : null;
    return { ...process.env, ...(doc?.exists ? decrypt(doc.data()) : {}) };
  }
  const calendar = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tashkent', year:'numeric',month:'2-digit',day:'2-digit' });
  const today = () => calendar.format(new Date());
  function saleDay(lead) {
    if (lead.status !== 'Sotuv') return '';
    if (lead.saleDate) return lead.saleDate;
    // Older cards may only have the transition in their newest-first history.
    let at;
    for (const event of lead.history || []) {
      if (event.status !== 'Sotuv') break;
      at = event.at;
    }
    return at ? calendar.format(new Date(at)) : '';
  }
  function amount(value) {
    if (value == null || value === '') return null;
    if (!/^(?:\d+|\d{1,3}(?:[. ]\d{3})+)$/.test(String(value)) || !['string','number'].includes(typeof value)) fail('Narxni butun so‘mda kiriting.');
    const sum = Number(String(value).replace(/[. ]/g,''));
    if (!Number.isSafeInteger(sum) || sum > 999999999999) fail('Narx juda katta.');
    return sum;
  }
  const timeNow = () => new Date(Date.now()+18000000).toISOString().slice(11,16);
  const claims = new Set();
  async function sendReminders() {
    const col = collection(), day = today();
    const leads = col ? (await col.where('followUpDate', '>', '').where('followUpDate', '<=', day).get()).docs.map(d => ({...d.data(),id:d.id})) : [...memory.values()];
    let sent = 0, failed = 0;
    for (const lead of leads) {
      if (!lead.followUpDate || lead.followUpDate > day || (lead.followUpDate === day && (lead.followUpTime || '09:00') > timeNow()) || !lead.ownerId || lead.followUpDone || ['Sotuv','Rad etildi'].includes(lead.status)) continue;
      const key = crypto.createHash('sha256').update([lead.id,lead.ownerId,lead.followUpDate,lead.followUpVersion || ''].join('|')).digest('hex');
      const ref = getDb()?.collection('crm_reminders').doc(key);
      try {
        if (ref) { try { await ref.create({ createdAt: new Date().toISOString(), leadId: lead.id }); } catch(e) { if (e.code === 6 || e.code === 'already-exists') continue; throw e; } }
        else { if (claims.has(key)) continue; claims.add(key); }
        try {
          if (!sendReminder) throw Error('Telegram unavailable');
          await sendReminder(lead.ownerId, `CRM: qayta bog‘lanish\n${lead.name}\nTelefon: ${lead.phone || '-'}\nSana: ${lead.followUpDate} ${lead.followUpTime || '09:00'}\n${lead.notes || ''}`, lead.id);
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
  async function graph(id, fields, subscribe = false, edge = '', after = '', extra = {}) {
    const missing = required.filter(k => !env()[k] && !(id==='me' && k==='META_PAGE_ID'));
    if (missing.length) fail('Meta kanali sozlanmagan. Yetishmayapti: ' + missing.join(', '));
    if (!/^v\d+\.\d+$/.test(env().META_GRAPH_VERSION || '')) fail('Meta Graph API versiyasi noto‘g‘ri.');
    const url = new URL(`https://graph.facebook.com/${env().META_GRAPH_VERSION}/${encodeURIComponent(id)}${subscribe ? '/subscribed_apps' : edge}`);
    if (!subscribe) url.searchParams.set('fields', fields);
    if (id==='me') url.searchParams.set('appsecret_proof',crypto.createHmac('sha256',env().META_APP_SECRET).update(env().META_PAGE_TOKEN).digest('hex'));
    if (edge) url.searchParams.set('limit','50');
    if (after) url.searchParams.set('after',after);
    for (const [key,value] of Object.entries(extra)) url.searchParams.set(key,value);
    const response = await fetch(url, { method: subscribe ? 'POST' : 'GET', headers: { Authorization: `Bearer ${env().META_PAGE_TOKEN}`, ...(subscribe ? {'Content-Type':'application/x-www-form-urlencoded'} : {}) }, ...(subscribe ? { body: 'subscribed_fields=leadgen' } : {}), signal: AbortSignal.timeout(10000) });
    const data = await response.json();
    if (!response.ok || data.error) {
      const code = Number(data.error?.code);
      if (id==='me' && code===100) fail('Sahifa tasdiqlanmadi. App Secret va Page Access Token bir ilovaga tegishli ekanini tekshiring.',502);
      fail(code === 190 ? 'Meta tokeni yaroqsiz yoki muddati tugagan. Yangi Page Access Token kiriting.' : [10,200].includes(code) ? 'Meta ruxsati yetarli emas: leads_retrieval va pages_manage_metadata hamda sahifaga kirishni tekshiring.' : `Meta so‘rovni rad etdi (kod ${code || response.status}). Page ID, App ID va token shu sahifaga tegishli ekanini tekshiring.`, 502);
    }
    return data;
  }
  app.post('/api/crm/channel/subscribe', authRequired, guard, admin, wrap(async (_req,res) => {
    const result = await graph(env().META_PAGE_ID, 'id', true);
    if (!result.success && !(await pageSubscription()).subscribed) fail('Meta obunani tasdiqlamadi.',502);
    res.json({ ok: true });
  }));
  async function listLeads() {
    const col = collection();
    const leads = col ? (await col.orderBy('createdAt', 'desc').get()).docs.map(d => ({ ...d.data(), id: d.id })) : [...memory.values()].sort((a,b) => b.createdAt.localeCompare(a.createdAt));
    return col ? leads : leads.map(l=>({...l}));
  }
  let checkedAt = 0;
  app.get('/api/crm', authRequired, guard, wrap(async (_req, res) => {
    const leads = await listLeads();
    if (Date.now()-checkedAt>55000 && leads.some(l=>l.followUpDate && !l.followUpDone && l.followUpDate<=today() && !['Sotuv','Rad etildi'].includes(l.status))) {
      checkedAt = Date.now();
      await sendReminders().catch(()=>{});
    }
    const employees = await getEmployees();
    for (const l of leads) {
      l.receivedDate = calendar.format(new Date(l.createdAt));
      l.saleDate = saleDay(l);
      l.profit = l.status === 'Sotuv' && l.salePrice != null && l.costPrice != null ? l.salePrice - l.costPrice : null;
      if (!l.id.startsWith('meta-')) l.channel = 'other';
      else if (l.organic === true) l.channel = 'organic';
      else l.channel = l.organic === false || l.adId || l.campaignId || l.adSetId ? 'paid' : 'unknown';
    }
    res.json({ leads, statuses, employees, today: today(), time: timeNow(), configured: required.every(k => !!env()[k]), pageId: env().META_PAGE_ID || '', accountId: env().META_AD_ACCOUNT_ID || '' });
  }));
  async function pageSubscription() {
    const page = await graph(env().META_PAGE_ID, 'id,name,subscribed_apps{id,subscribed_fields}');
    const subscribed = (page.subscribed_apps?.data || []).some(a => a.id === env().META_APP_ID && a.subscribed_fields?.includes('leadgen'));
    return { name: page.name, subscribed };
  }
  app.post('/api/crm/check', authRequired, guard, wrap(async (_req, res) => {
    const result = await pageSubscription();
    const sync = await readSyncState();
    res.json({ ...result, lastSyncAt: sync.at || '', lastSyncAdded: sync.added || 0 });
  }));
  // Brauzer har bir necha soniyada shu yengil so‘rovni yuboradi; o‘zgarish bo‘lsa to‘liq ro‘yxatni oladi.
  app.get('/api/crm/pulse', authRequired, guard, wrap(async (_req, res) => {
    res.set('Cache-Control','no-store').json(await readPulse());
  }));
  app.get('/api/crm/site-requests', authRequired, guard, wrap(async (_req,res) => {
    const col = collection('site_requests');
    const items = col ? (await col.orderBy('createdAt','desc').get()).docs.map(d=>d.data()) : [...requests.values()].reverse();
    res.json({ items });
  }));
  app.post('/api/crm/leads', authRequired, guard, wrap(async (req, res) => {
    const name = String(req.body.name || '').trim().slice(0,120), phone = String(req.body.phone || '').trim().slice(0,40);
    if (!name || !phone) return res.status(400).json({ error: 'Ism va telefon kerak' });
    const id = crypto.randomUUID();
    const source = String(req.body.source || '').trim().slice(0,80) || 'Qo‘lda';
    const leadDoc = { id, name, phone, source, status: statuses[0], notes: String(req.body.notes || '').trim().slice(0, 1500), owner: '', createdAt: new Date().toISOString(), revision: crypto.randomUUID() };
    await save(id, leadDoc, true);
    await touch(leadDoc);
    res.status(201).json({ id });
  }));
  const publicRate = new Map();
  function allowPublicLead(ip) {
    const now = Date.now();
    const entries = (publicRate.get(ip) || []).filter(ts => now - ts < 600000);
    if (entries.length >= 12) return false;
    entries.push(now);
    publicRate.set(ip, entries);
    return true;
  }
  async function sendMetaCapiLead(lead, req) {
    const pixelId = String(env().META_PIXEL_ID || '').trim();
    const capiToken = String(env().META_CAPI_TOKEN || '').trim();
    const version = /^v\d+\.\d+$/.test(env().META_GRAPH_VERSION || '') ? env().META_GRAPH_VERSION : 'v22.0';
    if (!/^\d+$/.test(pixelId) || !capiToken) return;
    const phoneDigits = String(lead.phone || '').replace(/\D/g, '');
    const hash = val => crypto.createHash('sha256').update(String(val || '').trim().toLowerCase()).digest('hex');
    const payload = {
      data: [{
        event_name: 'Lead',
        event_time: Math.floor(Date.now() / 1000),
        action_source: 'website',
        event_source_url: String(lead.landingUrl || '').slice(0, 500) || undefined,
        user_data: {
          ...(phoneDigits ? { ph: [hash(phoneDigits)] } : {}),
          ...(lead.name ? { fn: [hash(lead.name)] } : {}),
          client_ip_address: req?.ip || undefined,
          client_user_agent: String(req?.get?.('user-agent') || '').slice(0, 300) || undefined
        },
        custom_data: {
          content_name: lead.workTitle || lead.service || 'Zayavka',
          lead_source: lead.source || 'Sayt'
        }
      }]
    };
    await fetch(`https://graph.facebook.com/${version}/${encodeURIComponent(pixelId)}/events?access_token=${encodeURIComponent(capiToken)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(8000)
    }).catch(() => {});
  }
  app.get('/api/crm/public-config', (_req, res) => {
    const e = env();
    res.json({
      pixelId: /^\d+$/.test(String(e.META_PIXEL_ID || '').trim()) ? String(e.META_PIXEL_ID).trim() : '',
      contacts: {
        telegram: String(e.SITE_TELEGRAM_URL || '').trim(),
        whatsapp: String(e.SITE_WHATSAPP_URL || '').trim(),
        phone: String(e.SITE_PHONE || '').trim(),
        instagram: String(e.SITE_INSTAGRAM_URL || '').trim()
      }
    });
  });
  app.post('/api/crm/public-lead', wrap(async (req, res) => {
    if (!allowPublicLead(req.ip || 'unknown')) return res.status(429).json({ error: 'Juda ko‘p so‘rov yuborildi. Birozdan keyin urinib ko‘ring.' });
    const name = String(req.body?.name || '').trim().slice(0, 120);
    const phone = String(req.body?.phone || '').trim().slice(0, 40);
    if (!name || phone.replace(/\D/g, '').length < 7) return res.status(400).json({ error: 'Ism va to‘g‘ri telefon raqamini kiriting.' });
    const workId = String(req.body?.workId || '').trim().slice(0, 80);
    const workTitle = String(req.body?.workTitle || '').trim().slice(0, 160);
    const service = String(req.body?.service || '').trim().slice(0, 160);
    const utmSource = String(req.body?.utmSource || '').trim().slice(0, 80);
    const utmMedium = String(req.body?.utmMedium || '').trim().slice(0, 80);
    const utmCampaign = String(req.body?.utmCampaign || '').trim().slice(0, 120);
    const utmContent = String(req.body?.utmContent || '').trim().slice(0, 120);
    const fbclid = String(req.body?.fbclid || '').trim().slice(0, 120);
    const redirectSlug = String(req.body?.redirectSlug || '').trim().slice(0, 80);
    const landingUrl = String(req.body?.landingUrl || '').trim().slice(0, 400);
    const notes = String(req.body?.notes || '').trim().slice(0, 1500);
    const source = workTitle ? 'Sayt · Qilingan ishlar' : redirectSlug ? `Yo‘naltirish (/${redirectSlug})` : (utmSource || fbclid) ? `Sayt · ${utmSource || 'Meta Ads'}` : 'Sayt (Zayavka)';
    const id = `web-${crypto.randomUUID()}`;
    const leadDoc = {
      id, name, phone, source, notes,
      workId, workTitle, service, utmSource, utmMedium, utmCampaign, utmContent, fbclid, redirectSlug, landingUrl,
      createdAt: new Date().toISOString()
    };
    const col = collection('site_requests');
    if (col) await col.doc(id).create(leadDoc);
    else requests.set(id, leadDoc);
    if (notifyLead) await notifyLead(leadDoc).catch(() => {});
    sendMetaCapiLead(leadDoc, req).catch(() => {});
    res.status(201).json({ ok: true, id });
  }));
  app.get('/api/crm/ads-summary', authRequired, guard, wrap(async (_req, res) => {
    const accountId = String(env().META_AD_ACCOUNT_ID || '').trim().replace(/^act_/, '');
    const token = env().META_ADS_TOKEN || env().META_PAGE_TOKEN;
    if (!accountId || !token || !/^v\d+\.\d+$/.test(env().META_GRAPH_VERSION || '')) {
      return res.json({ configured: false, accountId: accountId ? `act_${accountId}` : '', campaigns: [] });
    }
    const url = new URL(`https://graph.facebook.com/${env().META_GRAPH_VERSION}/act_${encodeURIComponent(accountId)}/campaigns`);
    url.searchParams.set('fields', 'id,name,status,objective,insights.date_preset(last_30d){spend,impressions,clicks,actions}');
    url.searchParams.set('limit', '50');
    if (_req.query.after) url.searchParams.set('after',String(_req.query.after));
    const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10000) });
    const data = await response.json();
    if (!response.ok || data.error) fail('Ads Manager hisob ID, token va reklama hisobini o‘qish ruxsatini tekshiring.', 502);
    const campaigns = (data.data || []).map(c => {
      const ins = c.insights?.data?.[0] || {};
      const leadsAction = (ins.actions || []).find(a => a.action_type === 'lead' || a.action_type === 'onsite_conversion.lead_grouped');
      return { id: c.id, name: c.name, status: c.status, objective: c.objective || '', spend: ins.spend || '0', impressions: ins.impressions || '0', clicks: ins.clicks || '0', leads: leadsAction?.value || '0' };
    });
    res.json({ configured: true, accountId: `act_${accountId}`, campaigns, next:data.paging?.next && data.paging.cursors?.after || '' });
  }));
  async function modify(id, build) {
    const col = collection();
    let result;
    if (!col) {
      result = build(memory.get(id));
      if (result) memory.set(id,result);
    } else {
      const ref = col.doc(id);
      result = await getDb().runTransaction(async tx => {
        const value = build((await tx.get(ref)).data());
        if (value) tx.set(ref,value);
        return value;
      });
    }
    if (result) await touch();
    return result;
  }
  async function updateLead(id, input, actor, bot=false) {
    if (!/^[\w-]{1,100}$/.test(id)) fail('Lid noto‘g‘ri');
    const employees = await getEmployees();
    return modify(id, current => {
      if (!current) fail('Lid topilmadi',404);
      if (input.revision !== undefined && input.revision !== (current.revision || '')) fail('Lid o‘zgardi. Kartani yopib, yangilang.',409);
      if (bot && current.ownerId && current.ownerId !== actor.id && actor.role !== 'super_admin') fail('Boshqa xodimga biriktirilgan.',403);
      if (bot && (current.status==='Rad etildi' || (current.status==='Sotuv' && (input.status || input.followUpDate)))) fail('Lid yopilgan. Avval CRMda qayta oching.');
      const status = input.status ?? current.status;
      if (!statuses.includes(status)) fail('Holat noto‘g‘ri');
      const saleDate = status === 'Sotuv' ? String(input.saleDate || saleDay(current) || today()) : '';
      if (saleDate && (!/^\d{4}-\d\d-\d\d$/.test(saleDate) || !Number.isFinite(Date.parse(saleDate)) || new Date(saleDate).toISOString().slice(0,10)!==saleDate || saleDate > today())) fail('Sotuv sanasi noto‘g‘ri yoki kelajakda.');
      const costPrice = amount(input.costPrice === undefined ? current.costPrice : input.costPrice);
      const salePrice = amount(input.salePrice === undefined ? current.salePrice : input.salePrice);
      const ownerId = bot ? current.ownerId || actor.id : String(input.ownerId ?? current.ownerId ?? '');
      const employee = employees.find(u => u.id === ownerId);
      if (ownerId && !employee) fail('Mas’ul xodim topilmadi yoki CRM ruxsati yo‘q.');
      const date = String(input.followUpDate ?? current.followUpDate ?? '');
      const time = date ? String(input.followUpTime || current.followUpTime || '09:00') : '';
      if (date && (!/^\d{4}-\d\d-\d\d$/.test(date) || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0,10)!==date || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time))) fail('Sana yoki vaqt noto‘g‘ri.');
      if (date && !ownerId) fail('Eslatma uchun mas’ul xodimni tanlang.');
      const changed = date !== (current.followUpDate || '') || time !== (current.followUpTime || '09:00') || ownerId !== (current.ownerId || '');
      const done = !!date && (['Sotuv','Rad etildi'].includes(status) || (input.followUpDone === undefined ? !changed && !!current.followUpDone : input.followUpDone === true || input.followUpDone === 'on'));
      const updatedAt = new Date().toISOString();
      const owner = employee?.name || String(input.owner ?? (ownerId === current.ownerId ? current.owner : '') ?? '').slice(0,120);
      const contact = status === 'Yangi' ? 'Aloqa qilinmagan' : status === 'Gaplashilmadi' ? status :
        ['Bog‘lanildi','Taklif yuborildi','Tasdiqlandi','Sotuv'].includes(status) ? 'Gaplashildi' : current.contact || (current.status === 'Yangi' ? 'Aloqa qilinmagan' : '');
      const note = bot ? String(input.appendNote || '').trim() : '';
      const notes = note ? [current.notes,note].filter(Boolean).join('\n') : String(input.notes ?? current.notes ?? '');
      const address = String(input.address ?? current.address ?? '').trim();
      const dimensions = String(input.dimensions ?? current.dimensions ?? '').trim();
      if (notes.length>2000 || address.length>400 || dimensions.length>500) fail('Izoh 2000, manzil 400, o‘lcham 500 belgidan oshmasin.');
      if (bot && input.updateKey && current.history?.some(e=>e.updateKey===input.updateKey)) return current;
      const event = {note,updateKey:bot ? input.updateKey || '' : '',contact,at:updatedAt, by: actor.username || actor.id || 'CRM', via:bot?'Telegram':'CRM',status,owner,date,time,done};
      return {...current,id,status,contact,ownerId,owner,notes,address,dimensions,saleDate,costPrice,salePrice,
        followUpDate:date,followUpTime:time,followUpDone:done, updatedAt, revision:crypto.randomUUID(),
        followUpVersion: changed || (current.followUpDone && !done) ? crypto.randomUUID() : current.followUpVersion || '',
        history:[event,...(current.history || [])].slice(0,100)};
    });
  }
  async function assign(id,key,revision,actor,via='Telegram') {
    if (!/^[\w-]{1,100}$/.test(id)) fail('Lid noto‘g‘ri');
    const person = (await getRecipients()).find(p=>p.key===key);
    if (!person) fail('Xodim botga ulanmagan yoki ro‘yxatdan chiqarilgan.');
    const task = {id:crypto.randomUUID(),at:new Date().toISOString(),by:actor.username || actor.id,via,
      recipient:person.name,role:person.role,key,state:'Yuborilmoqda'};
    const lead = await modify(id,old=>{
      if (!old || old.status!=='Sotuv') fail('Avval sotuvni saqlang.');
      if (old.ownerId && old.ownerId!==actor.id && actor.role!=='super_admin') fail('Boshqa xodimga biriktirilgan.',403);
      if (revision!==(old.revision || '')) fail('Lid o‘zgardi. Kartani qayta oching.',409);
      return {...old,revision:crypto.randomUUID(),updatedAt:task.at,tasks:[task,...(old.tasks || [])].slice(0,100)};
    });
    let delivered = false;
    try { await deliverTask(person,lead); delivered=true; } catch {}
    const result = await modify(id,old=>({...old,revision:crypto.randomUUID(),
      tasks:old.tasks.map(t=>t.id===task.id ? {...t,state:delivered?'Yuborildi':'Yuborilmadi'} : t)}));
    if (!delivered) fail('Telegram yetkazishni tasdiqlamadi. Kartani yangilab tekshiring.',502);
    return result;
  }
  app.get('/api/crm/recipients',authRequired,guard,wrap(async (_req,res)=>{
    res.json((await getRecipients()).map(({key,name,role})=>({key,name,role})));
  }));
  app.post('/api/crm/leads/:id/assign',authRequired,guard,wrap(async (req,res)=>{
    await assign(req.params.id,req.body.key,req.body.revision,req.user,'CRM');
    res.json({ok:true});
  }));
  app.patch('/api/crm/leads/:id', authRequired, guard, wrap(async (req,res) => {
    const saved = await updateLead(req.params.id,req.body,req.user);
    res.json({ok:true,revision:saved.revision});
  }));
  app.post('/api/crm/leads/:id/telegram-self',authRequired,guard,wrap(async (req,res) => {
    if (!req.user.id || !notifyLead) fail('Telegram hisobi topilmadi.');
    const col = collection();
    const lead = col ? (await col.doc(req.params.id).get()).data() : memory.get(req.params.id);
    if (!lead) fail('Lid topilmadi',404);
    const result = await notifyLead(lead,req.user.id);
    if (!result?.sent) fail('Xabar yuborilmadi. Shaxsiy Telegram hisobingiz botga ulanganini tekshiring.',502);
    res.json({ok:true});
  }));
  const adFields = 'id,created_time,field_data,ad_id,ad_name,adset_id,adset_name,campaign_id,campaign_name,form_id,platform,is_organic';
  async function storeAd(lead, notify) {
    const id = 'meta-'+lead.id;
    const fields = Object.fromEntries((lead.field_data || []).map(f => [String(f.name || '').toLowerCase(),(f.values || []).join(', ')]));
    const pick = (...names) => names.map(n => fields[n]).find(v => v && String(v).trim()) || '';
    const phoneKey = Object.keys(fields).find(k => /phone|telefon|raqam|номер|тел/i.test(k));
    const nameKey = Object.keys(fields).find(k => /name|ism|имя|fio|фио/i.test(k) && !/user|company|kompaniya/i.test(k));
    const source = /^(ig|instagram)$/i.test(lead.platform) ? 'Instagram Ads' : /^(fb|facebook)$/i.test(lead.platform) ? 'Facebook Ads' : 'Meta Lead Ads';
    const doc = {id, name:(pick('full_name') || [fields.first_name,fields.last_name].filter(Boolean).join(' ') || (nameKey && fields[nameKey]) || 'Meta lid').slice(0,120),
      phone:(pick('phone_number','phone') || (phoneKey && fields[phoneKey]) || '').slice(0,40),email:pick('email'),city:pick('city'),source, revision:crypto.randomUUID(),
      adId:lead.ad_id || '',adName:lead.ad_name || '',
      adSetId:lead.adset_id || '',adSetName:lead.adset_name || '',organic:typeof lead.is_organic === 'boolean' ? lead.is_organic : null,
      pageId:env().META_PAGE_ID, campaignId:lead.campaign_id || '',campaignName:lead.campaign_name || '',formId:lead.form_id || '',status:statuses[0],owner:'',notes:'',
      answers:Object.entries(fields).map(([key,value]) => key+': '+value).join('\n').slice(0,4000),
      createdAt:lead.created_time ? new Date(lead.created_time).toISOString() : new Date().toISOString()};
    const saved = await modify(id,old => {
      if (!old) return doc;
      const patch = {};
      for (const key of ['adId','adName','adSetId','adSetName','campaignId','campaignName','formId','organic','pageId','source']) {
        if (key==='source' && !lead.platform) continue;
        if (doc[key] !== null && doc[key] !== '' && doc[key] !== old[key]) patch[key]=doc[key];
      }
      return Object.keys(patch).length ? {...old,...patch} : null;
    });
    if (saved === doc) await touch(doc);
    if (saved === doc && notify && notifyLead) {
      const delivery = await notifyLead(doc).catch(()=>null);
      if (!delivery?.sent || delivery.failed) console.warn('CRM Meta Telegram delivery incomplete', {sent:delivery?.sent || 0,failed:delivery?.failed || 0});
    }
    return saved === doc;
  }
  app.post('/api/crm/import',authRequired,guard,admin,wrap(async (req,res) => {
    const {form,after} = req.body;
    if (form && !/^\d+$/.test(form)) fail('Forma ID noto‘g‘ri');
    const batch = await graph(form || env().META_PAGE_ID,form ? adFields : 'id',false,form ? '/leads' : '/leadgen_forms',after);
    const next = batch.paging?.next && batch.paging.cursors?.after || '';
    if (!form) return res.json({forms:batch.data.map(f=>f.id),next});
    let added = 0;
    for (const item of batch.data) {
      const age = Date.now() - Date.parse(item.created_time);
      if (await storeAd({form_id:form,...item},age >= 0 && age < 86400000)) added++;
    }
    res.json({added,next});
  }));
  // Zaxira sinxronlash: webhook biror sabab bilan kelmasa ham, oxirgi lidlar Graph API orqali tortib olinadi.
  async function readSyncState() {
    const doc = await getDb()?.collection('crm_state').doc('meta_sync').get().catch(() => null);
    return doc?.exists ? doc.data() : syncMemory;
  }
  let syncMemory = {}, syncing = null;
  async function syncRecentLeads({ hours = 48 } = {}) {
    if (syncing) return syncing;
    syncing = (async () => {
      const values = await loadEnv();
      if (required.some(k => !values[k])) return { configured: false, added: 0 };
      return context.run(values, async () => {
        const state = await readSyncState();
        const floor = Date.now() - hours * 3600000;
        // Oxirgi muvaffaqiyatli sinxrondan 10 daqiqa oldinroqdan boshlab olamiz (kechikkan lidlar uchun).
        const since = Math.floor(Math.max(floor, state.at ? Date.parse(state.at) - 600000 : floor) / 1000);
        const startedAt = new Date().toISOString();
        let added = 0, forms = 0, after = '';
        do {
          const batch = await graph(env().META_PAGE_ID,'id,status',false,'/leadgen_forms',after);
          for (const form of batch.data || []) {
            if (form.status && form.status !== 'ACTIVE') continue;
            forms++;
            let cursor = '';
            do {
              const page = await graph(form.id, adFields, false, '/leads', cursor,
                { filtering: JSON.stringify([{ field: 'time_created', operator: 'GREATER_THAN', value: since }]) });
              for (const item of page.data || []) {
                const age = Date.now() - Date.parse(item.created_time);
                if (await storeAd({ form_id: form.id, ...item }, age >= 0 && age < 86400000)) added++;
              }
              cursor = page.paging?.next && page.paging.cursors?.after || '';
            } while (cursor);
          }
          after = batch.paging?.next && batch.paging.cursors?.after || '';
        } while (after);
        const result = { at: startedAt, added, forms };
        syncMemory = result;
        await getDb()?.collection('crm_state').doc('meta_sync').set(result).catch(() => {});
        return { configured: true, ...result };
      });
    })().finally(() => { syncing = null; });
    return syncing;
  }
  app.post('/api/crm/sync', authRequired, guard, wrap(async (_req, res) => {
    res.json(await syncRecentLeads());
  }));
  async function instagram(entry) {
    if (!env().META_INSTAGRAM_ID || String(entry.id) !== env().META_INSTAGRAM_ID) return;
    const events = [];
    for (const m of entry.messaging || []) {
      if (!m.message?.mid || m.message.is_echo || m.message.is_deleted) continue;
      events.push({from:m.sender,key:m.message.mid,text:m.message.text || '[Media]',source:'Instagram Direct',timestamp:m.timestamp});
    }
    for (const c of entry.changes || []) {
      if (c.field !== 'comments' || !c.value?.id) continue;
      events.push({from:c.value.from,key:c.value.id,text:c.value.text,source:'Instagram izoh',timestamp:Number(entry.time)*1000});
    }
    for (const e of events) {
      const sender = String(e.from?.id || '');
      if (!/^\d{1,24}$/.test(sender) || sender === String(entry.id)) continue;
      const id = 'ig-'+entry.id+'-'+sender;
      const item = {key:e.key,source:e.source,text:String(e.text || '').slice(0,2000),at:new Date(Number(e.timestamp)||Date.now()).toISOString()};
      const result = await modify(id,old => {
        if (old?.messages?.some(m=>m.key === item.key)) return null;
        const messages = [item,...(old?.messages || [])].sort((a,b)=>b.at.localeCompare(a.at)).slice(0,80);
        return {id,name:'Instagram '+sender,phone:'',source:e.source,status:'Yangi',owner:'',notes:'',createdAt:item.at,...old,
          ...(e.from.username ? {name:'@'+e.from.username} : {}),messages,lastInbound:messages[0].at,revision:crypto.randomUUID()};
      });
      if (result && notifyLead) await notifyLead({...result,source:e.source,notes:item.text}).catch(()=>{});
    }
  }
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
      if (req.body.object === 'instagram') { await instagram(entry); continue; }
      if (String(entry.id) !== env().META_PAGE_ID) continue;
      for (const change of entry.changes || []) {
        if (change.field !== 'leadgen') continue;
        const id = String(change.value?.leadgen_id || '');
        if (!/^\d+$/.test(id)) return res.sendStatus(400);
        let lead;
        try { lead = await graph(id,adFields); }
        catch { lead = await graph(id,'created_time,field_data,ad_id,form_id'); }
        await storeAd({...lead,id,ad_id:lead.ad_id || change.value.ad_id,form_id:lead.form_id || change.value.form_id},true);
      }
    }
    res.json({ ok: true });
  }));
  return { sendReminders, updateLead, listLeads, assign, syncRecentLeads };
};
