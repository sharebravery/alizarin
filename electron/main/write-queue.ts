/**
 * Per-key serial queue for async work.
 *
 * Tasks enqueued with the same key run strictly in order: the next starts only
 * after the previous one settles (success or failure). Tasks with different
 * keys run concurrently.
 *
 * Used to serialize writes to the same file path so that, when two saves race,
 * an older save cannot overwrite a newer save's content on disk - the save that
 * was enqueued last is the one whose content lands last.
 */
export function createWriteQueue(): {
  enqueue: <T>(key: string, task: () => Promise<T>) => Promise<T>
} {
  const queues = new Map<string, Promise<unknown>>()

  function enqueue<T>(key: string, task: () => Promise<T>): Promise<T> {
    const prev = queues.get(key) ?? Promise.resolve()
    // Run this task after the previous one settles, whether or not it failed.
    const result = prev.then(task, task)
    // Keep the chain going without propagating the previous failure to the next
    // task (a failed write must not block a later write to the same path).
    const settled = result.then(
      () => undefined,
      () => undefined,
    )
    queues.set(key, settled)
    settled.finally(() => {
      if (queues.get(key) === settled) queues.delete(key)
    })
    return result
  }

  return { enqueue }
}
