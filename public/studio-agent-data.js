const saveTools = new Set(['save_artifact', 'save_source_sections']);
const terminalStatuses = new Set(['completed', 'failed', 'canceled', 'interrupted']);

function agentAction(entry, node, nodes) {
  const { event } = entry;
  const actorId = event.nodeId ?? event.data?.node?.id ?? null;
  if (actorId === node.id) return { ...entry, actorId, relation: 'self' };

  if (event.type === 'node.delegated' && actorId === node.parentId && event.data?.childIds?.includes(node.id)) {
    return { ...entry, actorId, relation: 'assigned' };
  }
  const subject = event.data?.node ?? nodes.get(actorId);
  if (subject?.parentId === node.id) {
    if (event.type === 'node.created') return { ...entry, actorId, relation: 'child-created' };
    const recordedStatus = event.data?.node?.status ?? event.data?.status;
    if (event.type === 'node.updated' && (event.data?.node?.finishedAt || terminalStatuses.has(recordedStatus))) {
      return { ...entry, actorId, relation: 'child-returned' };
    }
  }
  if (!actorId && !node.parentId && (event.type === 'run.started' || event.type === 'run.finished')) {
    return { ...entry, actorId, relation: 'run' };
  }
  return null;
}

function attachmentReads(actions) {
  return new Set(actions.flatMap(({ event }) =>
    event.data?.name === 'read_attachment' && event.data.output?.fileId ? [event.data.output.fileId] : []));
}

function agentArtifacts(nodeId, visible, artifacts) {
  // The download URL points to the current file. Match the recorded version before exposing it during replay.
  const writes = new Map();
  const checks = new Map();
  for (const { event } of visible) {
    const { name, output, status } = event.data ?? {};
    if (event.type !== 'tool.finished' || !output?.name || !output.sha256) continue;
    if (saveTools.has(name) && status === 'completed') writes.set(output.name, { actorId: event.nodeId, hash: output.sha256 });
    if (name === 'verify_artifact' && event.nodeId === nodeId) {
      if (!checks.has(output.name)) checks.set(output.name, new Set());
      checks.get(output.name).add(output.sha256);
    }
  }
  return artifacts.filter(({ name, sha256 }) => {
    if (!sha256) return false;
    const write = writes.get(name);
    return (write?.actorId === nodeId && write.hash === sha256) || checks.get(name)?.has(sha256);
  });
}

export function buildAgentInspection(nodeId, nodes, visible, artifacts = [], attachments = []) {
  const node = nodes.get(nodeId);
  if (!node) return null;
  const actions = visible.map((entry) => agentAction(entry, node, nodes)).filter(Boolean);
  const direct = actions.filter(({ relation }) => relation === 'self');
  const read = attachmentReads(direct);

  return {
    node,
    parent: nodes.get(node.parentId),
    children: [...nodes.values()].filter((child) => child.parentId === nodeId),
    actions,
    sources: direct.filter(({ event }) => {
      const receipt = event.data?.output;
      return receipt?.sourceUrl || receipt?.url || receipt?.repository || receipt?.connector || receipt?.fileId;
    }),
    artifacts: agentArtifacts(nodeId, visible, artifacts),
    attachments: attachments.filter(({ id }) => read.has(id)),
  };
}
