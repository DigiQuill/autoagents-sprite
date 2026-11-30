const nodeStatuses = new Set(['queued', 'running', 'completed', 'failed', 'canceled', 'interrupted']);
const actions = new Set(['delegate', 'tool', 'finish', 'invalid']);
const eventKinds = new Set(['run.started', 'run.finished', 'node.created', 'node.updated', 'node.delegated',
  'node.decision', 'model.queued', 'model.started', 'model.finished', 'tool.started', 'tool.running', 'tool.finished']);
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const safeLabel = /^[\p{L}\p{N} ,.&'()_:/–-]{1,96}$/u;
const iso = (value) => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d.*Z$/.test(value) ? value : undefined;
const id = (value) => typeof value === 'string' && uuid.test(value) ? value : undefined;
const integer = (value) => Number.isSafeInteger(value) && value >= 0 ? value : undefined;
const finite = (value) => Number.isFinite(value) ? value : undefined;

function titleFor(node, privateRun) {
  if (!node.parentId) return 'Master agent';
  const title = typeof node.title === 'string' ? node.title.trim() : '';
  if (privateRun && title) return title.slice(0, 120);
  return safeLabel.test(title) && !/(?:\/\/|[a-z0-9_-]{20,})/i.test(title)
    ? title : 'Specialist';
}

export function studioNode(node, privateRun = false) {
  return {
    id: id(node.id),
    parentId: id(node.parentId) ?? null,
    title: titleFor(node, privateRun),
    depth: integer(node.depth),
    status: nodeStatuses.has(node.status) ? node.status : 'queued',
    startedAt: iso(node.startedAt),
    finishedAt: iso(node.finishedAt),
    ...(privateRun && { assignment: node.assignment, result: node.result, error: node.error }),
  };
}

function sourceUrl(value, repository) {
  if (!repository || typeof value !== 'string') return undefined;
  try {
    const url = new URL(value);
    if (url.origin === 'https://github.com' && !url.username && !url.password &&
        (url.pathname.startsWith('/' + repository + '/blob/') ||
         url.pathname.startsWith('/' + repository + '/issues/'))) {
      return url.origin + url.pathname;
    }
  } catch {}
  return undefined;
}

function numericSummary(value) {
  return {
    count: integer(value.count), sum: finite(value.sum), mean: finite(value.mean),
    min: finite(value.min), max: finite(value.max), median: finite(value.median),
  };
}

function receipt(value, repository, privateRun, tool) {
  if (!value || typeof value !== 'object') return undefined;
  const digest = (s, length) => typeof s === 'string' && new RegExp('^[0-9a-f]{' + length + '}$').test(s) ? s : undefined;
  const name = typeof value.name === 'string' && /^[\w.-]{1,80}$/.test(value.name) ? value.name : undefined;
  return {
    connector: value.connector === 'GitHub' ? 'GitHub' : undefined,
    repository: value.repository === repository ? repository : undefined,
    url: sourceUrl(value.url, repository),
    sourceUrl: sourceUrl(value.sourceUrl, repository),
    sha: digest(value.sha, 40),
    sourceSha: digest(value.sourceSha, 40),
    sha256: digest(value.sha256, 64),
    name: privateRun && typeof value.name === 'string' ? value.name.slice(0, 120) : name,
    bytes: integer(value.bytes),
    passed: typeof value.passed === 'boolean' ? value.passed : undefined,
    ...(privateRun && {
      fileId: typeof value.id === 'string' && /^file-\d+$/.test(value.id) ? value.id : undefined,
      section: integer(value.section),
      sections: integer(value.sections),
      sectionLabel: typeof value.sectionLabel === 'string' ? value.sectionLabel.slice(0, 120) : undefined,
      ...(tool === 'calculate' && {
        operation: typeof value.operation === 'string' && /^[a-z_]{1,30}$/.test(value.operation) ? value.operation : undefined,
        result: finite(value.result), ...numericSummary(value),
      }),
      ...(tool === 'summarize_table' && {
        table: integer(value.table), tableCount: integer(value.tableCount),
        tableName: typeof value.tableName === 'string' ? value.tableName.slice(0, 100) : undefined,
        rowCount: integer(value.rowCount), columnCount: integer(value.columnCount),
        statistics: Array.isArray(value.statistics) ? value.statistics.slice(0, 12).filter(column => column && typeof column === 'object')
          .map(column => ({
            column: integer(column.column), label: typeof column.label === 'string' ? column.label.slice(0, 100) : undefined,
            blanks: integer(column.blanks), nonnumeric: integer(column.nonnumeric), ...numericSummary(column),
          })) : undefined,
      }),
      ...(tool === 'verify_artifact' && { width: integer(value.width), height: integer(value.height) }),
    }),
  };
}

export function studioEvent(event, sequence, repository, privateRun = false) {
  const data = event.data ?? {};
  const name = typeof data.name === 'string' && /^[a-z_]{1,50}$/.test(data.name) ? data.name : undefined;
  return {
    type: eventKinds.has(event.type) ? event.type : 'activity',
    nodeId: id(event.nodeId) ?? null,
    time: iso(event.time ?? event.at),
    sequence,
    data: {
      node: id(data.node?.id) ? studioNode(data.node, privateRun) : undefined,
      childIds: Array.isArray(data.childIds) ? data.childIds.filter(id) : undefined,
      status: nodeStatuses.has(data.status) ? data.status : undefined,
      action: actions.has(data.action) ? data.action : undefined,
      turn: integer(data.turn),
      durationMs: integer(data.durationMs),
      callId: id(data.callId),
      name,
      actor: data.actor === 'runtime' ? 'runtime' : undefined,
      output: receipt(data.output, repository, privateRun, name),
    },
  };
}

export function studioRun(run, repository, privateRun = false) {
  if (!run) return null;
  return {
    id: id(run.id),
    goal: privateRun ? run.goal : 'Build a verified quick reference from the Fly Sprites SDK.',
    status: nodeStatuses.has(run.status) ? run.status : 'queued',
    startedAt: iso(run.startedAt),
    finishedAt: iso(run.finishedAt),
    provider: typeof run.provider === 'string' && safeLabel.test(run.provider) ? run.provider : 'Configured model',
    nodes: run.nodes.map((node) => studioNode(node, privateRun)),
    events: run.events.map((event, index) => studioEvent(event, index + 1, repository, privateRun)),
    result: privateRun ? run.result : run.status === 'completed'
      ? { summary: 'The run completed. Evidence and tool outcomes are in the activity log.' } : null,
    ...(privateRun && { error: run.error, attachments: run.attachments ?? [] }),
    artifacts: privateRun ? (run.artifacts ?? []) : [],
  };
}

export function createStudioFeed(snapshot) {
  const clients = new Map();
  const featuredScope = Symbol('featured');
  function send(res, kind, value, cursor) {
    if (res.destroyed || res.writableEnded) return;
    const frame = (cursor ? 'id: ' + cursor + '\n' : '') + 'event: ' + kind + '\ndata: ' + JSON.stringify(value) + '\n\n';
    if (!res.write(frame) && res.writableLength > 256 * 1024) res.destroy();
  }
  function activityFor(client, runId, event) {
    send(client, 'activity', { runId, event }, runId + ':' + event.sequence);
  }
  return {
    open(req, res, headers, run = null, featured = false) {
      if (clients.size >= 32) {
        res.writeHead(503, { ...headers, 'retry-after': '10' });
        return res.end('The live feed is full. Try the run snapshot.');
      }
      const state = snapshot(run, featured);
      res.writeHead(200, { ...headers, 'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-store, no-transform', 'x-accel-buffering': 'no' });
      res.flushHeaders();
      res.write('retry: 6000\n\n');
      clients.set(res, run?.id ?? (featured ? featuredScope : null));
      const heartbeat = setInterval(() => res.write(': keepalive\n\n'), 12_000);
      const lifetime = setTimeout(() => res.end(), state.current?.status === 'running' ? 55_000 : 18_000);
      res.once('close', () => {
        clients.delete(res);
        clearInterval(heartbeat);
        clearTimeout(lifetime);
      });
      send(res, 'snapshot', state);
      const cursor = String(req.headers['last-event-id'] ?? '').match(/^([0-9a-f-]{36}):(\d{1,8})$/i);
      if (cursor && cursor[1] === state.current?.id) {
        for (const event of state.current.events) {
          if (event.sequence > Number(cursor[2])) activityFor(res, cursor[1], event);
        }
      }
    },
    activity(runId, event, privateRun = false) {
      const scope = privateRun ? runId : featuredScope;
      for (const [client, clientScope] of clients) {
        if (clientScope === scope) activityFor(client, runId, event);
      }
    },
    refresh(run = null) {
      const scope = run?.id ?? featuredScope;
      let state;
      for (const [client, clientScope] of clients) {
        if (clientScope === scope) {
          state ??= snapshot(run, !run);
          send(client, 'snapshot', state);
        }
      }
    },
  };
}
