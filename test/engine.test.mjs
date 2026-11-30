import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { runAgent } from '../src/engine.mjs';

const finished = (summary, artifact) => ({ action: 'finish', summary, artifact });
const delegate = (...assignments) => ({
  action: 'delegate',
  tasks: assignments.map((assignment) => ({ title: assignment, assignment })),
});

test('runs independent specialists concurrently, preserves nested tool evidence and returns one result', async () => {
  let activeSpecialists = 0;
  let peakSpecialists = 0;
  const events = [];
  const settled = await runAgent({
    goal: 'Compare the test repository against an independent project constraint',
    limits: { minCompletedDepth: 2 },
    async complete({ messages, role, signal }) {
      const assignment = messages[1].content;
      if (role === 'coordinator') {
        if (messages.length === 2) return delegate('Inspect repository', 'Check constraint');
        assert.match(messages.at(-1).content, /Connector returned an issue/);
        assert.match(messages.at(-1).content, /Constraint independently confirmed/);
        return finished('Combined verified findings', 'The finished artifact');
      }
      if (messages.length === 2 && assignment !== 'Read one issue') {
        activeSpecialists += 1;
        peakSpecialists = Math.max(peakSpecialists, activeSpecialists);
        await delay(20, null, { signal });
        activeSpecialists -= 1;
      }
      if (assignment === 'Inspect repository') {
        assert.match(messages[0].content, /completed delegation through depth 2/);
        if (messages.length === 2) return delegate('Read one issue');
        assert.match(messages.at(-1).content, /Connector returned an issue/);
        return finished('Connector returned an issue');
      }
      if (assignment === 'Check constraint') return finished('Constraint independently confirmed');
      if (messages.length === 2) return { action: 'tool', name: 'read_issue', input: { number: 4 } };
      assert.match(messages.at(-1).content, /Example issue/);
      return finished('Connector returned an issue');
    },
    tools: {
      read_issue: {
        description: 'Read an issue in the selected repository',
        run(input, { node }) {
          assert.equal(input.number, 4);
          assert.equal(node.depth, 2);
          return { title: 'Example issue', number: 4 };
        },
      },
    },
    onEvent(event) {
      events.push(event);
    },
  });
  assert.equal(peakSpecialists, 2);
  assert.equal(settled.result.artifact, 'The finished artifact');
  assert.equal(settled.nodes.length, 4);
  assert.ok(settled.nodes.every((node) => node.status === 'completed'));
  assert.equal(settled.nodes.find((node) => node.depth === 2).parentId,
    settled.nodes.find((node) => node.title === 'Inspect repository').id);
  const toolFinished = events.find((event) => event.type === 'tool.finished');
  assert.equal(toolFinished.data.output.number, 4);
  assert.deepEqual(events.filter((event) => event.data.callId === toolFinished.data.callId).map(({ type }) => type),
    ['tool.started', 'tool.running', 'tool.finished']);
  for (const turn of events.filter(({ type }) => type === 'model.finished')) {
    const actions = events.filter((event) =>
      event.nodeId === turn.nodeId && event.data.turn === turn.data.turn && event.type.startsWith('model.'));
    assert.deepEqual(actions.map(({ type }) => type), ['model.queued', 'model.started', 'model.finished']);
    assert.ok(turn.data.durationMs >= 0);
  }
  assert.deepEqual(events.map((event) => event.sequence), events.map((_, index) => index + 1));
});

test('requires the requested completed depth before accepting a result', async () => {
  await assert.rejects(runAgent({
    goal: 'Require a completed child',
    limits: { minCompletedDepth: 1, maxTurns: 2 },
    complete({ messages }) {
      if (messages.length > 2) assert.match(messages.at(-1).content, /needs a completed delegation chain/);
      return finished('Attempt to finish without a child');
    },
  }), /turn limit/);
});

test('dispatches trusted root assignments to two real specialists before the model can finish', async () => {
  const tasks = [
    { title: 'Agenda', assignment: 'Design the workshop schedule.' },
    { title: 'Exercises', assignment: 'Design two hands-on exercises.' },
  ];
  const events = [];
  const calls = [];
  let activeSpecialists = 0;
  let peakSpecialists = 0;
  const output = await runAgent({
    goal: 'Combine a workshop schedule and exercises.', requiredRootTasks: tasks,
    async complete({ role, messages, signal }) {
      calls.push(role);
      if (role === 'coordinator') {
        assert.match(messages.at(-1).content, /The schedule includes breaks/);
        assert.match(messages.at(-1).content, /Two exercises include instructions/);
        return finished('Combined the independent workshop pieces.');
      }
      activeSpecialists += 1;
      peakSpecialists = Math.max(peakSpecialists, activeSpecialists);
      await delay(10, null, { signal });
      activeSpecialists -= 1;
      return finished(messages[1].content === tasks[0].assignment
        ? 'The schedule includes breaks.' : 'Two exercises include instructions.');
    },
    onEvent: (event) => events.push(event),
  });
  assert.deepEqual(calls, ['specialist', 'specialist', 'coordinator']);
  assert.equal(peakSpecialists, 2);
  assert.equal(output.result.summary, 'Combined the independent workshop pieces.');
  const [root, ...children] = output.nodes;
  assert.deepEqual(children.map(({ title }) => title), ['Agenda', 'Exercises']);
  assert.ok(children.every((child) => child.parentId === root.id && child.status === 'completed'));
  const dispatch = events.find(({ type }) => type === 'node.delegated');
  assert.equal(dispatch.nodeId, root.id);
  assert.deepEqual(dispatch.data.childIds, children.map(({ id }) => id));
  assert.equal(events.filter(({ type }) => type === 'node.created').length, 3);

  await assert.rejects(runAgent({
    goal: 'Require more work than the scheduler can accept.', requiredRootTasks: tasks,
    limits: { maxNodes: 2 }, complete: () => assert.fail('Model started without sufficient delegation capacity.'),
  }), /Required root tasks exceed/);
});

test('lets the coordinator recover one failed preassigned branch without replaying the successful branch', async () => {
  const tasks = delegate('Review agenda', 'Propose exercises').tasks;
  const output = await runAgent({
    goal: 'Combine an agenda and exercises.', requiredRootTasks: tasks,
    complete({ role, messages, canDelegate }) {
      const assignment = messages[1].content;
      if (role === 'specialist') {
        if (assignment === 'Review agenda') return finished('The agenda has an introduction and a work block.');
        if (assignment === 'Propose exercises') throw new Error('The exercises could not be generated.');
        return finished('The group practices updating one decision record.');
      }
      assert.equal(canDelegate, true);
      assert.match(messages[0].content, /Recover only missing or failed parts/);
      if (messages.length === 3) {
        assert.match(messages.at(-1).content, /The agenda has an introduction/);
        assert.match(messages.at(-1).content, /The exercises could not be generated/);
        return delegate('Propose one brief exercise');
      }
      assert.match(messages.at(-1).content, /practices updating one decision record/);
      return finished('Combined the agenda with the replacement exercise.');
    },
  });
  assert.equal(output.result.summary, 'Combined the agenda with the replacement exercise.');
  assert.deepEqual(output.nodes.slice(1).map(({ title, status }) => [title, status]), [
    ['Review agenda', 'completed'], ['Propose exercises', 'failed'], ['Propose one brief exercise', 'completed'],
  ]);
});

test('accepts a usable finish decision with a blank optional artifact', async () => {
  const settled = await runAgent({
    goal: 'Return the supplied identifier',
    limits: { maxTurns: 1 },
    complete: () => finished('The identifier is VIOLET-83.', '   '),
  });
  assert.deepEqual(settled.result, { summary: 'The identifier is VIOLET-83.' });
});

test('shows the remaining attachment reads and prompts the agent to use acquired evidence', async () => {
  const attachments = [{ id: 'a', name: 'directions.docx' }, { id: 'b', name: 'ledger.xlsx' }];
  let turn = 0;
  const settled = await runAgent({
    goal: 'Read both attached files and summarize them', attachments,
    tools: { read_attachment: { run: ({ id }) => ({ id, text: 'Evidence from ' + id }) } },
    complete({ messages }) {
      turn++;
      if (turn === 1) return { action: 'tool', name: 'read_attachment', input: { id: 'a' } };
      if (turn === 2) {
        assert.match(messages.at(-1).content, /"unread":\[\{"id":"b","name":"ledger.xlsx"\}\]/);
        return { action: 'tool', name: 'read_attachment', input: { id: 'b' } };
      }
      assert.match(messages.at(-1).content, /All attachments have been opened/);
      return finished('Both sources reconciled');
    },
  });
  assert.equal(settled.result.summary, 'Both sources reconciled');
});

test('denies excess delegation and unknown tools without calling them', async () => {
  const decisions = [
    delegate('This child is outside the limit'),
    { action: 'tool', name: 'constructor', input: {} },
    finished('Handled the constraints directly'),
  ];
  const settled = await runAgent({
    goal: 'Respect the work budget',
    limits: { maxDepth: 0 },
    complete({ messages }) {
      if (decisions.length === 2) assert.match(messages.at(-1).content, /delegation capacity/);
      if (decisions.length === 1) assert.match(messages.at(-1).content, /Unknown or unavailable tool/);
      return decisions.shift();
    },
  });
  assert.equal(settled.nodes.length, 1);
  assert.equal(settled.result.summary, 'Handled the constraints directly');
});

test('withholds completion of a requested file until save and verification receipts match', async () => {
  const fileName = 'handoff-checklist.md';
  const sha256 = 'a'.repeat(64);
  const decisions = [
    finished('I saved and verified it'),
    { action: 'tool', name: 'save_artifact', input: { name: fileName } },
    finished('I verified it'),
    { action: 'tool', name: 'verify_artifact', input: { name: fileName, requiredText: ['Owner'] } },
    finished('The tool verified it'),
  ];
  const result = await runAgent({
    goal: 'Write the checklist',
    requestedFile: { name: fileName, verify: true },
    complete({ messages }) {
      if (decisions.length === 4) assert.match(messages.at(-1).content, /No successful save receipt/);
      if (decisions.length === 2) assert.match(messages.at(-1).content, /no successful verification receipt/);
      return decisions.shift();
    },
    tools: {
      save_artifact: { run: () => ({ name: fileName, sha256 }) },
      verify_artifact: { run: () => ({ name: fileName, sha256, passed: true }) },
    },
  });
  assert.equal(result.result.summary, 'The tool verified it');
  assert.equal(decisions.length, 0);
});

test('requires all requested literal checks on the current saved revision', async () => {
  const name = 'readout.md';
  const firstDigest = 'b'.repeat(64);
  const secondDigest = 'c'.repeat(64);
  const save = { action: 'tool', name: 'save_artifact', input: { name } };
  const verify = (...requiredText) => ({
    action: 'tool', name: 'verify_artifact', input: { name, requiredText },
  });
  const decisions = [
    save, verify(), finished('Blank check'),
    verify('Revenue: 420'), save, verify('Account: East'), finished('Stale check'),
    verify('Revenue: 420'), finished('Both current checks passed'),
  ];
  let digest;
  const result = await runAgent({
    goal: 'Create and verify the readout',
    requestedFiles: [{ name, verify: true, requiredText: ['Revenue: 420', 'Account: East'] }],
    limits: { maxTurns: 9 },
    complete({ messages }) {
      if (decisions.length === 6) assert.match(messages.at(-1).content, /Revenue: 420.*Account: East/);
      if (decisions.length === 2) assert.match(messages.at(-1).content, /Revenue: 420/);
      return decisions.shift();
    },
    tools: {
      save_artifact: { run: () => ({
        name, sha256: (digest = digest ? secondDigest : firstDigest),
      }) },
      verify_artifact: { run: () => ({ name, sha256: digest, passed: true }) },
    },
  });
  assert.equal(result.result.summary, 'Both current checks passed');
  assert.equal(decisions.length, 0);
});

test('propagates cancellation and records a terminal coordinator state', async () => {
  const controller = new AbortController();
  const events = [];
  await assert.rejects(runAgent({
    goal: 'Cancel this run',
    signal: controller.signal,
    complete() {
      controller.abort(new Error('Canceled in test'));
      return new Promise(() => {});
    },
    onEvent(event) {
      events.push(event);
    },
  }), /Canceled in test/);
  assert.equal(events.at(-1).data.node.status, 'canceled');
});
