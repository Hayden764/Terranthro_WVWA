/**
 * Set a new password for an admin account (there is no admin reset flow).
 *
 *   cd server && node scripts/set-admin-password.mjs <email>
 *
 * Prompts twice for the new password without echoing it, then stores its
 * bcrypt hash in admin_accounts. Uses DATABASE_URL from server/.env.
 */
import 'dotenv/config';
import bcrypt from 'bcryptjs';
import pg from 'pg';

const email = (process.argv[2] || '').trim().toLowerCase();
if (!email) {
  console.error('Usage: node scripts/set-admin-password.mjs <email>');
  process.exit(1);
}

function askHidden(prompt) {
  return new Promise((resolve) => {
    const { stdin, stdout } = process;
    stdout.write(prompt);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    let value = '';
    const onData = (ch) => {
      if (ch === '\r' || ch === '\n' || ch === '\u0004') {
        stdin.setRawMode(false);
        stdin.pause();
        stdin.off('data', onData);
        stdout.write('\n');
        resolve(value);
      } else if (ch === '\u0003') {
        stdout.write('\n');
        process.exit(130);
      } else if (ch === '\u007f' || ch === '\b') {
        value = value.slice(0, -1);
      } else {
        value += ch;
      }
    };
    stdin.on('data', onData);
  });
}

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
try {
  const { rows: [admin] } = await pool.query(
    `SELECT id FROM admin_accounts WHERE LOWER(email) = $1`, [email]
  );
  if (!admin) throw new Error(`No admin account for ${email}`);

  const password = await askHidden('New password (at least 12 characters): ');
  if (password.length < 12) throw new Error('Password must be at least 12 characters');
  if (await askHidden('Repeat it: ') !== password) throw new Error('Passwords do not match');

  await pool.query(
    `UPDATE admin_accounts SET password_hash = $1 WHERE id = $2`,
    [await bcrypt.hash(password, 12), admin.id]
  );
  console.log(`Password updated for ${email}.`);
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
