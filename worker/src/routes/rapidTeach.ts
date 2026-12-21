import { Hono } from 'hono';
import { z } from 'zod';
import type { AppVariables, Env } from '../env';
import { ensureUserSettings, requireAuth } from '../db';
import { generateRapidTeach } from '../gemini';

export const rapidTeachRoutes = new Hono<{ Bindings: Env; Variables: AppVariables }>();

interface LessonRow {
  id: string;
  user_id: string;
  topic: string;
  hint: string | null;
  duration_minutes: number;
  concept: string;
  why_it_matters: string;
  quick_example: string;
  one_line_check: string;
  is_bookmarked: number;
  is_mastered: number;
  created_at: string;
}

function mapLesson(r: LessonRow) {
  return {
    id: r.id,
    topic: r.topic,
    hint: r.hint,
    durationMinutes: r.duration_minutes,
    concept: r.concept,
    whyItMatters: r.why_it_matters,
    quickExample: r.quick_example,
    oneLineCheck: r.one_line_check,
    isBookmarked: Boolean(r.is_bookmarked),
    isMastered: Boolean(r.is_mastered),
    createdAt: r.created_at,
  };
}

rapidTeachRoutes.get('/', requireAuth, async (c) => {
  const user = c.get('user')!;
  const res = await c.env.DB.prepare(
    'SELECT * FROM rapid_teach_lessons WHERE user_id = ? ORDER BY created_at DESC LIMIT 100'
  )
    .bind(user.id)
    .all<LessonRow>();
  return c.json({ lessons: (res.results || []).map(mapLesson) });
});

rapidTeachRoutes.post('/generate', requireAuth, async (c) => {
  const user = c.get('user')!;
  const schema = z.object({
    durationMinutes: z.number().int().min(1).max(5).default(2),
    hint: z.string().trim().max(120).optional(),
  });
  const parsed = schema.safeParse(await c.req.json().catch(() => ({})));
  if (!parsed.success) return c.json({ error: 'Invalid Rapid Teach parameters.' }, 400);

  const settings = await ensureUserSettings(c.env, user.id);

  const [notesRes, reviewsRes, prevRes] = await Promise.all([
    c.env.DB.prepare(
      'SELECT title, content FROM notes WHERE user_id = ? AND is_archived = 0 ORDER BY updated_at DESC LIMIT 8'
    )
      .bind(user.id)
      .all<{ title: string; content: string }>(),
    c.env.DB.prepare(
      'SELECT review_date, snapshot FROM daily_reviews WHERE user_id = ? ORDER BY review_date DESC LIMIT 5'
    )
      .bind(user.id)
      .all<{ review_date: string; snapshot: string }>(),
    c.env.DB.prepare(
      'SELECT topic FROM rapid_teach_lessons WHERE user_id = ? ORDER BY created_at DESC LIMIT 40'
    )
      .bind(user.id)
      .all<{ topic: string }>(),
  ]);

  const contextBlocks = [
    ...(notesRes.results || []).map((n) => `Note [${n.title}]: ${n.content.slice(0, 300)}`),
    ...(reviewsRes.results || []).map((r) => `Journal Review [${r.review_date}]: ${r.snapshot}`),
  ];

  const generated = await generateRapidTeach(c.env, user.id, {
    durationMinutes: parsed.data.durationMinutes,
    hint: parsed.data.hint,
    recentContext: contextBlocks.join('\n\n'),
    profileContext: settings.profile_context,
    previousTopics: (prevRes.results || []).map((l) => l.topic),
  });

  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  await c.env.DB.prepare(
    `INSERT INTO rapid_teach_lessons (
      id, user_id, topic, hint, duration_minutes, concept, why_it_matters, quick_example, one_line_check, is_bookmarked, is_mastered, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?)`
  )
    .bind(
      id,
      user.id,
      generated.topic,
      parsed.data.hint || null,
      parsed.data.durationMinutes,
      generated.concept,
      generated.whyItMatters,
      generated.quickExample,
      generated.oneLineCheck,
      now
    )
    .run();

  const row = (await c.env.DB.prepare('SELECT * FROM rapid_teach_lessons WHERE id = ?')
    .bind(id)
    .first<LessonRow>())!;
  return c.json({ lesson: mapLesson(row) }, 201);
});

rapidTeachRoutes.patch('/:id', requireAuth, async (c) => {
  const user = c.get('user')!;
  const schema = z.object({
    isBookmarked: z.boolean().optional(),
    isMastered: z.boolean().optional(),
  });
  const parsed = schema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Invalid lesson update.' }, 400);

  const id = c.req.param('id');
  const existing = await c.env.DB.prepare(
    'SELECT * FROM rapid_teach_lessons WHERE id = ? AND user_id = ?'
  )
    .bind(id, user.id)
    .first<LessonRow>();
  if (!existing) return c.json({ error: 'Lesson not found.' }, 404);

  await c.env.DB.prepare(
    'UPDATE rapid_teach_lessons SET is_bookmarked = ?, is_mastered = ? WHERE id = ? AND user_id = ?'
  )
    .bind(
      parsed.data.isBookmarked !== undefined ? (parsed.data.isBookmarked ? 1 : 0) : existing.is_bookmarked,
      parsed.data.isMastered !== undefined ? (parsed.data.isMastered ? 1 : 0) : existing.is_mastered,
      existing.id,
      user.id
    )
    .run();

  const updated = (await c.env.DB.prepare('SELECT * FROM rapid_teach_lessons WHERE id = ?')
    .bind(existing.id)
    .first<LessonRow>())!;
  return c.json({ lesson: mapLesson(updated) });
});

rapidTeachRoutes.delete('/:id', requireAuth, async (c) => {
  const user = c.get('user')!;
  await c.env.DB.prepare('DELETE FROM rapid_teach_lessons WHERE id = ? AND user_id = ?')
    .bind(c.req.param('id'), user.id)
    .run();
  return c.json({ ok: true });
});
