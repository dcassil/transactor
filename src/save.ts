import type { AsyncQueue } from './async-queue.js';
import type { InternalTransaction, SaveHandler } from './types.js';

/** Transactions grouped by resolved type, ready for batched save handlers. */
export interface SortedTransactions<TData> {
  add: TData[];
  update: TData[];
  delete: TData[];
}

/** The update, add and delete handlers passed to a save call, in that order. */
export interface SaveHandlers<TData> {
  put: SaveHandler<TData> | undefined;
  post: SaveHandler<TData> | undefined;
  del: SaveHandler<TData> | undefined;
}

/** The kind of save a transaction resolves to. */
type SaveKind = 'add' | 'update' | 'delete';

/** Resolves which handler a transaction belongs to; update is the default. */
function saveKind<TData, TId>(transaction: InternalTransaction<TData, TId>): SaveKind {
  if (transaction.options.add === true) {
    return 'add';
  }
  return transaction.options.delete === true ? 'delete' : 'update';
}

function isSaveable<TData, TId>(transaction: InternalTransaction<TData, TId>): boolean {
  return transaction.options.save === true;
}

/** Picks the handler for `kind`, throwing when the caller did not supply one. */
function handlerFor<TData>(kind: SaveKind, handlers: SaveHandlers<TData>): SaveHandler<TData> {
  const byKind = { add: handlers.post, update: handlers.put, delete: handlers.del };
  const handler = byKind[kind];
  if (typeof handler !== 'function') {
    throw new Error(
      `transaction was created with option: ${kind}, but no valid function was given to handle this type.`,
    );
  }
  return handler;
}

/** Groups the payloads of saveable transactions by add/update/delete. */
export function sortByType<TData, TId>(
  transactions: InternalTransaction<TData, TId>[],
): SortedTransactions<TData> {
  const sorted: SortedTransactions<TData> = { add: [], update: [], delete: [] };

  for (const transaction of transactions.filter(isSaveable)) {
    sorted[saveKind(transaction)].push(transaction.data);
  }

  return sorted;
}

/**
 * Invokes the matching handler once per saveable transaction, serialised
 * through `queue` so handlers run in transaction order.
 */
export function saveEach<TData, TId>(
  transactions: InternalTransaction<TData, TId>[],
  queue: AsyncQueue,
  handlers: SaveHandlers<TData>,
): Promise<unknown[]> {
  const promises = transactions
    .filter(isSaveable)
    .map((transaction) => queue.run(handlerFor(saveKind(transaction), handlers), transaction.data));

  return Promise.all(promises);
}

/** Invokes each handler at most once with its non-empty array of payloads. */
export function saveBatch<TData>(
  sorted: SortedTransactions<TData>,
  handlers: SaveHandlers<TData[]>,
): Promise<unknown[]> {
  const kinds: SaveKind[] = ['add', 'update', 'delete'];
  const promises = kinds
    .filter((kind) => sorted[kind].length > 0)
    .map((kind) => handlerFor(kind, handlers)(sorted[kind]));

  return Promise.all(promises);
}
