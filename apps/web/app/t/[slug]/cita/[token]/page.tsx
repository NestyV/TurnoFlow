import { notFound } from "next/navigation";
import { verifyAppointmentToken } from "@/lib/appointment-token";
import { BookingError, getPublicCatalog, getPublicTenant, loadAppointmentPayload } from "@/lib/booking";
import { ManageFlow } from "./manage-flow";

export const dynamic = "force-dynamic";

export default async function ManageAppointmentPage({
  params,
}: {
  params: Promise<{ slug: string; token: string }>;
}) {
  const { slug, token } = await params;
  const decoded = decodeURIComponent(token);
  const payload = verifyAppointmentToken(decoded);
  if (!payload) notFound();
  try {
    const tenant = await getPublicTenant(slug);
    const catalog = await getPublicCatalog(slug);
    const appointment = await loadAppointmentPayload(payload.tenantId, payload.appointmentId);
    if (appointment.body.slug !== slug) notFound();
    return (
      <main
        className="min-h-dvh overflow-x-hidden px-4 py-6"
        style={{ background: tenant.branding.background, color: tenant.branding.primary }}
      >
        <div className="mx-auto w-full min-w-0 max-w-lg">
          <ManageFlow tenant={tenant} catalog={catalog} appointment={appointment.body} token={decoded} />
        </div>
      </main>
    );
  } catch (error) {
    if (error instanceof BookingError && (error.code === "NOT_FOUND" || error.code === "UNAUTHORIZED")) notFound();
    throw error;
  }
}
