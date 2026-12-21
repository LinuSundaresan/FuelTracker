'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { MongoClient } = require('mongodb');
const { rebuildOdo } = require('./calc');

const DATA_DIR = path.join(__dirname, '..', 'data');
const DATA_FILE = process.env.DATA_FILE
  ? path.resolve(process.env.DATA_FILE)
  : path.join(DATA_DIR, 'ride-log-data.json');
const CITIES_FILE = path.join(path.dirname(DATA_FILE), 'cities-cache.json');

const MONGODB_URI = (process.env.MONGODB_URI || '').trim();
const MONGODB_DB = (process.env.MONGODB_DB || 'ride_fuel_app').trim();
const USE_MONGO = Boolean(MONGODB_URI);

const CONFIG_COLLECTION = 'config';
const ENTRIES_COLLECTION = 'entries';
const MAIN_CONFIG_ID = 'main';
const CITIES_CONFIG_ID = 'cities';

let mongoClient = null;
let mongoDb = null;
let mongoPromise = null;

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

async function readLocalFileDb() {
  try {
    const text = await fsp.readFile(DATA_FILE, 'utf8');
    return normalizeDb(JSON.parse(text));
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

async function readLocalFileCities() {
  try {
    const text = await fsp.readFile(CITIES_FILE, 'utf8');
    const parsed = JSON.parse(text);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function getMongoDb() {
  if (mongoDb) return mongoDb;
  if (!mongoPromise) {
    mongoPromise = (async () => {
      const client = new MongoClient(MONGODB_URI, {
        serverSelectionTimeoutMS: 10000,
      });
      await client.connect();
      const db = client.db(MONGODB_DB);
      mongoClient = client;
      mongoDb = db;
      await seedMongoIfEmpty(db);
      return db;
    })().catch(err => {
      mongoPromise = null;
      throw err;
    });
  }
  return mongoPromise;
}

async function seedMongoIfEmpty(mdb) {
  const configCol = mdb.collection(CONFIG_COLLECTION);
  const entriesCol = mdb.collection(ENTRIES_COLLECTION);

  const [existingConfig, entryCount] = await Promise.all([
    configCol.findOne({ _id: MAIN_CONFIG_ID }),
    entriesCol.countDocuments(),
  ]);

  if (!existingConfig && entryCount === 0) {
    const localDb = (await readLocalFileDb()) || emptyDb();
    localDb.meta = localDb.meta || {};
    if (!localDb.meta.lastSaved) localDb.meta.lastSaved = new Date().toISOString();
    await writeMongoDbDiff(mdb, localDb, null);
    console.log(`Seeded MongoDB (${MONGODB_DB}) with ${localDb.entries.length} entries from local file.`);
  }

  const existingCities = await configCol.findOne({ _id: CITIES_CONFIG_ID });
  if (!existingCities) {
    const localCities = await readLocalFileCities();
    if (localCities.length) {
      await configCol.replaceOne(
        { _id: CITIES_CONFIG_ID },
        { _id: CITIES_CONFIG_ID, list: localCities, updatedAt: new Date().toISOString() },
        { upsert: true }
      );
    }
  }
}

async function writeMongoDbDiff(mdb, db, beforeSnapshot) {
  const configCol = mdb.collection(CONFIG_COLLECTION);
  const entriesCol = mdb.collection(ENTRIES_COLLECTION);

  const nextMap = new Map();
  const ops = [];
  for (const e of db.entries) {
    const serialized = JSON.stringify(e);
    nextMap.set(e.id, serialized);
    if (!beforeSnapshot || beforeSnapshot.get(e.id) !== serialized) {
      ops.push({
        replaceOne: {
          filter: { _id: e.id },
          replacement: { _id: e.id, ...e },
          upsert: true,
        },
      });
    }
  }

  let deletedIds = [];
  if (beforeSnapshot) {
    for (const oldId of beforeSnapshot.keys()) {
      if (!nextMap.has(oldId)) deletedIds.push(oldId);
    }
  } else {
    const existingIds = await entriesCol.find({}, { projection: { _id: 1 } }).toArray();
    deletedIds = existingIds.map(d => d._id).filter(id => !nextMap.has(id));
  }

  const tasks = [
    configCol.replaceOne(
      { _id: MAIN_CONFIG_ID },
      {
        _id: MAIN_CONFIG_ID,
        version: db.version || 1,
        settings: db.settings || { city: '', price: null },
        meta: db.meta || { lastBackup: null, lastSaved: new Date().toISOString() },
      },
      { upsert: true }
    ),
  ];
  if (ops.length) tasks.push(entriesCol.bulkWrite(ops, { ordered: false }));
  if (deletedIds.length) tasks.push(entriesCol.deleteMany({ _id: { $in: deletedIds } }));
  await Promise.all(tasks);
}

async function readMongoDb(mdb) {
  const configCol = mdb.collection(CONFIG_COLLECTION);
  const entriesCol = mdb.collection(ENTRIES_COLLECTION);
  const [config, docs] = await Promise.all([
    configCol.findOne({ _id: MAIN_CONFIG_ID }),
    entriesCol.find({}).toArray(),
  ]);
  const entries = docs.map(({ _id, ...rest }) => rest);
  return normalizeDb({
    version: config?.version || 1,
    settings: config?.settings || { city: '', price: null },
    meta: config?.meta || { lastBackup: null, lastSaved: null },
    entries,
  });
}

async function initStore() {
  if (USE_MONGO) {
    await getMongoDb();
    return;
  }
  await ensureDir();
  const existing = await readLocalFileDb();
  if (!existing) {
    await saveDb(emptyDb());
  }
}

async function closeStore() {
  if (mongoClient) {
    await mongoClient.close();
    mongoClient = null;
    mongoDb = null;
    mongoPromise = null;
  }
}

async function readDb() {
  if (USE_MONGO) {
    const mdb = await getMongoDb();
    return readMongoDb(mdb);
  }
  await ensureDir();
  const existing = await readLocalFileDb();
  if (existing) return existing;
  const fresh = emptyDb();
  await saveDb(fresh);
  return fresh;
}

function saveDb(db) {
  const run = async () => {
    db.meta = db.meta || {};
    db.meta.lastSaved = new Date().toISOString();
    if (USE_MONGO) {
      const mdb = await getMongoDb();
      await writeMongoDbDiff(mdb, db, null);
      return db;
    }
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
    if (USE_MONGO) {
      const mdb = await getMongoDb();
      const db = await readMongoDb(mdb);
      const beforeSnapshot = new Map(db.entries.map(e => [e.id, JSON.stringify(e)]));
      const result = await mutator(db);
      db.meta = db.meta || {};
      db.meta.lastSaved = new Date().toISOString();
      await writeMongoDbDiff(mdb, db, beforeSnapshot);
      return { db, result };
    }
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
  if (USE_MONGO) {
    try {
      const mdb = await getMongoDb();
      const doc = await mdb.collection(CONFIG_COLLECTION).findOne({ _id: CITIES_CONFIG_ID });
      if (doc && Array.isArray(doc.list)) return doc.list;
    } catch {
      // fall through to local cache
    }
  }
  return readLocalFileCities();
}

async function saveCities(list) {
  if (USE_MONGO) {
    const mdb = await getMongoDb();
    await mdb.collection(CONFIG_COLLECTION).replaceOne(
      { _id: CITIES_CONFIG_ID },
      { _id: CITIES_CONFIG_ID, list, updatedAt: new Date().toISOString() },
      { upsert: true }
    );
    return;
  }
  await atomicWriteJson(CITIES_FILE, list);
}

function dataFileDisplay() {
  if (USE_MONGO) return `MongoDB (${MONGODB_DB})`;
  const rel = path.relative(path.join(__dirname, '..'), DATA_FILE);
  return rel && !rel.startsWith('..') ? rel.replace(/\\/g, '/') : DATA_FILE;
}

module.exports = {
  DATA_FILE,
  CITIES_FILE,
  USE_MONGO,
  uid,
  cleanEntry,
  mergeInto,
  initStore,
  closeStore,
  readDb,
  saveDb,
  mutateDb,
  readCities,
  saveCities,
  dataFileDisplay,
};
