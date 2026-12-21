import { Hono } from 'hono';
import { z } from 'zod';
import type { AppVariables, Env } from '../env';
import { ensureUserSettings, requireAuth } from '../db';
import { getGoogleConnectionStatus, googleApiFetch } from '../google';
import { finaliseDailyJournal } from '../gemini';

export const docsRoutes = new Hono<{ Bindings: Env; Variables: AppVariables }>();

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

interface GoogleDocShape {
  title?: string;
  body?: {
    content?: Array<{
      endIndex?: number;
      paragraph?: { elements?: Array<{ textRun?: { content?: string | null } }> };
      table?: {
        tableRows?: Array<{
          tableCells?: Array<{
            content?: Array<{
              paragraph?: { elements?: Array<{ textRun?: { content?: string | null } }> };
            }>;
          }>;
        }>;
      };
    }>;
  };
}

function extractDocText(doc: GoogleDocShape): string {
  const parts: string[] = [];
  for (const el of doc.body?.content || []) {
    if (el.paragraph?.elements) {
      parts.push(el.paragraph.elements.map((e) => e.textRun?.content || '').join(''));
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
  env: Env,
  userId: string,
  title: string,
  content: string
): Promise<{ id: string; name: string; webViewLink: string }> {
  const settings = await ensureUserSettings(env, userId);

  const created = await googleApiFetch<{ id: string; name?: string; webViewLink?: string }>(
    env,
    userId,
    'https://www.googleapis.com/drive/v3/files?fields=id,name,webViewLink',
    {
      method: 'POST',
      body: JSON.stringify({
        name: title,
        mimeType: 'application/vnd.google-apps.document',
        parents: settings.journal_folder_id ? [settings.journal_folder_id] : undefined,
      }),
    }
  );

  const docId = created.id;
  if (content.trim()) {
    await googleApiFetch(
      env,
      userId,
      `https://docs.googleapis.com/v1/documents/${encodeURIComponent(docId)}:batchUpdate`,
      {
        method: 'POST',
        body: JSON.stringify({
          requests: [{ insertText: { location: { index: 1 }, text: content } }],
        }),
      }
    );
  }

  return {
    id: docId,
    name: created.name || title,
    webViewLink: created.webViewLink || `https://docs.google.com/document/d/${docId}/edit`,
  };
}

function formatReviewAsText(
  reviewDate: string,
  review: { snapshot: string; positives: string[]; negatives: string[]; improvements: string[] }
): string {
  return [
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
  ].join('\n');
}

docsRoutes.get('/', requireAuth, async (c) => {
  const user = c.get('user')!;
  const settings = await ensureUserSettings(c.env, user.id);
  const localRes = await c.env.DB.prepare(
    'SELECT * FROM daily_reviews WHERE user_id = ? ORDER BY review_date DESC, created_at DESC LIMIT 60'
  )
    .bind(user.id)
    .all<ReviewRow>();

  const googleStatus = await getGoogleConnectionStatus(c.env, user.id, c.req.url);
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
      const folderId = settings.journal_folder_id;
      const q = folderId
        ? `'${folderId.replace(/'/g, "\\'")}' in parents and mimeType = 'application/vnd.google-apps.document' and trashed = false`
        : `mimeType = 'application/vnd.google-apps.document' and trashed = false`;

      const params = new URLSearchParams({
        q,
        pageSize: '100',
        orderBy: 'modifiedTime desc',
        fields: 'files(id,name,createdTime,modifiedTime,webViewLink)',
      });
      const listRes = await googleApiFetch<{
        files?: Array<{
          id: string;
          name?: string;
          createdTime?: string;
          modifiedTime?: string;
          webViewLink?: string;
        }>;
      }>(c.env, user.id, `https://www.googleapis.com/drive/v3/files?${params.toString()}`);

      driveDocs = (listRes.files || []).map((f) => ({
        id: f.id,
        name: f.name || 'Untitled Doc',
        createdTime: f.createdTime || null,
        modifiedTime: f.modifiedTime || null,
        webViewLink: f.webViewLink || `https://docs.google.com/document/d/${f.id}/edit`,
      }));
    } catch (err) {
      driveError = err instanceof Error ? err.message : 'Failed to list Google Drive documents';
    }
  }

  return c.json({
    googleConnected: googleStatus.connected,
    folderId: settings.journal_folder_id,
    driveDocs,
    driveError,
    localReviews: (localRes.results || []).map(mapReview),
  });
});

docsRoutes.get('/reviews/local', requireAuth, async (c) => {
  const user = c.get('user')!;
  const res = await c.env.DB.prepare(
    'SELECT * FROM daily_reviews WHERE user_id = ? ORDER BY review_date DESC, created_at DESC LIMIT 60'
  )
    .bind(user.id)
    .all<ReviewRow>();
  return c.json({ reviews: (res.results || []).map(mapReview) });
});

docsRoutes.patch('/reviews/:id/checklist', requireAuth, async (c) => {
  const user = c.get('user')!;
  const schema = z.object({
    checklist: z.array(z.object({ text: z.string(), done: z.boolean() })),
  });
  const parsed = schema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Invalid checklist payload.' }, 400);

  const reviewId = c.req.param('id');
  const now = new Date().toISOString();
  await c.env.DB.prepare(
    'UPDATE daily_reviews SET checklist_json = ?, updated_at = ? WHERE id = ? AND user_id = ?'
  )
    .bind(JSON.stringify(parsed.data.checklist), now, reviewId, user.id)
    .run();

  const updated = await c.env.DB.prepare('SELECT * FROM daily_reviews WHERE id = ? AND user_id = ?')
    .bind(reviewId, user.id)
    .first<ReviewRow>();
  if (!updated) return c.json({ error: 'Review not found.' }, 404);
  return c.json({ review: mapReview(updated) });
});

docsRoutes.post('/finalise', requireAuth, async (c) => {
  const user = c.get('user')!;
  const schema = z.object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    rawLogs: z.string().trim().min(3),
    saveToGoogleDocs: z.boolean().optional(),
    docTitle: z.string().trim().max(150).optional(),
  });
  const parsed = schema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json({ error: 'Please provide a valid date and log text to finalize.' }, 400);
  }

  const settings = await ensureUserSettings(c.env, user.id);
  const review = await finaliseDailyJournal(
    c.env,
    user.id,
    parsed.data.date,
    parsed.data.rawLogs,
    settings.profile_context
  );

  let driveDocId: string | null = null;
  let driveDocUrl: string | null = null;
  let driveWarning: string | null = null;

  if (parsed.data.saveToGoogleDocs) {
    const googleStatus = await getGoogleConnectionStatus(c.env, user.id, c.req.url);
    if (googleStatus.connected) {
      try {
        const title = parsed.data.docTitle || `Daily Journal - ${parsed.data.date}`;
        const created = await createGoogleDocInFolder(
          c.env,
          user.id,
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

  await c.env.DB.prepare(
    `INSERT INTO daily_reviews (
      id, user_id, review_date, source_logs, snapshot,
      positives_json, negatives_json, improvements_json, checklist_json,
      drive_doc_id, drive_doc_url, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      id,
      user.id,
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
    )
    .run();

  const row = (await c.env.DB.prepare('SELECT * FROM daily_reviews WHERE id = ?')
    .bind(id)
    .first<ReviewRow>())!;
  return c.json({ review: mapReview(row), driveWarning });
});

docsRoutes.get('/:docId', requireAuth, async (c) => {
  const user = c.get('user')!;
  const docId = c.req.param('docId');
  const [docRes, metaRes] = await Promise.all([
    googleApiFetch<GoogleDocShape>(
      c.env,
      user.id,
      `https://docs.googleapis.com/v1/documents/${encodeURIComponent(docId)}`
    ),
    googleApiFetch<{
      id?: string;
      name?: string;
      createdTime?: string;
      modifiedTime?: string;
      webViewLink?: string;
    }>(
      c.env,
      user.id,
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
        docId
      )}?fields=id,name,createdTime,modifiedTime,webViewLink`
    ),
  ]);

  return c.json({
    doc: {
      id: metaRes.id || docId,
      name: metaRes.name || docRes.title || 'Untitled Doc',
      content: extractDocText(docRes),
      createdTime: metaRes.createdTime || null,
      modifiedTime: metaRes.modifiedTime || null,
      webViewLink: metaRes.webViewLink || `https://docs.google.com/document/d/${docId}/edit`,
    },
  });
});

docsRoutes.post('/', requireAuth, async (c) => {
  const user = c.get('user')!;
  const schema = z.object({
    title: z.string().trim().min(1).max(200),
    content: z.string().default(''),
  });
  const parsed = schema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Document title is required.' }, 400);

  const created = await createGoogleDocInFolder(c.env, user.id, parsed.data.title, parsed.data.content);
  return c.json({ doc: { ...created, content: parsed.data.content } }, 201);
});

docsRoutes.put('/:docId', requireAuth, async (c) => {
  const user = c.get('user')!;
  const docId = c.req.param('docId');
  const schema = z.object({
    title: z.string().trim().min(1).max(200).optional(),
    content: z.string(),
  });
  const parsed = schema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Invalid document update payload.' }, 400);

  if (parsed.data.title) {
    await googleApiFetch(
      c.env,
      user.id,
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(docId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ name: parsed.data.title }),
      }
    );
  }

  const current = await googleApiFetch<GoogleDocShape>(
    c.env,
    user.id,
    `https://docs.googleapis.com/v1/documents/${encodeURIComponent(docId)}`
  );
  const contentArr = current.body?.content || [];
  const lastElement = contentArr[contentArr.length - 1];
  const endIndex = (lastElement?.endIndex ?? 2) - 1;

  const requests: Array<Record<string, unknown>> = [];
  if (endIndex > 1) {
    requests.push({ deleteContentRange: { range: { startIndex: 1, endIndex } } });
  }
  if (parsed.data.content.length > 0) {
    requests.push({ insertText: { location: { index: 1 }, text: parsed.data.content } });
  }
  if (requests.length > 0) {
    await googleApiFetch(
      c.env,
      user.id,
      `https://docs.googleapis.com/v1/documents/${encodeURIComponent(docId)}:batchUpdate`,
      { method: 'POST', body: JSON.stringify({ requests }) }
    );
  }

  return c.json({ ok: true });
});

docsRoutes.delete('/:docId', requireAuth, async (c) => {
  const user = c.get('user')!;
  const docId = c.req.param('docId');
  await googleApiFetch(
    c.env,
    user.id,
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(docId)}`,
    { method: 'PATCH', body: JSON.stringify({ trashed: true }) }
  );
  return c.json({ ok: true });
});
