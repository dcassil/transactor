import type { InternalTransaction, Transaction, TransactionOptions } from './types.js';

/** A client record shaped for {@link superimpose}. */
export interface ClientRecord<TData, TId> {
  id: TId;
  data: TData;
}

/** Normalises raw options, applying the update/save defaults. */
export function resolveOptions(options: TransactionOptions): TransactionOptions {
  const resolved: TransactionOptions = { ...options };
  if (!(resolved.add ?? resolved.update ?? resolved.delete)) {
    resolved.update = true;
  }
  resolved.save = resolved.save !== false;
  return resolved;
}

/**
 * Assigns the internal ordering id. Preserves legacy behaviour: the first
 * transaction adopts the caller-supplied numeric id (falling back to 0 for
 * non-numeric ids); subsequent transactions use `max(existing) + 1`.
 */
export function claimId<TData, TId>(
  transactions: InternalTransaction<TData, TId>[],
  id: TId,
): number {
  if (transactions.length === 0) {
    return typeof id === 'number' ? id : 0;
  }
  return Math.max(...transactions.map((t) => t._id)) + 1;
}

/** Strips the internal ordering id from a stored transaction. */
export function toPublic<TData, TId>(t: InternalTransaction<TData, TId>): Transaction<TData, TId> {
  return { id: t.id, data: t.data, options: t.options };
}

/**
 * Removes transactions from the end of `source`, up to and including the most
 * recent saveable one, and returns them in their original order. Removes
 * nothing when `source` holds no saveable transaction. Mutates `source`.
 */
export function popThroughSaveable<TData, TId>(
  source: InternalTransaction<TData, TId>[],
): InternalTransaction<TData, TId>[] {
  const removed: InternalTransaction<TData, TId>[] = [];

  let looking = source.some((t) => t.options.save);
  while (looking) {
    const popped = source.pop();
    if (popped === undefined) {
      break;
    }
    if (popped.options.save) {
      looking = false;
    }
    removed.unshift(popped);
  }

  return removed;
}

/**
 * Folds a later transaction onto an earlier "add" for the same id. A delete
 * cancels the add (returns `undefined`); anything else stays an "add".
 */
function foldOntoAdd<TData, TId>(
  later: InternalTransaction<TData, TId>,
): InternalTransaction<TData, TId> | undefined {
  if (later.options.delete === true) {
    return undefined;
  }
  return { ...later, options: { save: later.options.save === true, add: true } };
}

/** Reduces transactions to the latest one per unique id (edge dedup). */
export function latestEdge<TData, TId>(
  transactions: InternalTransaction<TData, TId>[],
): InternalTransaction<TData, TId>[] {
  const result: InternalTransaction<TData, TId>[] = [];

  for (const transaction of transactions) {
    const index = result.findIndex((d) => d.id === transaction.id);
    if (index === -1) {
      result.push(transaction);
      continue;
    }

    const wasAdd = result[index]?.options.add === true;
    const next = wasAdd ? foldOntoAdd(transaction) : transaction;
    if (next === undefined) {
      result.splice(index, 1);
    } else {
      result[index] = next;
    }
  }

  return result;
}

/**
 * Applies latest-edge transactions onto a copy of `clientData`. Inserts absent
 * non-delete records, removes deletes, replaces otherwise. The input is never
 * mutated.
 */
export function superimpose<TData, TId>(
  clientData: ClientRecord<TData, TId>[],
  latest: InternalTransaction<TData, TId>[],
): ClientRecord<TData, TId>[] {
  const result = clientData.map((entry) => ({ id: entry.id, data: entry.data }));

  for (const transaction of latest) {
    const index = result.findIndex((entry) => entry.id === transaction.id);
    const isDelete = transaction.options.delete === true;

    if (index === -1) {
      if (!isDelete) {
        result.push({ id: transaction.id, data: transaction.data });
      }
      continue;
    }

    if (isDelete) {
      result.splice(index, 1);
    } else {
      result[index] = { id: transaction.id, data: transaction.data };
    }
  }

  return result;
}
