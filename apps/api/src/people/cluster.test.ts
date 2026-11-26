import { describe, expect, it } from 'vitest';
import { chineseWhispers } from './cluster';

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
