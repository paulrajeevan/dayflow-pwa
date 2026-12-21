import crypto from 'node:crypto';
import { Router } from 'express';
import { google } from 'googleapis';
import { z } from 'zod';
import { requireAuth } from '../auth/middleware.js';
import { db, ensureUserSettings } from '../db/database.js';
import { getAuthedGoogleClient, getGoogleConnectionStatus } from '../google/client.js';
import { finaliseDailyJournal } from '../ai/gemini.js';

export const docsRouter = Router();

interface ReviewRow {
  id: string;
  user_id: string;
  review_date: string;
  source_logs: string;
  snapshot: string;
  positives_json: string;
  negatives_json: string;
  improvements_json: string;
  checklist_json: string;
  drive_doc_id: string | null;
  drive_doc_url: string | null;
  created_at: string;
  updated_at: string;
}

function mapReview(r: ReviewRow) {
  return {
    id: r.id,
    reviewDate: r.review_date,
    sourceLogs: r.source_logs,
    snapshot: r.snapshot,
    positives: JSON.parse(r.positives_json || '[]') as string[],
    negatives: JSON.parse(r.negatives_json || '[]') as string[],
    improvements: JSON.parse(r.improvements_json || '[]') as string[],
    checklist: JSON.parse(r.checklist_json || '[]') as Array<{ text: string; done: boolean }>,
    driveDocId: r.drive_doc_id,
    driveDocUrl: r.drive_doc_url,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function extractDocText(doc: {
  body?: {
    content?: Array<{
      paragraph?: {
        elements?: Array<{
          textRun?: { content?: string | null };
        }>;
      };
      table?: {
        tableRows?: Array<{
          tableCells?: Array<{
            content?: Array<{
              paragraph?: {
                elements?: Array<{ textRun?: { content?: string | null } }>;
              };
            }>;
          }>;
        }>;
      };
    }>;
  };
}): string {
  const parts: string[] = [];
  for (const el of doc.body?.content || []) {
    if (el.paragraph?.elements) {
      const line = el.paragraph.elements.map((e) => e.textRun?.content || '').join('');
      parts.push(line);
    } else if (el.table?.tableRows) {
      for (const row of el.table.tableRows) {
        const cellTexts = (row.tableCells || []).map((cell) =>
          (cell.content || [])
            .map((p) => (p.paragraph?.elements || []).map((e) => e.textRun?.content || '').join(''))
            .join(' ')
            .trim()
        );
        parts.push(cellTexts.join(' | ') + '\n');
      }
    }
  }
  return parts.join('').trimEnd();
}

export async function createGoogleDocInFolder(
  userId: string,
  title: string,
  content: string
): Promise<{ id: string; name: string; webViewLink: string }> {
  const settings = ensureUserSettings(userId);
  const auth = getAuthedGoogleClient(userId);
  const drive = google.drive({ version: 'v3', auth });
  const docs = google.docs({ version: 'v1', auth });

  const createRes = await drive.files.create({
    requestBody: {
      name: title,
      mimeType: 'application/vnd.google-apps.document',
      parents: settings.journal_folder_id ? [settings.journal_folder_id] : undefined,
    },
    fields: 'id, name, webViewLink',
  });

  const docId = createRes.data.id!;
  if (content.trim()) {
    await docs.documents.batchUpdate({
      documentId: docId,
      requestBody: {
        requests: [
          {
            insertText: {
              location: { index: 1 },
              text: content,
            },
          },
        ],
      },
    });
  }

  return {
    id: docId,
    name: createRes.data.name || title,
    webViewLink: createRes.data.webViewLink || `https://docs.google.com/document/d/${docId}/edit`,
  };
}

export function formatReviewAsText(
  reviewDate: string,
  review: { snapshot: string; positives: string[]; negatives: string[]; improvements: string[] }
): string {
  const lines: string[] = [
    `Daily Journal Review — ${reviewDate}`,
    '',
    'Date & Quick Snapshot',
    review.snapshot,
    '',
    'Positives (What Went Well)',
    ...(review.positives.length ? review.positives.map((p) => `• ${p}`) : ['• None noted.']),
    '',
    'Negatives (Friction & Misses)',
    ...(review.negatives.length ? review.negatives.map((n) => `• ${n}`) : ['• None noted.']),
    '',
    'Improvements for Tomorrow',
    ...(review.improvements.length
      ? review.improvements.map((i, idx) => `${idx + 1}. ${i}`)
      : ['1. Continue logging key blocks consistently.']),
  ];
  return lines.join('\n');
}

docsRouter.get('/', requireAuth, async (req, res, next) => {
  try {
    const settings = ensureUserSettings(req.user!.id);
    const localRows = db
      .prepare('SELECT * FROM daily_reviews WHERE user_id = ? ORDER BY review_date DESC, created_at DESC LIMIT 60')
      .all(req.user!.id) as unknown as ReviewRow[];

    const googleStatus = getGoogleConnectionStatus(req.user!.id);
    let driveDocs: Array<{
      id: string;
      name: string;
      modifiedTime: string | null;
      createdTime: string | null;
      webViewLink: string;
    }> = [];
    let driveError: string | null = null;

    if (googleStatus.connected && googleStatus.oauthConfigured) {
      try {
        const auth = getAuthedGoogleClient(req.user!.id);
        const drive = google.drive({ version: 'v3', auth });
        const folderId = settings.journal_folder_id;
        const q = folderId
          ? `'${folderId.replace(/'/g, "\\'")}' in parents and mimeType = 'application/vnd.google-apps.document' and trashed = false`
          : `mimeType = 'application/vnd.google-apps.document' and trashed = false`;

        const listRes = await drive.files.list({
          q,
          pageSize: 100,
          orderBy: 'modifiedTime desc',
          fields: 'files(id, name, createdTime, modifiedTime, webViewLink)',
        });

        driveDocs = (listRes.data.files || []).map((f) => ({
          id: f.id!,
          name: f.name || 'Untitled Doc',
          createdTime: f.createdTime || null,
          modifiedTime: f.modifiedTime || null,
          webViewLink: f.webViewLink || `https://docs.google.com/document/d/${f.id}/edit`,
        }));
      } catch (err) {
        driveError = err instanceof Error ? err.message : 'Failed to list Google Drive documents';
      }
    }

    res.json({
      googleConnected: googleStatus.connected,
      folderId: settings.journal_folder_id,
      driveDocs,
      driveError,
      localReviews: localRows.map(mapReview),
    });
  } catch (err) {
    next(err);
  }
});

docsRouter.get('/reviews/local', requireAuth, (req, res) => {
  const rows = db
    .prepare('SELECT * FROM daily_reviews WHERE user_id = ? ORDER BY review_date DESC, created_at DESC LIMIT 60')
    .all(req.user!.id) as unknown as ReviewRow[];
  res.json({ reviews: rows.map(mapReview) });
});

docsRouter.patch('/reviews/:id/checklist', requireAuth, (req, res) => {
  const schema = z.object({
    checklist: z.array(z.object({ text: z.string(), done: z.boolean() })),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid checklist payload.' });
    return;
  }

  const reviewId = String(req.params.id);
  const now = new Date().toISOString();
  db.prepare('UPDATE daily_reviews SET checklist_json = ?, updated_at = ? WHERE id = ? AND user_id = ?').run(
    JSON.stringify(parsed.data.checklist),
    now,
    reviewId,
    req.user!.id
  );
  const updated = db
    .prepare('SELECT * FROM daily_reviews WHERE id = ? AND user_id = ?')
    .get(reviewId, req.user!.id) as unknown as ReviewRow | undefined;
  if (!updated) {
    res.status(404).json({ error: 'Review not found.' });
    return;
  }
  res.json({ review: mapReview(updated) });
});

docsRouter.post('/finalise', requireAuth, async (req, res, next) => {
  try {
    const schema = z.object({
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      rawLogs: z.string().trim().min(3),
      saveToGoogleDocs: z.boolean().optional(),
      docTitle: z.string().trim().max(150).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Please provide a valid date and log text to finalize.' });
      return;
    }

    const settings = ensureUserSettings(req.user!.id);
    const review = await finaliseDailyJournal(
      req.user!.id,
      parsed.data.date,
      parsed.data.rawLogs,
      settings.profile_context
    );

    let driveDocId: string | null = null;
    let driveDocUrl: string | null = null;
    let driveWarning: string | null = null;

    if (parsed.data.saveToGoogleDocs) {
      const googleStatus = getGoogleConnectionStatus(req.user!.id);
      if (googleStatus.connected) {
        try {
          const title = parsed.data.docTitle || `Daily Journal - ${parsed.data.date}`;
          const created = await createGoogleDocInFolder(
            req.user!.id,
            title,
            formatReviewAsText(parsed.data.date, review)
          );
          driveDocId = created.id;
          driveDocUrl = created.webViewLink;
        } catch (err) {
          driveWarning = err instanceof Error ? err.message : 'Could not save to Google Docs';
        }
      } else {
        driveWarning = 'Review saved locally. Connect Google in Settings to auto-save to Google Docs.';
      }
    }

    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const checklist = review.improvements.map((text) => ({ text, done: false }));

    db.prepare(
      `INSERT INTO daily_reviews (
        id, user_id, review_date, source_logs, snapshot,
        positives_json, negatives_json, improvements_json, checklist_json,
        drive_doc_id, drive_doc_url, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      req.user!.id,
      parsed.data.date,
      parsed.data.rawLogs,
      review.snapshot,
      JSON.stringify(review.positives),
      JSON.stringify(review.negatives),
      JSON.stringify(review.improvements),
      JSON.stringify(checklist),
      driveDocId,
      driveDocUrl,
      now,
      now
    );

    const row = db.prepare('SELECT * FROM daily_reviews WHERE id = ?').get(id) as unknown as ReviewRow;
    res.json({ review: mapReview(row), driveWarning });
  } catch (err) {
    next(err);
  }
});

docsRouter.get('/:docId', requireAuth, async (req, res, next) => {
  try {
    const docId = String(req.params.docId);
    const auth = getAuthedGoogleClient(req.user!.id);
    const docs = google.docs({ version: 'v1', auth });
    const drive = google.drive({ version: 'v3', auth });

    const [docRes, metaRes] = await Promise.all([
      docs.documents.get({ documentId: docId }),
      drive.files.get({
        fileId: docId,
        fields: 'id, name, createdTime, modifiedTime, webViewLink',
      }),
    ]);

    const content = extractDocText(docRes.data);
    res.json({
      doc: {
        id: metaRes.data.id || docId,
        name: metaRes.data.name || docRes.data.title || 'Untitled Doc',
        content,
        createdTime: metaRes.data.createdTime || null,
        modifiedTime: metaRes.data.modifiedTime || null,
        webViewLink:
          metaRes.data.webViewLink || `https://docs.google.com/document/d/${docId}/edit`,
      },
    });
  } catch (err) {
    next(err);
  }
});

docsRouter.post('/', requireAuth, async (req, res, next) => {
  try {
    const schema = z.object({
      title: z.string().trim().min(1).max(200),
      content: z.string().default(''),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Document title is required.' });
      return;
    }

    const created = await createGoogleDocInFolder(req.user!.id, parsed.data.title, parsed.data.content);
    res.status(201).json({ doc: { ...created, content: parsed.data.content } });
  } catch (err) {
    next(err);
  }
});

docsRouter.put('/:docId', requireAuth, async (req, res, next) => {
  try {
    const schema = z.object({
      title: z.string().trim().min(1).max(200).optional(),
      content: z.string(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid document update payload.' });
      return;
    }

    const docId = String(req.params.docId);
    const auth = getAuthedGoogleClient(req.user!.id);
    const docs = google.docs({ version: 'v1', auth });
    const drive = google.drive({ version: 'v3', auth });

    if (parsed.data.title) {
      await drive.files.update({
        fileId: docId,
        requestBody: { name: parsed.data.title },
      });
    }

    const current = await docs.documents.get({ documentId: docId });
    const contentArr = current.data.body?.content || [];
    const lastElement = contentArr[contentArr.length - 1];
    const endIndex = (lastElement?.endIndex ?? 2) - 1;

    const requests: Array<Record<string, unknown>> = [];
    if (endIndex > 1) {
      requests.push({
        deleteContentRange: {
          range: { startIndex: 1, endIndex },
        },
      });
    }
    if (parsed.data.content.length > 0) {
      requests.push({
        insertText: {
          location: { index: 1 },
          text: parsed.data.content,
        },
      });
    }

    if (requests.length > 0) {
      await docs.documents.batchUpdate({
        documentId: docId,
        requestBody: { requests },
      });
    }

    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

docsRouter.delete('/:docId', requireAuth, async (req, res, next) => {
  try {
    const docId = String(req.params.docId);
    const auth = getAuthedGoogleClient(req.user!.id);
    const drive = google.drive({ version: 'v3', auth });
    await drive.files.update({
      fileId: docId,
      requestBody: { trashed: true },
    });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});
