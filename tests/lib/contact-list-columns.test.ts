import { describe, expect, it } from 'vitest';
import {
  autoMapContactListColumns,
  mapParsedRowsToContactListRows,
} from '../../lib/contact-list-columns';

describe('contact-list-columns (issue 402)', () => {
  it('auto-maps Apollo / HubSpot / Google headers without reusing one column twice', () => {
    const headers = [
      'First Name',
      'Last Name',
      'Email',
      'Work Direct Phone',
      'Person Linkedin Url',
      'Company',
      'Website',
      'Company Linkedin Url',
      'Title',
      'Country',
    ];
    const mapping = autoMapContactListColumns(headers);
    expect(mapping).toMatchObject({
      firstName: 'First Name',
      lastName: 'Last Name',
      email: 'Email',
      phone: 'Work Direct Phone',
      linkedin: 'Person Linkedin Url',
      company: 'Company',
      companyWebsite: 'Website',
      companyLinkedin: 'Company Linkedin Url',
      title: 'Title',
      country: 'Country',
    });

    const mapped = mapParsedRowsToContactListRows(
      headers,
      [['Jane', 'Doe', 'jane@acme.org', '+14155550101', 'https://linkedin.com/in/janedoe', 'Acme', 'https://acme.org', '', 'VP', 'US']],
      mapping
    );
    expect(mapped).toHaveLength(1);
    expect(mapped[0]).toMatchObject({
      rowIndex: 0,
      firstName: 'Jane',
      lastName: 'Doe',
      email: 'jane@acme.org',
      company: 'Acme',
    });
  });
});
