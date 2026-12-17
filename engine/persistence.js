'use strict';

const fs = require('fs');
const path = require('path');

/** Atomic JSON write (tmp + renameSync) with read-back verification. */
function atomicWriteJsonSync(filePath, value, options = {}) {
  const pretty = options.pretty === true;
  const verify = options.verify !== false;
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  const payload = `${JSON.stringify(value, null, pretty ? 2 : 0)}${pretty ? '\n' : ''}`;
  try {
    fs.writeFileSync(tempPath, payload, { encoding: 'utf8', flag: 'wx' });
    fs.renameSync(tempPath, filePath);
    const stat = fs.statSync(filePath);
    let verifiedCount = null;
    if (verify) {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (Array.isArray(parsed)) verifiedCount = parsed.length;
      else if (parsed && typeof parsed === 'object') verifiedCount = Object.keys(parsed).length;
      else throw new Error('JSON root must be an object or array');
      if (value && typeof value === 'object') {
        const expected = Array.isArray(value) ? value.length : Object.keys(value).length;
        if (verifiedCount !== expected) throw new Error(`Write verification mismatch: ${verifiedCount}/${expected}`);
      }
    }
    return { ok: true, filePath, bytes: stat.size, count: verifiedCount, verified: verify, tempPath: null };
  } catch (error) {
    try { if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath); } catch {}
    return { ok: false, filePath, bytes: 0, count: 0, verified: false, error: error.message, tempPath: null };
  }
}

module.exports = { atomicWriteJsonSync };
