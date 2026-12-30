import { AsyncQueue } from './async-queue.js';
import { saveBatch, saveEach, sortByType } from './save.js';
import { DefaultStore } from './store.js';
import {
  claimId,
  latestEdge,
  popThroughSaveable,
  resolveOptions,
  superimpose,
  toPublic,
  type ClientRecord,
} from './transaction-list.js';
import type {
  InternalTransaction,
  SaveHandler,
  StoreGetter,
  StoreSetter,
  StoreShape,
  Transaction,
  TransactionOptions,
  TransactorOptions,
} from './types.js';

/** Module-level default store, used when {@link init} is not given custom handlers. */
let defaultStore = new DefaultStore();
let getter: StoreGetter = defaultStore.get;
let setter: StoreSetter = defaultStore.set;

/**
 * Configure the backing storage. Call with no arguments (or `undefined`) to use
 * a fresh in-memory store. Provide `get`/`set` to inject custom storage.
 *
 * @param dataGet - Custom store getter, or `undefined` for the default.
 * @param dataSet - Custom store setter, or `undefined` for the default.
 */
export function init(dataGet?: StoreGetter, dataSet?: StoreSetter): void {
  if (dataGet === undefined || dataSet === undefined) {
    defaultStore = new DefaultStore();
    getter = defaultStore.get;
    setter = defaultStore.set;
  } else {
    getter = dataGet;
    setter = dataSet;
  }
}

/**
 * Create a new {@link Transactor} instance. Ensures storage is initialised.
 *
 * @param options - Optional caller-defined options attached to the instance.
 */
export function create<TData = unknown, TId = unknown>(
  options?: TransactorOptions,
): Transactor<TData, TId> {
  return new Transactor<TData, TId>(options);
}

function nextInstanceKey(store: Record<string, unknown>): number {
  const keys = Object.keys(store).map(Number);
  return keys.length > 0 ? Math.max(...keys) + 1 : 0;
}

/**
 * Tracks an ordered series of client-side transactions against sets of data,
 * with undo/redo, edge dedup, superimpose, and batched or per-item saves.
 *
 * Each instance is isolated in the backing store under a unique key. All reads
 * return copies; the caller's arrays and objects are never mutated.
 *
 * @typeParam TData - The shape of transaction payloads.
 * @typeParam TId - The type of the grouping id passed to {@link Transactor.add}.
 */
export class Transactor<TData = unknown, TId = unknown> {
  /** The unique store key for this instance. */
  readonly key: number;
  /** Caller-defined options supplied at construction. */
  readonly options: TransactorOptions | undefined;

  private revertedTransactions: InternalTransaction<TData, TId>[] = [];
  private readonly queue = new AsyncQueue();

  constructor(options?: TransactorOptions) {
    const store = getter();
    this.key = nextInstanceKey(store);
    this.options = options;
    store[String(this.key)] = [];
    setter(store);
  }

  /**
   * Add a transaction. Clears the redo stack.
   *
   * @param id - Grouping id for the logical record.
   * @param data - The transaction payload.
   * @param options - Optional flags; see {@link TransactionOptions}.
   */
  add(id: TId, data: TData, options: TransactionOptions = {}): void {
    this.addInternal(id, data, options);
    this.revertedTransactions = [];
  }

  /**
   * Add a transaction asynchronously, preserving submission order across
   * concurrent calls. Clears the redo stack. Resolves once applied.
   */
  asyncAdd(id: TId, data: TData, options: TransactionOptions = {}): Promise<void> {
    return this.queue.run(() => {
      this.addInternal(id, data, options);
      this.revertedTransactions = [];
    }, undefined);
  }

  /** Undo up to and including the most recent saveable transaction. */
  back(): void {
    const transactions = this.getInternal();
    const reverted = popThroughSaveable(transactions);
    this.revertedTransactions = this.revertedTransactions.concat(reverted);
    this.setInternal(transactions);
  }

  /** Redo up to and including the most recent undone saveable transaction. */
  forward(): void {
    const restored = popThroughSaveable(this.revertedTransactions);
    this.setInternal(this.getInternal().concat(restored));
  }

  /** Remove all transactions for this instance and clear the redo stack. */
  clear(): void {
    this.setInternal([]);
    this.revertedTransactions = [];
  }

  /** Remove this instance's key and data from the backing store. */
  destroy(): void {
    const store = getter();
    const key = String(this.key);
    const next: StoreShape = {};
    for (const existingKey of Object.keys(store)) {
      if (existingKey !== key) {
        next[existingKey] = store[existingKey] ?? [];
      }
    }
    setter(next);
  }

  /** Get all transactions for this instance in insertion order. */
  get(): Transaction<TData, TId>[] {
    return this.getInternal().map(toPublic);
  }

  /** Get the latest transaction per unique id (edge dedup). */
  getLatestEdge(): Transaction<TData, TId>[] {
    return this.getLatest().map(toPublic);
  }

  /**
   * Apply the latest-edge transactions onto a copy of `clientData`.
   * Inserts absent non-delete records, removes deletes, replaces otherwise.
   * The input is never mutated.
   *
   * @param clientData - Records shaped as `{ id, data }`.
   */
  superimpose(clientData: ClientRecord<TData, TId>[]): ClientRecord<TData, TId>[] {
    return superimpose(clientData, this.getLatest());
  }

  /** Invoke the matching handler once per saveable transaction (ordered). */
  saveEach(
    put?: SaveHandler<TData>,
    post?: SaveHandler<TData>,
    del?: SaveHandler<TData>,
  ): Promise<unknown[]> {
    return saveEach(this.getInternal(), this.queue, { put, post, del });
  }

  /** Like {@link saveEach} but over the latest-edge transactions. */
  saveEachEdge(
    put?: SaveHandler<TData>,
    post?: SaveHandler<TData>,
    del?: SaveHandler<TData>,
  ): Promise<unknown[]> {
    return saveEach(this.getLatest(), this.queue, { put, post, del });
  }

  /**
   * Batch-save: sort saveable transactions into add/update/delete arrays and
   * invoke each handler at most once with its non-empty array.
   */
  save(
    put?: SaveHandler<TData[]>,
    post?: SaveHandler<TData[]>,
    del?: SaveHandler<TData[]>,
  ): Promise<unknown[]> {
    return saveBatch(sortByType(this.getInternal()), { put, post, del });
  }

  /** Like {@link save} but over the latest-edge transactions. */
  saveLatestEdge(
    put?: SaveHandler<TData[]>,
    post?: SaveHandler<TData[]>,
    del?: SaveHandler<TData[]>,
  ): Promise<unknown[]> {
    return saveBatch(sortByType(this.getLatest()), { put, post, del });
  }

  private addInternal(id: TId, data: TData, options: TransactionOptions): void {
    const transactions = this.getInternal();
    transactions.push({
      id,
      data,
      options: resolveOptions(options),
      _id: claimId(transactions, id),
    });
    this.setInternal(transactions);
  }

  private getInternal(): InternalTransaction<TData, TId>[] {
    const list = getter()[String(this.key)];
    return (list ?? []) as InternalTransaction<TData, TId>[];
  }

  private getLatest(): InternalTransaction<TData, TId>[] {
    return latestEdge(this.getInternal());
  }

  private setInternal(data: InternalTransaction<TData, TId>[]): void {
    const store = getter();
    store[String(this.key)] = data;
    setter(store);
  }
}
