// ── Bajaj agent on WhatsApp ───────────────────────────────────────────────────
// Answers ONLY people who come from a Meta ad, or from the website form (its ready-made
// WhatsApp message). Everyone else (existing clients, friends, suppliers) gets nothing,
// is not stored and never reaches the model.
//
// One marker row per lead (role 'system', type 'ad') holds what we know about it.
// No marker = not our conversation.

import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { prisma } from '../lib/prisma.js';
import { evolutionProvider } from '../whatsapp/evolutionProvider.js';
import { transcribeAudioBase64 } from './transcription.js';
import { BAJAJ_BUSINESS_ID, Card, LeadStatus, PHOTO_MODELS, PhotoModel, chat, gavePhone, isHidden, readConfig, siteLead, writeConfig } from './bajajAgent.js';

// The number is linked with OrderFlow's own QR code, from an OrderFlow account whose
// shop is called "Bajaj" or "Bajaj Maroc". The first such account to receive a message is
// remembered, so nobody can take the agent over by signing up with the same name.
const SHOP_NAMES = ['bajaj', 'bajaj maroc'];
const instances = new Map<string, { mine: boolean; at: number }>();

export async function isBajajInstance(instanceName: string): Promise<boolean> {
  const known = instances.get(instanceName);
  // "No" is only remembered for a minute: the shop can be renamed later.
  if (known && (known.mine || Date.now() - known.at < 60_000)) return known.mine;
  const shop = await prisma.business.findFirst({ where: { whatsappInstanceName: instanceName } });
  if (!shop) return false; // not saved yet: ask again next time
  let mine = false;
  if (SHOP_NAMES.includes(plain(shop.name))) {
    const cfg = await readConfig();
    if (!cfg.live?.shopId) await writeConfig({ ...cfg, live: { mode: 'test', testPhones: [], ...cfg.live, shopId: shop.id } });
    mine = (cfg.live?.shopId ?? shop.id) === shop.id;
  }
  instances.set(instanceName, { mine, at: Date.now() });
  return mine;
}

/** The OrderFlow account that owns the WhatsApp number (the conversations stay under BAJAJ_BUSINESS_ID). */
async function shopId(): Promise<string | null> {
  return (await readConfig()).live?.shopId ?? null;
}

async function send(phone: string, text: string) {
  const id = await shopId();
  if (!id) throw new Error('no WhatsApp number linked');
  const parts = outgoing(text);
  for (let i = 0; i < parts.length; i++) {
    if (i > 0) await new Promise((r) => setTimeout(r, BUBBLE_MS + Math.random() * BUBBLE_MS));
    await evolutionProvider.sendText(id, phone, parts[i], { force: true });
  }
}

// Photos of the bikes, in assets/bajaj. Sent only when the client asks for them.
const PHOTOS: Record<PhotoModel, string[]> = {
  N125: ['n125-violet', 'n125-rouge'],
  N250: ['n250-noir-1', 'n250-noir-2'],
  NS400Z: ['ns400z-rouge-1', 'ns400z-rouge-2'],
};
const photoCaption = (m: PhotoModel) => `Pulsar ${m}`;
const PHOTO_CAPTIONS = (Object.keys(PHOTOS) as PhotoModel[]).map(photoCaption);
const photoFiles = new Map<string, string>();

async function photo(name: string): Promise<string> {
  let file = photoFiles.get(name);
  if (!file) {
    file = (await readFile(new URL(`../../assets/bajaj/${name}.jpg`, import.meta.url))).toString('base64');
    photoFiles.set(name, file);
  }
  return file;
}

/** One bike: all its photos. Several bikes: one photo each. */
async function sendPhotos(phone: string, models: PhotoModel[]) {
  const id = await shopId();
  if (!id) return;
  for (const m of models) {
    for (const name of models.length > 1 ? PHOTOS[m].slice(0, 1) : PHOTOS[m]) {
      try {
        await evolutionProvider.sendImage(id, phone, await photo(name), photoCaption(m), { force: true });
      } catch (err) {
        console.error(`[bajaj-live] photo ${name} not sent:`, err); // the text still goes out
      }
    }
  }
}

type Json = Record<string, unknown>;
type Mode = 'off' | 'test' | 'on';

const GROUP_MS = Number(process.env.BAJAJ_GROUP_MS || 7_000); // several quick messages → one answer
// The ad writes the first message itself, in French. Wait a little for the client's own
// words, so the welcome goes out once and in the client's language.
const AD_WAIT_MS = Number(process.env.BAJAJ_AD_WAIT_MS || 20_000);
const BUBBLE_MS = Number(process.env.BAJAJ_BUBBLE_MS || 1_500); // 1.5 to 3 s between two messages
const STALE_MS = 60 * 60_000;       // no reply for 1 h → the unfinished lead goes to the CRM
const MAX_ANSWERS = 15;             // then a salesperson takes over: caps what one chatty client can cost
const MAX_AGE_S = 15 * 60;          // ignore old messages replayed when the phone reconnects

// Backup when WhatsApp drops the ad reference: the exact text pre-filled in the ads.
// Loose fragments of the ad's automatic welcome, so a colleague takeover is told apart from it.
const WELCOMES = ['bienvenue chez bajaj', 'dites nous comment nous pouvons', 'comment pouvons nous vous aider', 'merci de l interet', 'merci pour votre interet'];

const AD_TEXTS = [
  "Bonjour, je veux plus d'informations sur les motos Bajaj",
  "Bonjour, je veux plus d'informations sur la Pulsar N250",
  "Bonjour, je veux plus d'informations sur la Pulsar NS400Z",
].map(plain);
// Facebook writes this one itself when someone taps the WhatsApp button of a post.
const POST_TEXT = plain('Bonjour ! Puis-je en savoir plus à ce sujet ?');
const isAdText = (text: string) => AD_TEXTS.includes(plain(text)) || plain(text) === POST_TEXT;

// Arabic runs right to left, so a phone shows "36 000 DH" as "DH 000 36". Prices and
// measures are wrapped in two invisible marks that keep them in reading order.
const LTR = '\u2066', END = '\u2069', NBSP = '\u00A0', RTL_LINE = '\u200F';
const MARKS = /[\u2066\u2069\u200F]/g;

export function keepNumbers(text: string): string {
  if (!/[\u0600-\u06FF]/.test(text)) return text;
  const start = /^[^\u0600-\u06FFA-Za-z]*[A-Za-z]/.test(text) ? RTL_LINE : ''; // starts with "N250"
  return start + text
    .replace(/(?<!\d)(\d{1,3})[ .\u00A0\u202F]?(\d{3})\s*(?:DHS?|MAD|درهم)(?![A-Za-z])/gi, `${LTR}$1${NBSP}$2${NBSP}DH${END}`)
    .replace(/(?<![\w.,])\d+(?:[.,]\d+)?\s?(?:km\/h|km|cc|ch|Nm|kg|L|%)(?![A-Za-z])/g, (m) => LTR + m.replace(/\s/g, NBSP) + END);
}

/** The exact messages that leave for WhatsApp. */
const outgoing = (reply: string) => bubbles(reply).map(keepNumbers);

/** Like a person typing, in 1 to 3 messages: the value, the price, then the question. */
export function bubbles(reply: string): string[] {
  const m = reply.trim().match(/^([\s\S]*(?:[.!?؟…]|\p{Extended_Pictographic}\uFE0F?))\s+([^\n]+[?؟](?:\s*\p{Extended_Pictographic}\uFE0F?)?)$/u);
  const answer = m ? m[1].trim() : reply.trim(), out = [answer];
  const s = answer.split(/(?<=[.!?؟…])\s+/);
  if (answer.length > 120 && s.length > 1) {
    const price = s.findIndex((x, i) => i > 0 && /\d\s*(DH|dirhams?|درهم)/i.test(x));
    let cut = price;
    if (cut < 0) { // no price: cut near the middle
      let len = 0;
      cut = s.findIndex((x) => (len += x.length) >= answer.length / 2) + 1;
      if (cut < 1 || cut >= s.length) cut = s.length - 1;
    }
    out.splice(0, 1, s.slice(0, cut).join(' '), s.slice(cut).join(' '));
  }
  if (m) out.push(m[2].trim());
  return out;
}

interface Lead {
  adId: string | null;
  adTitle: string | null;
  name: string | null;
  test: boolean;
  card: Card | null;
  status: LeadStatus;
  crm: 'none' | 'partial' | 'full';
  site?: boolean; // filled the website form: already in the CRM
  photos?: PhotoModel[]; // already sent
}

function plain(s: string): string {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const samePhone = (a: string, b: string) => {
  const x = a.replace(/\D/g, '').slice(-9), y = b.replace(/\D/g, '').slice(-9);
  return x.length === 9 && x === y;
};

/** The ad, or the Facebook/Instagram post with a WhatsApp button, a message came from; null = neither. */
export function findAd(data: Json): { id: string | null; title: string | null } | null {
  let found: { id: string | null; title: string | null } | null = null;
  const walk = (v: unknown, depth: number) => {
    if (found || depth > 7 || !v || typeof v !== 'object') return;
    const o = v as Json;
    const ad = obj(o.externalAdReply);
    if (ad.sourceType === 'ad' || str(ad.ctwaClid)) {
      found = { id: str(ad.sourceId), title: str(ad.title) };
      return;
    }
    if (o.entryPointConversionSource === 'post_cta') {
      // "post-" keeps these leads apart from the paid ads in the CRM.
      found = { id: `post-${str(ad.sourceId) ?? 'inconnu'}`, title: str(ad.title) };
      return;
    }
    if (/ctwa_ad|fb_ads/i.test(`${o.entryPointConversionSource ?? ''} ${o.conversionSource ?? ''}`)) {
      found = { id: str(ad.sourceId), title: str(ad.title) };
      return;
    }
    // A quoted message can carry someone else's ad reference: don't look inside it.
    for (const [k, child] of Object.entries(o)) if (k !== 'quotedMessage') walk(child, depth + 1);
  };
  walk(data.message, 0);
  walk(data.contextInfo, 0);
  return found;
}

function content(message: Json): { text: string; audio: Json | null } {
  const inner = obj(obj(message.ephemeralMessage).message);
  const m = Object.keys(inner).length ? inner : message;
  const text = str(m.conversation) ?? str(obj(m.extendedTextMessage).text) ?? str(obj(m.imageMessage).caption) ?? '';
  return { text, audio: m.audioMessage ? obj(m.audioMessage) : null };
}

// ── Lead marker ───────────────────────────────────────────────────────────────

async function getLead(phone: string) {
  const row = await prisma.conversationMessage.findFirst({
    where: { businessId: BAJAJ_BUSINESS_ID, phone, role: 'system', type: 'ad' },
  });
  return row ? { id: row.id, data: JSON.parse(row.content) as Lead } : null;
}

async function saveLead(id: string, data: Lead) {
  await prisma.conversationMessage.update({ where: { id }, data: { content: JSON.stringify(data) } });
}

async function humanHandled(phone: string): Promise<boolean> {
  return !!(await prisma.conversationMessage.findFirst({ where: { businessId: BAJAJ_BUSINESS_ID, phone, type: 'human' } }));
}

// ── Incoming messages ─────────────────────────────────────────────────────────

const seen = new Set<string>();
const pending = new Map<string, { items: { text: string; audioKey?: Json; mime?: string }[]; timer: NodeJS.Timeout }>();
const running = new Map<string, Promise<void>>();
const received = new Map<string, number>(); // messages per client, to spot one that arrives during an answer
const postponed = new Map<string, number>(); // answers dropped in a row, so someone who never stops writing still gets one
const MAX_POSTPONED = 2;

export async function handleBajajWebhook(payload: Json): Promise<void> {
  const event = String(payload.event ?? '').toLowerCase().replace('_', '.');
  if (event !== 'messages.upsert') return;
  const list = Array.isArray(payload.data) ? payload.data : [payload.data];
  for (const item of list) await handleMessage(obj(item));
}

async function handleMessage(data: Json): Promise<void> {
  const key = obj(data.key);
  // Contacts hidden behind a privacy id (@lid) carry their real number next to it.
  // Clients with a WhatsApp username have no number at all: their private id is then the address.
  const jids = [key.remoteJid, key.remoteJidAlt, key.senderPn].map((v) => String(v ?? ''));
  const jid = jids.find((v) => v.endsWith('@s.whatsapp.net')) ?? jids.find((v) => v.endsWith('@lid'));
  if (!jid || String(key.remoteJid).endsWith('@g.us')) return;
  const phone = jid.split('@')[0].split(':')[0] + (jid.endsWith('@lid') ? '@lid' : '');

  const id = String(key.id ?? '');
  if (id) {
    if (seen.has(id)) return; // WhatsApp can deliver the same message twice
    seen.add(id);
    if (seen.size > 3000) seen.delete(seen.values().next().value as string);
  }
  const sentAt = Number(data.messageTimestamp ?? 0);
  if (sentAt && Date.now() / 1000 - sentAt > MAX_AGE_S) return;

  const { text, audio } = content(obj(data.message));

  if (key.fromMe === true) {
    await handleOutgoing(phone, text);
    return;
  }
  if (!text && !audio) return;

  const { live } = await readConfig();
  const mode: Mode = live?.mode ?? 'test';
  if (mode === 'off') return;
  const isTest = !isHidden(phone) && (live?.testPhones ?? []).some((p) => samePhone(p, phone));
  if (mode === 'test' && !isTest) return;

  const ad = findAd(data) ?? (AD_TEXTS.includes(plain(text)) ? { id: null, title: null } : null);
  const site = !!siteLead(text);
  const known = await getLead(phone);
  if (known) {
    if (site && !known.data.site) await saveLead(known.id, { ...known.data, site });
  } else {
    if (!ad && !site && !isTest) return; // not from an ad, a post or the website form: stay silent
    const lead: Lead = {
      adId: ad?.id ?? null, adTitle: ad?.title ?? null, name: str(data.pushName),
      test: isTest, card: null, status: 'en_cours', crm: 'none', site,
    };
    await prisma.conversationMessage.create({
      data: { businessId: BAJAJ_BUSINESS_ID, phone, role: 'system', type: 'ad', content: JSON.stringify(lead) },
    });
    console.log(site ? '[bajaj-live] new website lead' : `[bajaj-live] new ad lead (${ad?.id ?? 'text match / test phone'})`);
  }

  received.set(phone, (received.get(phone) ?? 0) + 1);
  const wait = pending.get(phone);
  if (wait) clearTimeout(wait.timer);
  const items = [...(wait?.items ?? []), { text, audioKey: !text && audio ? key : undefined, mime: str(audio?.mimetype) ?? undefined }];
  const delay = items.every((i) => isAdText(i.text)) ? AD_WAIT_MS : GROUP_MS;
  pending.set(phone, { items, timer: setTimeout(() => flush(phone), delay) });
}

function flush(phone: string) {
  const items = pending.get(phone)?.items ?? [];
  const upTo = received.get(phone);
  pending.delete(phone);
  // One answer at a time per client.
  const next = (running.get(phone) ?? Promise.resolve())
    .then(() => respond(phone, items, upTo))
    .catch((err) => console.error('[bajaj-live] reply failed:', err))
    .finally(() => { if (running.get(phone) === next) running.delete(phone); });
  running.set(phone, next);
}

async function respond(phone: string, items: { text: string; audioKey?: Json; mime?: string }[], upTo?: number) {
  if (await humanHandled(phone)) return;
  const texts: string[] = [];
  for (const it of items) {
    if (it.text) { texts.push(it.text); continue; }
    const media = it.audioKey ? await evolutionProvider.getMediaBase64((await shopId()) ?? '', it.audioKey).catch(() => null) : null;
    const t = media ? (await transcribeAudioBase64(media.base64, media.mimetype || it.mime)).trim() : '';
    if (t && !t.startsWith('[Audio')) texts.push(t);
  }
  if (!texts.length) {
    const ask = "Je n'ai pas pu écouter votre message vocal. Pouvez-vous me l'écrire ? 🙏";
    await prisma.conversationMessage.create({ data: { businessId: BAJAJ_BUSINESS_ID, phone, role: 'assistant', type: 'text', content: ask } });
    await send(phone, ask);
    return;
  }

  const mine = { businessId: BAJAJ_BUSINESS_ID, phone, role: 'assistant' };
  const answers = await prisma.conversationMessage.count({ where: { ...mine, type: { in: ['text', 'closed', 'done'] } } });
  if (answers >= MAX_ANSWERS) {
    if (await prisma.conversationMessage.findFirst({ where: { ...mine, type: 'limit' } })) return;
    const bye = goodbye(texts.join(' '), isHidden(phone));
    await prisma.conversationMessage.create({ data: { ...mine, type: 'limit', content: bye } });
    await send(phone, bye);
    const lead = await getLead(phone);
    if (lead && lead.data.crm !== 'full' && qualified(phone, lead.data)) await sendToCrm(phone, lead.id, lead.data, true);
    return;
  }

  const result = await chat(phone, texts.join('\n').slice(0, 1500));
  if (result.silent) return;
  if (await humanHandled(phone)) return; // someone from the team answered meanwhile
  if (received.get(phone) !== upTo && (postponed.get(phone) ?? 0) < MAX_POSTPONED) {
    // The client wrote again while this answer was being prepared: forget it, the next one
    // covers all his messages. Otherwise he gets two answers asking for the same thing.
    postponed.set(phone, (postponed.get(phone) ?? 0) + 1);
    await prisma.conversationMessage.delete({ where: { id: result.messageId } });
    return;
  }
  postponed.delete(phone);
  if (result.photos.length) await sendPhotos(phone, result.photos);
  await send(phone, result.reply);

  const lead = await getLead(phone);
  if (!lead) return;
  const photos = [...(lead.data.photos ?? []), ...result.photos];
  // A website lead just confirmed (cash, or credit accepted): photos of the bike it chose, unless it already got them.
  const confirmed = (s: LeadStatus) => s === 'hot' || s === 'a_verifier';
  if (lead.data.site && confirmed(result.status) && !confirmed(lead.data.status)) {
    const chosen = PHOTO_MODELS.filter((m) => m === result.card.modele && !photos.includes(m));
    if (chosen.length) await sendPhotos(phone, chosen);
    photos.push(...chosen);
  }
  const data: Lead = { ...lead.data, card: result.card, status: result.status, photos };
  await saveLead(lead.id, data);
  if (qualified(phone, data) && data.crm !== 'full') await sendToCrm(phone, lead.id, data, true);
}

function goodbye(text: string, hidden: boolean): string {
  if (hidden) { // no number to call
    if (/[\u0600-\u06FF]/.test(text)) return 'شكرا على اهتمامكم. واحد من المستشارين ديالنا غادي يجاوبكم هنا 🙏';
    if (/\b(salam|wach|chno|ch7al|bghit|dyal|kayn|3la|wla)/i.test(text)) return "Chokran 3la l'intérêt dyalkom. Commercial dyalna ghadi yjawbkom hna 🙏";
    return 'Merci pour votre intérêt. Un commercial va vous répondre ici 🙏';
  }
  if (/[\u0600-\u06FF]/.test(text)) return 'شكرا على اهتمامكم. واحد من المستشارين ديالنا غادي يتصل بيكم باش يجاوبكم على كلشي 🙏';
  if (/\b(salam|wach|chno|ch7al|bghit|dyal|kayn|3la|wla)/i.test(text)) return "Chokran 3la l'intérêt dyalkom. Commercial dyalna ghadi y3iyet likom bach yjawbkom 3la kolchi 🙏";
  return "Merci pour votre intérêt. Un commercial va vous appeler pour répondre à toutes vos questions 🙏";
}

/** A message sent from the business phone: our own echo, or a colleague who takes over. */
async function handleOutgoing(phone: string, text: string) {
  if (!(await getLead(phone))) return;
  if (PHOTO_CAPTIONS.includes(text.trim())) return; // our own photo coming back
  const norm = (s: string) => s.replace(MARKS, '').replace(/\s+/g, ' ').trim().toLowerCase();
  const recent = await prisma.conversationMessage.findMany({
    where: { businessId: BAJAJ_BUSINESS_ID, phone, role: 'assistant' },
    orderBy: { createdAt: 'desc' },
    take: 10,
  });
  if (text && recent.some((m) => [m.content, ...bubbles(m.content), ...outgoing(m.content)].some((part) => norm(part) === norm(text)))) return;
  // Meta's automatic ad welcome leaves from the business number; never a colleague.
  if (WELCOMES.some((w) => plain(text).includes(w))) return;
  // A message from the business number before the agent has even replied is that
  // welcome or an auto-reply, not a human stepping in: ignore it so the agent stays live.
  if (!recent.length) return;
  await prisma.conversationMessage.create({
    data: { businessId: BAJAJ_BUSINESS_ID, phone, role: 'assistant', type: 'human', content: text || '[média]' },
  });
  console.log('[bajaj-live] a colleague took over, the agent stays silent in this chat');
}

// ── CRM ───────────────────────────────────────────────────────────────────────
// Same project and same public, insert-only key as the website form.

const CRM_URL = 'https://atmhogszqcskjedmvhdm.supabase.co/rest/v1/leads';
const CRM_KEY = 'sb_publishable_Ractp8htLqSb0ESxsCs2Og_KTEi7PKz';
const MODELS: Record<string, string> = { N125: 'Pulsar N125', N250: 'Pulsar N250', RS200: 'Pulsar RS200', NS400Z: 'Pulsar NS 400Z' };
const SITUATIONS: Record<string, string> = {
  cdi: 'Salarié CDI (plus d’1 an)', cdd: 'Salarié CDD', 'auto-entrepreneur': 'Auto-entrepreneur',
  societe: 'Chef d’entreprise / Société', 'auto-ecole': 'Auto-école', retraite: 'Retraité',
  militaire: 'Militaire / Forces auxiliaires', informel: 'Secteur informel', autre: 'Autre',
};

export function crmRow(phone: string, d: Lead, complete: boolean) {
  const c = d.card;
  const local = isHidden(phone) ? null : phone.startsWith('212') ? '0' + phone.slice(3) : '+' + phone;
  const given = c?.telephone && gavePhone(c) ? c.telephone : null;
  const paiement = c?.paiement === 'cash' ? 'Au comptant' : c?.paiement === 'credit' ? 'Crédit à 0 %' : null;
  const situation = c?.situation ?? null;
  const facts = [
    c?.permis && `🪪 Permis: ${c.permis}`,
    c?.delai && `📅 ${c.delai}`,
    paiement && `💳 ${paiement}${situation ? ` (${SITUATIONS[situation] ?? situation})` : ''}`,
  ].filter(Boolean).join(' · ');
  const head = !complete ? '⏸ Conversation WhatsApp incomplète'
    : d.status === 'non_eligible' ? '⚠️ Non éligible au crédit (agent WhatsApp)'
    : d.status === 'a_verifier' ? '⚠️ À vérifier avec le lead' : '🔥 Agent WhatsApp';
  return {
    id: randomUUID(),
    nom: (d.test ? 'TEST - ' : '') + (c?.nom ?? d.name ?? 'Lead WhatsApp'),
    telephone: given ?? local,
    ville: c?.ville ?? null,
    modele: (c?.modele && MODELS[c.modele]) || null,
    paiement,
    situation_pro: (situation && SITUATIONS[situation]) || null,
    source: 'whatsapp',
    notes: [head + (facts ? ' · ' + facts : ''), !local ? `📱 WhatsApp : ${d.name ?? 'pseudo'} (numéro caché, donné par le client)` : given && !samePhone(given, phone) ? `📱 WhatsApp: ${local}` : ''].filter(Boolean).join('\n'),
    utm_source: 'whatsapp',
    utm_content: d.adId ?? '',
    utm_term: d.adTitle ?? '',
  };
}

// A WhatsApp lead reaches the CRM only once it is real and qualified: it gave its name
// and city AND it is eligible (cash, or credit with an accepted situation). Incomplete
// conversations and credit-refused leads are never pushed — they would only clutter the CRM.
// When WhatsApp hides the number, the client must have given one too.
// Website leads are already there: the form put them in.
const qualified = (phone: string, d: Lead) =>
  !d.site && (d.status === 'hot' || d.status === 'a_verifier') && !!d.card?.nom && !!d.card?.ville
  && (!isHidden(phone) || gavePhone(d.card));

async function sendToCrm(phone: string, id: string, data: Lead, complete: boolean) {
  try {
    const res = await fetch(CRM_URL, {
      method: 'POST',
      headers: { apikey: CRM_KEY, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
      body: JSON.stringify(crmRow(phone, data, complete)),
    });
    if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 300)}`);
    await saveLead(id, { ...data, crm: complete ? 'full' : 'partial' });
  } catch (err) {
    console.error('[bajaj-live] CRM:', err); // the sweep below tries again
  }
}

/** Leads who stopped answering, and leads the CRM refused the first time. */
export async function sweepLeads(now = Date.now()) {
  const rows = await prisma.conversationMessage.findMany({
    where: { businessId: BAJAJ_BUSINESS_ID, role: 'system', type: 'ad', createdAt: { gte: new Date(now - 3 * 86_400_000) } },
  });
  for (const row of rows) {
    const data = JSON.parse(row.content) as Lead;
    if (data.crm !== 'none') continue;
    const last = await prisma.conversationMessage.findFirst({
      where: { businessId: BAJAJ_BUSINESS_ID, phone: row.phone, role: { in: ['user', 'assistant'] } },
      orderBy: { createdAt: 'desc' },
    });
    if (now - (last ?? row).createdAt.getTime() < STALE_MS) continue;
    if (qualified(row.phone, data)) await sendToCrm(row.phone, row.id, data, true);
  }
}
setInterval(() => { sweepLeads().catch((err) => console.error('[bajaj-live] sweep:', err)); }, 10 * 60_000).unref();

// ── Mode (test page) ───────────────────────────────────────────

export async function liveState() {
  const { live } = await readConfig();
  const [shop, leads] = await Promise.all([
    live?.shopId
      ? prisma.business.findUnique({ where: { id: live.shopId } })
      : prisma.business.findFirst({ where: { name: { in: SHOP_NAMES, mode: 'insensitive' }, whatsappInstanceName: { not: null } } }),
    prisma.conversationMessage.count({ where: { businessId: BAJAJ_BUSINESS_ID, role: 'system', type: 'ad' } }),
  ]);
  return { linked: !!shop, connected: !!shop?.whatsappConnected, mode: live?.mode ?? 'test', testPhones: live?.testPhones ?? [], leads };
}

export async function setLive(mode: Mode, testPhones: string[]) {
  const cfg = await readConfig();
  await writeConfig({ ...cfg, live: { ...cfg.live, mode, testPhones } });
  return liveState();
}
