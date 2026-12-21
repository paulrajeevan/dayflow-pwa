import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../auth/middleware.js';
import { encrypt } from '../auth/crypto.js';
import { db, ensureUserSettings, getNormalizations } from '../db/database.js';
import { resolveGeminiConfig } from '../ai/gemini.js';
import { getGoogleConnectionStatus } from '../google/client.js';

export const settingsRouter = Router();

function formatSettingsResponse(userId: string) {
  const s = ensureUserSettings(userId);
  const gemini = resolveGeminiConfig(userId);
  return {
    journalFolderId: s.journal_folder_id,
    budgetSheetId: s.budget_sheet_id,
    currency: s.currency,
    profileContext: s.profile_context,
    normalizations: getNormalizations(s),
    geminiModel: s.gemini_model,
    geminiConfigured: Boolean(gemini.apiKey),
    geminiKeySource: gemini.source,
    google: getGoogleConnectionStatus(userId),
    updatedAt: s.updated_at,
  };
}

settingsRouter.get('/', requireAuth, (req, res) => {
  res.json(formatSettingsResponse(req.user!.id));
});

settingsRouter.put('/', requireAuth, (req, res) => {
  const schema = z.object({
    journalFolderId: z.string().trim().max(150).optional(),
    budgetSheetId: z.string().trim().max(150).optional(),
    profileContext: z.string().trim().max(2000).optional(),
    normalizations: z
      .array(z.object({ from: z.string().trim().min(1), to: z.string().trim().min(1) }))
      .optional(),
    geminiModel: z.string().trim().min(1).max(80).optional(),
    geminiApiKey: z.string().trim().optional(),
    clearGeminiApiKey: z.boolean().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid settings payload.' });
    return;
  }

  const existing = ensureUserSettings(req.user!.id);
  const now = new Date().toISOString();

  let geminiKeyEnc = existing.gemini_api_key_enc;
  if (parsed.data.clearGeminiApiKey) {
    geminiKeyEnc = null;
  } else if (parsed.data.geminiApiKey && parsed.data.geminiApiKey.length > 0) {
    geminiKeyEnc = encrypt(parsed.data.geminiApiKey);
  }

  db.prepare(
    `UPDATE settings
     SET journal_folder_id = ?, budget_sheet_id = ?, profile_context = ?,
         normalizations_json = ?, gemini_model = ?, gemini_api_key_enc = ?, updated_at = ?
     WHERE user_id = ?`
  ).run(
    parsed.data.journalFolderId !== undefined ? parsed.data.journalFolderId : existing.journal_folder_id,
    parsed.data.budgetSheetId !== undefined ? parsed.data.budgetSheetId : existing.budget_sheet_id,
    parsed.data.profileContext !== undefined ? parsed.data.profileContext : existing.profile_context,
    parsed.data.normalizations !== undefined
      ? JSON.stringify(parsed.data.normalizations)
      : existing.normalizations_json,
    parsed.data.geminiModel !== undefined ? parsed.data.geminiModel : existing.gemini_model,
    geminiKeyEnc,
    now,
    req.user!.id
  );

  res.json(formatSettingsResponse(req.user!.id));
});

settingsRouter.get('/export', requireAuth, (req, res) => {
  const userId = req.user!.id;
  const payload = {
    exportedAt: new Date().toISOString(),
    settings: formatSettingsResponse(userId),
    notes: db.prepare('SELECT * FROM notes WHERE user_id = ?').all(userId),
    dailyReviews: db.prepare('SELECT * FROM daily_reviews WHERE user_id = ?').all(userId),
    rapidTeachLessons: db.prepare('SELECT * FROM rapid_teach_lessons WHERE user_id = ?').all(userId),
    localBudgetCache: db.prepare('SELECT payload_json, updated_at FROM local_budget_cache WHERE user_id = ?').get(userId),
  };

  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Content-Disposition', `attachment; filename="dayflow-backup-${new Date().toISOString().slice(0, 10)}.json"`);
  res.send(JSON.stringify(payload, null, 2));
});
