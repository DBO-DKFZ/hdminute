'use strict';
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const { db, now, UPLOAD_DIR } = require('./db');
const { hashPassword } = require('./auth');

const app = express();
app.disable('x-powered-by');
if (process.env.TRUST_PROXY) app.set('trust proxy', process.env.TRUST_PROXY);

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; frame-ancestors 'self'");
  next();
});
app.use(express.json({ limit: '2mb' }));

app.use('/api/s', (req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); }, require('./routes/student'));
app.use('/api/a', (req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); }, require('./routes/admin'));
app.use('/api', (req, res) => res.status(404).json({ error: 'not_found', message: 'Unknown endpoint.' }));

// Uploaded media (range requests are supported by express.static, needed for iPad video playback).
app.use('/media', express.static(UPLOAD_DIR, { fallthrough: false, maxAge: '7d', index: false }));

const pub = path.join(__dirname, '..', 'public');
app.use(express.static(pub, { index: false, maxAge: 0 }));
app.get(['/admin', '/admin/'], (req, res) => res.sendFile(path.join(pub, 'admin', 'index.html')));
app.get('/', (req, res) => res.sendFile(path.join(pub, 'index.html')));
app.get('/impressum', (req, res) => res.sendFile(path.join(pub, 'impressum.html')));
app.get('/datenschutz', (req, res) => res.sendFile(path.join(pub, 'datenschutz.html')));

app.use((err, req, res, next) => {
  if (err && err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'too_large', message: 'The file is too large.' });
  if (err && err.status === 404) return res.status(404).send('Not found');
  if (err && err.status === 400 && err.expose) return res.status(400).json({ error: 'bad_request', message: err.message });
  console.error(err);
  res.status(500).json({ error: 'server_error', message: 'An unexpected error occurred. Please try again.' });
});

// First start: create an administrator account.
if (db.prepare('SELECT COUNT(*) n FROM staff').get().n === 0) {
  const pw = process.env.ADMIN_PASSWORD || crypto.randomBytes(9).toString('base64url');
  db.prepare("INSERT INTO staff (username, password_hash, role, created_at) VALUES ('admin', ?, 'admin', ?)").run(hashPassword(pw), now());
  console.log('\n  Created operator account  username: admin  password: ' + pw + '\n  (change it after the first login)\n');
}

const port = Number(process.env.PORT) || 3000;
if (require.main === module) {
  app.listen(port, () => console.log(`Heidelberg Prevention Minute running on http://localhost:${port}  (operator area: /admin)`));
}
module.exports = app;
