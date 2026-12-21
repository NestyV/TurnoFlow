import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BookingError, getPublicCatalog, getPublicTenant } from "@/lib/booking";
import { BookingFlow } from "./booking-flow";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  try {
    const { slug } = await params;
    const tenant = await getPublicTenant(slug);
    return {
      title: tenant.name,
      description: tenant.publicIntro || `Reservá un turno en ${tenant.name}`,
      openGraph: {
        title: tenant.name,
        description: tenant.publicIntro || `Reservá un turno en ${tenant.name}`,
      },
    };
  } catch {
    return { title: "TurnoFlow" };
  }
}

export default async function PublicBookingPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  try {
    const tenant = await getPublicTenant(slug);
    const catalog = await getPublicCatalog(slug);
    return (
      <main
        className="min-h-dvh overflow-x-hidden px-4 py-6"
        style={{ background: tenant.branding.background, color: tenant.branding.primary }}
      >
        <div className="mx-auto w-full min-w-0 max-w-5xl">
          <header className="mb-6">
            {tenant.branding.logoUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={tenant.branding.logoUrl} alt="" className="mb-4 h-12 w-auto" />
            ) : null}
            <p className="text-sm font-medium uppercase tracking-wide" style={{ color: tenant.branding.accent }}>
              {tenant.publicCta}
            </p>
            <h1 className="mt-2 text-3xl font-semibold tracking-tight">{tenant.name}</h1>
            {tenant.publicIntro ? <p className="mt-3 max-w-2xl text-base leading-relaxed opacity-80">{tenant.publicIntro}</p> : null}
          </header>
          <BookingFlow tenant={tenant} catalog={catalog} />
        </div>
      </main>
    );
  } catch (error) {
    if (error instanceof BookingError && error.code === "NOT_FOUND") notFound();
    throw error;
  }
}
