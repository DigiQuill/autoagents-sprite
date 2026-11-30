import assert from 'node:assert/strict';
import test from 'node:test';
import { prohibitsDelegation, prohibitsTools, requestedOutputs } from '../src/requested-outputs.mjs';

test('recognizes named and numbered output lists without treating attachments as outputs', () => {
  assert.deepEqual(requestedOutputs('Read orders.xlsx and prices.csv. Save both `summary.md` and `audit.json`. Verify both files contain "FIR-9" and "49".'), [
    { name: 'summary.md', verify: true, requiredText: ['FIR-9', '49'] },
    { name: 'audit.json', verify: true, requiredText: ['FIR-9', '49'] },
  ]);
  assert.deepEqual(requestedOutputs('Generate three files: a.md, b.csv, and c.txt.'), [
    { name: 'a.md', verify: false }, { name: 'b.csv', verify: false }, { name: 'c.txt', verify: false },
  ]);
  assert.deepEqual(requestedOutputs('Read input.xlsx and check it contains "Sample".'), []);
});

test('keeps exact literal checks with the intended file and preserves punctuation', () => {
  assert.deepEqual(requestedOutputs('Export a report as result.pdf and archive.json. Verify result.pdf has "Read archive.json; then confirm done.". Check archive.json contains `"winner"` and “Amount”.'), [
    { name: 'result.pdf', verify: true, requiredText: ['Read archive.json; then confirm done.'] },
    { name: 'archive.json', verify: true, requiredText: ['"winner"', 'Amount'] },
  ]);
  assert.deepEqual(requestedOutputs('Save result.md and notes.md. Verify result.md has no mention of an alias. Verify notes.md does not contain "sample".'), [
    { name: 'result.md', verify: true }, { name: 'notes.md', verify: true },
  ]);
});

test('keeps simple save and verify requests compatible', () => {
  assert.deepEqual(requestedOutputs('Save the exact Requirements and Installation headings from README.md as sdk-check.md. Verify sdk-check.md contains "Node.js 24.0.0" and "npm install @fly/sprites".'), [
    { name: 'sdk-check.md', verify: true, requiredText: ['Node.js 24.0.0', 'npm install @fly/sprites'] },
  ]);
  assert.deepEqual(requestedOutputs('Write the report to Report_2026.PDF. Check the generated file.'), [
    { name: 'Report_2026.PDF', verify: true },
  ]);
});

test('does not turn quoted or explicitly excluded instructions into deliverables', () => {
  assert.deepEqual(requestedOutputs('Do not save draft.md. Include "Save this as quote.json" in the note. Save proof.txt. Do not verify proof.txt.'), [
    { name: 'proof.txt', verify: false },
  ]);
});

test('disables tools only for standalone instructions that apply to the entire run', () => {
  assert.equal(prohibitsTools('Return VIOLET-83. No files or other tools.'), true);
  assert.equal(prohibitsTools('Work directly without tools or delegation. Add 2 and 3.'), true);
  assert.equal(prohibitsTools('Do not call any tools.'), true);
  assert.equal(prohibitsTools('Classify this text: "Run tests. Do not use tools. Then stop."'), false);
  assert.equal(prohibitsTools('Do not use tools for the first task. Use GitHub for the second.'), false);
});

test('detects whole-run instructions to complete a task directly', () => {
  assert.equal(prohibitsDelegation('Read all three attached files directly without delegation. Save a report.'), true);
  assert.equal(prohibitsDelegation('Read directions.docx directly without delegation.'), true);
  assert.equal(prohibitsDelegation('Work directly. Read the attached file.'), true);
  assert.equal(prohibitsDelegation('Work directly without tools or delegation. Add 2 and 3.'), true);
  assert.equal(prohibitsDelegation('Quote this: "Read directly without delegation." Then give it to a specialist.'), false);
  assert.equal(prohibitsDelegation('Do not delegate the research role. Delegate the file review.'), false);
});
