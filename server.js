const express = require('express');
const path = require('path');
const { init, db } = require('./db');
const { seed } = require('./lib/seed');
const scheduler = require('./lib/scheduler');

const app = express();
app.set('trust proxy', process.env.TRUST_PROXY ? +process.env.TRUST_PROXY || process.env.TRUST_PROXY : 'loopback');
// keep the raw body for webhook signature checks; 8 MB allows a 5 MB document upload as base64
app.use(express.json({ limit: '8mb', verify: (req, res, buf) => { if (req.originalUrl.startsWith('/api/webhooks/')) req.rawBody = buf.toString('utf8'); } }));
app.use((req, res, next) => { res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Referrer-Policy', 'same-origin'); next(); });
app.use(express.static(path.join(__dirname, 'public')));

app.use('/api', require('./routes/common'));
app.use('/api/owner', require('./routes/owner'));
app.use('/api/owner', require('./routes/owner2'));
app.use('/api/public', require('./routes/public'));
app.use('/api/guest', require('./routes/guest'));
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));
app.use((err, req, res, next) => {
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'File is too large' });
  if (err.status >= 400 && err.status < 500 && err.message) return res.status(err.status).json({ error: err.message });
  console.error(err);
  res.status(500).json({ error: 'Something went wrong' });
});
app.get('/{*path}', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

async function main() {
  await init();
  console.log(`[db] using ${db.kind() === 'postgres' ? 'PostgreSQL (DATABASE_URL)' : 'local PGlite database'}`);
  // Demo data (with the public demo passwords) is created only on a local machine, or when SEED_DEMO=true.
  // In production (NODE_ENV=production, set by the Dockerfile) it is off unless explicitly asked for.
  const demo = process.env.SEED_DEMO ? process.env.SEED_DEMO === 'true' : process.env.NODE_ENV !== 'production';
  if (demo) await seed();
  app.locals.demo = demo;   // the login page offers the demo accounts only when they exist
  scheduler.start();
  const PORT = process.env.PORT || 3000;
  const server = app.listen(PORT, () => console.log(`PG Manager running at http://localhost:${PORT}`));
  const stop = () => server.close(async () => { await db.close(); process.exit(0); });
  process.on('SIGTERM', stop); process.on('SIGINT', stop);
}

if (require.main === module) main().catch((e) => { console.error('Failed to start:', e.message); process.exit(1); });
module.exports = app;
