/// <reference types="node" />
import assert from "node:assert/strict"
import type { Node } from "./api.ts"
import { isSortKey, sortNodes } from "./filter.ts"

const make = (id: string, sort = 0): Node => ({ id, sort, name: `n${id}` } as Node)

assert.equal(isSortKey("ping"), true)
assert.equal(isSortKey("unknown"), false)

// Latency order: lowest ms first, then timeouts (Infinity), then nodes with no data,
// with the operator's default order breaking ties.
const nodes = [make("a", 1), make("b", 2), make("c", 3), make("d", 4), make("e", 5)]
const ranks = new Map<string, number | null>([
  ["a", 240],
  ["b", Infinity],
  ["c", 12],
  ["d", 85],
])
assert.deepEqual(
  sortNodes(nodes, "ping", ranks).map((n) => n.id),
  ["c", "d", "a", "b", "e"],
)
console.log("filter 校验通过")
