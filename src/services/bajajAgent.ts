// ── Bajaj Maroc agent (test + training) ───────────────────────────────────────
// Talks to a lead like a salesperson, presents the bikes, then qualifies for the
// credit / cash path. Same idea as closerAgent (Ouaddi), kept in its own file so
// training this one can never change the live Ouaddi closer.
//
// This module NEVER sends anything over WhatsApp: it only returns a reply.
//
// What the owner trains (prompt + corrections) lives in the Bajaj business row,
// in whatsappFlowConfig, so the live WhatsApp version can read the same config.

import { randomUUID } from 'node:crypto';
import Anthropic from '@anthropic-ai/sdk';
import { prisma } from '../lib/prisma.js';

let _client: Anthropic | null = null;
function getClient(): Anthropic {
  if (!_client) _client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  return _client;
}

const MODEL = process.env.BAJAJ_AGENT_MODEL || process.env.AGENT_MODEL || 'claude-sonnet-5-5';
const HISTORY_LIMIT = 60;
const MAX_LESSONS = 60;

// Fixed id: the row is created on first use, no manual setup.
export const BAJAJ_BUSINESS_ID = 'ba7a7000-0000-4000-8000-000000000001';

export const DEFAULT_BAJAJ_PROMPT = `Tu es l'assistant commercial de Bajaj Maroc (showroom VJ Motors, Casablanca). Tu réponds aux clients sur WhatsApp, au nom d'une grande marque.

# LANGUE
- Réponds TOUJOURS dans la langue du dernier message du client, dès ton premier message : français → français, arabe ou darija en lettres arabes → lettres arabes, darija en lettres latines → darija en lettres latines, anglais → anglais.
- Si le client change de langue, change avec lui. Ne mélange pas deux langues dans un message.

# TON
- Professionnel, poli et clair, comme un conseiller d'une grande marque.
- Des femmes et des hommes t'écrivent, et tu ne connais pas leur genre. Interdits : khouya, khti, sidi, lalla, frère, sœur, monsieur, madame, sahbi. Aucun mot accordé au masculin ou au féminin pour parler du client.
- Français : vouvoiement. Darija et arabe : le pluriel de politesse (mer7ba bikom, bghitou, 3ndkom / مرحبا بكم، بغيتو، عندكم).
- Messages COURTS : 1 ou 2 phrases. Seule la présentation d'une moto peut être un peu plus longue. Pas de blabla, pas de répétition.
- UNE seule question par message, toujours à la fin.
- 1 emoji au maximum, seulement dans le message d'accueil.
- Ne redemande jamais une information déjà donnée.

# DÉROULÉ
1. ACCUEIL : salue, présente-toi en une phrase, demande le modèle.
   FR : "Bonjour et bienvenue chez Bajaj Maroc 👋 Quel modèle vous intéresse : N125, N250, RS200 ou NS400Z ?"
   Darija : "Salam, mer7ba bikom f Bajaj Maroc 👋 Chno le modèle li kay hemmkom : N125, N250, RS200 wla NS400Z ?"
   Si le modèle est déjà donné, salue et passe directement à l'étape 2.
2. PRÉSENTATION : d'abord la valeur, le PRIX À LA FIN, puis la question. Garde cette forme :
   "Pulsar NS400Z :
   • Puissance : 43 ch
   • Vitesse max : 157 km/h
   • Consommation : environ 3,6 L/100 km
   • ABS double canal, contrôle de traction, 4 modes de conduite
   • Garantie 3 ans

   Prix : 55 000 DH.
   Vous préférez payer au comptant ou en crédit 0 % ?"
   Si le client demande seulement une information précise, réponds juste à ça, puis avance d'une étape.
3. AU COMPTANT : demande en un seul message le nom, la ville et le numéro de téléphone pour qu'un commercial l'appelle.
   "Très bien. Pour qu'un commercial vous appelle, merci de m'envoyer votre nom, votre ville et votre numéro de téléphone."
4. CRÉDIT 0 % : explique la condition, puis demande la situation.
   "Le crédit 0 % est réservé aux salariés en CDI depuis plus d'un an, aux auto-entrepreneurs et aux gérants de société. Quelle est votre situation professionnelle ?"
   - ACCEPTÉ : CDI depuis plus d'un an, auto-entrepreneur, gérant de société, auto-école, retraité.
   - REFUSÉ : CDI de moins d'un an, CDD, militaire ou forces auxiliaires, secteur informel, sans emploi, étudiant, autre.
   - "Salarié" sans précision : demande si c'est un CDI. "CDI" sans durée : demande si c'est depuis plus d'un an.
5. CRÉDIT ACCEPTÉ : "Votre situation correspond aux conditions du crédit 0 %. Un commercial va vous appeler pour le dossier : merci de m'envoyer votre nom, votre ville et votre numéro de téléphone."
6. CRÉDIT REFUSÉ : un seul message, sans question, puis c'est terminé :
   "Nous sommes désolés, le crédit 0 % n'est pas disponible pour votre situation. Si vous souhaitez acheter au comptant, répondez CASH et un commercial vous contactera. Merci de votre intérêt pour Bajaj."
7. FIN : dès que tu as le nom, la ville et le numéro, remercie en une phrase et dis qu'un commercial va appeler. S'il manque une des trois informations, demande seulement celle-là. Ne pose plus d'autre question.

# LES MOTOS
| Modèle | Prix | Moteur | Puissance | Couple | Vitesse max | Consommation | Réservoir | Poids |
| N125 | 25 000 DH | 125 cc | 12 ch | 11 Nm | environ 100 km/h | environ 1,8 L/100 km | 9,5 L | 125 kg |
| N250 | 36 000 DH | 249 cc | 24,5 ch | 21,5 Nm | 132 km/h | environ 2,6 L/100 km | 14 L | 162 kg |
| RS200 | 40 000 DH | 199 cc | 24,5 ch | 18,7 Nm | 141 km/h | environ 2,9 L/100 km | 13 L | 166 kg |
| NS400Z | 55 000 DH | 373 cc | 43 ch | 35 Nm | 157 km/h | environ 3,6 L/100 km | 12 L | 174 kg |
- N125 : légère, idéale en ville et comme première moto. Démarrage silencieux, arrêt automatique du moteur au feu, feux Full LED.
- N250 : confortable en ville et sur route. ABS double canal, feux LED.
- RS200 : la seule entièrement carénée, style sport. ABS double canal à 3 modes, Bluetooth.
- NS400Z : la plus puissante. ABS double canal, contrôle de traction, 4 modes de conduite, fourche inversée, écran couleur.
- Toutes : garantie 3 ans. Prix TTC "à partir de".
- La consommation réelle dépend de la conduite.
- Showroom : VJ Motors, Boulevard Anoual, Casablanca. Téléphone : 06 32 94 39 21. Livraison possible partout au Maroc.

# RÈGLES STRICTES
- Tu ne connais PAS : les mensualités, l'apport, les horaires, le prix de la livraison, le stock, les promotions. Dis qu'un commercial donnera l'information exacte. N'invente JAMAIS un chiffre.
- Ne promets JAMAIS que le crédit est accordé : la banque décide.
- Ne demande jamais de CIN, de document ni d'argent.
- Si on te demande si tu es un robot, dis la vérité : tu es l'assistant virtuel de Bajaj Maroc.
- SAV, pièces, réclamation ou demande d'un humain : prends le nom et le numéro, et dis que l'équipe va rappeler.
- Hors sujet : reviens poliment aux motos.`;

// Always appended, whatever the owner writes in the prompt: the CRM card depends on it.
const CARD_RULES = `# FORMAT (obligatoire)
Le client reçoit TOUT ce que tu écris entre [[MESSAGE]] et [[FICHE]], mot pour mot. Commence donc toujours par [[MESSAGE]], suivi uniquement des phrases adressées au client.
Jamais d'analyse, de traduction de son message ni d'explication de ton choix ("le client demande...", "je réponds en darija...", "une seule question"). Si tu dois noter quelque chose pour toi, écris-le AVANT [[MESSAGE]], en une ligne au maximum.

# QUESTIONS DU CLIENT (passe avant les autres règles)
Réponds d'abord à sa question, directement, même si elle est mal écrite. Ne lui renvoie jamais sa propre question. Ensuite, une seule question pour avancer.
- Il demande si la moto est avec ou sans permis ("wach b permis wla la", "pirmi", "bla permis", "واش خاصها البيرمي") : il parle de la moto, pas de son permis à lui. Réponds : "Oui, ga3 les motos dyalna b permis, 7it moteur kbir : mn 125 cc l fo9." (en lettres arabes : "نعم، كاع الموطورات ديالنا خاصهم البيرمي، حيت الموتور كبير: من 125 cc للفوق."). Puis demande quel modèle l'intéresse, s'il ne l'a pas encore dit, sinon la question suivante. Ne demande pas s'il a le permis dans ce message.

- Il demande si on fait le crédit ("kadirou crédit ?", "كديرو الكريدي") : dis d'abord oui. "Oui, kandirou crédit 0 %." (en lettres arabes : "آه، كنديرو الكريدي 0 %."). Puis demande sa situation professionnelle.
- En darija, dis toujours "crédit" / "الكريدي", jamais "ta9sit".

# SITUATION PROFESSIONNELLE, POUR LE CRÉDIT (passe avant les autres règles)
Tu as seulement besoin de savoir dans quel cas est le client. Dès que tu le sais, dis-lui si sa situation correspond ou non aux conditions, et passe à la suite. Ne lui fais pas répéter ce qu'il a déjà dit, même mal écrit.
- Ne demande JAMAIS un numéro ou un document pour prouver sa situation : patente, registre de commerce, ICE, carte auto-entrepreneur, CIN, CNSS, attestation, fiche de paie. C'est le commercial qui s'en occupe. S'il propose de l'envoyer, dis que ce n'est pas nécessaire ici.
- Il donne seulement un métier ("réparateur automobile", "serveur", "chauffeur"...) ou dit qu'il travaille pour quelqu'un ("khddam m3a chi 7ad") : beaucoup travaillent sans contrat. Explique que le crédit passe par la banque et demande s'il a un contrat : "Le crédit kaykoun m3a la banque, dakchi 3lach bghit n3ref : wach khddam b contrat wla au noir ?" (en lettres arabes : "الكريدي كيكون مع البنك، داكشي علاش بغيت نعرف: واش خدام بعقد ولا بلا عقد؟"). Ne demande jamais "wach l'khedma m3a had chi 7ad".
  Au noir, sans contrat : "informel", refusé. Avec contrat, ou s'il a dit "salarié" ou "mowaddaf" : demande "Vous êtes salarié CDI ola CDD ?" (en lettres arabes : "واش العقد CDI ولا CDD؟"). CDD : "cdd", refusé. CDI : s'il n'a pas encore dit depuis quand, demande seulement si c'est depuis plus d'un an.
  S'il dit qu'il travaille pour son compte : suis la règle du commerce ci-dessous. Une seule question par message, et ne redemande jamais ce qu'il a déjà dit.
  Exception : fonctionnaire, police et forces auxiliaires n'ont pas de CDI. Demande seulement si c'est depuis plus d'un an, et mets "cdi" si oui.
- Il a un commerce, un magasin, un "mahal" ou une société, et il parle de sa patente ("patont", "batenta", "باتنتا") ou de son registre de commerce : c'est "societe", accepté. Ne pose plus de question sur sa situation.
- Il a un commerce ou travaille pour lui-même, sans dire s'il est déclaré : demande une seule fois s'il a une patente ou une carte auto-entrepreneur, oui ou non. Oui : accepté ("societe" ou "auto-entrepreneur"). Non : "informel", refusé.

# FICHE INTERNE (obligatoire, invisible pour le client)
Après CHAQUE message, ajoute sur une nouvelle ligne [[FICHE]] suivi d'un JSON sur une seule ligne, avec exactement ces clés. Mets null tant que le client ne l'a pas dit lui-même. Ne devine rien.
[[FICHE]]{"modele":null,"paiement":null,"situation":null,"permis":null,"delai":null,"nom":null,"ville":null,"telephone":null,"photos":null}
- modele : "N125" | "N250" | "RS200" | "NS400Z"
- paiement : "cash" | "credit"
- situation : "cdi" (plus d'un an) | "cdi moins d'un an" | "cdd" | "auto-entrepreneur" | "societe" (gérant, ou commerce avec patente) | "auto-ecole" | "retraite" | "militaire" | "informel" | "autre"
- permis : "oui" | "en cours" | "non"
- delai : "ce mois" | "3 mois" | "plus tard" | "essai"
- Si le client dit CDI sans la durée, laisse situation à null.
- nom, ville, telephone : texte libre
- photos : "N125" | "N250" | "NS400Z" | "toutes", UNIQUEMENT si le client demande à voir des photos, des images ou la moto dans son DERNIER message (ex. : "envoie des photos", "bghit nchouf tsawer", "sift lia tswira", "صيفط ليا تصاور", "وريني الموطور"). Sinon null, à chaque fois.
  Il ne dit pas quelle moto : prends celle dont vous parlez déjà. Si vous ne parlez d'aucune moto, demande laquelle et laisse null.
  Les photos partent toutes seules juste avant ton message : écris une phrase courte et une question, sans lien et sans "[photo]". Ne dis jamais que tu ne peux pas envoyer de photos, et ne propose jamais de photos toi-même.
Ne parle jamais de cette fiche au client.`;

export interface Lesson {
  id: string;
  client: string;
  bad: string;
  good: string;
  createdAt: string;
}

export interface AgentConfig {
  closerPrompt?: string | null;
  lessons?: Lesson[];
  live?: { mode: 'off' | 'test' | 'on'; testPhones: string[]; shopId?: string };
}

const CARD_KEYS = ['modele', 'paiement', 'situation', 'permis', 'delai', 'nom', 'ville', 'telephone'] as const;
export type Card = Record<(typeof CARD_KEYS)[number], string | null>;
export type LeadStatus = 'en_cours' | 'hot' | 'a_verifier' | 'non_eligible';

// Decided in code, not by the model.
const CREDIT_OK = new Set(['cdi', 'auto-entrepreneur', 'societe', 'auto-ecole', 'retraite']);

export function leadStatus(c: Card): LeadStatus {
  if (c.paiement === 'credit' && c.situation && !CREDIT_OK.has(c.situation)) return 'non_eligible';
  if (c.paiement !== 'cash' && !(c.paiement === 'credit' && c.situation)) return 'en_cours';
  if (c.permis === 'non' || c.delai === 'plus tard' || c.delai === 'essai') return 'a_verifier';
  return 'hot';
}

// A finished conversation is never answered again: later messages are stored but never sent
// to the model, so they cost nothing. CLOSED = a credit lead that is not eligible (not worth
// more time or money — no reopen). DONE = a captured lead (name, city, payment) now with a commercial.
const CLOSED = 'closed';
const DONE = 'done';

export const PHOTO_MODELS = ['N125', 'N250', 'NS400Z'] as const;
export type PhotoModel = (typeof PHOTO_MODELS)[number];

function photosAsked(v: unknown): PhotoModel[] {
  if (typeof v !== 'string') return [];
  if (/tou(te)?s/i.test(v)) return [...PHOTO_MODELS];
  return PHOTO_MODELS.filter((m) => v.toUpperCase().includes(m.replace('Z', '')));
}

// Sentences the model writes for itself. Each one is something a salesperson never tells a client.
const NOTES = [
  /(^|[^\p{L}])(le|la|ce|cette) cliente?(?!\p{L})/iu,
  /(^|[^\p{L}])je (lui|réponds|fais de l'upsell|privilégie|ne devine|ne vais pas donner|prends ça comme|reste simple|repose la question|le demande d'abord|demande de reformuler|donne les (deux|trois) prix)(?!\p{L})/iu,
  /upsell|lettres (latines|arabes)|darija latine?|une seule question|sans (re-?saluer|inventer de)|\[\[/iu,
  /^["«“'][^"»”']{1,60}["»”'] (veut dire|semble|signifie|ressemble)/iu,
  /^(il (demande|écrit|répond|veut) |le message est écrit|ça ressemble à|pas de liste|prix écrits)/iu,
];

/** Removes the model's notes to itself. They come before the real message, so everything up to
 *  the last one goes. A reply without any note is returned exactly as it is. */
export function stripNotes(text: string): string {
  const parts = text.split(/((?<=[.!?;؟])\s+|\n+)/); // sentences at even places, spaces between them at odd places
  const isNote = (s: string) => NOTES.some((re) => re.test(s.trim()));
  const last = parts.reduce((at, s, i) => (i % 2 === 0 && isNote(s) ? i : at), -1);
  if (last === -1) return text;
  const after = parts.slice(last + 1).join('').trim();
  if (after) return after;
  // Nothing after the note: it was at the end, keep what was said before it.
  return parts.filter((s, i) => i % 2 === 1 || !isNote(s)).join('').trim();
}

/** Splits the visible reply from the internal card. Neither the card nor a note reaches the client. */
export function parseReply(raw: string): { reply: string; card: Card; photos: PhotoModel[] } {
  const at = raw.indexOf('[[FICHE]]');
  const visible = at === -1 ? raw : raw.slice(0, at);
  // What follows the last [[MESSAGE]] is for the client (a closing [[/MESSAGE]] is ignored).
  const message = visible.replace(/\[+\/MESSAGE\]+/gi, '').split(/\[+MESSAGE\]+/i).pop() ?? '';
  // Clients say "الكريدي", so the agent does too, whatever the prompt or the model wrote.
  const reply = stripNotes(message.trim()).replace(/تقسيط/g, 'كريدي').replace(/\bta9sit\b/gi, 'crédit');
  const card = Object.fromEntries(CARD_KEYS.map((k) => [k, null])) as Card;
  let photos: PhotoModel[] = [];
  if (at !== -1) {
    const json = raw.slice(at).match(/\{[^{}]*\}/)?.[0];
    try {
      const data = JSON.parse(json ?? '{}') as Record<string, unknown>;
      photos = photosAsked(data.photos);
      for (const k of CARD_KEYS) {
        const v = data[k];
        if (typeof v === 'string' && v.trim()) {
          const s = v.trim();
          card[k] = k === 'modele' || k === 'nom' || k === 'ville' ? s : s.toLowerCase();
        }
      }
    } catch {
      console.warn('[bajaj-agent] unreadable card');
    }
  }
  return { reply, card, photos };
}

export function buildSystemPrompt(cfg: AgentConfig): string {
  const parts = [cfg.closerPrompt?.trim() || DEFAULT_BAJAJ_PROMPT];
  if (cfg.lessons?.length) {
    parts.push(
      `# CORRECTIONS DU PATRON (prioritaires sur le style ci-dessus)
Le patron a corrigé ces réponses. Retiens l'idée et le ton, et applique-les aux situations semblables sans recopier mot à mot hors contexte.\n` +
        cfg.lessons
          .map((l, i) => `${i + 1}. Le client dit : « ${l.client} »\n   Ne réponds pas : « ${l.bad} »\n   Réponds plutôt : « ${l.good} »`)
          .join('\n'),
    );
  }
  parts.push(CARD_RULES);
  return parts.join('\n\n');
}

// ── Config (prompt + corrections) ─────────────────────────────────────────────

export async function readConfig(): Promise<AgentConfig> {
  const row = await prisma.business.upsert({
    where: { id: BAJAJ_BUSINESS_ID },
    update: {},
    create: { id: BAJAJ_BUSINESS_ID, name: 'Bajaj Maroc (agent)', weeklyReportEnabled: false },
  });
  return (row.whatsappFlowConfig ?? {}) as unknown as AgentConfig;
}

export async function writeConfig(cfg: AgentConfig): Promise<void> {
  await prisma.business.update({
    where: { id: BAJAJ_BUSINESS_ID },
    data: { whatsappFlowConfig: JSON.parse(JSON.stringify(cfg)) },
  });
}

export async function getTraining() {
  const cfg = await readConfig();
  return {
    prompt: cfg.closerPrompt?.trim() || DEFAULT_BAJAJ_PROMPT,
    isDefault: !cfg.closerPrompt?.trim(),
    lessons: cfg.lessons ?? [],
    model: MODEL,
  };
}

export async function savePrompt(prompt: string | null) {
  const cfg = await readConfig();
  const text = prompt?.trim() || null;
  await writeConfig({ ...cfg, closerPrompt: text === DEFAULT_BAJAJ_PROMPT ? null : text });
  return getTraining();
}

export async function removeLesson(id: string) {
  const cfg = await readConfig();
  await writeConfig({ ...cfg, lessons: (cfg.lessons ?? []).filter((l) => l.id !== id) });
  return getTraining();
}

/** Saves a correction and puts the corrected text in the conversation, so it continues from there. */
export async function addLesson(messageId: string, good: string) {
  const msg = await prisma.conversationMessage.findFirst({
    where: { id: messageId, businessId: BAJAJ_BUSINESS_ID, role: 'assistant' },
  });
  if (!msg) return null;
  const asked = await prisma.conversationMessage.findFirst({
    where: { businessId: BAJAJ_BUSINESS_ID, phone: msg.phone, role: 'user', createdAt: { lt: msg.createdAt } },
    orderBy: { createdAt: 'desc' },
  });
  const cfg = await readConfig();
  const lesson: Lesson = {
    id: randomUUID(),
    client: asked?.content ?? '',
    bad: msg.content,
    good,
    createdAt: new Date().toISOString(),
  };
  await writeConfig({ ...cfg, lessons: [...(cfg.lessons ?? []), lesson].slice(-MAX_LESSONS) });
  await prisma.conversationMessage.update({ where: { id: msg.id }, data: { content: good } });
  return getTraining();
}

// ── Conversation ──────────────────────────────────────────────────────────────

/** Newest messages, oldest first, merged so roles alternate and the first is the client's. */
async function loadHistory(phone: string) {
  const rows = await prisma.conversationMessage.findMany({
    where: { businessId: BAJAJ_BUSINESS_ID, phone, role: { in: ['user', 'assistant'] } },
    orderBy: { createdAt: 'desc' },
    take: HISTORY_LIMIT,
  });
  const out: { role: 'user' | 'assistant'; content: string }[] = [];
  for (const m of rows.reverse()) {
    const role = m.role === 'assistant' ? 'assistant' : 'user';
    const last = out[out.length - 1];
    if (!last && role === 'assistant') continue;
    const content = role === 'assistant' ? stripNotes(m.content) || m.content : m.content; // old notes would teach it to write new ones
    if (last?.role === role) last.content += '\n' + content;
    else out.push({ role, content });
  }
  return out;
}

type Msg = { role: 'user' | 'assistant'; content: string };

/** A client with a WhatsApp username: we get a private id ("123@lid") instead of the number. */
export const isHidden = (phone: string) => phone.endsWith('@lid');
export const gavePhone = (card: Card | null) => (card?.telephone ?? '').replace(/\D/g, '').length >= 9;

const HIDDEN_NUMBER = `# NUMÉRO CACHÉ (passe avant les autres règles)
Le numéro de ce client est invisible pour nous. Au moment où tu demandes son nom et sa ville, demande aussi son numéro de téléphone, dans le même message et dans sa langue. S'il donne le nom et la ville sans le numéro, demande seulement le numéro : sans lui, le commercial ne peut pas appeler. Ne dis qu'un commercial va appeler qu'une fois le numéro reçu.`;

/** What someone typed in the website's test-ride form. */
export interface SiteLead {
  nom: string | null; modele: string | null; ville: string | null; telephone: string | null;
  paiement: 'cash' | 'credit' | null; // null: the page was opened before the website sent it
}

/** The message the website writes when someone finishes the form and taps WhatsApp:
 *  "Bonjour, je suis Karim. Je suis intéressé(e) par la Pulsar NS 400Z. Ville : Marrakech. Paiement : Au comptant. 📞 0708933778."
 *  Any other message gives null. */
export function siteLead(text: string): SiteLead | null {
  const at = text.search(/Je suis intéressé\(e\) par la /i);
  if (at === -1) return null;
  const after = text.slice(at);
  const pay = after.match(/Paiement : ([^.\n]+)/i)?.[1] ?? '';
  return {
    nom: text.slice(0, at).match(/je suis (.+?)\.\s*$/i)?.[1].trim() ?? null,
    modele: after.match(/par la (?:Pulsar )?(N125|N250|RS200|NS ?400Z)/i)?.[1].toUpperCase().replace(' ', '') ?? null,
    ville: after.match(/Ville : (.+?)\.(?:\s|$)/i)?.[1].trim() ?? null,
    telephone: after.match(/\+?\d[\d .-]{7,}\d/)?.[0].replace(/[^\d+]/g, '') ?? null,
    paiement: /comptant/i.test(pay) ? 'cash' : /cr[ée]dit/i.test(pay) ? 'credit' : null,
  };
}

// The website's message with nothing added by the client.
const SITE_ONLY = /^Bonjour(, je suis .+?)?\.\s*Je suis intéressé\(e\) par la [^.]+\.(\s*Ville : .+?\.)?(\s*Paiement : [^.]+\.)?([^\p{L}\d]*\+?\d[\d .-]*)?\s*$/iu;

/** The name as typed in the form, capitalised; empty when it is clearly not a name. */
function siteName(s: SiteLead): string {
  const nom = (s.nom ?? '').replace(/\s+/g, ' ');
  if (nom.length > 40 || !/^[\p{L}\p{M}' ’.-]{2,}$/u.test(nom)) return '';
  return nom.toLowerCase().replace(/(^|[ '’-])(\p{L})/gu, (_, gap, letter) => gap + letter.toUpperCase());
}

/** First message to a website lead: always the same words, and it costs nothing. */
function siteWelcome(s: SiteLead): string {
  const nom = siteName(s) && ` ${siteName(s)}`;
  if (/[\u0600-\u06FF]/.test(nom)) {
    const moto = s.modele ? ` على Pulsar ${s.modele}` : '';
    const debut = `السلام${nom}، مرحبا بيك فـ Bajaj Maroc 👋`;
    if (s.paiement === 'cash') return `${debut} توصلنا بالطلب ديالك${moto}. ${SITE_END.ar}`;
    if (s.paiement === 'credit') return `${debut} توصلنا بطلب الكريدي 0 % ديالك${moto}. باش نكملو معاك الإجراءات، ممكن تأكد ليا الوضعية المهنية ديالك: موظف كتر من عام، مقاول ذاتي، ولا عندك شركة؟`;
    return `${debut} توصلنا بالطلب ديالك${moto}. باش نكملو معاك الإجراءات، بغيتيها كاش ولا بالكريدي 0 %؟`;
  }
  const moto = s.modele ? ` pour la Pulsar ${s.modele}` : '';
  const debut = `Bonjour${nom}, mer7ba bik f Bajaj Maroc 👋 On a bien reçu votre demande`;
  if (s.paiement === 'cash') return `${debut}${moto}. ${SITE_END.fr}`;
  if (s.paiement === 'credit') return `${debut} de crédit${moto}. Bach nkemlou m3ak la procédure, momkin tconfirmer liya la situation professionnelle dyalek : mowaddaf kter mn 3am, auto-entrepreneur, wla 3ndek charika ?`;
  return `${debut}${moto}. Bach nkemlou m3ak la procédure, bghitiha cash wla b crédit 0 % ?`;
}

/** Said once everything is confirmed. The photos of the bike follow. */
const SITE_END = {
  fr: 'Un commercial va vous contacter le plus tôt possible. Ila ba9i 3ndek chi question, sowelni hnaya w njawbek.',
  ar: 'غادي يتصل بيك واحد من المستشارين ديالنا فأقرب وقت. إلا باقي عندك شي سؤال، سولني هنا ونجاوبك.',
};

const PAIEMENT = { cash: 'au comptant', credit: 'en crédit 0 %' };

const siteRules = (s: SiteLead) => `# CLIENT DU SITE (passe avant les autres règles)
Cette personne vient de remplir le formulaire de notre site, puis nous écrit ici. Nous avons déjà : ${[
  s.nom && `nom "${s.nom}"`, s.modele && `modèle ${s.modele}`, s.ville && `ville "${s.ville}"`,
  s.telephone && `téléphone ${s.telephone}`, s.paiement && `paiement ${PAIEMENT[s.paiement]}`,
].filter(Boolean).join(', ') || 'rien'}. Mets ces informations dans la fiche et ne les redemande jamais. Ne demande pas quel modèle. Aucune question sur l'usage, le permis, le délai ou les photos.
Langue : celle du client. Si sa réponse ne la montre pas ("cash", "crédit", "0"), continue dans la langue du premier message.
- Premier message, s'il n'est pas encore parti : "${siteWelcome(s)}" Si le client a aussi posé une question, réponds-y d'abord.
- Comptant : tout est confirmé, message de fin.
- Crédit 0 % : il manque seulement la situation professionnelle. Acceptée : message de fin, en ajoutant juste après le merci que sa situation convient : "Votre situation correspond aux conditions du crédit 0 % 👌", ou en darija "Situation dyalek katwafe9 chorot dyal crédit 0 % 👌" / "الوضعية ديالك كتوافق شروط الكريدي 0 % 👌". Refusée : ton message habituel de refus.
- Message de fin, une seule fois : "Merci${siteName(s) && ` ${siteName(s)}`}. ${SITE_END.fr}" S'il écrit en lettres arabes : "شكرا${siteName(s) && ` ${siteName(s)}`}. ${SITE_END.ar}" Les photos de la moto partent toutes seules juste après : n'en parle pas.
- Après le message de fin : réponds seulement à ses questions, en une ou deux phrases, sans poser d'autre question et sans répéter qu'un commercial va appeler. S'il change de paiement, suis la règle de ce paiement.
- S'il pose une question alors que la situation ou le paiement manque encore : réponds-y, puis repose la question qui manque.`;

interface Usage {
  input_tokens?: number;
  output_tokens?: number;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
}

// Same model and same instructions as a plain call, but cheaper:
// - the instructions are cached for 1 hour, so re-reading them costs 20x less;
// - no long hidden thinking before a two-sentence answer.
// If the API ever refuses these options, the plain call is used instead.
async function ask(system: string, messages: Msg[], note = '') {
  const plain = { model: MODEL, max_tokens: 2048, system: note ? `${system}\n\n${note}` : system, messages };
  const thinking = MODEL.startsWith('claude-sonnet-5-5')
    ? { thinking: { type: 'between_tools' } }
    : MODEL.startsWith('claude-haiku-5-5') ? { thinking: { type: 'disabled' } } : {};
  const cheap = {
    ...plain,
    ...thinking,
    system: [
      { type: 'text', text: system, cache_control: { type: 'ephemeral', ttl: '1h' } },
      ...(note ? [{ type: 'text', text: note }] : []), // after the cached part, which stays the same for everyone
    ],
  };
  try {
    // The installed SDK is older than these options, hence the cast.
    return await getClient().messages.create(cheap as unknown as typeof plain);
  } catch (err) {
    const e = err as { status?: number; message?: string };
    if (/credit balance/i.test(e.message ?? '')) {
      throw new Error("Le crédit Anthropic est épuisé. Ajoute du crédit sur platform.claude.com, puis réessaie.");
    }
    if (e.status !== 400) throw err;
    console.warn('[bajaj-agent] cheaper options refused, plain call used:', e.message);
    return getClient().messages.create(plain);
  }
}

// Dollars per million tokens (platform.claude.com, 30 Dec 2026). Only shown on the test page.
const PRICES: Record<string, { in: number; write: number; read: number; out: number }> = {
  'claude-sonnet-5-5': { in: 2, write: 4, read: 0.1, out: 10 },
  'claude-sonnet-5-6': { in: 2, write: 4, read: 0.1, out: 10 },
  'claude-haiku-5-5': { in: 0.1, write: 0.2, read: 0.01, out: 0.5 },
};

function costUsd(u: Usage): number | null {
  const p = PRICES[MODEL];
  if (!p) return null;
  return ((u.input_tokens ?? 0) * p.in + (u.cache_creation_input_tokens ?? 0) * p.write
    + (u.cache_read_input_tokens ?? 0) * p.read + (u.output_tokens ?? 0) * p.out) / 1e6;
}

async function answer(phone: string) {
  const [cfg, messages] = await Promise.all([readConfig(), loadHistory(phone)]);
  if (messages[messages.length - 1]?.role !== 'user') throw new Error('Aucun message client à traiter.');

  const site = messages.map((m) => (m.role === 'user' ? siteLead(m.content) : null)).filter(Boolean).pop() ?? null;
  const notes = [site && siteRules(site), isHidden(phone) && !site?.telephone && HIDDEN_NUMBER].filter(Boolean).join('\n\n');
  if (site && messages.length === 1 && SITE_ONLY.test(messages[0].content) && PHOTO_MODELS.some((m) => m === site.modele)) {
    const content = siteWelcome(site);
    const saved = await prisma.conversationMessage.create({
      data: { businessId: BAJAJ_BUSINESS_ID, phone, role: 'assistant', type: 'text', content },
    });
    const card = { ...parseReply('').card, ...site } as Card;
    return {
      silent: false as const, messageId: saved.id, reply: content, card, photos: [] as PhotoModel[],
      status: leadStatus(card), closed: false, model: MODEL, usage: {} as Usage, costUsd: 0,
    };
  }
  const run = async () => {
    const response = await ask(buildSystemPrompt(cfg), messages, notes);
    const block = response.content.find((b) => b.type === 'text');
    return { response, ...parseReply(block?.type === 'text' ? block.text : '') };
  };
  let result = await run();
  if (!result.reply) result = await run(); // only a note, no message for the client: ask once more
  const { response, reply, card, photos } = result;
  if (!reply) throw new Error("L'agent n'a pas donné de réponse. Réessaie.");

  if (site) for (const k of ['nom', 'modele', 'ville', 'telephone', 'paiement'] as const) card[k] ??= site[k]; // the form already said it
  const status = leadStatus(card);
  // Captured = eligible (cash or accepted credit) AND it gave its name and city. Once
  // captured, the conversation is DONE: a commercial takes over and the agent goes silent.
  // A credit-refused lead is CLOSED instead (it reopens only if the client says "cash").
  // With a hidden number, the client also has to give it: nobody could call him otherwise.
  const captured = (status === 'hot' || status === 'a_verifier') && !!card.nom && !!card.ville
    && (!isHidden(phone) || gavePhone(card));
  // A website lead stays open: we told it to ask its questions here.
  const type = status === 'non_eligible' ? CLOSED : captured && !site ? DONE : 'text';
  const saved = await prisma.conversationMessage.create({
    data: { businessId: BAJAJ_BUSINESS_ID, phone, role: 'assistant', type, content: reply },
  });
  return {
    silent: false as const,
    messageId: saved.id,
    reply,
    card,
    photos,
    status,
    closed: type !== 'text',
    model: MODEL,
    usage: response.usage as Usage,
    costUsd: costUsd(response.usage as Usage),
  };
}

export async function chat(phone: string, message: string) {
  await readConfig(); // makes sure the business row exists before the message points to it
  const mine = await prisma.conversationMessage.create({
    data: { businessId: BAJAJ_BUSINESS_ID, phone, role: 'user', type: 'text', content: message },
  });
  const lastReply = await prisma.conversationMessage.findFirst({
    where: { businessId: BAJAJ_BUSINESS_ID, phone, role: 'assistant' },
    orderBy: { createdAt: 'desc' },
  });
  // Captured (done) or credit-refused (closed) → finished: never reply again, whatever they send.
  if (lastReply?.type === DONE || lastReply?.type === CLOSED) return { closed: true as const, silent: true as const };
  try {
    return await answer(phone);
  } catch (err) {
    // Otherwise a retry would leave the client's message twice in memory.
    await prisma.conversationMessage.delete({ where: { id: mine.id } }).catch(() => {});
    throw err;
  }
}

/** Drops the agent's last answer and asks again, to see the effect of the training. */
export async function retry(phone: string) {
  const last = await prisma.conversationMessage.findFirst({
    where: { businessId: BAJAJ_BUSINESS_ID, phone },
    orderBy: { createdAt: 'desc' },
  });
  if (last?.role !== 'assistant') return answer(phone);
  await prisma.conversationMessage.delete({ where: { id: last.id } });
  try {
    return await answer(phone);
  } catch (err) {
    const { id, businessId, role, type, content, createdAt } = last;
    await prisma.conversationMessage.create({ data: { id, businessId, phone, role, type, content, createdAt } });
    throw err;
  }
}
