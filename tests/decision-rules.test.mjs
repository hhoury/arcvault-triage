// Unit tests of the decision rules: the pure functions in the workflow's "Decide Route" Code node,
// and the policy in its "Config" node. Both load from the committed workflow export, the single
// source of truth, so these tests make no model calls and need no running n8n.
//
// Usage: node --test tests/decision-rules.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';

const WORKFLOW_FILE = new URL('../workflows/arcvault-triage.json', import.meta.url);

// Evaluates the code between a node's "// ===== <name>…" and "// ===== end of <name> =====" markers,
// and returns the named bindings it declares.
function loadRegion(nodeName, regionName, bindings) {
  const workflow = JSON.parse(readFileSync(WORKFLOW_FILE, 'utf8'));
  const node = workflow.nodes.find((candidate) => candidate.name === nodeName);
  assert.ok(node, `the workflow has no node named "${nodeName}"`);
  const code = node.parameters.jsCode;
  const start = code.indexOf(`// ===== ${regionName}`);
  const end = code.indexOf(`// ===== end of ${regionName} =====`);
  assert.ok(start !== -1 && end > start, `"${nodeName}" has no marked "${regionName}" region`);
  return new Function(`${code.slice(start, end)}\nreturn { ${bindings.join(', ')} };`)();
}

const { CONFIG } = loadRegion('Config', 'Config', ['CONFIG']);
const { tallyVotes, decideRouting, buildEnrichment } = loadRegion('Decide Route', 'Decision rules', [
  'tallyVotes',
  'decideRouting',
  'buildEnrichment',
]);

// Builds Votes from [category, priority] pairs; category 'Unclear' abstains.
function votes(...pairs) {
  return pairs.map(([category, priority], index) => ({
    rationale: `Vote ${index + 1} chose ${category}.`,
    category,
    priority,
  }));
}

function classifyAndRoute(voteList) {
  const classification = tallyVotes(voteList, CONFIG);
  return { classification, routing: decideRouting({ classification }, CONFIG) };
}

describe('Votes that agree', () => {
  test('five of five agreeing give Confidence 1 and route to the Proposed Queue', () => {
    const { classification, routing } = classifyAndRoute(
      votes(['Bug Report', 'High'], ['Bug Report', 'High'], ['Bug Report', 'High'], ['Bug Report', 'Medium'], ['Bug Report', 'High']),
    );
    assert.equal(classification.category, 'Bug Report');
    assert.equal(classification.confidence, 1);
    assert.equal(classification.priority, 'High');
    assert.equal(classification.rationale, 'Vote 1 chose Bug Report.');
    assert.deepEqual(classification.votes, {
      'Incident/Outage': 0,
      'Bug Report': 5,
      'Billing Issue': 0,
      'Technical Question': 0,
      'Feature Request': 0,
      Unclear: 0,
    });
    assert.deepEqual(routing, {
      proposed_queue: 'Engineering',
      queue: 'Engineering',
      escalated: false,
      escalation_reasons: [],
    });
  });

  test('four of five agreeing give Confidence 0.8, which is not escalated', () => {
    const { classification, routing } = classifyAndRoute(
      votes(['Technical Question', 'Low'], ['Feature Request', 'Low'], ['Technical Question', 'Low'], ['Technical Question', 'Low'], ['Technical Question', 'Low']),
    );
    assert.equal(classification.category, 'Technical Question');
    assert.equal(classification.confidence, 0.8);
    assert.equal(classification.rationale, 'Vote 1 chose Technical Question.');
    assert.equal(classification.votes['Feature Request'], 1);
    assert.equal(routing.queue, 'Support');
    assert.equal(routing.escalated, false);
  });

  test('three of five agreeing give Confidence 0.6, which escalates and keeps the Proposed Queue', () => {
    const { classification, routing } = classifyAndRoute(
      votes(['Feature Request', 'Low'], ['Billing Issue', 'Medium'], ['Billing Issue', 'Medium'], ['Feature Request', 'Low'], ['Billing Issue', 'Medium']),
    );
    assert.equal(classification.category, 'Billing Issue');
    assert.equal(classification.confidence, 0.6);
    assert.equal(classification.rationale, 'Vote 2 chose Billing Issue.');
    assert.equal(routing.proposed_queue, 'Billing');
    assert.equal(routing.queue, 'Escalation');
    assert.equal(routing.escalated, true);
    assert.deepEqual(
      routing.escalation_reasons.map((reason) => reason.code),
      ['low_confidence'],
    );
    assert.match(routing.escalation_reasons[0].detail, /0\.60.*0\.70/);
  });

  test('a tie goes to the more serious Category', () => {
    const { classification, routing } = classifyAndRoute(
      votes(['Billing Issue', 'Medium'], ['Billing Issue', 'Medium'], ['Bug Report', 'Medium'], ['Feature Request', 'Low'], ['Bug Report', 'High']),
    );
    assert.equal(classification.category, 'Bug Report');
    assert.equal(classification.confidence, 0.4);
    assert.equal(classification.rationale, 'Vote 3 chose Bug Report.');
    assert.equal(routing.proposed_queue, 'Engineering');
    assert.equal(routing.queue, 'Escalation');
  });

  test('Confidence of exactly 0.70 (7 of 10 Votes) is not escalated', () => {
    const { classification, routing } = classifyAndRoute([
      ...votes(...Array.from({ length: 7 }, () => ['Feature Request', 'Low'])),
      ...votes(['Technical Question', 'Low'], ['Unclear', 'Low'], ['Technical Question', 'Low']),
    ]);
    assert.equal(classification.confidence, 0.7);
    assert.equal(routing.queue, 'Product');
    assert.equal(routing.escalated, false);
  });
});

describe('Unclear Votes', () => {
  test('count against Confidence but never win a Category', () => {
    const { classification, routing } = classifyAndRoute(
      votes(['Unclear', 'Medium'], ['Bug Report', 'Medium'], ['Unclear', 'Medium'], ['Bug Report', 'Medium'], ['Unclear', 'Low']),
    );
    assert.equal(classification.category, 'Bug Report');
    assert.equal(classification.confidence, 0.4);
    assert.equal(classification.votes.Unclear, 3);
    assert.equal(classification.rationale, 'Vote 2 chose Bug Report.');
    assert.equal(routing.proposed_queue, 'Engineering');
    assert.equal(routing.queue, 'Escalation');
    assert.deepEqual(
      routing.escalation_reasons.map((reason) => reason.code),
      ['low_confidence'],
    );
  });

  test('when every Vote is Unclear there is no Category, no Proposed Queue and Confidence 0', () => {
    const { classification, routing } = classifyAndRoute(
      votes(['Unclear', 'Low'], ['Unclear', 'Medium'], ['Unclear', 'Medium'], ['Unclear', 'Low'], ['Unclear', 'Medium']),
    );
    assert.equal(classification.category, null);
    assert.equal(classification.confidence, 0);
    assert.equal(classification.priority, 'Medium', 'Priority is the majority among all Votes');
    assert.equal(classification.votes.Unclear, 5);
    assert.equal(classification.rationale, 'Vote 1 chose Unclear.');
    assert.equal(routing.proposed_queue, null);
    assert.equal(routing.queue, 'Escalation');
    assert.equal(routing.escalated, true);
    assert.deepEqual(
      routing.escalation_reasons.map((reason) => reason.code),
      ['low_confidence'],
    );
    assert.match(routing.escalation_reasons[0].detail, /every Vote was Unclear/i);
  });
});

describe('Priority', () => {
  test('is the majority among the winning Category\'s Votes', () => {
    const { classification } = classifyAndRoute(
      votes(['Bug Report', 'Low'], ['Bug Report', 'Medium'], ['Bug Report', 'Medium'], ['Feature Request', 'Low'], ['Feature Request', 'Low']),
    );
    assert.equal(classification.category, 'Bug Report');
    assert.equal(classification.priority, 'Medium');
  });

  test('a tie goes to the higher Priority', () => {
    const { classification } = classifyAndRoute(
      votes(['Billing Issue', 'Medium'], ['Billing Issue', 'Low'], ['Billing Issue', 'High'], ['Billing Issue', 'High'], ['Billing Issue', 'Medium']),
    );
    assert.equal(classification.priority, 'High');
  });
});

// An Enrich answer that states nothing; each test overrides only the facts it is about.
function extraction(overrides = {}) {
  return {
    core_issue: 'The Customer reports a problem.',
    affected_area: null,
    identifiers: [],
    urgency: { evidence: [], level: 'none' },
    billing: { charged: null, agreed: null, currency: null },
    security_concern: { evidence: [], suspected: false },
    categories: [],
    ...overrides,
  };
}

function disputedAmount(charged, agreed) {
  return buildEnrichment(extraction({ billing: { charged, agreed, currency: '$' } }), 'Billing Issue', CONFIG).billing
    .disputed_amount;
}

describe('Disputed Amount', () => {
  test('is the charged figure minus the agreed figure when both are given', () => {
    assert.equal(disputedAmount(1240, 980), 260);
  });

  test('is the charged figure itself when it is the only figure given', () => {
    assert.equal(disputedAmount(4800, null), 4800);
  });

  test('is none when only the agreed figure is given', () => {
    assert.equal(disputedAmount(null, 980), null);
  });

  test('is none when neither figure is given', () => {
    assert.equal(disputedAmount(null, null), null);
  });

  test('is none when the charge is at or below the agreed amount', () => {
    assert.equal(disputedAmount(980, 980), null);
    assert.equal(disputedAmount(900, 980), null);
  });

  test('is exact to the cent', () => {
    assert.equal(disputedAmount(1240.1, 980.05), 260.05);
  });
});

describe('Secondary Intents', () => {
  test('are the other Categories the Request contains, never the winning Category', () => {
    const enrichment = buildEnrichment(
      extraction({ categories: ['Incident/Outage', 'Billing Issue'] }),
      'Incident/Outage',
      CONFIG,
    );
    assert.deepEqual(enrichment.secondary_intents, ['Billing Issue']);
  });

  test('are listed once each, most serious first', () => {
    const enrichment = buildEnrichment(
      extraction({ categories: ['Feature Request', 'Billing Issue', 'Feature Request', 'Bug Report'] }),
      'Technical Question',
      CONFIG,
    );
    assert.deepEqual(enrichment.secondary_intents, ['Bug Report', 'Billing Issue', 'Feature Request']);
  });

  test('are every Category the Request contains when there is no winning Category', () => {
    const enrichment = buildEnrichment(extraction({ categories: ['Billing Issue'] }), null, CONFIG);
    assert.deepEqual(enrichment.secondary_intents, ['Billing Issue']);
  });
});

describe('Enrichment', () => {
  test('carries every extracted fact into the Triage Record, with the computed Disputed Amount', () => {
    const enrichment = buildEnrichment(
      extraction({
        core_issue: 'Invoice INV-77 charges more than the contract rate.',
        affected_area: 'invoicing',
        identifiers: [{ type: 'invoice', value: 'INV-77' }],
        urgency: { evidence: ['before Monday'], level: 'soon' },
        billing: { charged: 1500, agreed: 1000, currency: '€' },
        security_concern: { evidence: [], suspected: false },
        categories: ['Billing Issue', 'Feature Request'],
      }),
      'Billing Issue',
      CONFIG,
    );
    assert.deepEqual(enrichment, {
      core_issue: 'Invoice INV-77 charges more than the contract rate.',
      affected_area: 'invoicing',
      identifiers: [{ type: 'invoice', value: 'INV-77' }],
      urgency: { level: 'soon', evidence: ['before Monday'] },
      billing: { charged: 1500, agreed: 1000, currency: '€', disputed_amount: 500 },
      security_concern: { suspected: false, evidence: [] },
      secondary_intents: ['Feature Request'],
    });
  });
});
