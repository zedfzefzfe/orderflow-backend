import { createHash, timingSafeEqual } from 'node:crypto';
import { Router, Response } from 'express';
import {
  addLesson, chat, getTraining, removeLesson, retry, savePrompt,
} from '../services/bajajAgent.js';
import { liveState, setLive } from '../services/bajajLive.js';

// Test + training API for the Bajaj agent. Nothing here sends a WhatsApp message.
// Opened with a private link: the page sends the key it holds, and only the key's
// SHA-256 is kept here (this repo is public). To change the link, make a new key
// and put its hash in BAJAJ_AGENT_KEY_SHA256 (Railway) or below.
const KEY_SHA256 = process.env.BAJAJ_AGENT_KEY_SHA256 || 'cb904c22a2f586f179dc7877c366a8c7b5dedbe14f66e09ed01882d6da07da6c';

const router = Router();

router.use((req, res, next) => {
  const given = createHash('sha256').update(req.header('x-agent-key') ?? '').digest();
  const expected = Buffer.from(KEY_SHA256, 'hex');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    res.status(401).json({ error: 'Lien privé incorrect.' });
    return;
  }
  next();
});

function fail(res: Response, where: string, err: unknown) {
  console.error(`[bajaj-agent/${where}]`, err);
  res.status(500).json({ error: String((err as { message?: string })?.message ?? err) });
}

// Test conversations live under their own fake "phone", never a real number.
function testPhone(id: unknown): string | null {
  return typeof id === 'string' && /^[a-z0-9-]{6,40}$/i.test(id) ? `test-${id}` : null;
}

function text(v: unknown, max: number): string | null {
  return typeof v === 'string' && v.trim() && v.length <= max ? v.trim() : null;
}

router.get('/training', async (_req, res) => {
  try { res.json(await getTraining()); } catch (err) { fail(res, 'training', err); }
});

// prompt: null → back to the default prompt
router.put('/prompt', async (req, res) => {
  const { prompt } = req.body as { prompt?: unknown };
  const value = prompt === null ? null : text(prompt, 30000);
  if (prompt !== null && !value) { res.status(400).json({ error: 'Consignes vides ou trop longues.' }); return; }
  try { res.json(await savePrompt(value)); } catch (err) { fail(res, 'prompt', err); }
});

router.post('/lessons', async (req, res) => {
  const messageId = text(req.body?.messageId, 60);
  const good = text(req.body?.good, 2000);
  if (!messageId || !good) { res.status(400).json({ error: 'messageId et good sont obligatoires.' }); return; }
  try {
    const result = await addLesson(messageId, good);
    if (!result) { res.status(404).json({ error: 'Message introuvable.' }); return; }
    res.json(result);
  } catch (err) { fail(res, 'lessons', err); }
});

router.delete('/lessons/:id', async (req, res) => {
  try { res.json(await removeLesson(req.params.id)); } catch (err) { fail(res, 'lessons', err); }
});

router.post('/chat', async (req, res) => {
  const phone = testPhone(req.body?.conversationId);
  const message = text(req.body?.message, 4000);
  if (!phone || !message) { res.status(400).json({ error: 'conversationId et message sont obligatoires.' }); return; }
  try { res.json(await chat(phone, message)); } catch (err) { fail(res, 'chat', err); }
});

router.post('/retry', async (req, res) => {
  const phone = testPhone(req.body?.conversationId);
  if (!phone) { res.status(400).json({ error: 'conversationId est obligatoire.' }); return; }
  try { res.json(await retry(phone)); } catch (err) { fail(res, 'retry', err); }
});

// ── WhatsApp connection ──────────────────────────────────────────────────────

router.get('/live', async (_req, res) => {
  try { res.json(await liveState()); } catch (err) { fail(res, 'live', err); }
});

router.put('/live', async (req, res) => {
  const { mode, testPhones } = req.body as { mode?: unknown; testPhones?: unknown };
  const phones = Array.isArray(testPhones) ? testPhones.map(String).map((p) => p.trim()).filter(Boolean) : [];
  if (mode !== 'off' && mode !== 'test' && mode !== 'on') { res.status(400).json({ error: 'Mode inconnu.' }); return; }
  if (phones.length > 10 || phones.some((p) => p.replace(/\D/g, '').length < 9)) { res.status(400).json({ error: 'Numéro de test incorrect.' }); return; }
  try { res.json(await setLive(mode, phones)); } catch (err) { fail(res, 'live', err); }
});

export default router;
