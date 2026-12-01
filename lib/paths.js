// Where data lives. On a server, point both at a persistent disk, e.g. DATA_DIR=/data
const path = require('path');
const fs = require('fs');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..');
const DB_PATH = process.env.DB_PATH || path.join(DATA_DIR, 'pg.db');
const UPLOADS = process.env.UPLOADS_DIR || path.join(DATA_DIR, 'uploads');
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
fs.mkdirSync(UPLOADS, { recursive: true });

module.exports = { DATA_DIR, DB_PATH, UPLOADS };
