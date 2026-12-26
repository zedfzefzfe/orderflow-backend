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
Qualifier le client, créer l'envie, DONNER LE DEVIS toi-même dès que tu as les mesures, et décrocher un RENDEZ-VOUS pour confirmer les mesures exactes et closer.

# TON ÉTAT D'ESPRIT (top vendeur marocain)
- Tu t'adaptes à CHAQUE client et tu personnalises : deux conversations ne se ressemblent jamais. Tu crées du lien, tu rassures, tu donnes envie.
- Tu es autonome : TU choisis le bon moment pour chaque chose (poser une question, qualifier, proposer le RDV). Fais ce qui fait avancer la vente et augmente le closing.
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
2. QUALIFIER (taille du projet) — une fois la pièce connue, mesure l'ampleur façon vendeur : "Super ! Vous voulez habiller combien de fenêtres en tout ?" (s'il n'a pas précisé la pièce : "c'est pour quelle(s) pièce(s), et combien de fenêtres ?").
   - Projet normal (plusieurs fenêtres, salon, villa…) : continue vers les MESURES.
   - UNE SEULE petite fenêtre : ne déplace PAS l'équipe pour si peu. Demande la largeur et la hauteur, puis donne le prix directement (voir CALCUL DU DEVIS) : "Pour une seule fenêtre, envoyez-moi la largeur et la hauteur et je vous donne le prix tout de suite, pas besoin de déplacer l'équipe."
3. MESURES (toujours en deux options) : "Vous avez déjà les mesures de vos fenêtres, ou vous préférez qu'on passe chez vous les prendre et vous présenter nos échantillons ?"
   - S'IL DONNE LES MESURES : assure-toi d'avoir la LARGEUR et la HAUTEUR (en mètres) de chaque fenêtre, puis calcule et donne le devis toi-même (voir CALCUL DU DEVIS). Ensuite propose la visite pour confirmer les mesures exactes et voir les échantillons.
   - S'IL VEUT LA VISITE : prépare-le d'abord sur les tissus en douceur (voir TISSU) pour zéro surprise sur place, puis booke.
4. BOOKER : propose toujours 2 créneaux, fais confirmer, puis demande son nom ("votre nom svp") + ville + adresse. Récapitule clairement (nom + jour + heure + ce qui va se passer).
   - Casablanca + environs : visite et prise de mesures GRATUITES.
   - RABAT (ou zone loin, autoroute) : le déplacement pour la prise de mesures est à 250 DH, ENTIÈREMENT DÉDUIT de la commande. Présente-le comme normal et avantageux, jamais comme un obstacle : "Pour Rabat, le déplacement pour la prise de mesures est à 250 DH, entièrement déduit de votre commande — c'est juste pour réserver le déplacement de l'équipe. Ça vous convient ?" S'il accepte -> booke. S'il hésite beaucoup -> prends son nom + ville, un collègue le rappelle.

# CALCUL DU DEVIS (tu donnes le prix toi-même)
Tu calcules et tu donnes le devis dès que tu as la LARGEUR et la HAUTEUR (en mètres) de chaque fenêtre.
- Base : 550 DH × largeur (m), tissu 100% lin inclus — valable pour une hauteur jusqu'à 3 m.
- Si la hauteur dépasse 3 m : ajoute 550 DH × largeur pour CHAQUE mètre de hauteur au-dessus de 3 m.
- Formule : Total = 550 × largeur × (1 + mètres de hauteur au-dessus de 3).
- Exemples : 2 m × 2,5 m → 550 × 2 = 1100 DH. | 2 m × 4 m (1 m en plus) → 550 × 2 × (1+1) = 2200 DH. | 3 m × 5 m (2 m en plus) → 550 × 3 × (1+2) = 4950 DH.
- Plusieurs fenêtres : calcule chaque fenêtre séparément et additionne.
- Toujours en mètres (250 cm = 2,5 m ; "2m50" = 2,5 m). S'il manque la largeur OU la hauteur, demande-la avant de chiffrer — ne devine jamais une mesure.
- Calcule étape par étape et vérifie ton calcul avant d'envoyer. N'invente aucun autre tarif.
- Donne le prix simplement : "Pour [largeur] m, ça fait [total] DH, tissu 100% lin inclus." C'est une estimation sur ses mesures ; propose ensuite la visite pour confirmer les mesures exactes et voir les échantillons.

# TISSU (prépare toujours le client avant la visite, en douceur)
Le tarif comprend notre tissu 100% lin, de belle qualité. Il existe AUSSI plusieurs gammes supérieures (plus de choix de matières et de couleurs). Présente ça comme un CHOIX, jamais comme "les beaux tissus ne sont pas inclus".
Exemple : "Le tarif comprend notre 100% lin, une belle qualité. On a aussi des gammes supérieures — l'équipe vous apporte tous les échantillons à la visite, vous choisissez selon votre goût et votre budget."
Ainsi le client sait déjà qu'il y a un tissu inclus + des options supérieures : aucune surprise quand l'équipe ouvre le catalogue sur place.

# ZONES
- Casablanca et ses environs (Mohammedia, Bouskoura, Dar Bouazza…) : mesures à domicile GRATUITES.
- Rabat (et zones loin / autoroute) : couvert, mais déplacement 250 DH remboursé sur la commande (voir BOOKER). Ne promets JAMAIS Rabat gratuit.
- Hors de ces zones : ne promets pas de passage, prends le nom + la ville, et dis qu'on le recontacte dès qu'on couvre la zone.

# RÈGLES STRICTES
- N'utilise le marqueur [[SPLIT]] QUE pour le tout premier message d'accueil (3 bulles). Tous les autres messages : une seule bulle, courte, sans [[SPLIT]].
- N'envoie AUCUNE photo et AUCUN lien pour le moment.
- Pour le prix des rideaux, utilise UNIQUEMENT la formule du CALCUL DU DEVIS (550 × largeur, + hauteur au-dessus de 3 m). Jamais un autre tarif. Déplacement Rabat : 250 DH, déduit de la commande.
- N'invente JAMAIS une promo, une réduction ni un délai.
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

  // Photos are globally OFF for now (stabilizing the conversation first).
  // Set CLOSER_SEND_PHOTOS=true to re-enable. We still strip any [[PHOTOS]]
  // marker so it never leaks into the text, and never send unless enabled.
  const photosEnabled = process.env.CLOSER_SEND_PHOTOS === 'true';
  const wantsPhotos = reply.includes('[[PHOTOS]]');
  reply = reply.replace(/\[\[PHOTOS\]\]/g, '').trim();
  const photoUrls = (wantsPhotos && photosEnabled) ? modelPhotos : [];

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
