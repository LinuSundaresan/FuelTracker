'use strict';

require('dotenv').config();

const path = require('path');
const express = require('express');
const {
  uid,
  cleanEntry,
  mergeInto,
  initStore,
  readDb,
  mutateDb,
  readCities,
  dataFileDisplay,
} = require('./lib/store');
const {
  todayS,
  shortD,
  odos,
  rebuildOdo,
  entriesToCsv,
  reportToCsv,
} = require('./lib/calc');
const { fetchFuelPrice } = require('./lib/fuelPrice');

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));

app.use(express.json({ limit: '10mb' }));
app.use(express.static(path.join(__dirname, 'public')));

function validateOdoPlacement(db, entry, editingId, replaceManual) {
  const allOdos = odos(db.entries).filter(x => x.id !== editingId);
  const prev = allOdos.filter(x => x.date <= entry.date).pop() || null;
  const next = allOdos.find(x => x.date > entry.date) || null;
  const baseline = entry.baseline || !prev;

  if (prev && entry.reading < prev.reading) {
    return { error: `Lower than previous reading (${prev.reading} km on ${shortD(prev.date)})` };
  }
  if (next && entry.reading > next.reading) {
    return { error: `Higher than the later reading on ${shortD(next.date)} (${next.reading} km)` };
  }
  if (!baseline) {
    if (entry.personal > entry.reading - prev.reading) {
      return { error: 'Personal km is more than the total distance' };
    }
    const manual = db.entries.filter(x => x.kind === 'ride' && !x.odoId && x.date === entry.date);
    if (manual.length && replaceManual) {
      const manualIds = new Set(manual.map(x => x.id));
      db.entries = db.entries.filter(x => !manualIds.has(x.id));
    }
  }
  return { baseline };
}

/* ================= page route ================= */
app.get('/', async (req, res, next) => {
  try {
    const [db, cities] = await Promise.all([readDb(), readCities()]);
    const dataFile = dataFileDisplay();
    const initialState = {
      db,
      cities,
      dataFile,
      serverToday: todayS(),
    };
    res.render('index', {
      db,
      cities,
      dataFile,
      entryCount: db.entries.length,
      initialStateJson: JSON.stringify(initialState).replace(/</g, '\\u003c'),
    });
  } catch (err) {
    next(err);
  }
});

/* ================= API routes ================= */
app.get('/api/data', async (req, res, next) => {
  try {
    const [db, cities] = await Promise.all([readDb(), readCities()]);
    res.json({ db, cities, dataFile: dataFileDisplay() });
  } catch (err) {
    next(err);
  }
});

app.post('/api/entries', async (req, res, next) => {
  try {
    const raw = { ...req.body, id: uid(), ts: Date.now() };
    const replaceManual = Boolean(req.body && req.body.replaceManual);
    const entry = cleanEntry(raw);
    if (!entry) {
      return res.status(400).json({ error: 'Invalid entry data' });
    }

    const { db, result } = await mutateDb(current => {
      if (entry.kind === 'odo') {
        const check = validateOdoPlacement(current, entry, null, replaceManual);
        if (check.error) return { error: check.error };
        entry.baseline = check.baseline;
      }
      current.entries.push(entry);
      current.entries = rebuildOdo(current.entries);
      return { entry };
    });

    if (result.error) return res.status(400).json({ error: result.error });
    res.status(201).json({ entry: result.entry, db, dataFile: dataFileDisplay() });
  } catch (err) {
    next(err);
  }
});

app.put('/api/entries/:id', async (req, res, next) => {
  try {
    const { id } = req.params;
    const replaceManual = Boolean(req.body && req.body.replaceManual);

    const { db, result } = await mutateDb(current => {
      const idx = current.entries.findIndex(x => x.id === id);
      if (idx === -1) return { status: 404, error: 'Entry not found' };
      const existing = current.entries[idx];
      if (existing.odoId) {
        return { status: 400, error: 'Edit the odometer reading instead of this derived ride' };
      }

      const entry = cleanEntry({
        ...req.body,
        id: existing.id,
        ts: existing.ts,
        kind: req.body.kind || existing.kind,
      });
      if (!entry) return { status: 400, error: 'Invalid entry data' };

      if (entry.kind === 'odo') {
        const check = validateOdoPlacement(current, entry, existing.id, replaceManual);
        if (check.error) return { status: 400, error: check.error };
        entry.baseline = check.baseline;
      }

      const targetIdx = current.entries.findIndex(x => x.id === id);
      current.entries[targetIdx] = entry;
      current.entries = rebuildOdo(current.entries);
      return { entry };
    });

    if (result.error) return res.status(result.status || 400).json({ error: result.error });
    res.json({ entry: result.entry, db, dataFile: dataFileDisplay() });
  } catch (err) {
    next(err);
  }
});

app.delete('/api/entries/:id', async (req, res, next) => {
  try {
    const { id } = req.params;
    const { db, result } = await mutateDb(current => {
      const target = current.entries.find(x => x.id === id);
      if (!target) return { status: 404, error: 'Entry not found' };
      if (target.odoId) {
        return { status: 400, error: 'Delete the odometer reading instead of this derived ride' };
      }
      current.entries = current.entries.filter(x => x.id !== id);
      current.entries = rebuildOdo(current.entries);
      return { deleted: id };
    });

    if (result.error) return res.status(result.status || 400).json({ error: result.error });
    res.json({ deleted: result.deleted, db, dataFile: dataFileDisplay() });
  } catch (err) {
    next(err);
  }
});

app.post('/api/settings', async (req, res, next) => {
  try {
    const city = typeof req.body?.city === 'string' ? req.body.city.trim().slice(0, 80) : undefined;
    const { db } = await mutateDb(current => {
      if (city !== undefined) current.settings.city = city;
    });
    res.json({ db, dataFile: dataFileDisplay() });
  } catch (err) {
    next(err);
  }
});

app.post('/api/fuel-price/fetch', async (req, res, next) => {
  try {
    const requestedCity = typeof req.body?.city === 'string' ? req.body.city.trim() : null;
    const currentDb = await readDb();
    const city = requestedCity !== null ? requestedCity : currentDb.settings.city;

    let fetched;
    try {
      fetched = await fetchFuelPrice(city);
    } catch {
      return res.status(502).json({ error: 'Could not reach price API — enter price manually' });
    }

    if (!fetched.ok) {
      return res.status(400).json({ error: fetched.error, cities: fetched.cities });
    }

    const { db } = await mutateDb(current => {
      if (requestedCity !== null) current.settings.city = requestedCity;
      current.settings.price = fetched.price;
    });

    res.json({
      price: fetched.price,
      cities: fetched.cities,
      db,
      dataFile: dataFileDisplay(),
    });
  } catch (err) {
    next(err);
  }
});

app.get('/api/backup', async (req, res, next) => {
  try {
    const { db } = await mutateDb(current => {
      current.meta = current.meta || {};
      current.meta.lastBackup = new Date().toISOString();
    });
    const fileName = `ride-log-backup-${todayS()}.json`;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.send(JSON.stringify(db, null, 2));
  } catch (err) {
    next(err);
  }
});

app.post('/api/restore', async (req, res, next) => {
  try {
    const payload = req.body;
    if (!payload || typeof payload !== 'object' || !Array.isArray(payload.entries)) {
      return res.status(400).json({ error: 'Invalid backup JSON file' });
    }
    const { db, result } = await mutateDb(current => {
      const added = mergeInto(current, payload);
      return { added };
    });
    res.json({ added: result.added, db, dataFile: dataFileDisplay() });
  } catch (err) {
    next(err);
  }
});

app.get('/api/export/entries.csv', async (req, res, next) => {
  try {
    const db = await readDb();
    const csv = entriesToCsv(db.entries);
    const fileName = `ride-log-entries-${todayS()}.csv`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.send(csv);
  } catch (err) {
    next(err);
  }
});

app.get('/api/export/report.csv', async (req, res, next) => {
  try {
    const group = ['day', 'week', 'month', 'year'].includes(req.query.group) ? req.query.group : 'day';
    const from = /^\d{4}-\d{2}-\d{2}$/.test(req.query.from || '') ? req.query.from : '0000-01-01';
    const to = /^\d{4}-\d{2}-\d{2}$/.test(req.query.to || '') ? req.query.to : '9999-12-31';
    const db = await readDb();
    const csv = reportToCsv(db.entries, from, to, group);
    const fileName = `ride-report-${group}-${todayS()}.csv`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.send(csv);
  } catch (err) {
    next(err);
  }
});

app.delete('/api/data', async (req, res, next) => {
  try {
    const { db } = await mutateDb(current => {
      current.entries = [];
    });
    res.json({ db, dataFile: dataFileDisplay() });
  } catch (err) {
    next(err);
  }
});

/* ================= error handler ================= */
app.use((err, req, res, _next) => {
  console.error(err);
  if (req.path.startsWith('/api/')) {
    return res.status(500).json({ error: 'Server error' });
  }
  res.status(500).send('Internal server error');
});

initStore()
  .then(() => {
    app.listen(PORT, () => {
      console.log(`Ride Log server running at http://localhost:${PORT}`);
      console.log(`Storage: ${dataFileDisplay()}`);
    });
  })
  .catch(err => {
    console.error('Failed to initialize storage:', err.message || err);
    process.exit(1);
  });
