import { redirect, notFound } from 'next/navigation';
import { resolveBrand } from '@/app/lib/brand';
import { getEffectiveInboundFormSlugForBrand } from '@/lib/inbound-form-slug';

export default async function BrandLandingRootPage({
  params,
}: {
  params: Promise<{ brand: string }>;
}) {
  const { brand: brandParam } = await params;
  const brand = await resolveBrand(brandParam);
  if (!brand) notFound();

  if (brand === 'vegas') {
    redirect('/landing/vegas/grand-slam-of-darts');
  }

  const formSlug = await getEffectiveInboundFormSlugForBrand(brand);
  redirect(`/forms/${formSlug}`);
}
