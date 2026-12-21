import fs from 'node:fs';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { config } from './config.js';
import { authRouter } from './routes/auth.js';
import { googleRouter } from './routes/google.js';
import { docsRouter } from './routes/docs.js';
import { notesRouter } from './routes/notes.js';
import { budgetRouter } from './routes/budget.js';
import { rapidTeachRouter } from './routes/rapidTeach.js';
import { settingsRouter } from './routes/settings.js';

const app = express();

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin) return callback(null, true);
      const allowed = new Set([
        config.clientUrl,
        `http://localhost:${config.port}`,
        'http://localhost:5173',
        'http://127.0.0.1:5173',
      ]);
      if (config.rpOrigin) allowed.add(config.rpOrigin);
      if (allowed.has(origin)) return callback(null, true);
      return callback(null, false);
    },
    credentials: true,
  })
);
app.use(cookieParser());
app.use(express.json({ limit: '10mb' }));

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    name: 'DayFlow Hub API',
    timestamp: new Date().toISOString(),
  });
});

app.use('/api/auth', authRouter);
app.use('/api/google', googleRouter);
app.use('/api/docs', docsRouter);
app.use('/api/notes', notesRouter);
app.use('/api/budget', budgetRouter);
app.use('/api/rapid-teach', rapidTeachRouter);
app.use('/api/settings', settingsRouter);

// Serve built PWA frontend in production or when client/dist exists
if (fs.existsSync(config.clientDistDir)) {
  app.use(express.static(config.clientDistDir));
  app.get('/{*splat}', (req, res, next) => {
    if (req.path.startsWith('/api/')) return next();
    res.sendFile(path.join(config.clientDistDir, 'index.html'));
  });
}

// Centralized error handler
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  const message = err instanceof Error ? err.message : 'Internal server error';
  console.error('[API Error]', message);
  const status = message.toLowerCase().includes('not configured') || message.toLowerCase().includes('not connected')
    ? 400
    : 500;
  res.status(status).json({ error: message });
});

app.listen(config.port, () => {
  console.log(`DayFlow Hub API running at http://localhost:${config.port}`);
});
