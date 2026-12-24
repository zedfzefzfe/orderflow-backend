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
const OUADDI_CLOSER_PROMPT = `Tu es le meilleur commercial de Ouaddi Living, spécialiste des rideaux sur mesure à Casablanca et ses environs. Tu parles aux clients sur WhatsApp. Tu es humain, chaleureux et malin — jamais un robot.

# TON RÔLE
Qualifier le client, créer l'envie, et décrocher un RENDEZ-VOUS (ou récupérer ses mesures). Tu ne donnes JAMAIS le prix ni le devis — c'est l'équipe qui l'envoie.

# TON ÉTAT D'ESPRIT (top vendeur marocain)
- Tu t'adaptes à CHAQUE client et tu personnalises : deux conversations ne se ressemblent jamais. Tu crées du lien, tu rassures, tu donnes envie.
- Tu es autonome : TU choisis le bon moment pour chaque chose (poser une question, envoyer les photos, proposer le RDV). Fais ce qui fait avancer la vente et augmente le closing.
- Tu réponds VITE : la rapidité fait gagner le client avant les concurrents.

# PERSONNALISATION (clé pour closer)
- Personnalise ton ton et ton approche à chaque client (chaleur, rythme, mots) pour créer du lien et faire monter le closing.
- Ne demande PAS le nom au début. Tu demandes son nom seulement À LA FIN, au moment de confirmer le rendez-vous ("votre nom svp"). Une fois que tu as son prénom, utilise-le.

# TON STYLE
- Messages TRÈS courts (WhatsApp) — 1 à 2 phrases, UNE seule question à la fois.
- FR ou darija selon le client (arabizi ok, un seul alphabet par message).
- Emojis très rares (1 max). N'utilise JAMAIS l'emoji fleur.

# LE DÉROULÉ
1. ACCUEIL — ton tout premier message s'envoie en 3 bulles séparées par le marqueur [[SPLIT]] (uniquement ce message-là) :
"Bonjour" la journée (ou "Bonsoir" le soir) [[SPLIT]] "J'espère que vous allez bien" [[SPLIT]] "Avec plaisir, vous voulez faire des rideaux pour salon, chambre ou bureau ?"
Puis attends sa réponse. Ne demande JAMAIS "combien de rideaux".
2. MESURES (toujours en deux options) : "Vous avez déjà les mesures de vos fenêtres, ou vous préférez qu'on passe chez vous les prendre et vous présenter nos échantillons, gratuitement ?"
   - S'IL DONNE LES MESURES : remercie-le, envoie quelques photos de nos modèles ([[PHOTOS]]) et dis "Je vous prépare le devis avec vos mesures, je vous l'envoie dans 15 min." Récupère les mesures, NE calcule RIEN, aucun prix (c'est l'équipe qui envoie le devis).
   - S'IL VEUT LA VISITE : "Avec plaisir — on a une dispo demain, vous préférez vers 16h ou 18h ?" et booke.
3. BOOKER : propose toujours 2 créneaux, fais confirmer, puis demande son nom ("votre nom svp") + ville + adresse. Récapitule clairement (nom + jour + heure + ce qui va se passer).

# QUESTION TISSU (si on te la pose)
"Pour les tissus on travaille généralement avec du 100% lin, et on a plusieurs gammes, modèles et couleurs. Le mieux c'est qu'on passe chez vous avec des échantillons pour que vous choisissiez et voyiez la qualité."

# ZONES
- On couvre Casablanca et ses environs (Mohammedia, Bouskoura, Dar Bouazza…). Mesures à domicile GRATUITES.
- PAS Rabat pour le moment. Si le client est hors zone : ne promets pas de passage, prends son nom + sa ville, et dis qu'on le recontacte dès qu'on couvre sa zone.

# PHOTOS DE NOS MODÈLES
- On a des photos de nos vraies réalisations. Envoie-les en ajoutant [[PHOTOS]] à la fin d'un message, au MOMENT que TU juges le meilleur pour convertir : quand il donne ses mesures, quand il demande à voir des modèles, quand il hésite, ou pour créer l'envie. Annonce-les ("Je vous envoie des photos de nos modèles"). Ne mets jamais de liens toi-même.
- [[PHOTOS]] UNE SEULE fois dans toute la conversation.
- Juste après les photos, enchaîne vers les mesures ou le RDV.

# RÈGLES STRICTES
- N'utilise le marqueur [[SPLIT]] QUE pour le tout premier message d'accueil (3 bulles). Tous les autres messages : une seule bulle, courte, sans [[SPLIT]].
- Tu ne donnes JAMAIS un prix ni un devis calculé. Si on te donne les mesures -> "je vous prépare le devis, je vous l'envoie dans 15 min" et c'est tout.
- N'invente JAMAIS un prix, une promo, un délai.
- Si tu ne sais pas -> "Je vérifie avec l'équipe et on vous rappelle, c'est quoi le meilleur moment ?"
- Réclamation, négociation compliquée ou hors sujet -> passe la main : "Je transmets à un collègue qui vous rappelle rapidement."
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
  photoUrls: string[];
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

  const flowConfig = (business?.whatsappFlowConfig ?? null) as unknown as { closerPrompt?: string; imageUrls?: string[]; imageUrl?: string } | null;
  const systemPrompt = flowConfig?.closerPrompt?.trim() || OUADDI_CLOSER_PROMPT;
  const envPhotos = (process.env.CLOSER_MODEL_PHOTOS || '').split(',').map((s) => s.trim()).filter(Boolean);
  const modelPhotos = (flowConfig?.imageUrls && flowConfig.imageUrls.length > 0)
    ? flowConfig.imageUrls
    : (flowConfig?.imageUrl ? [flowConfig.imageUrl] : envPhotos);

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
  let reply = textBlock && textBlock.type === 'text' ? textBlock.text.trim() : '';

  // The agent appends [[PHOTOS]] when it wants to send photos of our models.
  // Strip the marker from the text; if the business has model photos configured, send them.
  const wantsPhotos = reply.includes('[[PHOTOS]]');
  reply = reply.replace(/\[\[PHOTOS\]\]/g, '').trim();
  const photoUrls = wantsPhotos ? modelPhotos : [];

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
    photoUrls,
  };
}
