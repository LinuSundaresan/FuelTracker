'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { rebuildOdo } = require('./calc');

const DATA_DIR = path.join(__dirname, '..', 'data');
const DATA_FILE = process.env.DATA_FILE
  ? path.resolve(process.env.DATA_FILE)
  : path.join(DATA_DIR, 'ride-log-data.json');
const CITIES_FILE = path.join(path.dirname(DATA_FILE), 'cities-cache.json');

const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2, 9));

function emptyDb() {
  return {
    version: 1,
    settings: { city: '', price: null },
    meta: { lastBackup: null, lastSaved: null },
    entries: [],
  };
}

function cleanEntry(e) {
  if (!e || typeof e !== 'object') return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(e.date || '')) return null;
  const id = String(e.id || uid());
  const ts = Number(e.ts) || Date.now();
  const note = String(e.note || '').trim().slice(0, 120);

  if (e.kind === 'ride') {
    const km = Math.round(Number(e.km) * 100) / 100;
    if (!(km > 0) || !['delivery', 'personal'].includes(e.type)) return null;
    const r = { id, ts, kind: 'ride', date: e.date, type: e.type, km, note };
    if (e.odoId) r.odoId = String(e.odoId);
    return r;
  }

  if (e.kind === 'odo') {
    const reading = Number(e.reading);
    if (!Number.isFinite(reading) || reading < 0) return null;
    const personal = Number(e.personal) > 0 ? Number(e.personal) : 0;
    return { id, ts, kind: 'odo', date: e.date, reading, personal, baseline: !!e.baseline, note };
  }

  if (e.kind === 'fuel') {
    const amount = Number(e.amount);
    const price = Number(e.price);
    const rawLitres = Number(e.litres);
    const litres = rawLitres > 0 ? rawLitres : amount > 0 && price > 0 ? Math.round((amount / price) * 1000) / 1000 : NaN;
    if (!(amount > 0) || !(price > 0) || !(litres > 0)) return null;
    const odo = e.odo === null || e.odo === undefined || e.odo === '' ? null : Number(e.odo);
    return {
      id,
      ts,
      kind: 'fuel',
      date: e.date,
      amount,
      price,
      litres,
      odo: Number.isFinite(odo) ? odo : null,
      full: e.full !== false,
      note,
    };
  }

  if (e.kind === 'earning') {
    const amount = Math.round(Number(e.amount) * 100) / 100;
    if (!(amount > 0)) return null;
    return { id, ts, kind: 'earning', date: e.date, amount, note };
  }

  return null;
}

function normalizeDb(raw) {
  const db = emptyDb();
  if (!raw || typeof raw !== 'object') return db;
  const entries = [];
  for (const item of Array.isArray(raw.entries) ? raw.entries : []) {
    const cleaned = cleanEntry(item);
    if (cleaned) entries.push(cleaned);
  }
  db.entries = rebuildOdo(entries);
  if (raw.settings && typeof raw.settings === 'object') {
    if (typeof raw.settings.city === 'string') db.settings.city = raw.settings.city.trim();
    if (raw.settings.price && Number(raw.settings.price.value) > 0) {
      db.settings.price = {
        value: Number(raw.settings.price.value),
        date: String(raw.settings.price.date || ''),
        city: String(raw.settings.price.city || ''),
        asOf: raw.settings.price.asOf || null,
      };
    }
  }
  if (raw.meta && typeof raw.meta === 'object') {
    db.meta.lastBackup = raw.meta.lastBackup || null;
    db.meta.lastSaved = raw.meta.lastSaved || null;
  }
  return db;
}

function mergeInto(db, obj) {
  if (!obj || typeof obj !== 'object') return 0;
  const m = new Map(db.entries.map(e => [e.id, e]));
  let added = 0;
  for (const raw of Array.isArray(obj.entries) ? obj.entries : []) {
    const e = cleanEntry(raw);
    if (e) {
      if (!m.has(e.id)) added++;
      m.set(e.id, e);
    }
  }
  db.entries = rebuildOdo([...m.values()]);
  const s = obj.settings || {};
  if (!db.settings.city && s.city) db.settings.city = String(s.city).trim();
  if (!db.settings.price && s.price && Number(s.price.value) > 0) db.settings.price = s.price;
  if (obj.meta && obj.meta.lastBackup && !db.meta.lastBackup) db.meta.lastBackup = obj.meta.lastBackup;
  return added;
}

async function ensureDir() {
  await fsp.mkdir(path.dirname(DATA_FILE), { recursive: true });
}

let writeQueue = Promise.resolve();

async function atomicWriteJson(filePath, data) {
  const dir = path.dirname(filePath);
  await fsp.mkdir(dir, { recursive: true });
  const tmpPath = `${filePath}.tmp`;
  await fsp.writeFile(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  await fsp.rename(tmpPath, filePath);
}

async function readDb() {
  await ensureDir();
  try {
    const text = await fsp.readFile(DATA_FILE, 'utf8');
    return normalizeDb(JSON.parse(text));
  } catch (err) {
    if (err.code === 'ENOENT') {
      const fresh = emptyDb();
      await saveDb(fresh);
      return fresh;
    }
    throw err;
  }
}

function saveDb(db) {
  const run = async () => {
    db.meta = db.meta || {};
    db.meta.lastSaved = new Date().toISOString();
    await atomicWriteJson(DATA_FILE, db);
    return db;
  };
  writeQueue = writeQueue.then(run, run);
  return writeQueue;
}

/**
 * Serialize read -> mutate -> write so concurrent HTTP requests never lose updates.
 */
function mutateDb(mutator) {
  const run = async () => {
    const db = await readDb();
    const result = await mutator(db);
    db.meta = db.meta || {};
    db.meta.lastSaved = new Date().toISOString();
    await atomicWriteJson(DATA_FILE, db);
    return { db, result };
  };
  writeQueue = writeQueue.then(run, run);
  return writeQueue;
}

async function readCities() {
  try {
    const text = await fsp.readFile(CITIES_FILE, 'utf8');
    const parsed = JSON.parse(text);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function saveCities(list) {
  await atomicWriteJson(CITIES_FILE, list);
}

function dataFileDisplay() {
  const rel = path.relative(path.join(__dirname, '..'), DATA_FILE);
  return rel && !rel.startsWith('..') ? rel.replace(/\\/g, '/') : DATA_FILE;
}

module.exports = {
  DATA_FILE,
  CITIES_FILE,
  uid,
  cleanEntry,
  mergeInto,
  readDb,
  saveDb,
  mutateDb,
  readCities,
  saveCities,
  dataFileDisplay,
};
