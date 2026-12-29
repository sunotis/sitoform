const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { moveTo, applyPositions } = require('./artwork-order');

function catalogue(size) {
  return Array.from({ length: size }, (_, i) => ({ id: i + 6, order: i + 1 }));
}

test('moves, inserts and out-of-range positions preserve all other relative positions', () => {
  const rows = catalogue(4);
  assert.deepEqual(moveTo(rows, 6, 3).map(r => r.id), [7, 8, 6, 9]);
  assert.deepEqual(moveTo(rows, 9, 2).map(r => r.id), [6, 9, 7, 8]);
  assert.deepEqual(moveTo(rows, 7, 99).map(r => r.id), [6, 8, 9, 7]);
  assert.deepEqual(moveTo(rows, 9, 4), rows);
});

test('only changed positions are written, invalid lists fail before writes', async () => {
  const rows = catalogue(166);
  const writes = [];
  const db = { from: () => ({ update: fields => ({
    eq: async (_, id) => { writes.push({ id, ...fields }); return {}; }
  }) }) };
  await applyPositions(db, rows, rows);
  await assert.rejects(applyPositions(db, rows, rows.slice(1)));
  await assert.rejects(applyPositions(db, rows, rows.map(r => ({ ...r, id: 6 }))));
  assert.equal(writes.length, 0);
  await applyPositions(db, rows, moveTo(rows, 171, 165));
  assert.deepEqual(writes, [{ id: 171, order: 165 }, { id: 170, order: 166 }]);
});

test('editing one of 166 artworks returns after one write while the snapshot is pending', async t => {
  const rows = catalogue(166);
  const writes = [];
  const db = {
    auth: { getUser: async () => ({ data: { user: { id: 'editor' } } }) },
    from: () => ({
      select() { return this; },
      order() { return this; },
      update(fields) { this.fields = fields; return this; },
      eq(_, id) {
        this.row = rows.find(row => row.id === Number(id));
        if (this.fields) writes.push({ id: Number(id), ...JSON.parse(JSON.stringify(this.fields)) });
        return this;
      },
      async maybeSingle() { return { data: this.row }; },
      get data() { return this.row ? [this.row] : rows; },
      count: rows.length
    })
  };
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  let syncs = 0;
  t.mock.method(require('@supabase/supabase-js'), 'createClient', () => db);
  t.mock.method(require('./gallery-snapshot'), 'publishGallery', () => { syncs++; return pending; });
  process.env.SUPABASE_KEY = 'test';
  const listener = require('./server').listen(0, '127.0.0.1');
  t.after(() => { release(); listener.close(); });
  await once(listener, 'listening');
  const save = order => fetch('http://127.0.0.1:' + listener.address().port + '/api/artworks/171', {
    method: 'PATCH', headers: { Authorization: 'Bearer test', 'Content-Type': 'application/json' },
    body: JSON.stringify({ order, description: 'Updated' }), signal: AbortSignal.timeout(2000)
  });
  const result = await save('166');
  assert.equal(result.status, 200);
  assert.equal((await result.json()).gallerySnapshot, 'updating');
  assert.equal(syncs, 1);
  assert.deepEqual(writes, [{ id: 171, description: 'Updated' }]);
  release();
  writes.length = 0;
  assert.equal((await save('165')).status, 200);
  assert.deepEqual(writes, [{ id: 170, order: 166 }, { id: 171, order: 165, description: 'Updated' }]);
  assert.equal((await save('0')).status, 400);
  assert.equal(syncs, 2);
});
