const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const { publishGallery, createSnapshotSync } = require('./gallery-snapshot');

const destination = '/sitoform_com/data/artworks.json';
const sample = { project: 'Test', year: '2026', type: 'Logo', description: '', imageurl: '/images/a.png' };

function database(data, count = data.length) {
  return {
    from(table) { assert.equal(table, 'artworks'); return this; },
    select(fields, options) {
      assert.equal(fields, 'project,year,type,description,imageurl');
      assert.equal(options.count, 'exact');
      return this;
    },
    order(column, options) {
      assert.equal(column, 'order');
      assert.equal(options.ascending, true);
      return this;
    },
    async abortSignal() { return { data, count }; }
  };
}

function storage() {
  const files = new Map([[destination, Buffer.from('old')]]);
  return {
    files, async connect() {}, async end() {}, async exists() { return true; },
    async put(buffer, path) { assert.notEqual(path, destination); files.set(path, buffer); },
    async get(path) { return files.get(path); },
    async delete(path) { files.delete(path); },
    async posixRename(from, to) { files.set(to, files.get(from)); files.delete(from); }
  };
}

test('publish only public fields, in display order, and skip identical uploads', async () => {
  const second = { ...sample, project: 'Second' };
  const db = database([{ ...sample, id: 1, internal: true }, second]);
  const sftp = storage();
  await publishGallery(db, {}, sftp);
  assert.deepEqual(JSON.parse(sftp.files.get(destination)), [sample, second]);
  assert.equal(sftp.files.size, 1);
  sftp.put = () => assert.fail('Unexpected upload');
  await publishGallery(db, {}, sftp);
});

test('reject truncated query results, invalid rows and damaged uploads before replacing the file', async () => {
  const sftp = storage();
  await assert.rejects(publishGallery(database([sample], 2), {}, sftp), /Incomplete/);
  await assert.rejects(publishGallery(database([{}]), {}, sftp), /Incomplete/);
  sftp.put = async (_, path) => sftp.files.set(path, Buffer.from('truncated'));
  await assert.rejects(publishGallery(database([sample]), {}, sftp), /verification/);
  assert.equal(sftp.files.size, 1);
  assert.equal(sftp.files.get(destination).toString(), 'old');
});

test('retry a failed snapshot without repeating the database edit', async () => {
  let calls = 0;
  const snapshot = createSnapshotSync(async () => {
    if (++calls === 1) throw new Error('test interruption');
  }, [5]);
  assert.equal(await snapshot.sync(), 'retrying');
  await delay(30);
  assert.equal(snapshot.status(), 'current');
  assert.equal(calls, 2);
});

test('serialize updates when edits overlap', async () => {
  const events = [];
  const snapshot = createSnapshotSync(async () => {
    events.push('start');
    await delay(5);
    events.push('finish');
  });
  await Promise.all([snapshot.sync(), snapshot.sync()]);
  assert.deepEqual(events, ['start', 'finish', 'start', 'finish']);
});
