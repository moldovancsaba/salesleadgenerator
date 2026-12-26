'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  Box,
  Button,
  FileInput,
  Group,
  Loader,
  Paper,
  Progress,
  Select,
  SimpleGrid,
  Stack,
  Table,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { InlineAlert, StatusBadge } from '@sovereignsquad/gds-core/client';
import {
  IconArrowLeft,
  IconArrowRight,
  IconTrash,
  IconUpload,
} from '@tabler/icons-react';
import { showNotification } from '@mantine/notifications';
import type { Brand } from '@/app/lib/brand';
import { detectCrmPreset, parseCsvOrTsv } from '@/lib/crm-lead-exchange';
import { parseVcardToContactListRows } from '@/lib/vcard';
import {
  autoMapContactListColumns,
  CONTACT_LIST_TARGET_FIELDS,
  mapParsedRowsToContactListRows,
  type ContactListTargetField,
} from '@/lib/contact-list-columns';
import type { RawContactListRow } from '@/lib/contact-list-match';

type ContactListItem = {
  _id: string;
  name: string;
  sourceType: string;
  status: 'staging' | 'ready' | 'applied' | 'reverted';
  rowCount: number;
  createdBy: string;
  createdAt: string;
  appliedAt?: string;
  revertedAt?: string;
};

type Props = {
  brand: Brand;
  label: string;
};

const CHUNK_SIZE = 500;

function statusTone(status: ContactListItem['status']): 'neutral' | 'info' | 'success' | 'warning' {
  switch (status) {
    case 'applied':
      return 'success';
    case 'reverted':
      return 'warning';
    case 'ready':
      return 'info';
    default:
      return 'neutral';
  }
}

export function ContactListsClient({ brand, label }: Props) {
  const router = useRouter();
  const [lists, setLists] = useState<ContactListItem[]>([]);
  const [loadingLists, setLoadingLists] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [file, setFile] = useState<File | null>(null);
  const [listName, setListName] = useState('');
  const [headers, setHeaders] = useState<string[]>([]);
  const [rows, setRows] = useState<string[][]>([]);
  const [vcardRows, setVcardRows] = useState<RawContactListRow[] | null>(null);
  const [detectedPreset, setDetectedPreset] = useState<string>('');
  const [mapping, setMapping] = useState<Partial<Record<ContactListTargetField, string>>>({});
  const [staging, setStaging] = useState(false);
  const [progress, setProgress] = useState(0);

  const loadLists = useCallback(async () => {
    setLoadingLists(true);
    setError(null);
    try {
      const res = await fetch(`/api/contact-lists?brand=${encodeURIComponent(brand)}`);
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || 'Failed to load contact lists');
      }
      const data = await res.json();
      setLists(Array.isArray(data.lists) ? data.lists : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load contact lists');
    } finally {
      setLoadingLists(false);
    }
  }, [brand]);

  useEffect(() => {
    void loadLists();
  }, [loadLists]);

  const handleFileChange = async (selected: File | null) => {
    setFile(selected);
    setError(null);
    if (!selected) {
      setHeaders([]);
      setRows([]);
      setVcardRows(null);
      setMapping({});
      setDetectedPreset('');
      return;
    }
    try {
      const text = await selected.text();
      const isVcard = /\.vcf$/i.test(selected.name) || selected.type === 'text/vcard' || /^BEGIN:VCARD/im.test(text);
      if (isVcard) {
        const parsedVcards = parseVcardToContactListRows(text);
        if (parsedVcards.length === 0) {
          setError('No contacts were found in this vCard file.');
          setVcardRows(null);
          return;
        }
        setHeaders([]);
        setRows([]);
        setMapping({});
        setDetectedPreset('vcard');
        setVcardRows(parsedVcards);
        if (!listName.trim()) {
          setListName(selected.name.replace(/\.vcf$/i, ''));
        }
        return;
      }
      setVcardRows(null);
      const parsed = parseCsvOrTsv(text);
      if (parsed.headers.length === 0 || parsed.rows.length === 0) {
        setError('The selected file has no header row or data rows.');
        setHeaders([]);
        setRows([]);
        return;
      }
      setHeaders(parsed.headers);
      setRows(parsed.rows);
      setDetectedPreset(detectCrmPreset(parsed.headers));
      setMapping(autoMapContactListColumns(parsed.headers));
      if (!listName.trim()) {
        setListName(selected.name.replace(/\.(csv|tsv|txt)$/i, ''));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to read file');
    }
  };

  const handleStage = async () => {
    const isVcard = Array.isArray(vcardRows) && vcardRows.length > 0;
    if (!isVcard && (headers.length === 0 || rows.length === 0)) return;
    const trimmedName = listName.trim() || file?.name || 'Contact List Import';
    const mappedRows = isVcard ? vcardRows! : mapParsedRowsToContactListRows(headers, rows, mapping);
    if (mappedRows.length === 0) {
      setError('Map at least one column with data before staging.');
      return;
    }
    setStaging(true);
    setProgress(5);
    setError(null);
    try {
      const sourceType = isVcard
        ? 'vcard'
        : file?.name.toLowerCase().endsWith('.tsv')
        ? 'tsv'
        : 'csv';
      const createRes = await fetch('/api/contact-lists', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          brand,
          name: trimmedName,
          sourceType,
          columnMapping: isVcard ? undefined : mapping,
        }),
      });
      if (!createRes.ok) {
        const data = await createRes.json().catch(() => ({}));
        throw new Error(data.error || 'Failed to create contact list');
      }
      const { list } = await createRes.json();

      const totalChunks = Math.ceil(mappedRows.length / CHUNK_SIZE);
      for (let i = 0; i < totalChunks; i += 1) {
        const chunk = mappedRows.slice(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE);
        const res = await fetch(`/api/contact-lists/${list._id}/rows`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ brand, rows: chunk }),
        });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          throw new Error(data.error || 'Failed to upload contact list rows');
        }
        setProgress(Math.round(((i + 1) / totalChunks) * 100));
      }

      showNotification({
        title: 'List staged',
        message: `${mappedRows.length} rows ready for preview and match review.`,
        color: 'teal',
      });
      router.push(`/contacts/${encodeURIComponent(brand)}/lists/${encodeURIComponent(list._id)}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to stage contact list');
    } finally {
      setStaging(false);
    }
  };

  const handleImportGoogle = async () => {
    setStaging(true);
    setError(null);
    try {
      const res = await fetch('/api/contact-lists/import-google', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ brand }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Failed to import Google Contacts');
      }
      showNotification({
        title: 'Google Contacts staged',
        message: `${data.rowCount} contacts fetched across ${data.pagesFetched} page(s).`,
        color: 'teal',
      });
      router.push(`/contacts/${encodeURIComponent(brand)}/lists/${encodeURIComponent(data.list._id)}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to import Google Contacts');
    } finally {
      setStaging(false);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      const res = await fetch(`/api/contact-lists/${encodeURIComponent(id)}?brand=${encodeURIComponent(brand)}`, {
        method: 'DELETE',
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || 'Failed to delete contact list');
      }
      showNotification({ title: 'Deleted', message: 'Contact list removed.', color: 'gray' });
      void loadLists();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete contact list');
    }
  };

  const headerOptions = [
    { value: '', label: '— Not mapped —' },
    ...headers.map((h) => ({ value: h, label: h })),
  ];

  const previewRows = rows.slice(0, 3);

  return (
    <Box p="md" maw={1120} mx="auto">
      <Stack gap="lg">
        <Group justify="space-between" align="flex-start" wrap="wrap">
          <div>
            <Button
              component={Link}
              href={`/contacts/${encodeURIComponent(brand)}`}
              variant="subtle"
              size="xs"
              leftSection={<IconArrowLeft size={14} />}
              mb={4}
            >
              Back to {label} Contacts
            </Button>
            <Title order={2}>Contact Lists</Title>
            <Text size="sm" c="dimmed">
              Upload a CSV, TSV, or vCard (.vcf) list — or pull your connected Google Contacts address book — to preview safe updates and discover new fitting leads.
            </Text>
          </div>
          <Button
            variant="light"
            color="indigo"
            size="xs"
            loading={staging}
            onClick={handleImportGoogle}
          >
            Stage Google Contacts
          </Button>
        </Group>

        {error && (
          <InlineAlert severity="error" title="Error" message={error} />
        )}

        <Paper withBorder radius="md" p="md">
          <Stack gap="md">
            <Title order={4}>1. Upload & Map Columns</Title>
            <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
              <FileInput
                label="Contact list file"
                placeholder="Choose CSV, TSV, TXT, or vCard (.vcf) file"
                accept=".csv,.tsv,.txt,.vcf,text/csv,text/tab-separated-values,text/vcard"
                leftSection={<IconUpload size={14} />}
                value={file}
                onChange={handleFileChange}
              />
              <TextInput
                label="Import name"
                placeholder="e.g. Event Attendees Q4"
                value={listName}
                onChange={(e) => setListName(e.currentTarget.value)}
              />
            </SimpleGrid>

            {vcardRows && vcardRows.length > 0 && (
              <>
                <Text size="xs" c="dimmed">
                  Detected {vcardRows.length} vCard contact{vcardRows.length === 1 ? '' : 's'}. Ready to stage and preview matches.
                </Text>
                {staging && <Progress value={progress} size="sm" animated />}
                <Group justify="flex-end">
                  <Button
                    onClick={handleStage}
                    loading={staging}
                    rightSection={<IconArrowRight size={14} />}
                  >
                    Stage & Preview Matches
                  </Button>
                </Group>
              </>
            )}

            {headers.length > 0 && (
              <>
                <Group justify="space-between" wrap="wrap">
                  <Text size="xs" c="dimmed">
                    Detected {rows.length} rows and {headers.length} columns
                    {detectedPreset ? ` (preset: ${detectedPreset})` : ''}.
                  </Text>
                </Group>

                <SimpleGrid cols={{ base: 1, sm: 2, md: 3 }} spacing="xs">
                  {CONTACT_LIST_TARGET_FIELDS.map(({ field, label: fieldLabel }) => (
                    <Select
                      key={field}
                      size="xs"
                      label={fieldLabel}
                      data={headerOptions}
                      value={mapping[field] || ''}
                      onChange={(val) =>
                        setMapping((prev) => ({
                          ...prev,
                          [field]: val || undefined,
                        }))
                      }
                      searchable
                      clearable
                    />
                  ))}
                </SimpleGrid>

                {previewRows.length > 0 && (
                  <Box style={{ overflowX: 'auto' }}>
                    <Text size="xs" fw={600} mb={4}>
                      Sample rows (first {previewRows.length})
                    </Text>
                    <Table withTableBorder striped fz="xs">
                      <Table.Thead>
                        <Table.Tr>
                          {headers.slice(0, 6).map((h) => (
                            <Table.Th key={h}>{h}</Table.Th>
                          ))}
                        </Table.Tr>
                      </Table.Thead>
                      <Table.Tbody>
                        {previewRows.map((cells, rIdx) => (
                          <Table.Tr key={rIdx}>
                            {headers.slice(0, 6).map((h, cIdx) => (
                              <Table.Td key={`${rIdx}-${h}`}>{cells[cIdx] || '—'}</Table.Td>
                            ))}
                          </Table.Tr>
                        ))}
                      </Table.Tbody>
                    </Table>
                  </Box>
                )}

                {staging && <Progress value={progress} size="sm" animated />}

                <Group justify="flex-end">
                  <Button
                    onClick={handleStage}
                    loading={staging}
                    rightSection={<IconArrowRight size={14} />}
                  >
                    Stage & Preview Matches
                  </Button>
                </Group>
              </>
            )}
          </Stack>
        </Paper>

        <Paper withBorder radius="md" p="md">
          <Stack gap="sm">
            <Title order={4}>Import History</Title>
            {loadingLists ? (
              <Group gap="xs">
                <Loader size="sm" />
                <Text size="sm" c="dimmed">
                  Loading imports...
                </Text>
              </Group>
            ) : lists.length === 0 ? (
              <Text size="sm" c="dimmed">
                No contact lists uploaded for {label} yet.
              </Text>
            ) : (
              <Box style={{ overflowX: 'auto' }}>
                <Table withTableBorder striped fz="xs">
                  <Table.Thead>
                    <Table.Tr>
                      <Table.Th>Name</Table.Th>
                      <Table.Th>Status</Table.Th>
                      <Table.Th>Rows</Table.Th>
                      <Table.Th>Uploaded</Table.Th>
                      <Table.Th>Actions</Table.Th>
                    </Table.Tr>
                  </Table.Thead>
                  <Table.Tbody>
                    {lists.map((item) => (
                      <Table.Tr key={item._id}>
                        <Table.Td>
                          <Link
                            href={`/contacts/${encodeURIComponent(brand)}/lists/${encodeURIComponent(item._id)}`}
                          >
                            {item.name}
                          </Link>
                        </Table.Td>
                        <Table.Td>
                          <StatusBadge size="xs" status={statusTone(item.status)}>
                            {item.status}
                          </StatusBadge>
                        </Table.Td>
                        <Table.Td>{item.rowCount}</Table.Td>
                        <Table.Td>
                          {item.createdAt ? new Date(item.createdAt).toLocaleString() : '—'}
                        </Table.Td>
                        <Table.Td>
                          <Group gap="xs">
                            <Button
                              component={Link}
                              href={`/contacts/${encodeURIComponent(brand)}/lists/${encodeURIComponent(item._id)}`}
                              size="compact-xs"
                              variant="light"
                            >
                              Open
                            </Button>
                            <Button
                              size="compact-xs"
                              variant="subtle"
                              color="red"
                              leftSection={<IconTrash size={12} />}
                              onClick={() => handleDelete(item._id)}
                            >
                              Delete
                            </Button>
                          </Group>
                        </Table.Td>
                      </Table.Tr>
                    ))}
                  </Table.Tbody>
                </Table>
              </Box>
            )}
          </Stack>
        </Paper>
      </Stack>
    </Box>
  );
}
