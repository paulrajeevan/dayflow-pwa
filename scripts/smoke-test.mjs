const baseUrl = (process.argv[2] || 'https://dayflow-pwa.paulrajeevannimal.workers.dev').replace(/\/+$/, '');
const MAX_RETRIES = 3;
const RETRY_DELAY_MS = 3000;

async function fetchWithRetry(url, init = {}, attempt = 1) {
  try {
    return await fetch(url, init);
  } catch (err) {
    if (attempt >= MAX_RETRIES) throw err;
    console.warn(`Fetch failed for ${url} (attempt ${attempt}/${MAX_RETRIES}): ${err.message}. Retrying...`);
    await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
    return fetchWithRetry(url, init, attempt + 1);
  }
}

async function run() {
  console.log(`Running smoke tests against ${baseUrl}`);
  const checks = [];

  // 1. Health endpoint
  const healthRes = await fetchWithRetry(`${baseUrl}/api/health`);
  if (healthRes.status !== 200) throw new Error(`/api/health expected 200, got ${healthRes.status}`);
  const health = await healthRes.json();
  if (!health?.ok) throw new Error(`/api/health expected ok=true, got ${JSON.stringify(health)}`);
  checks.push('GET /api/health -> 200 ok:true');

  // 2. Auth status endpoint
  const authRes = await fetchWithRetry(`${baseUrl}/api/auth/status`);
  if (authRes.status !== 200) throw new Error(`/api/auth/status expected 200, got ${authRes.status}`);
  const auth = await authRes.json();
  if (typeof auth?.initialized !== 'boolean' || typeof auth?.authenticated !== 'boolean') {
    throw new Error(`/api/auth/status unexpected shape: ${JSON.stringify(auth)}`);
  }
  checks.push(`GET /api/auth/status -> 200 initialized:${auth.initialized} authenticated:${auth.authenticated}`);

  // 3. Protected endpoint rejects unauthenticated requests
  const budgetRes = await fetchWithRetry(`${baseUrl}/api/budget`);
  if (budgetRes.status !== 401) throw new Error(`/api/budget expected 401, got ${budgetRes.status}`);
  checks.push('GET /api/budget (unauth) -> 401');

  // 4. Root PWA HTML
  const rootRes = await fetchWithRetry(`${baseUrl}/`);
  if (rootRes.status !== 200) throw new Error(`/ expected 200, got ${rootRes.status}`);
  const html = await rootRes.text();
  if (!html.includes('<div id="root">')) {
    throw new Error('/ HTML missing <div id="root"> mount node');
  }
  checks.push('GET / -> 200 PWA HTML');

  // 5. Web App Manifest
  const manifestRes = await fetchWithRetry(`${baseUrl}/manifest.webmanifest`);
  if (manifestRes.status !== 200) {
    throw new Error(`/manifest.webmanifest expected 200, got ${manifestRes.status}`);
  }
  const manifest = await manifestRes.json();
  if (manifest?.name !== 'DayFlow Hub') {
    throw new Error(`/manifest.webmanifest expected name="DayFlow Hub", got ${JSON.stringify(manifest?.name)}`);
  }
  checks.push('GET /manifest.webmanifest -> 200 DayFlow Hub');

  for (const line of checks) console.log(`  PASS: ${line}`);
  console.log(`All ${checks.length} smoke checks passed.`);
}

run().catch((err) => {
  console.error(`SMOKE TEST FAILED: ${err.message}`);
  process.exit(1);
});
