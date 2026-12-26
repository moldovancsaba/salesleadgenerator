import { describe, expect, it } from 'vitest';
import { parseVcardToContactListRows } from '../../lib/vcard';

describe('parseVcardToContactListRows (issue 405)', () => {
  it('parses vCard 3.0 and 4.0 records with folded lines, escaped text, and multiple emails', () => {
    const vcf = [
      'BEGIN:VCARD',
      'VERSION:3.0',
      'FN:Jane Doe',
      'N:Doe;Jane;;;',
      'ORG:Acme Sports\\, Ltd;Commercial',
      'TITLE:Head of',
      ' Partnerships',
      'EMAIL;TYPE=WORK,PREF:jane@acme-sports.example',
      'EMAIL;TYPE=HOME:jane.personal@example.org',
      'TEL;TYPE=CELL:+1 415 555 0101',
      'item1.URL:https://www.linkedin.com/in/janedoe',
      'URL:https://acme-sports.example',
      'ADR;TYPE=WORK:;;1 Main St;Austin;TX;78701;US',
      'NOTE:Met at summit',
      'END:VCARD',
      'BEGIN:VCARD',
      'VERSION:4.0',
      'FN:Mark Lee',
      'EMAIL:mark@beta.example',
      'ORG:Beta Club',
      'END:VCARD',
    ].join('\r\n');

    const rows = parseVcardToContactListRows(vcf);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      rowIndex: 0,
      name: 'Jane Doe',
      firstName: 'Jane',
      lastName: 'Doe',
      company: 'Acme Sports, Ltd',
      department: 'Commercial',
      title: 'Head ofPartnerships',
      email: 'jane@acme-sports.example',
      secondaryEmail: 'jane.personal@example.org',
      phone: '+1 415 555 0101',
      linkedin: 'https://www.linkedin.com/in/janedoe',
      companyWebsite: 'https://acme-sports.example',
      country: 'US',
      notes: 'Met at summit',
    });
    expect(rows[1]).toMatchObject({
      rowIndex: 1,
      name: 'Mark Lee',
      email: 'mark@beta.example',
      company: 'Beta Club',
    });
  });
});
