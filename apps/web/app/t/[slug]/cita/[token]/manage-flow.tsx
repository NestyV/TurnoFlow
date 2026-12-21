"use client";

import { DateTime } from "luxon";
import { useEffect, useMemo, useState } from "react";
import { formatPrice, formatWhen, type AppointmentView, type PublicCatalog, type PublicTenant, type Slot } from "../../../booking-types";

export function ManageFlow({
  tenant,
  catalog,
  appointment,
  token,
}: {
  tenant: PublicTenant;
  catalog: PublicCatalog;
  appointment: AppointmentView;
  token: string;
}) {
  const [current, setCurrent] = useState(appointment);
  const [date, setDate] = useState(() => DateTime.now().setZone(catalog.timezone).plus({ days: 1 }).toISODate() ?? "");
  const [slots, setSlots] = useState<Slot[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const days = useMemo(() => {
    const start = DateTime.now().setZone(catalog.timezone).startOf("day");
    return Array.from({ length: Math.min(catalog.maxAdvanceDays, 14) }, (_, index) => start.plus({ days: index }));
  }, [catalog.maxAdvanceDays, catalog.timezone]);

  useEffect(() => {
    if (current.status !== "confirmed") return;
    const params = new URLSearchParams({ serviceId: current.serviceId, date });
    if (current.staffId) params.set("staffId", current.staffId);
    if (current.resourceId) params.set("resourceId", current.resourceId);
    fetch(`/api/v1/public/tenants/${tenant.slug}/availability?${params.toString()}`)
      .then(async (response) => {
        const body = await response.json();
        if (response.ok) setSlots(body.slots ?? []);
      })
      .catch(() => undefined);
  }, [current.resourceId, current.serviceId, current.staffId, current.status, date, tenant.slug]);

  async function cancel() {
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`/api/v1/public/appointments/${encodeURIComponent(token)}/cancel`, { method: "POST" });
      const body = await response.json();
      if (!response.ok) {
        setError(body.error?.message ?? "No se pudo cancelar.");
        return;
      }
      setCurrent(body);
    } finally {
      setBusy(false);
    }
  }

  async function reschedule(start: string) {
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`/api/v1/public/appointments/${encodeURIComponent(token)}/reschedule`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ start }),
      });
      const body = await response.json();
      if (!response.ok) {
        setError(body.error?.message ?? "No se pudo reprogramar.");
        return;
      }
      setCurrent(body);
    } finally {
      setBusy(false);
    }
  }

  const when = formatWhen(current.start ?? current.preferredStart, tenant.timezone);

  return (
    <section className="min-w-0 rounded-3xl bg-white p-5 shadow-sm" data-testid="manage-appointment">
      <p className="text-sm font-medium" style={{ color: tenant.branding.accent }}>
        {current.status === "cancelled"
          ? "Turno cancelado"
          : current.status === "requested"
            ? "Pedido pendiente"
            : "Tu turno"}
      </p>
      <h1 className="mt-2 text-2xl font-semibold">{tenant.name}</h1>
      <dl className="mt-5 space-y-3">
        <div>
          <dt className="text-sm opacity-70">Servicio</dt>
          <dd className="font-medium">{current.serviceName}</dd>
        </div>
        <div>
          <dt className="text-sm opacity-70">{catalog.attendantLabel}</dt>
          <dd className="font-medium">{current.attendantName}</dd>
        </div>
        <div>
          <dt className="text-sm opacity-70">Fecha</dt>
          <dd className="font-medium">{when.date}</dd>
        </div>
        {when.time ? (
          <div>
            <dt className="text-sm opacity-70">Hora</dt>
            <dd className="font-medium">{when.time}</dd>
          </div>
        ) : null}
        <div>
          <dt className="text-sm opacity-70">Precio</dt>
          <dd className="font-medium">{formatPrice(current.priceMinor, current.currency)}</dd>
        </div>
      </dl>

      {current.status === "confirmed" || current.status === "requested" ? (
        <button
          type="button"
          disabled={busy}
          onClick={() => void cancel()}
          className="mt-6 min-h-12 w-full rounded-2xl text-base font-semibold text-white"
          style={{ background: tenant.branding.primary }}
        >
          Cancelar turno
        </button>
      ) : null}

      {current.status === "confirmed" ? (
        <div className="mt-8">
          <h2 className="text-sm font-semibold uppercase tracking-wide opacity-70">Reprogramar</h2>
          <div className="mt-3 flex w-full max-w-full gap-2 overflow-x-auto pb-2">
            {days.map((day) => {
              const iso = day.toISODate() ?? "";
              return (
                <button
                  key={iso}
                  type="button"
                  onClick={() => setDate(iso)}
                  className="min-h-11 min-w-16 shrink-0 rounded-2xl px-3 py-2"
                  style={{
                    background: iso === date ? tenant.branding.primary : tenant.branding.background,
                    color: iso === date ? "white" : tenant.branding.primary,
                  }}
                >
                  {day.toFormat("d/M")}
                </button>
              );
            })}
          </div>
          <div className="mt-3 grid grid-cols-3 gap-2">
            {slots.map((slot) => (
              <button
                key={slot.start}
                type="button"
                disabled={busy}
                onClick={() => void reschedule(slot.start)}
                className="min-h-11 rounded-2xl font-medium"
                style={{ background: tenant.branding.background, color: tenant.branding.primary }}
              >
                {slot.label}
              </button>
            ))}
          </div>
        </div>
      ) : null}
      {error ? <p className="mt-4 text-sm">{error}</p> : null}
    </section>
  );
}
