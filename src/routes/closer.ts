import { Router } from 'express';
import { generateCloserReply } from '../services/closerAgent.js';

const router = Router();

// Simple shared-secret guard so the closer can be tested without a dashboard login.
// Set CLOSER_TEST_SECRET on Railway; send it as the X-Closer-Secret header.

// POST /api/closer/test
// Headers: X-Closer-Secret: <secret>
// Body: { businessId, phone, message }
// Returns the closer's reply WITHOUT sending anything over WhatsApp.
router.post('/test', async (req, res) => {
  const expected = process.env.CLOSER_TEST_SECRET;
  if (!expected || req.header('x-closer-secret') !== expected) {
    res.status(401).json({ error: 'unauthorized' });
    return;
  }
  try {
    const { businessId, phone, message } = req.body as {
      businessId?: string;
      phone?: string;
      message?: string;
    };
    if (!businessId || !phone || !message?.trim()) {
      res.status(400).json({ error: 'businessId, phone and message are required' });
      return;
    }
    const result = await generateCloserReply(businessId, phone, message.trim());
    res.json(result);
  } catch (err) {
    console.error('[closer/test] error:', err);
    res.status(500).json({ error: String((err as { message?: string })?.message ?? err) });
  }
});

export default router;
