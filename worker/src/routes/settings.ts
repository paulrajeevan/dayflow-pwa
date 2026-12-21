import { Hono } from 'hono';
import { z } from 'zod';
import type { AppVariables, Env } from '../env';
import { encrypt } from '../crypto';
import { ensureUserSettings, getNormalizations, requireAuth } from '../db';
import { resolveGeminiConfig } from '../gemini';
import { getGoogleConnectionStatus } from '../google';

export const settingsRoutes = new Hono<{ Bindings: Env; Variables: AppVariables }>();

async function formatSettingsResponse(env: Env, userId: string, requestUrl: string) {
  const [s, gemini, google] = await Promise.all([
    ensureUserSettings(env, userId),
    resolveGeminiConfig(env, userId),
    getGoogleConnectionStatus(env, userId, requestUrl),
  ]);
  return {
    journalFolderId: s.journal_folder_id,
    budgetSheetId: s.budget_sheet_id,
    currency: s.currency,
    profileContext: s.profile_context,
    normalizations: getNormalizations(s),
    geminiModel: s.gemini_model,
    geminiConfigured: Boolean(gemini.apiKey),
    geminiKeySource: gemini.source,
    google,
    updatedAt: s.updated_at,
  };
}

settingsRoutes.get('/', requireAuth, async (c) => {
  const user = c.get('user')!;
  return c.json(await formatSettingsResponse(c.env, user.id, c.req.url));
});

settingsRoutes.put('/', requireAuth, async (c) => {
  const user = c.get('user')!;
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
  const parsed = schema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Invalid settings payload.' }, 400);

  const existing = await ensureUserSettings(c.env, user.id);
  const now = new Date().toISOString();

  let geminiKeyEnc = existing.gemini_api_key_enc;
  if (parsed.data.clearGeminiApiKey) {
    geminiKeyEnc = null;
  } else if (parsed.data.geminiApiKey && parsed.data.geminiApiKey.length > 0) {
    geminiKeyEnc = await encrypt(c.env, parsed.data.geminiApiKey);
  }

  await c.env.DB.prepare(
    `UPDATE settings
     SET journal_folder_id = ?, budget_sheet_id = ?, profile_context = ?,
         normalizations_json = ?, gemini_model = ?, gemini_api_key_enc = ?, updated_at = ?
     WHERE user_id = ?`
  )
    .bind(
      parsed.data.journalFolderId !== undefined ? parsed.data.journalFolderId : existing.journal_folder_id,
      parsed.data.budgetSheetId !== undefined ? parsed.data.budgetSheetId : existing.budget_sheet_id,
      parsed.data.profileContext !== undefined ? parsed.data.profileContext : existing.profile_context,
      parsed.data.normalizations !== undefined
        ? JSON.stringify(parsed.data.normalizations)
        : existing.normalizations_json,
      parsed.data.geminiModel !== undefined ? parsed.data.geminiModel : existing.gemini_model,
      geminiKeyEnc,
      now,
      user.id
    )
    .run();

  return c.json(await formatSettingsResponse(c.env, user.id, c.req.url));
});

settingsRoutes.get('/export', requireAuth, async (c) => {
  const user = c.get('user')!;
  const [settings, notes, reviews, lessons, budgetCache] = await Promise.all([
    formatSettingsResponse(c.env, user.id, c.req.url),
    c.env.DB.prepare('SELECT * FROM notes WHERE user_id = ?').bind(user.id).all(),
    c.env.DB.prepare('SELECT * FROM daily_reviews WHERE user_id = ?').bind(user.id).all(),
    c.env.DB.prepare('SELECT * FROM rapid_teach_lessons WHERE user_id = ?').bind(user.id).all(),
    c.env.DB.prepare('SELECT payload_json, updated_at FROM local_budget_cache WHERE user_id = ?')
      .bind(user.id)
      .first(),
  ]);

  const payload = {
    exportedAt: new Date().toISOString(),
    settings,
    notes: notes.results || [],
    dailyReviews: reviews.results || [],
    rapidTeachLessons: lessons.results || [],
    localBudgetCache: budgetCache,
  };

  return new Response(JSON.stringify(payload, null, 2), {
    headers: {
      'Content-Type': 'application/json',
      'Content-Disposition': `attachment; filename="dayflow-backup-${new Date().toISOString().slice(0, 10)}.json"`,
    },
  });
});
