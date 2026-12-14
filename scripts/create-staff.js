'use strict';
// Usage: node scripts/create-staff.js <username> <role: admin|content|research|classview> <password>
const { db, now } = require('../server/db');
const { hashPassword, ROLES } = require('../server/auth');

const [username, role, password] = process.argv.slice(2);
if (!username || !ROLES[role] || !password || password.length < 10) {
  console.error('Usage: npm run create-staff -- <username> <admin|content|research|classview> <password (min. 10 chars)>');
  process.exit(1);
}
const existing = db.prepare('SELECT id FROM staff WHERE username = ?').get(username);
if (existing) {
  db.prepare('UPDATE staff SET password_hash = ?, role = ?, active = 1 WHERE id = ?').run(hashPassword(password), role, existing.id);
  console.log(`Updated ${username} (${role}).`);
} else {
  db.prepare('INSERT INTO staff (username, password_hash, role, created_at) VALUES (?,?,?,?)').run(username, hashPassword(password), role, now());
  console.log(`Created ${username} (${role}).`);
}
