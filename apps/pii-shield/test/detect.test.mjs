import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detect, applyTokens, spansFromSubstrings, countByType, TOKEN_RE } from '../src/lib/detect.js';

// The exact seeded requests (synthetic data).
const CLIN_1 = 'Hi, this is Marisol Okafor-Lind (DOB 14/03/1987, MRN 00482913). I need to move my cardiology follow-up next Tuesday. You can reach me on (555) 555-0142 or marisol.okafor@example.com. My address is 42 Larkspur Lane, Springfield, IL 62704.';
const CLIN_2 = 'Patient Tobias Wren, date of birth 1979-11-02, medical record number MRN-77120458, says his refill for lisinopril never arrived at 9 Old Mill Road, Dunmore. Insurance member ID HPX-5521-0098. Call back on +1 555 0188.';
const CLIN_4 = 'Rafael Duarte-Quinn (MRN 00611208) was charged twice for a telehealth visit. He paid with card 4111 1111 1111 1111. Phone 07700 900123.';
const FINS_1 = 'Customer Helena Marsh disputes a 249.00 charge on card 5555 5555 5555 4444. Email helena.marsh@example.com, phone (555) 555-0117. SSN on file 987-65-4321.';
const FINS_2 = 'Please change the payout account for Jonas Feld to IBAN DE89 3704 0044 0532 0130 00 (was GB82 WEST 1234 5698 7654 32). Address 17 Kestrel Court, Leeds LS1 4AB.';
const FINS_3 = 'Priyanka Sethi-Moreau, DOB 1990-05-21, account number 12345678 sort code 12-34-56, cannot log in. Reach her at priyanka.sm@example.org.';

const seq = () => {
  const n = {};
  return async (type) => `[${type}_${(n[type] = (n[type] ?? 0) + 1)}]`;
};
const mask = async (t, preset) => (await applyTokens(t, detect(t, preset), seq())).text;

test('healthcare: CLIN-1 masks DOB, MRN, phone, email, address, name', async () => {
  const out = await mask(CLIN_1, 'healthcare');
  for (const v of ['14/03/1987', '00482913', '555-0142', 'marisol.okafor@example.com', '42 Larkspur Lane', 'Marisol Okafor-Lind']) {
    assert.ok(!out.includes(v), `${v} still visible: ${out}`);
  }
  assert.match(out, /DOB \[DOB_1\], MRN \[MRN_1\]/, 'labels kept, values tokenized');
  assert.match(out, /this is \[PATIENT_1\]/);
});

test('healthcare: CLIN-2 masks dashed MRN, ISO DOB, insurance id, international phone', async () => {
  const out = await mask(CLIN_2, 'healthcare');
  for (const v of ['MRN-77120458', '77120458', '1979-11-02', 'HPX-5521-0098', '555 0188', 'Tobias Wren', '9 Old Mill Road']) {
    assert.ok(!out.includes(v), `${v} still visible: ${out}`);
  }
  assert.ok(out.includes('lisinopril'), 'medication is not an identifier');
});

test('card wins over phone and passes Luhn; UK mobile is a phone', async () => {
  const spans = detect(CLIN_4, 'healthcare');
  assert.deepEqual(spans.find((s) => s.value === '4111 1111 1111 1111')?.type, 'CARD');
  assert.equal(spans.find((s) => s.value.includes('07700'))?.type, 'PHONE');
  assert.equal(detect('order 1234 5678 9012 3456', 'finance').filter((s) => s.type === 'CARD').length, 0, 'fails Luhn → not a card');
});

test('finance: card, email, phone, SSN, customer name', async () => {
  const out = await mask(FINS_1, 'finance');
  assert.equal(out, 'Customer [CUSTOMER_1] disputes a 249.00 charge on card [CARD_1]. Email [EMAIL_1], phone [PHONE_1]. SSN on file [SSN_1].');
});

test('finance: both IBANs (mod-97 valid) and a UK address', async () => {
  const out = await mask(FINS_2, 'finance');
  assert.ok(!out.includes('DE89') && !out.includes('GB82'), out);
  assert.match(out, /\[IBAN_1\].*\[IBAN_2\]/);
  assert.ok(!out.includes('17 Kestrel Court'), out);
  assert.equal(detect('IBAN DE89 3704 0044 0532 0130 01', 'finance').filter((s) => s.type === 'IBAN').length, 0, 'bad checksum');
});

test('finance: account number and sort code only in the finance preset', async () => {
  const fin = await mask(FINS_3, 'finance');
  assert.ok(!fin.includes('12345678') && !fin.includes('12-34-56') && !fin.includes('1990-05-21'), fin);
  const hc = detect(FINS_3, 'healthcare').map((s) => s.type);
  assert.ok(!hc.includes('ACCOUNT') && !hc.includes('SORT_CODE'));
});

test('existing tokens are never re-masked; masking twice is a no-op', async () => {
  const once = await mask(FINS_1, 'finance');
  assert.deepEqual(detect(once, 'finance'), []);
});

test('LLM residue: exact substrings only, tokens and short strings ignored', () => {
  const text = 'Spoke with Marisol and her son Diego Okafor about [PHONE_1].';
  const spans = spansFromSubstrings(text, [
    { text: 'Diego Okafor', type: 'CUSTOMER' },
    { text: 'Marisol', type: 'CUSTOMER' },
    { text: '[PHONE_1]', type: 'ID' },
    { text: 'Nobody Here', type: 'CUSTOMER' },
    { text: 'ab', type: 'ID' },
  ]);
  assert.deepEqual(spans.map((s) => s.value), ['Marisol', 'Diego Okafor']);
  TOKEN_RE.lastIndex = 0;
});

test('countByType', () => {
  assert.deepEqual(countByType([{ type: 'PHONE' }, { type: 'PHONE' }, { type: 'EMAIL' }]), { PHONE: 2, EMAIL: 1 });
});

test('UK postcode is part of the address (Bristol BS1 5TR)', async () => {
  const out = await mask('Phone +44 7700 900456, address 5 Quarry Lane, Bristol BS1 5TR.', 'finance');
  assert.equal(out, 'Phone [PHONE_1], address [ADDRESS_1].');
});
