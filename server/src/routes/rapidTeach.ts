import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../auth/middleware.js';
import { db, ensureUserSettings } from '../db/database.js';
import { generateRapidTeach } from '../ai/gemini.js';

export const rapidTeachRouter = Router();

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

rapidTeachRouter.get('/', requireAuth, (req, res) => {
  const rows = db
    .prepare('SELECT * FROM rapid_teach_lessons WHERE user_id = ? ORDER BY created_at DESC LIMIT 100')
    .all(req.user!.id) as unknown as LessonRow[];
  res.json({ lessons: rows.map(mapLesson) });
});

rapidTeachRouter.post('/generate', requireAuth, async (req, res, next) => {
  try {
    const schema = z.object({
      durationMinutes: z.number().int().min(1).max(5).default(2),
      hint: z.string().trim().max(120).optional(),
    });
    const parsed = schema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid Rapid Teach parameters.' });
      return;
    }

    const settings = ensureUserSettings(req.user!.id);

    const recentNotes = db
      .prepare('SELECT title, content FROM notes WHERE user_id = ? AND is_archived = 0 ORDER BY updated_at DESC LIMIT 8')
      .all(req.user!.id) as Array<{ title: string; content: string }>;

    const recentReviews = db
      .prepare('SELECT review_date, snapshot FROM daily_reviews WHERE user_id = ? ORDER BY review_date DESC LIMIT 5')
      .all(req.user!.id) as Array<{ review_date: string; snapshot: string }>;

    const previousLessons = db
      .prepare('SELECT topic FROM rapid_teach_lessons WHERE user_id = ? ORDER BY created_at DESC LIMIT 40')
      .all(req.user!.id) as Array<{ topic: string }>;

    const contextBlocks = [
      ...recentNotes.map((n) => `Note [${n.title}]: ${n.content.slice(0, 300)}`),
      ...recentReviews.map((r) => `Journal Review [${r.review_date}]: ${r.snapshot}`),
    ];

    const generated = await generateRapidTeach(req.user!.id, {
      durationMinutes: parsed.data.durationMinutes,
      hint: parsed.data.hint,
      recentContext: contextBlocks.join('\n\n'),
      profileContext: settings.profile_context,
      previousTopics: previousLessons.map((l) => l.topic),
    });

    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO rapid_teach_lessons (
        id, user_id, topic, hint, duration_minutes, concept, why_it_matters, quick_example, one_line_check, is_bookmarked, is_mastered, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?)`
    ).run(
      id,
      req.user!.id,
      generated.topic,
      parsed.data.hint || null,
      parsed.data.durationMinutes,
      generated.concept,
      generated.whyItMatters,
      generated.quickExample,
      generated.oneLineCheck,
      now
    );

    const row = db.prepare('SELECT * FROM rapid_teach_lessons WHERE id = ?').get(id) as unknown as LessonRow;
    res.status(201).json({ lesson: mapLesson(row) });
  } catch (err) {
    next(err);
  }
});

rapidTeachRouter.patch('/:id', requireAuth, (req, res) => {
  const schema = z.object({
    isBookmarked: z.boolean().optional(),
    isMastered: z.boolean().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid lesson update.' });
    return;
  }

  const existing = db
    .prepare('SELECT * FROM rapid_teach_lessons WHERE id = ? AND user_id = ?')
    .get(String(req.params.id), req.user!.id) as unknown as LessonRow | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Lesson not found.' });
    return;
  }

  db.prepare(
    'UPDATE rapid_teach_lessons SET is_bookmarked = ?, is_mastered = ? WHERE id = ? AND user_id = ?'
  ).run(
    parsed.data.isBookmarked !== undefined
      ? parsed.data.isBookmarked
        ? 1
        : 0
      : existing.is_bookmarked,
    parsed.data.isMastered !== undefined
      ? parsed.data.isMastered
        ? 1
        : 0
      : existing.is_mastered,
    existing.id,
    req.user!.id
  );

  const updated = db.prepare('SELECT * FROM rapid_teach_lessons WHERE id = ?').get(existing.id) as unknown as LessonRow;
  res.json({ lesson: mapLesson(updated) });
});

rapidTeachRouter.delete('/:id', requireAuth, (req, res) => {
  db.prepare('DELETE FROM rapid_teach_lessons WHERE id = ? AND user_id = ?').run(
    String(req.params.id),
    req.user!.id
  );
  res.json({ ok: true });
});
