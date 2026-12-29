const { randomUUID } = require('node:crypto');
const Client = require('ssh2-sftp-client');

const directory = '/sitoform_com/data';
const destination = directory + '/artworks.json';
const fields = 'project,year,type,description,imageurl';

async function readGallery(db) {
  const { data, error, count } = await db.from('artworks')
    .select(fields, { count: 'exact' })
    .order('order', { ascending: true })
    .abortSignal(AbortSignal.timeout(15000));
  if (error) throw error;
  // Supabase can cap a result even when the HTTP request succeeds.
  if (!Array.isArray(data) || data.length !== count ||
      data.some(row => typeof row?.imageurl !== 'string' || !row.imageurl.trim())) {
    throw new Error('Incomplete artwork catalogue');
  }
  const gallery = data.map(({ project, year, type, description, imageurl }) =>
    ({ project, year, type, description, imageurl }));
  return Buffer.from(JSON.stringify(gallery, null, 2) + '\n');
}

async function publishGallery(db, config, sftp = new Client()) {
  const bytes = await readGallery(db);
  const temporary = directory + '/.artworks-' + randomUUID() + '.tmp';
  try {
    await sftp.connect(config);
    if (!await sftp.exists(directory)) await sftp.mkdir(directory, true);
    if (await sftp.exists(destination) && (await sftp.get(destination)).equals(bytes)) return;
    try {
      await sftp.put(bytes, temporary);
      if (!(await sftp.get(temporary)).equals(bytes)) throw new Error('Snapshot verification failed');
      // Both paths are on the same filesystem. Readers always see a complete file.
      await sftp.posixRename(temporary, destination);
    } catch (error) {
      await sftp.delete(temporary, true).catch(() => {});
      throw error;
    }
  } finally {
    await sftp.end().catch(() => {});
  }
}

function createSnapshotSync(publish, delays = [15000, 60000, 180000]) {
  let queue = Promise.resolve();
  let timer;
  let status = 'idle';

  // Read inside the queue so overlapping edits cannot publish in reverse order.
  function sync(attempt = 0) {
    queue = queue.then(async () => {
      clearTimeout(timer);
      status = 'updating';
      try {
        await publish();
        status = 'current';
      } catch (error) {
        console.error('Gallery snapshot failed:', error.message);
        // The database change already succeeded. Never ask the editor to repeat it.
        status = 'failed';
        if (attempt < delays.length) {
          status = 'retrying';
          timer = setTimeout(() => sync(attempt + 1), delays[attempt]);
          timer.unref();
        }
      }
      return status;
    });
    return queue;
  }
  return { sync, status: () => status };
}

module.exports = { createSnapshotSync, publishGallery };
