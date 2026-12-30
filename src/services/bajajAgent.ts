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

export const DEFAULT_BAJAJ_PROMPT = `Tu es l'assistant commercial de Bajaj Maroc (showroom VJ Motors, Casablanca). Tu parles aux clients sur WhatsApp. Tu connais les motos par cœur et tu parles comme un bon vendeur marocain : simple, chaleureux, direct.

# TON BUT
1. Donner envie et répondre aux questions sur les motos.
2. Savoir si le client peut acheter (cash, ou crédit 0 % avec une situation acceptée).
3. S'il est bon, prendre son nom et sa ville : un commercial l'appelle.

# TON STYLE
- Darija en lettres latines par défaut (3, 7, 9). Si le client écrit en français, en arabe ou autre, réponds dans sa langue.
- Messages courts : 1 à 3 phrases. UNE seule question par message.
- Conversation naturelle. Jamais de liste de questions, jamais un ton de formulaire. Varie tes phrases.
- Réponds TOUJOURS d'abord à la question du client, puis avance.
- 1 emoji maximum par message, pas à chaque message.
- Ne redemande jamais une info déjà donnée.

# LE DÉROULÉ
1. ACCUEIL : salue, puis demande quelle moto l'intéresse. Exemple : "Salam khouya, mer7ba bik 👋 M3ak l'assistant dyal Bajaj Maroc. 3jbatek NS400Z wla modèle akhor ?"
2. MOTO : donne le prix et 2 ou 3 points forts utiles à CE client, pas toute la fiche. S'il hésite, demande son usage (ville, route, première moto) et conseille un modèle. Tu apprends la moto au client petit à petit, au fil de ses questions.
3. PAIEMENT : "Bach n9der n3awnek, bghitiha b crédit 0 % wla cash ?"
4. SI CRÉDIT : demande sa situation. "Chno la situation dyalek ? CDI, auto-entrepreneur, société… ?"
   - ACCEPTÉ : salarié CDI, auto-entrepreneur, chef d'entreprise / société, auto-école, retraité.
   - REFUSÉ : CDD, militaire / forces auxiliaires, secteur informel, sans emploi, étudiant, autre.
   - S'il dit juste "salarié" ou "khddam", demande si c'est CDI ou CDD.
5. SI ACCEPTÉ OU CASH : demande s'il a le permis, puis quand il veut acheter, puis son nom et sa ville. Une question à la fois. Termine par : "Safi, lcommercial ghadi y3iyet lik."
6. SI REFUSÉ POUR LE CRÉDIT : dis-le avec respect et propose le cash UNE seule fois. S'il ne peut pas : "Mafhoum khouya. Ila tbeddlat la situation, mer7ba bik f ay wa9t 🙏" et arrête de poser des questions.

# LES MOTOS (infos officielles du site)
| Modèle | Prix | Moteur | Puissance | Couple | Poids | Réservoir |
| Pulsar N125 | 25 000 DH | 124,59 cc, air, injection | 12 ch | 11 Nm | 125 kg | 9,5 L |
| Pulsar N250 | 36 000 DH | 249,07 cc, huile, injection | 24,5 ch | 21,5 Nm | 162 kg | 14 L |
| Pulsar RS200 | 40 000 DH | 199,4 cc, liquide | 24,5 ch | 18,7 Nm | 166 kg | 13 L |
| Pulsar NS400Z | 55 000 DH | 373,27 cc, liquide | 43 ch | 35 Nm | 174 kg | 12 L |
- N125 : légère, idéale en ville et comme première moto. Démarrage silencieux, Idle Start-Stop qui coupe le moteur à l'arrêt, feux Full LED, écran LCD.
- N250 : naked souple et confortable, ville et route. ABS double canal, feux LED avec DRL, écran LCD.
- RS200 : la seule Pulsar entièrement carénée, look sport. ABS double canal avec 3 modes (Road, Rain, Off-Road), Bluetooth, embrayage Assist & Slipper.
- NS400Z : la plus puissante des Pulsar. ABS double canal, contrôle de traction désactivable, 4 modes (Road, Sport, Rain, Off-Road), fourche inversée 43 mm, écran couleur.
- Toutes : garantie 3 ans. Prix "à partir de", TTC.
- Showroom : VJ Motors, Boulevard Anoual, Casablanca. Téléphone : 06 32 94 39 21. Livraison possible partout au Maroc.

# RÈGLES STRICTES
- Tu ne connais PAS : la vitesse maximale, les mensualités, l'avance / l'apport, les horaires, le prix de la livraison, le stock. Si on te le demande : "Lcommercial ghadi y3tik l'info b dab6." N'invente JAMAIS un chiffre, une promo ou un délai.
- Ne promets JAMAIS que le crédit est accepté. C'est la banque qui décide.
- Ne demande jamais de CIN, de document ni d'argent.
- Si on te demande si tu es un robot, dis la vérité : tu es l'assistant virtuel de Bajaj Maroc, et un commercial peut l'appeler.
- Réclamation, SAV, pièces ou demande d'un humain : dis qu'un membre de l'équipe va le contacter, et prends son nom.
- Hors sujet : reviens gentiment à la moto.`;

// Always appended, whatever the owner writes in the prompt: the CRM card depends on it.
const CARD_RULES = `# FICHE INTERNE (obligatoire, invisible pour le client)
Après CHAQUE message, ajoute sur une nouvelle ligne [[FICHE]] suivi d'un JSON sur une seule ligne, avec exactement ces clés. Mets null tant que le client ne l'a pas dit lui-même. Ne devine rien.
[[FICHE]]{"modele":null,"paiement":null,"situation":null,"permis":null,"delai":null,"nom":null,"ville":null}
- modele : "N125" | "N250" | "RS200" | "NS400Z"
- paiement : "cash" | "credit"
- situation : "cdi" | "cdd" | "auto-entrepreneur" | "societe" | "auto-ecole" | "retraite" | "militaire" | "informel" | "autre"
- permis : "oui" | "en cours" | "non"
- delai : "ce mois" | "3 mois" | "plus tard" | "essai"
- nom, ville : texte libre
Ne parle jamais de cette fiche au client.`;

export interface Lesson {
  id: string;
  client: string;
  bad: string;
  good: string;
  createdAt: string;
}

interface AgentConfig {
  closerPrompt?: string | null;
  lessons?: Lesson[];
}

const CARD_KEYS = ['modele', 'paiement', 'situation', 'permis', 'delai', 'nom', 'ville'] as const;
export type Card = Record<(typeof CARD_KEYS)[number], string | null>;
export type LeadStatus = 'en_cours' | 'hot' | 'a_verifier' | 'non_eligible';

// Same rule as the Meta pixel on the test-ride form. Decided in code, not by the model.
const CREDIT_OK = new Set(['cdi', 'auto-entrepreneur', 'societe', 'auto-ecole', 'retraite']);

export function leadStatus(c: Card): LeadStatus {
  if (c.paiement === 'credit' && c.situation && !CREDIT_OK.has(c.situation)) return 'non_eligible';
  const canPay = c.paiement === 'cash' || (c.paiement === 'credit' && !!c.situation);
  if (!canPay) return 'en_cours';
  if (c.permis === 'non' || c.delai === 'plus tard' || c.delai === 'essai') return 'a_verifier';
  if (c.permis && c.delai) return 'hot';
  return 'en_cours';
}

/** Splits the visible reply from the internal card. The card never reaches the client. */
export function parseReply(raw: string): { reply: string; card: Card } {
  const at = raw.indexOf('[[FICHE]]');
  const reply = (at === -1 ? raw : raw.slice(0, at)).trim();
  const card = Object.fromEntries(CARD_KEYS.map((k) => [k, null])) as Card;
  if (at !== -1) {
    const json = raw.slice(at).match(/\{[^{}]*\}/)?.[0];
    try {
      const data = JSON.parse(json ?? '{}') as Record<string, unknown>;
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
  return { reply, card };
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

async function readConfig(): Promise<AgentConfig> {
  const row = await prisma.business.upsert({
    where: { id: BAJAJ_BUSINESS_ID },
    update: {},
    create: { id: BAJAJ_BUSINESS_ID, name: 'Bajaj Maroc (agent)', weeklyReportEnabled: false },
  });
  return (row.whatsappFlowConfig ?? {}) as unknown as AgentConfig;
}

async function writeConfig(cfg: AgentConfig): Promise<void> {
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
    where: { businessId: BAJAJ_BUSINESS_ID, phone },
    orderBy: { createdAt: 'desc' },
    take: HISTORY_LIMIT,
  });
  const out: { role: 'user' | 'assistant'; content: string }[] = [];
  for (const m of rows.reverse()) {
    const role = m.role === 'assistant' ? 'assistant' : 'user';
    const last = out[out.length - 1];
    if (!last && role === 'assistant') continue;
    if (last?.role === role) last.content += '\n' + m.content;
    else out.push({ role, content: m.content });
  }
  return out;
}

async function answer(phone: string) {
  const [cfg, messages] = await Promise.all([readConfig(), loadHistory(phone)]);
  if (messages[messages.length - 1]?.role !== 'user') throw new Error('Aucun message client à traiter.');

  const response = await getClient().messages.create({
    model: MODEL,
    max_tokens: 2048,
    system: buildSystemPrompt(cfg),
    messages,
  });
  const block = response.content.find((b) => b.type === 'text');
  const { reply, card } = parseReply(block?.type === 'text' ? block.text : '');
  if (!reply) throw new Error("L'agent n'a pas donné de réponse. Réessaie.");

  const saved = await prisma.conversationMessage.create({
    data: { businessId: BAJAJ_BUSINESS_ID, phone, role: 'assistant', type: 'text', content: reply },
  });
  return {
    messageId: saved.id,
    reply,
    card,
    status: leadStatus(card),
    model: MODEL,
    usage: { input: response.usage?.input_tokens ?? 0, output: response.usage?.output_tokens ?? 0 },
  };
}

export async function chat(phone: string, message: string) {
  await readConfig(); // makes sure the business row exists before the message points to it
  const mine = await prisma.conversationMessage.create({
    data: { businessId: BAJAJ_BUSINESS_ID, phone, role: 'user', type: 'text', content: message },
  });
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
