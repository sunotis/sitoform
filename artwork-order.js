// The admin submits a position even for text edits. Only write positions that changed.
async function readPositions(db) {
  const { data, error, count } = await db.from('artworks')
    .select('id,order', { count: 'exact' })
    .order('order', { ascending: true })
    .order('id', { ascending: true });
  if (error) throw error;
  if (data.length !== count) throw new Error('Incomplete artwork list');
  return data;
}

function moveTo(rows, id, position) {
  const ids = rows.map(row => row.id);
  const index = ids.indexOf(id);
  if (index < 0) throw new Error('Artwork not found');
  ids.splice(index, 1);
  ids.splice(position - 1, 0, id);
  return ids.map((id, i) => ({ id, order: i + 1 }));
}

async function applyPositions(db, rows, requested, skipId) {
  const current = new Map(rows.map(row => [row.id, row.order]));
  // The drag-and-drop UI sends the complete list. Reject stale lists before writing.
  if (!Array.isArray(requested) || requested.length !== rows.length ||
      requested.some((row, i) => !current.has(row?.id) || row.order !== i + 1) ||
      new Set(requested.map(row => row.id)).size !== rows.length) {
    throw new Error('Artwork list changed. Reload the admin page and try again.');
  }

  const changes = requested.filter(row => row.id !== skipId && current.get(row.id) !== row.order);
  // Limit concurrent requests for long moves. Do not rewrite any metadata.
  const batchSize = 6;
  for (let i = 0; i < changes.length; i += batchSize) {
    const results = await Promise.all(changes.slice(i, i + batchSize).map(({ id, order }) =>
      db.from('artworks').update({ order }).eq('id', id)
    ));
    const failed = results.find(result => result.error);
    if (failed) throw failed.error;
  }
}

module.exports = { readPositions, moveTo, applyPositions };
