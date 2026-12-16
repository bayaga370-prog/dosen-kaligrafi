const crypto = require('node:crypto');

const KEY = crypto.createHash('sha256').update(process.env.CRED_KEY || 'qalam-studio-dev-credential-key').digest();

function encrypt(value) {
  if (value == null || value === '') return null;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const encrypted = Buffer.concat([cipher.update(String(value), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return 'enc:v1:' + Buffer.concat([iv, tag, encrypted]).toString('base64');
}

function decrypt(value) {
  if (!value) return null;
  if (!String(value).startsWith('enc:v1:')) return String(value);
  try {
    const buf = Buffer.from(String(value).slice('enc:v1:'.length), 'base64');
    const iv = buf.subarray(0, 12);
    const tag = buf.subarray(12, 28);
    const data = buf.subarray(28);
    const decipher = crypto.createDecipheriv('aes-256-gcm', KEY, iv);
    decipher.setAuthTag(tag);
    return decipher.update(data, undefined, 'utf8') + decipher.final('utf8');
  } catch (err) {
    return null;
  }
}

module.exports = { encrypt, decrypt };
