const crypto = require("crypto");

module.exports = function registerSiteFunnel(app, {
  authRequired,
  canAccess,
  getDb,
  memoryAllowed = false,
  uploadPhoto,
  streamTelegramPhoto
}) {
  const portfolioMemory = new Map();
  const redirectMemory = new Map();

  const canManage = (req, res, next) => {
    if (!req.user || req.user.role === "client" || req.user.role === "viewer") {
      return res.status(403).json({ error: "Sayt va portfolio boshqaruvi uchun ruxsat kerak." });
    }
    if (req.user.role === "super_admin" || canAccess(req, "crm") || canAccess(req, "designs")) {
      return next();
    }
    return res.status(403).json({ error: "CRM yoki Dizaynlar ruxsati kerak." });
  };

  const wrap = fn => async (req, res) => {
    try {
      await fn(req, res);
    } catch (err) {
      res.status(err.publicStatus || 500).json({ error: err.publicMessage || err.message || "Server xatosi." });
    }
  };

  const cleanText = (v, max = 200) => String(v || "").trim().slice(0, max);

  function portfolioCollection() {
    const db = getDb();
    if (!db && !memoryAllowed) throw Object.assign(new Error("Database unavailable"), { publicStatus: 503 });
    return db?.collection("portfolio_items") || null;
  }

  function redirectCollection() {
    const db = getDb();
    if (!db && !memoryAllowed) throw Object.assign(new Error("Database unavailable"), { publicStatus: 503 });
    return db?.collection("smart_redirects") || null;
  }

  async function listPortfolio(onlyPublished = true) {
    const col = portfolioCollection();
    const items = col
      ? (await col.orderBy("createdAt", "desc").limit(200).get()).docs.map(d => ({ ...d.data(), id: d.id }))
      : [...portfolioMemory.values()].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    return onlyPublished ? items.filter(item => item.published !== false) : items;
  }

  async function normalizePhotos(rawPhotos, userId) {
    const list = Array.isArray(rawPhotos) ? rawPhotos.slice(0, 6) : [];
    const result = [];
    for (const entry of list) {
      if (!entry) continue;
      if (typeof entry === "object" && entry.fileId && /^[\w-]{10,200}$/.test(String(entry.fileId))) {
        const fileId = String(entry.fileId);
        result.push({ fileId, url: `/api/portfolio/photo/${encodeURIComponent(fileId)}` });
        continue;
      }
      const rawUrl = typeof entry === "string" ? entry.trim() : String(entry.url || "").trim();
      if (!rawUrl) continue;
      if (/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(rawUrl)) {
        if (rawUrl.length > 1400000) {
          throw Object.assign(new Error("Har bir rasm 1 MB dan oshmasligi kerak."), { publicStatus: 413, publicMessage: "Har bir rasm 1 MB dan oshmasligi kerak." });
        }
        if (uploadPhoto) {
          try {
            const fileId = await uploadPhoto(rawUrl, userId);
            if (fileId) {
              result.push({ fileId, url: `/api/portfolio/photo/${encodeURIComponent(fileId)}` });
              continue;
            }
          } catch {
            // Telegram ulanmagan yoki xato bo'lsa, base64 ko'rinishida saqlaymiz
          }
        }
        result.push({ url: rawUrl });
        continue;
      }
      if (/^(https?:\/\/|\/api\/portfolio\/photo\/|assets\/)/i.test(rawUrl) && rawUrl.length <= 1000) {
        result.push({ url: rawUrl });
      }
    }
    return result;
  }

  app.get("/api/portfolio", wrap(async (_req, res) => {
    const items = await listPortfolio(true);
    res.json({ items });
  }));

  app.get("/api/portfolio/all", authRequired, canManage, wrap(async (_req, res) => {
    const items = await listPortfolio(false);
    res.json({ items });
  }));

  app.post("/api/portfolio", authRequired, canManage, wrap(async (req, res) => {
    const title = cleanText(req.body?.title, 140);
    if (!title) return res.status(400).json({ error: "Ish nomini kiriting." });
    const photos = await normalizePhotos(req.body?.photos, req.user.id);
    if (!photos.length) return res.status(400).json({ error: "Kamida 1 ta rasm yuklang." });
    const now = new Date().toISOString();
    const id = `work-${crypto.randomUUID()}`;
    const doc = {
      id,
      title,
      category: cleanText(req.body?.category, 60) || "Tashqi reklama",
      description: cleanText(req.body?.description, 2000),
      dimensions: cleanText(req.body?.dimensions, 120),
      material: cleanText(req.body?.material, 120),
      priceText: cleanText(req.body?.priceText, 80),
      featured: req.body?.featured === true,
      published: req.body?.published !== false,
      photos,
      createdBy: req.user.username || "",
      createdAt: now,
      updatedAt: now
    };
    const col = portfolioCollection();
    if (col) await col.doc(id).set(doc);
    else portfolioMemory.set(id, doc);
    res.status(201).json({ item: doc });
  }));

  app.put("/api/portfolio/:id", authRequired, canManage, wrap(async (req, res) => {
    const id = cleanText(req.params.id, 100);
    if (!/^[\w-]+$/.test(id)) return res.status(400).json({ error: "Noto‘g‘ri ID." });
    const col = portfolioCollection();
    const existing = col ? (await col.doc(id).get()).data() : portfolioMemory.get(id);
    if (!existing) return res.status(404).json({ error: "Ish topilmadi." });
    const title = cleanText(req.body?.title ?? existing.title, 140);
    if (!title) return res.status(400).json({ error: "Ish nomini kiriting." });
    const photos = req.body?.photos ? await normalizePhotos(req.body.photos, req.user.id) : existing.photos;
    if (!photos?.length) return res.status(400).json({ error: "Kamida 1 ta rasm bo‘lishi kerak." });
    const updated = {
      ...existing,
      title,
      category: cleanText(req.body?.category ?? existing.category, 60) || "Tashqi reklama",
      description: cleanText(req.body?.description ?? existing.description, 2000),
      dimensions: cleanText(req.body?.dimensions ?? existing.dimensions, 120),
      material: cleanText(req.body?.material ?? existing.material, 120),
      priceText: cleanText(req.body?.priceText ?? existing.priceText, 80),
      featured: req.body?.featured !== undefined ? req.body.featured === true : !!existing.featured,
      published: req.body?.published !== undefined ? req.body.published !== false : existing.published !== false,
      photos,
      updatedAt: new Date().toISOString()
    };
    if (col) await col.doc(id).set(updated);
    else portfolioMemory.set(id, updated);
    res.json({ item: updated });
  }));

  app.delete("/api/portfolio/:id", authRequired, canManage, wrap(async (req, res) => {
    const id = cleanText(req.params.id, 100);
    if (!/^[\w-]+$/.test(id)) return res.status(400).json({ error: "Noto‘g‘ri ID." });
    const col = portfolioCollection();
    if (col) await col.doc(id).delete();
    else portfolioMemory.delete(id);
    res.json({ ok: true });
  }));

  app.get("/api/portfolio/photo/:fileId", wrap(async (req, res) => {
    const fileId = cleanText(req.params.fileId, 200);
    if (!/^[\w-]+$/.test(fileId)) return res.sendStatus(400);
    const items = await listPortfolio(true);
    const allowed = items.some(item => (item.photos || []).some(p => p.fileId === fileId));
    if (!allowed || !streamTelegramPhoto) return res.sendStatus(404);
    await streamTelegramPhoto(fileId, res);
  }));

  // --- Smart Redirects (yuboraman.uz uslubidagi yo'naltirish havolalari) ---
  function isSafeTarget(url) {
    if (!url) return true;
    return /^(https?:\/\/|tg:\/\/|mailto:|tel:|\/(?!\/))/i.test(url);
  }

  async function listRedirects() {
    const col = redirectCollection();
    return col
      ? (await col.orderBy("createdAt", "desc").limit(200).get()).docs.map(d => ({ ...d.data(), id: d.id }))
      : [...redirectMemory.values()].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  }

  app.get("/api/redirects", authRequired, canManage, wrap(async (_req, res) => {
    res.json({ redirects: await listRedirects() });
  }));

  app.post("/api/redirects", authRequired, canManage, wrap(async (req, res) => {
    const slug = String(req.body?.slug || "").trim().toLowerCase().replace(/[^a-z0-9_-]/g, "");
    if (!slug || slug.length < 2 || slug.length > 60) {
      return res.status(400).json({ error: "Qisqa nom (slug) kamida 2 ta lotin harf/raqamdan iborat bo‘lsin." });
    }
    const targetUrl = cleanText(req.body?.targetUrl, 600);
    if (!isSafeTarget(targetUrl)) {
      return res.status(400).json({ error: "Manzil http://, https://, tg://, tel: yoki / bilan boshlanishi kerak." });
    }
    const col = redirectCollection();
    const existing = col ? (await col.doc(slug).get()).data() : redirectMemory.get(slug);
    const now = new Date().toISOString();
    const doc = {
      id: slug,
      slug,
      title: cleanText(req.body?.title, 120) || slug,
      targetUrl,
      service: cleanText(req.body?.service, 120),
      utmSource: cleanText(req.body?.utmSource, 80) || "meta",
      utmCampaign: cleanText(req.body?.utmCampaign, 120),
      clicks: existing?.clicks || 0,
      createdAt: existing?.createdAt || now,
      updatedAt: now
    };
    if (col) await col.doc(slug).set(doc);
    else redirectMemory.set(slug, doc);
    res.status(existing ? 200 : 201).json({ redirect: doc });
  }));

  app.delete("/api/redirects/:id", authRequired, canManage, wrap(async (req, res) => {
    const slug = String(req.params.id || "").trim().toLowerCase().replace(/[^a-z0-9_-]/g, "");
    if (!slug) return res.status(400).json({ error: "Noto‘g‘ri slug." });
    const col = redirectCollection();
    if (col) await col.doc(slug).delete();
    else redirectMemory.delete(slug);
    res.json({ ok: true });
  }));

  async function handleRedirect(req, res) {
    const slug = String(req.params.slug || "").trim().toLowerCase().replace(/[^a-z0-9_-]/g, "");
    if (!slug) return res.redirect(302, "/");
    const col = redirectCollection();
    const item = col ? (await col.doc(slug).get()).data() : redirectMemory.get(slug);
    if (!item) return res.redirect(302, `/?ref=${encodeURIComponent(slug)}#zayavka`);
    const nextClicks = (Number(item.clicks) || 0) + 1;
    if (col) col.doc(slug).set({ clicks: nextClicks, lastClickAt: new Date().toISOString() }, { merge: true }).catch(() => {});
    else redirectMemory.set(slug, { ...item, clicks: nextClicks, lastClickAt: new Date().toISOString() });

    let dest = item.targetUrl || "/";
    if (dest.startsWith("/")) {
      const url = new URL(dest, "http://local.invalid");
      if (item.service && !url.searchParams.has("service")) url.searchParams.set("service", item.service);
      url.searchParams.set("ref", slug);
      if (item.utmSource && !url.searchParams.has("utm_source")) url.searchParams.set("utm_source", item.utmSource);
      if (item.utmCampaign && !url.searchParams.has("utm_campaign")) url.searchParams.set("utm_campaign", item.utmCampaign);
      for (const [k, v] of Object.entries(req.query || {})) {
        if (/^(utm_|fbclid|gclid)/.test(k) && typeof v === "string") url.searchParams.set(k, v);
      }
      if (!url.hash && !item.targetUrl) url.hash = "#zayavka";
      return res.redirect(302, url.pathname + url.search + url.hash);
    }
    return res.redirect(302, dest);
  }

  app.get("/go/:slug", wrap(handleRedirect));
  app.get("/y/:slug", wrap(handleRedirect));
};
