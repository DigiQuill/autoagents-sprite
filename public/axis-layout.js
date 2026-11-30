const spacing = 3.8;

const cardinals = [
  [1, 0, 0], [0, 1, 0], [0, 0, 1],
  [-1, 0, 0], [0, -1, 0], [0, 0, -1],
];

function* directions(level) {
  for (let index = 0; index < cardinals.length; index++) {
    yield cardinals[(index + level * 2) % cardinals.length];
  }

  // The surrounding lattice keeps busy branches compact after their six nearest slots fill.
  for (let radius = 1; ; radius++) {
    for (let x = -radius; x <= radius; x++) {
      for (let y = -radius; y <= radius; y++) {
        for (let z = -radius; z <= radius; z++) {
          if (Math.max(Math.abs(x), Math.abs(y), Math.abs(z)) !== radius) continue;
          if (Math.abs(x) + Math.abs(y) + Math.abs(z) === 1) continue;
          yield [x, y, z];
        }
      }
    }
  }
}

function directionLabel(offset) {
  return offset.flatMap((distance, index) => distance === 0 ? [] : [(distance < 0 ? '-' : '+') + 'XYZ'[index]])
    .join('·');
}

export function spatialLayout(nodes) {
  const ordered = [...nodes];
  const root = ordered.find(node => !node.parentId) ?? ordered[0];
  if (!root) return new Map();

  const anchor = { x: 0, y: 0, z: 0, axis: 'origin', level: 0 };
  const placements = new Map([[root.id, anchor]]);
  const occupied = new Set(['0,0,0']);
  const waiting = new Map();

  function place(node, parent) {
    if (placements.has(node.id)) return;
    for (const offset of directions(parent.level)) {
      const [dx, dy, dz] = offset;
      const x = parent.x + dx;
      const y = parent.y + dy;
      const z = parent.z + dz;
      const key = `${x},${y},${z}`;
      if (occupied.has(key)) continue;
      const position = { x, y, z, axis: directionLabel(offset), level: parent.level + 1 };
      occupied.add(key);
      placements.set(node.id, position);
      for (const child of waiting.get(node.id) ?? []) place(child, position);
      waiting.delete(node.id);
      return;
    }
  }

  // Studio supplies nodes in journal order. Placing each arrival immediately keeps a
  // visible agent fixed as unrelated work appears elsewhere in the graph.
  for (const node of ordered) {
    if (placements.has(node.id)) continue;
    const parent = placements.get(node.parentId);
    if (parent) {
      place(node, parent);
    } else {
      const children = waiting.get(node.parentId) ?? [];
      children.push(node);
      waiting.set(node.parentId, children);
    }
  }

  // Older or incomplete journals can omit a parent. Keep those agents inspectable.
  for (const node of ordered) place(node, anchor);

  return new Map([...placements].map(([id, { x, y, z, axis }]) => [id, {
    x: x * spacing, y: y * spacing, z: z * spacing, axis,
  }]));
}
