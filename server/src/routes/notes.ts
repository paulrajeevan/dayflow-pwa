import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../auth/middleware.js';
import {
  applyNormalizations,
  db,
  ensureUserSettings,
  getNormalizations,
} from '../db/database.js';
import { polishJournalEntry } from '../ai/gemini.js';
import { createGoogleDocInFolder } from './docs.js';

export const notesRouter = Router();

interface NoteRow {
  id: string;
  user_id: string;
  title: string;
  content: string;
  color: string;
  tags_json: string;
  is_pinned: number;
  is_archived: number;
  note_date: string | null;
  drive_doc_id: string | null;
  source: string;
  created_at: string;
  updated_at: string;
}

function mapNote(r: NoteRow) {
  return {
    id: r.id,
    title: r.title,
    content: r.content,
    color: r.color,
    tags: JSON.parse(r.tags_json || '[]') as string[],
    isPinned: Boolean(r.is_pinned),
    isArchived: Boolean(r.is_archived),
    noteDate: r.note_date,
    driveDocId: r.drive_doc_id,
    source: r.source,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function formatJournalNoteTitle(isoDate: string): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1));
  const formatted = dt.toLocaleDateString('en-US', {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
  return `Journal Notes - ${formatted}`;
}

notesRouter.get('/', requireAuth, (req, res) => {
  const archived = req.query.archived === 'true';
  const rows = db
    .prepare(
      `SELECT * FROM notes
       WHERE user_id = ? AND is_archived = ?
       ORDER BY is_pinned DESC, updated_at DESC`
    )
    .all(req.user!.id, archived ? 1 : 0) as unknown as NoteRow[];

  res.json({ notes: rows.map(mapNote) });
});

notesRouter.post('/', requireAuth, async (req, res, next) => {
  try {
    const schema = z.object({
      title: z.string().max(200).optional(),
      content: z.string().min(1),
      color: z.string().max(30).optional(),
      tags: z.array(z.string()).optional(),
      isPinned: z.boolean().optional(),
      noteDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
      appendToDaily: z.boolean().optional(),
      useAiPolish: z.boolean().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Note content is required.' });
      return;
    }

    const settings = ensureUserSettings(req.user!.id);
    const rules = getNormalizations(settings);

    let lineContent = applyNormalizations(parsed.data.content.trim(), rules);
    let extraTags: string[] = [];

    if (parsed.data.useAiPolish) {
      try {
        const polished = await polishJournalEntry(req.user!.id, parsed.data.content, rules);
        lineContent = polished.formattedLine;
        extraTags = polished.suggestedTags;
      } catch {
        // Gracefully fall back to normalized raw text if Gemini key isn't configured
      }
    }

    const now = new Date().toISOString();
    const todayIso = parsed.data.noteDate || new Date().toISOString().slice(0, 10);

    if (parsed.data.appendToDaily) {
      const dailyTitle = formatJournalNoteTitle(todayIso);
      const existing = db
        .prepare(
          'SELECT * FROM notes WHERE user_id = ? AND (note_date = ? OR title = ?) AND is_archived = 0 ORDER BY updated_at DESC LIMIT 1'
        )
        .get(req.user!.id, todayIso, dailyTitle) as NoteRow | undefined;

      if (existing) {
        const mergedContent = existing.content.trim()
          ? `${existing.content.trimEnd()}\n${lineContent}`
          : lineContent;
        const existingTags = JSON.parse(existing.tags_json || '[]') as string[];
        const mergedTags = Array.from(new Set([...existingTags, ...(parsed.data.tags || []), ...extraTags]));

        db.prepare(
          'UPDATE notes SET content = ?, tags_json = ?, updated_at = ? WHERE id = ? AND user_id = ?'
        ).run(mergedContent, JSON.stringify(mergedTags), now, existing.id, req.user!.id);

        const updated = db.prepare('SELECT * FROM notes WHERE id = ?').get(existing.id) as unknown as NoteRow;
        res.json({ note: mapNote(updated), appended: true, formattedLine: lineContent });
        return;
      }

      const id = crypto.randomUUID();
      const mergedTags = Array.from(new Set(['Daily Journal', ...(parsed.data.tags || []), ...extraTags]));
      db.prepare(
        `INSERT INTO notes (
          id, user_id, title, content, color, tags_json, is_pinned, is_archived, note_date, drive_doc_id, source, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 1, 0, ?, NULL, 'pwa', ?, ?)`
      ).run(
        id,
        req.user!.id,
        dailyTitle,
        lineContent,
        parsed.data.color || 'indigo',
        JSON.stringify(mergedTags),
        todayIso,
        now,
        now
      );

      const created = db.prepare('SELECT * FROM notes WHERE id = ?').get(id) as unknown as NoteRow;
      res.status(201).json({ note: mapNote(created), appended: false, formattedLine: lineContent });
      return;
    }

    const id = crypto.randomUUID();
    const mergedTags = Array.from(new Set([...(parsed.data.tags || []), ...extraTags]));
    db.prepare(
      `INSERT INTO notes (
        id, user_id, title, content, color, tags_json, is_pinned, is_archived, note_date, drive_doc_id, source, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, NULL, 'pwa', ?, ?)`
    ).run(
      id,
      req.user!.id,
      parsed.data.title?.trim() || 'Untitled Note',
      lineContent,
      parsed.data.color || 'default',
      JSON.stringify(mergedTags),
      parsed.data.isPinned ? 1 : 0,
      parsed.data.noteDate ?? null,
      now,
      now
    );

    const created = db.prepare('SELECT * FROM notes WHERE id = ?').get(id) as unknown as NoteRow;
    res.status(201).json({ note: mapNote(created), formattedLine: lineContent });
  } catch (err) {
    next(err);
  }
});

notesRouter.put('/:id', requireAuth, (req, res) => {
  const schema = z.object({
    title: z.string().max(200).optional(),
    content: z.string().optional(),
    color: z.string().max(30).optional(),
    tags: z.array(z.string()).optional(),
    isPinned: z.boolean().optional(),
    isArchived: z.boolean().optional(),
    noteDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid note update payload.' });
    return;
  }

  const existing = db
    .prepare('SELECT * FROM notes WHERE id = ? AND user_id = ?')
    .get(String(req.params.id), req.user!.id) as unknown as NoteRow | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Note not found.' });
    return;
  }

  const now = new Date().toISOString();
  db.prepare(
    `UPDATE notes
     SET title = ?, content = ?, color = ?, tags_json = ?, is_pinned = ?, is_archived = ?, note_date = ?, updated_at = ?
     WHERE id = ? AND user_id = ?`
  ).run(
    parsed.data.title !== undefined ? parsed.data.title.trim() : existing.title,
    parsed.data.content !== undefined ? parsed.data.content : existing.content,
    parsed.data.color !== undefined ? parsed.data.color : existing.color,
    parsed.data.tags !== undefined ? JSON.stringify(parsed.data.tags) : existing.tags_json,
    parsed.data.isPinned !== undefined ? (parsed.data.isPinned ? 1 : 0) : existing.is_pinned,
    parsed.data.isArchived !== undefined ? (parsed.data.isArchived ? 1 : 0) : existing.is_archived,
    parsed.data.noteDate !== undefined ? parsed.data.noteDate : existing.note_date,
    now,
    existing.id,
    req.user!.id
  );

  const updated = db.prepare('SELECT * FROM notes WHERE id = ?').get(existing.id) as unknown as NoteRow;
  res.json({ note: mapNote(updated) });
});

notesRouter.delete('/:id', requireAuth, (req, res) => {
  db.prepare('DELETE FROM notes WHERE id = ? AND user_id = ?').run(String(req.params.id), req.user!.id);
  res.json({ ok: true });
});

notesRouter.post('/import', requireAuth, (req, res) => {
  const schema = z.object({
    mode: z.enum(['paste', 'takeout-json']),
    title: z.string().max(200).optional(),
    text: z.string().optional(),
    items: z
      .array(
        z.object({
          title: z.string().optional(),
          textContent: z.string().optional(),
          content: z.string().optional(),
          isPinned: z.boolean().optional(),
          isArchived: z.boolean().optional(),
          labels: z.array(z.object({ name: z.string() })).optional(),
          userEditedTimestampUsec: z.number().optional(),
        })
      )
      .optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid import payload.' });
    return;
  }

  const now = new Date().toISOString();
  const imported: ReturnType<typeof mapNote>[] = [];

  if (parsed.data.mode === 'paste') {
    const content = (parsed.data.text || '').trim();
    if (!content) {
      res.status(400).json({ error: 'Paste some note text first.' });
      return;
    }
    const title = parsed.data.title?.trim() || formatJournalNoteTitle(now.slice(0, 10));
    const dateMatch = title.match(/(\w+\s+\d{1,2},\s+\d{4})/);
    let noteDate: string | null = null;
    if (dateMatch) {
      const d = new Date(dateMatch[1]);
      if (!Number.isNaN(d.getTime())) noteDate = d.toISOString().slice(0, 10);
    }

    const id = crypto.randomUUID();
    db.prepare(
      `INSERT INTO notes (
        id, user_id, title, content, color, tags_json, is_pinned, is_archived, note_date, drive_doc_id, source, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 'amber', ?, 0, 0, ?, NULL, 'keep-import', ?, ?)`
    ).run(id, req.user!.id, title, content, JSON.stringify(['Keep Import']), noteDate, now, now);

    const row = db.prepare('SELECT * FROM notes WHERE id = ?').get(id) as unknown as NoteRow;
    imported.push(mapNote(row));
  } else {
    const list = parsed.data.items || [];
    for (const item of list) {
      const content = (item.textContent || item.content || '').trim();
      const title = (item.title || '').trim() || 'Imported Keep Note';
      if (!content && !title) continue;

      const tags = (item.labels || []).map((l) => l.name).filter(Boolean);
      let noteDate: string | null = null;
      const dateMatch = title.match(/(\w+\s+\d{1,2},\s+\d{4})/);
      if (dateMatch) {
        const d = new Date(dateMatch[1]);
        if (!Number.isNaN(d.getTime())) noteDate = d.toISOString().slice(0, 10);
      }
      const ts = item.userEditedTimestampUsec
        ? new Date(Math.floor(item.userEditedTimestampUsec / 1000)).toISOString()
        : now;

      const id = crypto.randomUUID();
      db.prepare(
        `INSERT INTO notes (
          id, user_id, title, content, color, tags_json, is_pinned, is_archived, note_date, drive_doc_id, source, created_at, updated_at
        ) VALUES (?, ?, ?, ?, 'default', ?, ?, ?, ?, NULL, 'keep-takeout', ?, ?)`
      ).run(
        id,
        req.user!.id,
        title,
        content,
        JSON.stringify(tags.length ? tags : ['Keep Import']),
        item.isPinned ? 1 : 0,
        item.isArchived ? 1 : 0,
        noteDate,
        ts,
        ts
      );

      const row = db.prepare('SELECT * FROM notes WHERE id = ?').get(id) as unknown as NoteRow;
      imported.push(mapNote(row));
    }
  }

  res.status(201).json({ importedCount: imported.length, notes: imported });
});

notesRouter.post('/:id/sync-drive', requireAuth, async (req, res, next) => {
  try {
    const note = db
      .prepare('SELECT * FROM notes WHERE id = ? AND user_id = ?')
      .get(String(req.params.id), req.user!.id) as unknown as NoteRow | undefined;
    if (!note) {
      res.status(404).json({ error: 'Note not found.' });
      return;
    }

    const created = await createGoogleDocInFolder(req.user!.id, note.title, note.content);
    const now = new Date().toISOString();
    db.prepare('UPDATE notes SET drive_doc_id = ?, updated_at = ? WHERE id = ?').run(
      created.id,
      now,
      note.id
    );

    res.json({ ok: true, driveDoc: created });
  } catch (err) {
    next(err);
  }
});
