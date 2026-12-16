import 'server-only';

export class IncompleteReadError extends Error {}

type Page<T> = { data: T[] | null; count: number | null; error: unknown };

// Each query must end in a unique ordering key and request an exact count.
export async function readAll<T extends { id: string }>(
  fetchPage: (from: number, to: number) => PromiseLike<Page<T>>,
): Promise<T[]> {
  const rows = new Map<string, T>();
  let expected: number | undefined;
  do {
    const { data, count, error } = await fetchPage(rows.size, rows.size + 499);
    if (error || !data || count === null || (expected !== undefined && expected !== count)
        || (!data.length && count > rows.size) || rows.size + data.length > count) {
      throw new IncompleteReadError();
    }
    expected = count;
    for (const row of data) {
      if (rows.has(row.id)) throw new IncompleteReadError();
      rows.set(row.id, row);
    }
  } while (rows.size < expected);
  return [...rows.values()];
}
