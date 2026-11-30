'use strict';

// Storage for shared games. Production uses Upstash Redis over its REST API (env vars are
// added automatically when an Upstash store is connected to the Vercel project). Local dev
// (dev-server.js) uses an in-memory map instead. Files starting with "_" in /api are not
// deployed as their own endpoints.

const TTL_SECONDS = 60 * 60 * 48; // a game stays live 48h after its last change

const CREATE_LUA = `
if redis.call('EXISTS', KEYS[1]) == 1 then return 0 end
redis.call('HSET', KEYS[1], 'v', 1, 'doc', ARGV[1], 'oh', ARGV[2], 'kh', ARGV[3])
redis.call('EXPIRE', KEYS[1], tonumber(ARGV[4]))
return 1`;

const WRITE_LUA = `
local v = redis.call('HGET', KEYS[1], 'v')
if not v then return {0} end
if ARGV[1] ~= redis.call('HGET', KEYS[1], 'kh') and ARGV[1] ~= redis.call('HGET', KEYS[1], 'oh') then return {-1} end
if v ~= ARGV[2] then return {2, v, redis.call('HGET', KEYS[1], 'doc')} end
local nv = redis.call('HINCRBY', KEYS[1], 'v', 1)
redis.call('HSET', KEYS[1], 'doc', ARGV[3])
redis.call('EXPIRE', KEYS[1], tonumber(ARGV[4]))
return {1, nv}`;

const DELETE_LUA = `
local oh = redis.call('HGET', KEYS[1], 'oh')
if not oh then return 0 end
if oh ~= ARGV[1] then return -1 end
redis.call('DEL', KEYS[1])
return 1`;

const redisKey = code => `tallyho:game:${code}`;

function upstashStore(url, token) {
  async function cmd(...args) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(args.map(String)),
    });
    const json = await res.json();
    if (json.error) throw new Error(json.error);
    return json.result;
  }
  return {
    async create(code, doc, ownerHash, keeperHash) {
      return (await cmd('EVAL', CREATE_LUA, 1, redisKey(code), doc, ownerHash, keeperHash, TTL_SECONDS)) === 1;
    },
    async get(code) {
      const [v, doc, oh, kh] = await cmd('HMGET', redisKey(code), 'v', 'doc', 'oh', 'kh');
      return v === null ? null : { version: Number(v), doc, ownerHash: oh, keeperHash: kh };
    },
    async write(code, keyHash, baseVersion, doc) {
      const r = await cmd('EVAL', WRITE_LUA, 1, redisKey(code), keyHash, baseVersion, doc, TTL_SECONDS);
      if (r[0] === 0) return { status: 'missing' };
      if (r[0] === -1) return { status: 'forbidden' };
      if (r[0] === 2) return { status: 'conflict', version: Number(r[1]), doc: r[2] };
      return { status: 'ok', version: Number(r[1]) };
    },
    async remove(code, ownerHash) {
      const r = await cmd('EVAL', DELETE_LUA, 1, redisKey(code), ownerHash);
      return r === 1 ? 'ok' : r === -1 ? 'forbidden' : 'missing';
    },
  };
}

function memoryStore() {
  const games = new Map();
  const live = code => {
    const g = games.get(code);
    if (g && g.expires < Date.now()) games.delete(code);
    return games.get(code) || null;
  };
  return {
    async create(code, doc, ownerHash, keeperHash) {
      if (live(code)) return false;
      games.set(code, { v: 1, doc, oh: ownerHash, kh: keeperHash, expires: Date.now() + TTL_SECONDS * 1000 });
      return true;
    },
    async get(code) {
      const g = live(code);
      return g ? { version: g.v, doc: g.doc, ownerHash: g.oh, keeperHash: g.kh } : null;
    },
    async write(code, keyHash, baseVersion, doc) {
      const g = live(code);
      if (!g) return { status: 'missing' };
      if (keyHash !== g.kh && keyHash !== g.oh) return { status: 'forbidden' };
      if (String(g.v) !== String(baseVersion)) return { status: 'conflict', version: g.v, doc: g.doc };
      g.v += 1;
      g.doc = doc;
      g.expires = Date.now() + TTL_SECONDS * 1000;
      return { status: 'ok', version: g.v };
    },
    async remove(code, ownerHash) {
      const g = live(code);
      if (!g) return 'missing';
      if (g.oh !== ownerHash) return 'forbidden';
      games.delete(code);
      return 'ok';
    },
  };
}

let memory = null;

function getStore() {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  if (url && token) return upstashStore(url, token);
  if (process.env.TALLYHO_MEMORY_STORE) return (memory ||= memoryStore());
  return null;
}

module.exports = { getStore };
