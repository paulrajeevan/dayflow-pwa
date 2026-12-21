import { Hono } from 'hono';
import type { AppVariables, Env } from './env';
import { authRoutes } from './routes/auth';
import { googleRoutes } from './routes/google';
import { docsRoutes } from './routes/docs';
import { notesRoutes } from './routes/notes';
import { budgetRoutes } from './routes/budget';
import { rapidTeachRoutes } from './routes/rapidTeach';
import { settingsRoutes } from './routes/settings';

const app = new Hono<{ Bindings: Env; Variables: AppVariables }>();

app.get('/api/health', (c) => {
  return c.json({
    ok: true,
    name: 'DayFlow Hub API (Cloudflare Workers)',
    timestamp: new Date().toISOString(),
  });
});

app.route('/api/auth', authRoutes);
app.route('/api/google', googleRoutes);
app.route('/api/docs', docsRoutes);
app.route('/api/notes', notesRoutes);
app.route('/api/budget', budgetRoutes);
app.route('/api/rapid-teach', rapidTeachRoutes);
app.route('/api/settings', settingsRoutes);

app.all('/api/*', (c) => {
  return c.json({ error: 'API route not found' }, 404);
});

app.onError((err, c) => {
  const message = err instanceof Error ? err.message : 'Internal server error';
  console.error(JSON.stringify({ level: 'error', path: c.req.path, message }));
  const isConfigErr =
    message.toLowerCase().includes('not configured') ||
    message.toLowerCase().includes('not connected') ||
    message.toLowerCase().includes('encryption_secret');
  return c.json({ error: message }, isConfigErr ? 400 : 500);
});

app.all('*', (c) => {
  return c.env.ASSETS.fetch(c.req.raw);
});

export default app;
