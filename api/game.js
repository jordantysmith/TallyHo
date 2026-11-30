'use strict';

// Live game sharing.
//   POST   /api/game              body {doc}           -> 201 {code, ownerKey, keeperKey, version}
//   GET    /api/game?code=X[&v=N]                      -> 200 {version, doc} | {version, unchanged}
//   GET    /api/game?code=X  + X-Tally-Key             -> also checks the key (403 if wrong)
//   PUT    /api/game?code=X  + X-Tally-Key  body {base, doc} -> 200 {version} | 409 {version, doc}
//   DELETE /api/game?code=X  + X-Tally-Key (owner key) -> 204
// Anyone with the code can read. Writing needs the scorekeeper key (shared in scorekeeper
// links) or the owner key (never leaves the device that started sharing); only the owner
// key can stop sharing.

const crypto = require('crypto');
const { getStore } = require('./_store');

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ';        // no I, L, O
const KEY_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'; // no 0, 1, I, L, O
const CODE_RE = /^[A-Z]{4}$/;
const MAX_DOC_BYTES = 64 * 1024;

function randomFrom(alphabet, length) {
  let out = '';
  while (out.length < length) {
    const byte = crypto.randomBytes(1)[0];
    if (byte < 256 - (256 % alphabet.length)) out += alphabet[byte % alphabet.length];
  }
  return out;
}

const hash = s => crypto.createHash('sha256').update(String(s)).digest('hex');

function docString(doc) {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return null;
  const s = JSON.stringify(doc);
  return Buffer.byteLength(s) <= MAX_DOC_BYTES ? s : null;
}

function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  try { return JSON.parse(req.body || '{}'); } catch { return {}; }
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const store = getStore();
  if (!store) return res.status(503).json({ error: 'Live sharing is not set up on this server yet.' });

  const code = String(req.query.code || '').toUpperCase();
  const key = req.headers['x-tally-key'];
  const body = readBody(req);

  try {
    if (req.method === 'POST') {
      const doc = docString(body.doc);
      if (!doc) return res.status(400).json({ error: 'Invalid game.' });
      for (let attempt = 0; attempt < 10; attempt++) {
        const newCode = randomFrom(CODE_ALPHABET, 4);
        const ownerKey = crypto.randomBytes(18).toString('base64url');
        const keeperKey = randomFrom(KEY_ALPHABET, 5);
        if (await store.create(newCode, doc, hash(ownerKey), hash(keeperKey))) {
          return res.status(201).json({ code: newCode, ownerKey, keeperKey, version: 1 });
        }
      }
      return res.status(503).json({ error: 'Could not find a free code — try again.' });
    }

    if (!CODE_RE.test(code)) return res.status(400).json({ error: 'Codes are 4 letters.' });

    if (req.method === 'GET') {
      const rec = await store.get(code);
      if (!rec) return res.status(404).json({ error: 'No live game with that code.' });
      if (key && hash(key) !== rec.keeperHash && hash(key) !== rec.ownerHash) {
        return res.status(403).json({ error: 'That scorekeeper code doesn’t match.' });
      }
      if (req.query.v && Number(req.query.v) === rec.version) {
        return res.status(200).json({ version: rec.version, unchanged: true });
      }
      return res.status(200).json({ version: rec.version, doc: JSON.parse(rec.doc) });
    }

    if (req.method === 'PUT') {
      const doc = docString(body.doc);
      if (!doc || !key) return res.status(400).json({ error: 'Invalid update.' });
      const r = await store.write(code, hash(key), String(body.base), doc);
      if (r.status === 'missing') return res.status(404).json({ error: 'This game is no longer shared.' });
      if (r.status === 'forbidden') return res.status(403).json({ error: 'Not allowed to edit this game.' });
      if (r.status === 'conflict') return res.status(409).json({ version: r.version, doc: JSON.parse(r.doc) });
      return res.status(200).json({ version: r.version });
    }

    if (req.method === 'DELETE') {
      if (!key) return res.status(400).json({ error: 'Missing key.' });
      const r = await store.remove(code, hash(key));
      if (r === 'forbidden') return res.status(403).json({ error: 'Only the host can stop sharing.' });
      return res.status(204).end();
    }

    res.setHeader('Allow', 'GET, POST, PUT, DELETE');
    return res.status(405).json({ error: 'Method not allowed.' });
  } catch (err) {
    console.error('tallyho api error', err);
    return res.status(500).json({ error: 'Server error — try again.' });
  }
};
