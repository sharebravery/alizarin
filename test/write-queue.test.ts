import { describe, it, expect } from 'vitest'
import { createWriteQueue } from '../electron/main/write-queue'

describe('write queue', () => {
  it('serializes tasks with the same key (second starts only after first settles)', async () => {
    const queue = createWriteQueue()
    const order: string[] = []
    let resolve1: () => void = () => {}
    const task1Done = new Promise<void>((r) => {
      resolve1 = r
    })

    const p1 = queue.enqueue('a', async () => {
      order.push('1-start')
      await task1Done
      order.push('1-end')
      return 1
    })
    const p2 = queue.enqueue('a', async () => {
      order.push('2-start')
      order.push('2-end')
      return 2
    })

    // Let task 1 start; task 2 must be waiting.
    await new Promise((r) => setTimeout(r, 5))
    expect(order).toEqual(['1-start'])

    resolve1()
    await expect(p1).resolves.toBe(1)
    await expect(p2).resolves.toBe(2)
    expect(order).toEqual(['1-start', '1-end', '2-start', '2-end'])
  })

  it('runs tasks with different keys concurrently', async () => {
    const queue = createWriteQueue()
    const order: string[] = []
    let resolveA: () => void = () => {}
    const taskADone = new Promise<void>((r) => {
      resolveA = r
    })

    const pA = queue.enqueue('a', async () => {
      order.push('a-start')
      await taskADone
      order.push('a-end')
      return 'A'
    })
    const pB = queue.enqueue('b', async () => {
      order.push('b-start')
      order.push('b-end')
      return 'B'
    })

    await new Promise((r) => setTimeout(r, 5))
    // b completed without waiting on a.
    expect(order).toContain('b-start')
    expect(order).toContain('b-end')
    expect(order).not.toContain('a-end')

    resolveA()
    await expect(pA).resolves.toBe('A')
    await expect(pB).resolves.toBe('B')
  })

  it('a failed task does not block the next task for the same key', async () => {
    const queue = createWriteQueue()
    const p1 = queue.enqueue('a', async () => {
      throw new Error('boom')
    })
    const p2 = queue.enqueue('a', async () => 'ok')

    await expect(p1).rejects.toThrow('boom')
    await expect(p2).resolves.toBe('ok')
  })

  it('returns each task result to its own caller', async () => {
    const queue = createWriteQueue()
    const p1 = queue.enqueue('a', async () => 10)
    const p2 = queue.enqueue('a', async () => 20)

    await expect(p1).resolves.toBe(10)
    await expect(p2).resolves.toBe(20)
  })
})
