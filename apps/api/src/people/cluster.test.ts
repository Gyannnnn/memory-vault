import { describe, expect, it } from 'vitest';
import { chineseWhispers, combineLookalikes } from './cluster';

describe('Chinese Whispers', () => {
  it('finds two tight groups joined by one weak link, and leaves a loner alone', () => {
    const nodes = ['a1', 'a2', 'a3', 'a4', 'b1', 'b2', 'b3', 'loner'];
    const edges: [string, string, number][] = [];
    for (const group of [
      ['a1', 'a2', 'a3', 'a4'],
      ['b1', 'b2', 'b3'],
    ])
      for (const x of group) for (const y of group) if (x < y) edges.push([x, y, 0.8]);
    edges.push(['a1', 'b1', 0.51]);
    const labels = chineseWhispers(nodes, edges);
    const of = (node: string) => labels.get(node);
    expect(new Set(['a1', 'a2', 'a3', 'a4'].map(of)).size).toBe(1);
    expect(new Set(['b1', 'b2', 'b3'].map(of)).size).toBe(1);
    expect(of('a1')).not.toBe(of('b1'));
    expect(of('loner')).toBe('loner');
  });

  it('gives the same answer every time', () => {
    const nodes = Array.from({ length: 30 }, (_, index) => `n${index}`);
    const edges: [string, string, number][] = nodes.slice(1).map((node, index) => [nodes[index]!, node, 0.6]);
    expect([...chineseWhispers(nodes, edges)]).toEqual([...chineseWhispers(nodes, edges)]);
  });
});

/** A 512-d vector with the given leading coordinates (the rest zero). */
const vector = (...leading: number[]) => [
  ...leading,
  ...Array.from({ length: 512 - leading.length }, () => 0),
];

describe('combineLookalikes', () => {
  it('puts a person split in two back together, and leaves someone else alone', () => {
    const joins = combineLookalikes([
      { id: 'anita-burst-1', faces: 30, centre: vector(1, 0, 0) },
      { id: 'anita-burst-2', faces: 12, centre: vector(0.85, Math.sqrt(1 - 0.85 ** 2), 0) },
      { id: 'rahul', faces: 20, centre: vector(0.3, 0, Math.sqrt(1 - 0.09)) },
    ]);
    expect([...joins]).toEqual([['anita-burst-2', 'anita-burst-1']]);
  });

  it("doesn't let a chain of look-alikes pull in someone else", () => {
    // x~y 0.72 and y~z 0.72, but x~z only 0.45: once x and y are one, z is 0.63 from them.
    const y = vector(0.72, Math.sqrt(1 - 0.72 ** 2));
    const c = (0.72 - 0.45 * 0.72) / Math.sqrt(1 - 0.72 ** 2);
    const z = vector(0.45, c, Math.sqrt(1 - 0.45 ** 2 - c ** 2));
    const joins = combineLookalikes([
      { id: 'x', faces: 3, centre: vector(1) },
      { id: 'y', faces: 3, centre: y },
      { id: 'z', faces: 3, centre: z },
    ]);
    expect(joins.size).toBe(1);
    expect(joins.has('z') || [...joins.values()].includes('z')).toBe(false);
  });
});
