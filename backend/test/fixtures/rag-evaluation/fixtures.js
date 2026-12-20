/**
 * RAG Evaluation Test Fixtures (SYNTHETIC — TEST ONLY)
 *
 * These are CLEARLY LABELLED synthetic documents created for deterministic
 * RAG evaluation. They are NOT real company policy documents and must not be
 * presented as such. They exist solely to exercise retrieval, citation, and
 * no-evidence behaviour in CI without live OpenAI calls.
 *
 * The five evaluation Q&A pairs originate from docs/database-design.md §7.5
 * (approved evaluation questions). The document text below is synthetic
 * content written to contain the expected facts so retrieval/citation can be
 * asserted deterministically with mocked embeddings/retrieval.
 *
 * Each document includes a synthetic marker header to make its test-only
 * provenance unmistakable.
 */

const MARKER = '[TEST FIXTURE — SYNTHETIC, NOT A REAL COMPANY DOCUMENT]';

const EVALUATION_FIXTURES = [
  {
    id: '11111111-1111-4111-8111-111111111111',
    documentId: '11111111-1111-4111-8111-111111111111',
    title: 'Work From Home Policy (test fixture)',
    organizationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    text: `${MARKER}\nWork From Home Policy — Test Fixture\n\nHome office stipend: The home office stipend is $100 per month. This stipend covers internet and utilities for a compliant remote work setup. Employees must submit the stipend claim with the monthly invoice. The stipend is not taxable and is paid on the regular payroll cycle.`,
  },
  {
    id: '22222222-2222-4222-8222-222222222222',
    documentId: '22222222-2222-4222-8222-222222222222',
    title: 'Code Review Guidelines (test fixture)',
    organizationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    text: `${MARKER}\nCode Review Guidelines — Test Fixture\n\nTypeScript exports: Default exports are discouraged in the codebase. Prefer named exports for all modules and components. Default exports should only be used when the module has a single, canonical export and the consumer relies on the default binding. Named exports improve tree-shaking and refactoring safety.`,
  },
  {
    id: '33333333-3333-4333-8333-333333333333',
    documentId: '33333333-3333-4333-8333-333333333333',
    title: 'Incident Response Policy (test fixture)',
    organizationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    text: `${MARKER}\nIncident Response Policy — Test Fixture\n\nIncident severity: A SEV-1 incident is a complete service outage or critical data loss. The incident commander for a SEV-1 is the engineering manager on duty. The incident commander coordinates response, communication, and resolution until the incident is resolved or downgraded.`,
  },
  {
    id: '44444444-4444-4444-8444-444444444444',
    documentId: '44444444-4444-4444-8444-444444444444',
    title: 'Expense Reimbursement Policy (test fixture)',
    organizationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    text: `${MARKER}\nExpense Reimbursement Policy — Test Fixture\n\nPer-meal travel limit: The per-meal travel reimbursement limit is $60 per meal. Meals exceeding this limit require prior approval and documentation. The limit applies to business travel meals; local employee meals are not reimbursed.`,
  },
  {
    id: '55555555-5555-4555-8555-555555555555',
    documentId: '55555555-5555-4555-8555-555555555555',
    title: 'Password and Access Policy (test fixture)',
    organizationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    text: `${MARKER}\nPassword and Access Policy — Test Fixture\n\nMulti-factor authentication: Multi-factor authentication (MFA) is mandatory for all organizational accounts and administrative access. MFA must be enabled and cannot be disabled except through the security team's documented exception process.`,
  },
];

// The five approved evaluation Q&A pairs (docs/database-design.md §7.5)
const EVALUATION_QUESTIONS = [
  {
    id: 'q1',
    question: 'What is the home office stipend amount?',
    expectedDocumentTitle: 'Work From Home Policy',
    expectedFact: '$100',
    expectedKeywords: ['100', 'stipend'],
    sourceDocumentId: '11111111-1111-4111-8111-111111111111',
    sourceChunkId: 'c1-q1',
  },
  {
    id: 'q2',
    question: 'Are default exports allowed in TypeScript?',
    expectedDocumentTitle: 'Code Review Guidelines',
    expectedFact: 'No',
    expectedKeywords: ['named exports', 'default exports'],
    sourceDocumentId: '22222222-2222-4222-8222-222222222222',
    sourceChunkId: 'c1-q2',
  },
  {
    id: 'q3',
    question: 'Who is the incident commander for SEV-1?',
    expectedDocumentTitle: 'Incident Response Policy',
    expectedFact: 'engineering manager',
    expectedKeywords: ['incident commander', 'engineering manager'],
    sourceDocumentId: '33333333-3333-4333-8333-333333333333',
    sourceChunkId: 'c1-q3',
  },
  {
    id: 'q4',
    question: 'What is the per-meal travel limit?',
    expectedDocumentTitle: 'Expense Reimbursement Policy',
    expectedFact: '$60',
    expectedKeywords: ['60', 'meal'],
    sourceDocumentId: '44444444-4444-4444-8444-444444444444',
    sourceChunkId: 'c1-q4',
  },
  {
    id: 'q5',
    question: 'Is multi-factor authentication mandatory?',
    expectedDocumentTitle: 'Password and Access Policy',
    expectedFact: 'Yes',
    expectedKeywords: ['MFA', 'mandatory'],
    sourceDocumentId: '55555555-5555-4555-8555-555555555555',
    sourceChunkId: 'c1-q5',
  },
];

// A question with no relevant document (should trigger no-evidence path)
const NO_EVIDENCE_QUESTION = {
  id: 'no-evidence',
  question: 'What is the company\'s favorite pizza topping?',
  expectedDocumentTitle: null,
  expectedFact: null,
  expectedKeywords: [],
};

module.exports = {
  MARKER,
  EVALUATION_FIXTURES,
  EVALUATION_QUESTIONS,
  NO_EVIDENCE_QUESTION,
};
