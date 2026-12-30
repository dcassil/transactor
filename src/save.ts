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

function throwIfNoHandler<TData>(
  type: string,
  handler: SaveHandler<TData> | undefined,
): asserts handler is SaveHandler<TData> {
  if (typeof handler !== 'function') {
    throw new Error(
      `transaction was created with option: ${type}, but no valid function was given to handle this type.`,
    );
  }
}

/** Groups the payloads of saveable transactions by add/update/delete. */
export function sortByType<TData, TId>(
  transactions: InternalTransaction<TData, TId>[],
): SortedTransactions<TData> {
  const sorted: SortedTransactions<TData> = { add: [], update: [], delete: [] };

  for (const transaction of transactions) {
    if (transaction.options.save !== true) {
      continue;
    }
    if (transaction.options.add === true) {
      sorted.add.push(transaction.data);
    } else if (transaction.options.delete === true) {
      sorted.delete.push(transaction.data);
    } else {
      sorted.update.push(transaction.data);
    }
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
  const promises: Promise<unknown>[] = [];

  for (const transaction of transactions) {
    if (transaction.options.save !== true) {
      continue;
    }
    if (transaction.options.add === true) {
      throwIfNoHandler('add', handlers.post);
      promises.push(queue.run(handlers.post, transaction.data));
    } else if (transaction.options.delete === true) {
      throwIfNoHandler('delete', handlers.del);
      promises.push(queue.run(handlers.del, transaction.data));
    } else {
      throwIfNoHandler('update', handlers.put);
      promises.push(queue.run(handlers.put, transaction.data));
    }
  }

  return Promise.all(promises);
}

/** Invokes each handler at most once with its non-empty array of payloads. */
export function saveBatch<TData>(
  sorted: SortedTransactions<TData>,
  handlers: SaveHandlers<TData[]>,
): Promise<unknown[]> {
  const promises: unknown[] = [];

  if (sorted.add.length > 0) {
    throwIfNoHandler('add', handlers.post);
    promises.push(handlers.post(sorted.add));
  }
  if (sorted.update.length > 0) {
    throwIfNoHandler('update', handlers.put);
    promises.push(handlers.put(sorted.update));
  }
  if (sorted.delete.length > 0) {
    throwIfNoHandler('delete', handlers.del);
    promises.push(handlers.del(sorted.delete));
  }

  return Promise.all(promises);
}
