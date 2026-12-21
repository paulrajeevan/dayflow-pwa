import crypto from 'node:crypto';
import { Router } from 'express';
import { google } from 'googleapis';
import { config } from '../config.js';
import { db } from '../db/database.js';
import { requireAuth } from '../auth/middleware.js';
import {
  createOAuth2Client,
  getGoogleConnectionStatus,
  GOOGLE_SCOPES,
  isGoogleOAuthConfigured,
  saveGoogleTokens,
} from '../google/client.js';

export const googleRouter = Router();

// Short-lived in-memory OAuth state -> userId map
const oauthStates = new Map<string, { userId: string; expiresAt: number }>();

function cleanupStates() {
  const now = Date.now();
  for (const [key, val] of oauthStates.entries()) {
    if (val.expiresAt <= now) oauthStates.delete(key);
  }
}

googleRouter.get('/status', requireAuth, (req, res) => {
  res.json(getGoogleConnectionStatus(req.user!.id));
});

googleRouter.get('/connect', requireAuth, (req, res) => {
  if (!isGoogleOAuthConfigured()) {
    res.status(400).json({
      error:
        'Google OAuth is not configured yet. Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to your .env file and restart the server.',
    });
    return;
  }

  cleanupStates();
  const state = crypto.randomBytes(24).toString('hex');
  oauthStates.set(state, { userId: req.user!.id, expiresAt: Date.now() + 10 * 60 * 1000 });

  const oauth2Client = createOAuth2Client();
  const url = oauth2Client.generateAuthUrl({
    access_type: 'offline',
    prompt: 'consent',
    scope: GOOGLE_SCOPES,
    state,
  });

  res.json({ url });
});

googleRouter.get('/callback', async (req, res) => {
  const code = typeof req.query.code === 'string' ? req.query.code : null;
  const state = typeof req.query.state === 'string' ? req.query.state : null;
  const errParam = typeof req.query.error === 'string' ? req.query.error : null;

  if (errParam) {
    res.redirect(`${config.clientUrl}/settings?google=error&message=${encodeURIComponent(errParam)}`);
    return;
  }

  if (!code || !state) {
    res.redirect(`${config.clientUrl}/settings?google=error&message=Missing+OAuth+parameters`);
    return;
  }

  cleanupStates();
  const entry = oauthStates.get(state);
  oauthStates.delete(state);

  if (!entry) {
    res.redirect(`${config.clientUrl}/settings?google=error&message=Invalid+or+expired+state`);
    return;
  }

  try {
    const oauth2Client = createOAuth2Client();
    const { tokens } = await oauth2Client.getToken(code);
    oauth2Client.setCredentials(tokens);

    let googleEmail: string | null = null;
    try {
      const oauth2 = google.oauth2({ version: 'v2', auth: oauth2Client });
      const info = await oauth2.userinfo.get();
      googleEmail = info.data.email ?? null;
    } catch {
      // non-fatal
    }

    saveGoogleTokens(entry.userId, tokens, googleEmail);
    if (googleEmail) {
      db.prepare('UPDATE users SET email = COALESCE(email, ?) WHERE id = ?').run(
        googleEmail,
        entry.userId
      );
    }

    res.redirect(`${config.clientUrl}/settings?google=connected`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'OAuth exchange failed';
    res.redirect(`${config.clientUrl}/settings?google=error&message=${encodeURIComponent(msg)}`);
  }
});

googleRouter.post('/disconnect', requireAuth, (req, res) => {
  db.prepare('DELETE FROM google_tokens WHERE user_id = ?').run(req.user!.id);
  res.json({ ok: true });
});
