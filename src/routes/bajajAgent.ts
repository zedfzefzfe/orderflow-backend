import { Router, Response } from 'express';
import { requireAuth, AuthenticatedRequest } from '../middleware/auth.js';
import {
  addLesson, chat, getTraining, removeLesson, retry, savePrompt,
} from '../services/bajajAgent.js';

// Test + training API for the Bajaj agent. Nothing here sends a WhatsApp message.
// Admin login only: these routes spend API credit and change what the agent will
// say to real clients once it is live.
const router = Router();

router.use(requireAuth, (req: AuthenticatedRequest, res, next) => {
  const admin = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  if (!admin) {
    res.status(403).json({ error: 'ADMIN_EMAIL manque dans les variables Railway du backend.' });
    return;
  }
  if (req.user!.email.toLowerCase() !== admin) {
    res.status(403).json({ error: "Ce compte n'est pas le compte admin." });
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

export default router;
