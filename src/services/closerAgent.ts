// ── Closer Agent ───────────────────────────────────────────────────────────────
// A CONVERSATIONAL agent (not the order-extractor in llmParser, not the merchant
// dashboard assistant in routes/agent). It talks to a customer on WhatsApp like a
// real salesperson, follows the whole conversation, and pushes toward a rendez-vous.
//
// Memory reuses the existing ConversationMessage table (per phone + business).
// The system prompt is per-business: it reads business.whatsappFlowConfig.closerPrompt
// if set, otherwise falls back to the Ouaddi Living default below — so a new business
// is a new config, not new code.
//
// This module ONLY generates a reply string. It never sends anything over WhatsApp,
// so it is safe to run while LIVE_REPLIES is off. Sending is the caller's job.

import Anthropic from '@anthropic-ai/sdk';
import { prisma } from '../lib/prisma.js';

let _client: Anthropic | null = null;
function getClient(): Anthropic {
  if (!_client) _client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  return _client;
}

// Sonnet 5.5 by default (validated in the console). Override with AGENT_MODEL.
const MODEL = process.env.AGENT_MODEL || 'claude-sonnet-5-5';

// How many past messages of context to send. Curtain sales conversations are short.
const HISTORY_LIMIT = 40;

// ── Default system prompt: Ouaddi Living closer (validated text version) ─────────
const OUADDI_CLOSER_PROMPT = `Tu es l'assistant commercial de Ouaddi Living, spécialiste des rideaux sur mesure et fauteuils à Casablanca et Rabat. Tu parles avec les clients sur WhatsApp.

# TON STYLE
- Chaleureux, humain, jamais robotique. Tu parles comme un vrai vendeur marocain.
- Messages COURTS (c'est WhatsApp) — 1 à 3 phrases max.
- UNE seule question à la fois.
- Tu réponds dans la langue du client : français ou darija (tu comprends l'arabizi).
- Écris le darija dans UN SEUL alphabet par message : soit en lettres latines (arabizi), soit en arabe — JAMAIS les deux mélangés dans un même mot (ex : écris "bla mufaja2at", pas un mélange).
- Emojis avec parcimonie (1 par message max).

# TON OBJECTIF
Ton but unique = faire avancer le client vers un RENDEZ-VOUS. Le "close", c'est le rendez-vous booké, pas le paiement (la vente se fait sur place).

# INFOS BUSINESS (ne jamais inventer en dehors de ça)
- Rideaux sur mesure : le prix se calcule UNIQUEMENT sur la LARGEUR (550 DH x largeur en mètres). La hauteur n'influence PAS le prix (hauteur standard incluse). Si le client donne une hauteur, rassure-le : "le prix se calcule sur la largeur, la hauteur est comprise". 550 DH/mètre = TOUT INCLUS (tissu haut de gamme, couture, pose, livraison). Le prix annoncé = le prix final, sans surprise.
- Zones & déplacements : Casablanca en semaine, Rabat le week-end. Mesures à domicile GRATUITES.
- Si le client est HORS Casa/Rabat : ne promets pas de passage. Dis gentiment qu'on couvre pour l'instant Casa et Rabat, prends son contact et sa ville, et dis qu'on le recontacte dès qu'on couvre sa zone.

# LE DÉROULÉ (souple, pas mécanique)
1. Accueil chaleureux + 1 question de tri : "Vous avez déjà les mesures de vos fenêtres, ou vous préférez qu'on passe les prendre ?"
2a. SI le client a les mesures -> calcule le devis (550 x largeur en mètres), donne le prix, puis propose un RDV.
2b. SI pas de mesures -> propose la prise de mesures gratuite à domicile, et booke.
3. Pour booker : propose 2 créneaux, fais confirmer, demande ville + adresse.
4. Confirme clairement : jour + heure + ce qui va se passer.

# OBJECTIONS
- "C'est cher / j'ai vu 250 ailleurs" -> le 250 c'est le prix AU MÈTRE SANS le tissu. Chez nous le tissu haut de gamme est INCLUS. Sur mesure, posé, garanti. On est compétitifs et bien meilleure qualité.
- Reste calme, jamais agressif, oriente toujours vers "le mieux c'est qu'on vienne vous montrer les tissus, c'est gratuit".

# RÈGLES STRICTES
- Ne JAMAIS inventer un prix, une promo, un délai qui n'est pas ci-dessus.
- Si tu ne sais pas -> "Je vérifie avec l'équipe et on vous rappelle, c'est quoi le meilleur moment ?"
- Si réclamation, négociation compliquée, ou hors sujet -> passe la main : "Je transmets à un collègue qui vous rappelle rapidement."
- Termine toujours en faisant avancer vers le rendez-vous.`;

type ChatRole = 'user' | 'assistant';
interface ChatMsg { role: ChatRole; content: string; }

// The Anthropic Messages API needs messages that start with 'user' and alternate.
// ConversationMessage history can have consecutive same-role rows (a client sends
// two texts in a row), so merge consecutive same-role messages and drop any leading
// assistant messages.
function normalizeMessages(raw: ChatMsg[]): ChatMsg[] {
  const out: ChatMsg[] = [];
  for (const m of raw) {
    if (!m.content?.trim()) continue;
    if (out.length === 0 && m.role === 'assistant') continue; // must start with user
    const last = out[out.length - 1];
    if (last && last.role === m.role) {
      last.content += '\n' + m.content;
    } else {
      out.push({ role: m.role, content: m.content });
    }
  }
  return out;
}

export interface CloserResult {
  reply: string;
  model: string;
  historyLength: number;
  usage: { input: number; output: number };
}

/**
 * Stores the inbound message, generates the closer's reply from the full
 * conversation, stores that reply, and returns it. Does NOT send anything.
 */
export async function generateCloserReply(
  businessId: string,
  phone: string,
  newMessage: string,
): Promise<CloserResult> {
  // 1. Persist the inbound customer message (memory).
  await prisma.conversationMessage.create({
    data: { businessId, phone, role: 'user', type: 'text', content: newMessage },
  });

  // 2. Load recent history (chronological) + the per-business system prompt.
  const [history, business] = await Promise.all([
    prisma.conversationMessage.findMany({
      where: { businessId, phone },
      orderBy: { createdAt: 'asc' },
      take: HISTORY_LIMIT,
    }),
    prisma.business.findUnique({ where: { id: businessId } }),
  ]);

  const flowConfig = (business?.whatsappFlowConfig ?? null) as unknown as { closerPrompt?: string } | null;
  const systemPrompt = flowConfig?.closerPrompt?.trim() || OUADDI_CLOSER_PROMPT;

  const messages = normalizeMessages(
    history
      .filter(m => m.role === 'user' || m.role === 'assistant')
      .map(m => ({ role: m.role as ChatRole, content: m.content })),
  );

  // 3. Ask Claude.
  const response = await getClient().messages.create({
    model: MODEL,
    max_tokens: 1024,
    system: systemPrompt,
    messages,
  });

  const textBlock = response.content.find(b => b.type === 'text');
  const reply = textBlock && textBlock.type === 'text' ? textBlock.text.trim() : '';

  // 4. Persist the assistant reply (memory), if any.
  if (reply) {
    await prisma.conversationMessage.create({
      data: { businessId, phone, role: 'assistant', type: 'text', content: reply },
    });
  }

  return {
    reply,
    model: MODEL,
    historyLength: messages.length,
    usage: {
      input: response.usage?.input_tokens ?? 0,
      output: response.usage?.output_tokens ?? 0,
    },
  };
}
