// Where local data lives when no DATABASE_URL is set (PGlite folder). On a server without an
// external database, point DATA_DIR at a persistent disk, e.g. /data
const path = require('path');
const fs = require('fs');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..');
fs.mkdirSync(DATA_DIR, { recursive: true });

module.exports = { DATA_DIR };
