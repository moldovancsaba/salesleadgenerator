'use client';

import { useRouter } from 'next/navigation';
import { UserSettingsModal } from '@/app/components/UserSettingsModal';

export function AccountClient({ brand }: { brand: string }) {
  const router = useRouter();
  return <UserSettingsModal opened onClose={() => router.push(`/today/${brand}`)} brand={brand} variant="page" />;
}
