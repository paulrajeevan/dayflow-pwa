import {
  BUDGET_CATEGORIES,
  INCOME_SOURCES,
  PAYMENT_METHODS,
  type Env,
} from './env';
import { decrypt } from './crypto';
import { applyNormalizations, ensureUserSettings } from './db';

export async function resolveGeminiConfig(
  env: Env,
  userId: string
): Promise<{
  apiKey: string | null;
  model: string;
  source: 'settings' | 'env' | 'none';
}> {
  const settings = await ensureUserSettings(env, userId);
  const model = settings.gemini_model || env.DEFAULT_GEMINI_MODEL || 'gemini-2.5-flash';

  if (settings.gemini_api_key_enc) {
    try {
      const decrypted = (await decrypt(env, settings.gemini_api_key_enc)).trim();
      if (decrypted) return { apiKey: decrypted, model, source: 'settings' };
    } catch {
      // fall back to Worker secret
    }
  }

  if (env.GEMINI_API_KEY?.trim()) {
    return { apiKey: env.GEMINI_API_KEY.trim(), model, source: 'env' };
  }

  return { apiKey: null, model, source: 'none' };
}

async function callGeminiJson<T>(
  env: Env,
  userId: string,
  systemInstruction: string,
  prompt: string
): Promise<T> {
  const { apiKey, model } = await resolveGeminiConfig(env, userId);
  if (!apiKey) {
    throw new Error(
      'Gemini API key not configured. Add it in Settings or set GEMINI_API_KEY as a Cloudflare Worker secret.'
    );
  }

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      system_instruction: { parts: [{ text: systemInstruction }] },
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.4,
        responseMimeType: 'application/json',
      },
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Gemini API error (${res.status}): ${errText.slice(0, 300)}`);
  }

  const data = (await res.json()) as {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string }> };
    }>;
  };

  const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!rawText) throw new Error('Gemini returned an empty response.');

  const cleaned = rawText
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();

  return JSON.parse(cleaned) as T;
}

export async function polishJournalEntry(
  env: Env,
  userId: string,
  rawText: string,
  normalizations: Array<{ from: string; to: string }>
): Promise<{
  timeRange: string | null;
  polishedText: string;
  formattedLine: string;
  suggestedTags: string[];
}> {
  const normRules = normalizations
    .map((r) => `- Always normalize "${r.from}" to "${r.to}".`)
    .join('\n');

  const result = await callGeminiJson<{
    timeRange: string | null;
    polishedText: string;
    suggestedTags: string[];
  }>(
    env,
    userId,
    `You clean up raw daily journal activity notes into natural, concise past-tense English.
Rules:
- Extract a formatted time or time range if present (e.g., "9:20 AM - 9:30 AM" or "7:00 PM"). Otherwise set timeRange to null.
- Keep it faithful to what the user actually wrote. Do NOT invent details.
- Suggest 1-2 short tags from: Study, Coding, STEAM Club, Fitness, Meals/Sleep, Break, Volunteering, Personal, Other.
${normRules}
Return strictly JSON with keys: timeRange (string|null), polishedText (string), suggestedTags (string[]).`,
    rawText
  );

  const polished = applyNormalizations(result.polishedText.trim(), normalizations);
  const timeRange = result.timeRange?.trim() || null;
  const formattedLine = timeRange ? `${timeRange}: ${polished}` : polished;

  return {
    timeRange,
    polishedText: polished,
    formattedLine,
    suggestedTags: Array.isArray(result.suggestedTags) ? result.suggestedTags.slice(0, 3) : [],
  };
}

export interface FinalisedReview {
  snapshot: string;
  positives: string[];
  negatives: string[];
  improvements: string[];
}

export async function finaliseDailyJournal(
  env: Env,
  userId: string,
  date: string,
  rawLogs: string,
  profileContext: string
): Promise<FinalisedReview> {
  const result = await callGeminiJson<FinalisedReview>(
    env,
    userId,
    `You run the user's "daily-journal-finalise" end-of-day review workflow.
User ongoing goals/context: ${profileContext}
CRITICAL RULES:
- Base EVERY point strictly on the actual logs provided. NEVER fabricate or invent activities.
- Do not repeat raw logs verbatim; summarize patterns and give grounded insight.
- Tone: direct, practical, honest, constructive, non-judgmental. No generic motivational filler.
- If logs are brief or partial, still analyze what is present and briefly note gaps in the snapshot.
Return strictly JSON with keys:
- snapshot: string (1-2 line overview of how the day flowed: sleep/wake if logged, major focus areas, notable blocks, and any missing gaps)
- positives: string[] (specific wins, completed tasks, good habits, or productive blocks grounded in the logs)
- negatives: string[] (distractions, skipped plans, time leaks, poor pacing/sleep, or blockers visible in the logs)
- improvements: string[] (3-5 concrete, actionable adjustments for tomorrow directly tied to the negatives)`,
    `Date: ${date}\n\nDaily Logs:\n${rawLogs}`
  );

  return {
    snapshot: String(result.snapshot || '').trim(),
    positives: Array.isArray(result.positives) ? result.positives.map(String) : [],
    negatives: Array.isArray(result.negatives) ? result.negatives.map(String) : [],
    improvements: Array.isArray(result.improvements) ? result.improvements.map(String) : [],
  };
}

export interface ParsedBudgetEntry {
  actionType: 'expense' | 'income';
  date: string;
  categoryOrSource: string;
  description: string;
  paymentMethod: string;
  amount: number;
}

export async function parseBudgetInput(
  env: Env,
  userId: string,
  naturalText: string,
  todayDate: string
): Promise<ParsedBudgetEntry> {
  const result = await callGeminiJson<ParsedBudgetEntry>(
    env,
    userId,
    `You parse personal budget/expense entries in LKR (Sri Lankan Rupees) for the user's Google Sheet.
Today's date is ${todayDate}.
Rules:
- actionType must be "expense" or "income".
- date must be YYYY-MM-DD (default to ${todayDate} if unspecified).
- If expense, categoryOrSource MUST be exactly one of: ${BUDGET_CATEGORIES.join(', ')}.
- If income, categoryOrSource MUST be exactly one of: ${INCOME_SOURCES.join(', ')}.
- If expense, paymentMethod MUST be exactly one of: ${PAYMENT_METHODS.join(', ')} (default "Cash" if unspecified). If income, set paymentMethod to "".
- description should be a crisp short label/note.
- amount must be a positive number in LKR.
Return strictly JSON with keys: actionType, date, categoryOrSource, description, paymentMethod, amount.`,
    naturalText
  );

  const actionType = result.actionType === 'income' ? 'income' : 'expense';
  const validCat =
    actionType === 'expense'
      ? (BUDGET_CATEGORIES as readonly string[]).includes(result.categoryOrSource)
        ? result.categoryOrSource
        : 'Miscellaneous'
      : (INCOME_SOURCES as readonly string[]).includes(result.categoryOrSource)
      ? result.categoryOrSource
      : 'Other';
  const validPayment =
    actionType === 'expense'
      ? (PAYMENT_METHODS as readonly string[]).includes(result.paymentMethod)
        ? result.paymentMethod
        : 'Cash'
      : '';

  return {
    actionType,
    date: /^\d{4}-\d{2}-\d{2}$/.test(result.date || '') ? result.date : todayDate,
    categoryOrSource: validCat,
    description: String(result.description || naturalText).trim(),
    paymentMethod: validPayment,
    amount: Math.max(0, Number(result.amount) || 0),
  };
}

export interface GeneratedRapidTeach {
  topic: string;
  concept: string;
  whyItMatters: string;
  quickExample: string;
  oneLineCheck: string;
}

export async function generateRapidTeach(
  env: Env,
  userId: string,
  params: {
    durationMinutes: number;
    hint?: string;
    recentContext: string;
    profileContext: string;
    previousTopics: string[];
  }
): Promise<GeneratedRapidTeach> {
  const prevList = params.previousTopics.length
    ? params.previousTopics.slice(0, 30).join('; ')
    : 'None yet';

  const result = await callGeminiJson<GeneratedRapidTeach>(
    env,
    userId,
    `You deliver a "Rapid Teach" micro-lesson readable in ${params.durationMinutes} minute(s) during a short break.
Rules:
- Dynamically pick ONE small, adjacent, novel concept sitting one step beyond the user's recent logs, projects, coursework, or focus hint.
- Do NOT repeat any previously taught topics: ${prevList}
- Skip intros, greetings, and fluff. Keep it compact and high-value.
- Exact 4-part structure:
  - topic: short title (3-6 words)
  - concept: one punchy sentence defining it in plain English
  - whyItMatters: one line tying it directly to the user's actual project, class, or activity
  - quickExample: a tiny 2 to 5 line code snippet, real-world scenario, or analogy
  - oneLineCheck: a fast mental question or 1-second takeaway to lock it into memory
Return strictly JSON with keys: topic, concept, whyItMatters, quickExample, oneLineCheck.`,
    `Duration: ${params.durationMinutes} min
Focus Hint: ${params.hint?.trim() || '(none — pick dynamically from context)'}
Ongoing Profile Context: ${params.profileContext}

Recent Notes & Journal Docs Context:
${params.recentContext || 'No recent notes yet — use profile context.'}`
  );

  return {
    topic: String(result.topic || 'Adjacent Concept').trim(),
    concept: String(result.concept || '').trim(),
    whyItMatters: String(result.whyItMatters || '').trim(),
    quickExample: String(result.quickExample || '').trim(),
    oneLineCheck: String(result.oneLineCheck || '').trim(),
  };
}
