import { artifactType } from './run-files.mjs';

const filename = String.raw`([a-z0-9][a-z0-9._-]{0,61}\.[a-z0-9]{1,6})\b`;
const quote = '[`"\'“‘]?';
const direct = String.raw`(?:(?:both|all|each|every|the|following|[1-8]|one|two|three|four|five|six|seven|eight)\s+)*(?:(?:output |generated |requested )?(?:files|artifacts|documents|exports|outputs)\s*:\s*)?`;
const description = String.raw`(?:(?![.!?]\s)[^!?;\n]){0,150}?\b(?:as|to|named|called)\s+`;
const outputs = new RegExp(String.raw`\b(?:save|export|write|create|generate|render|make)\s+(?:${direct}|${description})${quote}${filename}`, 'gi');
const continuation = new RegExp(String.raw`^[\x60"'”’]?\s*(?:,\s*(?:and\s+)?|and\s+)${quote}${filename}`, 'i');
const verifyAll = /\b(?:all|both|each|every)(?:\s+(?:of|the|generated|output|requested))*\s+(?:files|artifacts|documents|exports|outputs)\b/i;
const quoted = /`[^`\r\n]+`|"[^"\r\n]+"|“[^”\r\n]+”|(?<![\p{L}\p{N}])'[^'\r\n]+'|‘[^’\r\n]+’/gu;
const condition = /\b(?:contain(?:s)?|include(?:s)?|has|have)\s+/i;
const clauseBreak = /(?<=[.!?])\s+|[\n;]/;

function splitOutsideQuotes(input, separator) {
  const pattern = new RegExp(quoted.source + '|(' + separator.source + ')', 'giu');
  const parts = [];
  let start = 0;
  for (const match of input.matchAll(pattern)) {
    if (!match[1]) continue;
    parts.push(input.slice(start, match.index));
    start = match.index + match[0].length;
  }
  return [...parts, input.slice(start)];
}

export function prohibitsTools(goal) {
  const directive = /^(?:no (?:files or other )?tools|(?:do not|don['’]t|never) (?:use|call) (?:any )?tools|(?:work|answer) (?:directly )?without (?:using )?(?:any )?tools(?: or delegation)?)\s*[.!?]?$/iu;
  return splitOutsideQuotes(goal, clauseBreak).some(clause => directive.test(clause.trim()));
}

export function prohibitsDelegation(goal) {
  const directive = /^(?:(?:no|without) delegation|(?:do not|don['’]t|never) delegate|(?:work|answer) directly|(?:work|answer|respond|read|complete)\b[^!?]*\b(?:directly without delegat(?:ion|ing)|without tools or delegation|without using any tools or delegation))\s*[.!?]?$/iu;
  return splitOutsideQuotes(goal, clauseBreak).some(clause => directive.test(clause.trim()));
}

export function requestedOutputs(goal) {
  const names = new Set();
  const literals = [...goal.matchAll(quoted)];
  for (const match of goal.matchAll(outputs)) {
    if (!artifactType(match[1])) continue;
    if (literals.some(literal => match.index > literal.index && match.index < literal.index + literal[0].length)) continue;
    if (/\b(?:do\s+not|don['’]t|never|avoid|without)\s*$/i.test(goal.slice(0, match.index))) continue;
    names.add(match[1]);
    let after = goal.slice(match.index + match[0].length);
    let next;
    while ((next = after.match(continuation)) && artifactType(next[1])) {
      names.add(next[1]);
      after = after.slice(next[0].length);
    }
  }

  const files = [...names].slice(0, 8).map(name => ({ name, verify: false }));
  const clauses = splitOutsideQuotes(goal, clauseBreak);
  const checks = clauses.flatMap(clause => splitOutsideQuotes(clause,
    /(?<!do not )(?<!don't )(?<!don’t )(?<!never )\b(?:verify|check|confirm)\s+/).slice(1));
  for (const check of checks) {
    const expected = check.match(condition);
    const subject = expected ? check.slice(0, expected.index) : check;
    const named = new Set([...subject.matchAll(new RegExp(filename, 'gi'))]
      .map(match => match[1].toLowerCase()).filter(artifactType));
    const applies = verifyAll.test(subject) ? files : files.filter(file => named.has(file.name.toLowerCase()));
    if (!applies.length && files.length && !named.size && (expected || /\b(?:file|artifact)\b/i.test(subject))) {
      applies.push(files[0]);
    }
    const negative = /\b(?:not|never|without|doesn['’]t|don['’]t)(?:\s+to)?$/i.test(subject.trimEnd());
    const requiredText = !expected || negative ? [] : [...check.slice(expected.index + expected[0].length).matchAll(quoted)]
      .map(([literal]) => literal.slice(1, -1)).filter(value => value.trim() && value.length <= 300);
    for (const file of applies) {
      file.verify = true;
      if (requiredText.length) file.requiredText = [...new Set([...(file.requiredText ?? []), ...requiredText])];
    }
  }
  return files;
}
