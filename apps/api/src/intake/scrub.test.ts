import { describe, expect, it } from 'vitest';
import { scrubPersonalData } from './scrub.js';

describe('personal-data scrubber', () => {
  it.each([
    ['Mobile 9810011101.', 'Mobile [PHONE].', ['PHONE']],
    ['Call +91 98100 11101 now', 'Call [PHONE] now', ['PHONE']],
    ['My number is 98100-11101', 'My number is [PHONE]', ['PHONE']],
    ['अनुरोध 9876543210 पर कॉल करें', 'अनुरोध [PHONE] पर कॉल करें', ['PHONE']],
    ['Aadhaar 2345-6789-0123', 'Aadhaar [AADHAAR]', ['AADHAAR']],
    ['PAN ABCDE1234F', 'PAN [PAN]', ['PAN']],
    ['mail me at a.b@example.co.in', 'mail me at [EMAIL]', ['EMAIL']]
  ])('masks %s', (input, out, found) => {
    expect(scrubPersonalData(input)).toEqual({ scrubbed: out, found });
  });

  it.each([
    'Paid 5000 rupees on 12-03-2024, receipt NP-SUB_A-000123',
    'Pin code 201301, house 1234',
    'Office landline 0120-2345678',
    'ID 123456789012' // starts with 1: not a valid Aadhaar
  ])('leaves ordinary numbers alone: %s', (input) => {
    expect(scrubPersonalData(input)).toEqual({ scrubbed: input, found: [] });
  });
});
