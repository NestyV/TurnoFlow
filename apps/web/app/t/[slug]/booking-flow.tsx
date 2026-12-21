"use client";

import { DateTime } from "luxon";
import { useEffect, useMemo, useState } from "react";
import {
  formatPrice,
  formatWhen,
  newIdempotencyKey,
  type AppointmentView,
  type PublicCatalog,
  type PublicTenant,
  type Slot,
} from "../booking-types";

type AttributeValue = string | boolean | number;

export function BookingFlow({ tenant, catalog }: { tenant: PublicTenant; catalog: PublicCatalog }) {
  const assisted = tenant.bookingMode === "assisted";
  const [serviceId, setServiceId] = useState(catalog.services[0]?.id ?? "");
  const service = catalog.services.find((item) => item.id === serviceId) ?? catalog.services[0];
  const [attributes, setAttributes] = useState<Record<string, AttributeValue>>({});
  const [staffId, setStaffId] = useState<string | null>(null);
  const [resourceId, setResourceId] = useState<string | null>(null);
  const [anyAttendant, setAnyAttendant] = useState(false);
  const [date, setDate] = useState(() => DateTime.now().setZone(catalog.timezone).plus({ days: 1 }).toISODate() ?? "");
  const [slots, setSlots] = useState<Slot[]>([]);
  const [durationMinutes, setDurationMinutes] = useState<number | null>(null);
  const [priceMinor, setPriceMinor] = useState<number | null>(null);
  const [slot, setSlot] = useState<Slot | null>(null);
  const [attendants, setAttendants] = useState<
    { staffId: string | null; resourceId: string | null; staffName: string | null; resourceName: string | null }[]
  >([]);
  const [customerName, setCustomerName] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<AppointmentView | null>(null);

  const days = useMemo(() => {
    const start = DateTime.now().setZone(catalog.timezone).startOf("day");
    return Array.from({ length: Math.min(catalog.maxAdvanceDays, 14) }, (_, index) => start.plus({ days: index }));
  }, [catalog.maxAdvanceDays, catalog.timezone]);

  const needsStaff = service?.assignmentMode !== "resource";
  const needsResource = service?.assignmentMode !== "staff";
  const singleStaff = needsStaff && catalog.staff.length === 1;
  const singleResource = needsResource && catalog.resources.length === 1;
  const canBrowse = catalog.browseByTime;
  const canPick = catalog.allowCustomerPickAttendant && (service?.allowAny || catalog.staff.length + catalog.resources.length > 1);

  useEffect(() => {
    if (singleStaff) setStaffId(catalog.staff[0]?.id ?? null);
    if (singleResource) setResourceId(catalog.resources[0]?.id ?? null);
    if (canBrowse && !singleStaff && !singleResource) setAnyAttendant(true);
  }, [canBrowse, catalog.resources, catalog.staff, singleResource, singleStaff]);

  const attributesReady = (service?.attributes ?? []).every((attr) => !attr.required || attributes[attr.key] !== undefined);

  useEffect(() => {
    if (!service || !date || !attributesReady) {
      setSlots([]);
      return;
    }
    if (!anyAttendant && needsStaff && !staffId && !canBrowse) return;
    if (!anyAttendant && needsResource && !resourceId && !canBrowse) return;
    const params = new URLSearchParams({ serviceId: service.id, date });
    if (Object.keys(attributes).length > 0) params.set("attributes", JSON.stringify(attributes));
    if (!anyAttendant && staffId) params.set("staffId", staffId);
    if (!anyAttendant && resourceId) params.set("resourceId", resourceId);
    let cancelled = false;
    fetch(`/api/v1/public/tenants/${tenant.slug}/availability?${params.toString()}`)
      .then(async (response) => {
        const body = await response.json();
        if (!response.ok) throw new Error(body.error?.message ?? "No se pudieron leer los horarios.");
        if (cancelled) return;
        setSlots(body.slots ?? []);
        setDurationMinutes(body.durationMinutes ?? null);
        setPriceMinor(body.priceMinor ?? null);
        setError("");
      })
      .catch((reason: unknown) => {
        if (!cancelled) setError(reason instanceof Error ? reason.message : "No se pudieron leer los horarios.");
      });
    return () => {
      cancelled = true;
    };
  }, [anyAttendant, attributes, attributesReady, canBrowse, date, needsResource, needsStaff, resourceId, service, staffId, tenant.slug]);

  async function loadAttendants(next: Slot) {
    if (!service || !canBrowse) return;
    const params = new URLSearchParams({ serviceId: service.id, date, start: next.start });
    if (Object.keys(attributes).length > 0) params.set("attributes", JSON.stringify(attributes));
    const response = await fetch(`/api/v1/public/tenants/${tenant.slug}/availability?${params.toString()}`);
    const body = await response.json();
    if (response.ok) setAttendants(body.attendants ?? []);
  }

  async function submit() {
    if (!service) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`/api/v1/public/tenants/${tenant.slug}/appointments`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Idempotency-Key": newIdempotencyKey(),
        },
        body: JSON.stringify({
          serviceId: service.id,
          attributes,
          staffId: anyAttendant ? null : staffId,
          resourceId: anyAttendant ? null : resourceId,
          start: slot?.start,
          customerName,
          customerPhone,
        }),
      });
      const body = await response.json();
      if (!response.ok) {
        setError(body.error?.message ?? "No se pudo completar.");
        return;
      }
      setDone(body);
    } finally {
      setBusy(false);
    }
  }

  if (!tenant.publicBookingEnabled) {
    return (
      <p className="rounded-2xl bg-white/80 p-5 text-base leading-relaxed">
        Este negocio no está tomando reservas nuevas.
      </p>
    );
  }

  if (done) {
    const when = formatWhen(done.start ?? done.preferredStart, tenant.timezone);
    return (
      <section className="min-w-0 rounded-3xl bg-white p-5 shadow-sm" data-testid="confirmation">
        <p className="text-sm font-medium" style={{ color: tenant.branding.accent }}>
          {done.status === "requested" ? "Pedido recibido" : "Turno confirmado"}
        </p>
        <h2 className="mt-2 text-2xl font-semibold">{tenant.name}</h2>
        {done.status === "requested" ? (
          <p className="mt-3 text-base leading-relaxed">El negocio va a asignar quién te atiende y el horario.</p>
        ) : null}
        <dl className="mt-5 space-y-3 text-base">
          <div>
            <dt className="text-sm opacity-70">Servicio</dt>
            <dd className="font-medium">{done.serviceName}</dd>
          </div>
          <div>
            <dt className="text-sm opacity-70">{catalog.attendantLabel}</dt>
            <dd className="font-medium">{done.attendantName}</dd>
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
            <dd className="font-medium">{formatPrice(done.priceMinor, done.currency)}</dd>
          </div>
        </dl>
        <a
          className="mt-6 inline-flex min-h-11 items-center text-sm font-medium underline"
          href={`/t/${tenant.slug}/cita/${done.manageToken}`}
        >
          Ver o cancelar este turno
        </a>
      </section>
    );
  }

  return (
    <div className="grid min-w-0 gap-6 pb-28 md:grid-cols-2 md:pb-8">
      <div className="min-w-0 space-y-6">
        <section>
          <h2 className="text-sm font-semibold uppercase tracking-wide opacity-70">Servicio</h2>
          <div className="mt-3 grid gap-2">
            {catalog.services.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setServiceId(item.id);
                  setAttributes({});
                  setSlot(null);
                }}
                className="min-h-11 rounded-2xl border px-4 py-3 text-left"
                style={{
                  borderColor: item.id === service?.id ? tenant.branding.primary : "transparent",
                  background: item.id === service?.id ? tenant.branding.primary : "white",
                  color: item.id === service?.id ? "white" : tenant.branding.primary,
                }}
              >
                <span className="block font-medium">{item.name}</span>
                <span className="text-sm opacity-80">{item.baseDurationMinutes} min</span>
              </button>
            ))}
          </div>
        </section>

        {service?.attributes.map((attr) => (
          <section key={attr.key}>
            <h2 className="text-sm font-semibold uppercase tracking-wide opacity-70">{attr.key.replaceAll("_", " ")}</h2>
            <div className="mt-3 flex flex-wrap gap-2">
              {attr.valueType === "boolean" ? (
                <>
                  <Choice
                    active={attributes[attr.key] === true}
                    label="Sí"
                    color={tenant.branding.primary}
                    onClick={() => setAttributes((current) => ({ ...current, [attr.key]: true }))}
                  />
                  <Choice
                    active={attributes[attr.key] === false}
                    label="No"
                    color={tenant.branding.primary}
                    onClick={() => setAttributes((current) => ({ ...current, [attr.key]: false }))}
                  />
                </>
              ) : null}
              {attr.valueType === "enum"
                ? attr.options.map((option) => (
                    <Choice
                      key={option.value}
                      active={attributes[attr.key] === option.value}
                      label={option.value}
                      color={tenant.branding.primary}
                      onClick={() => setAttributes((current) => ({ ...current, [attr.key]: option.value }))}
                    />
                  ))
                : null}
              {attr.valueType === "integer" ? (
                <input
                  className="min-h-11 w-28 rounded-2xl border border-black/10 bg-white px-3"
                  type="number"
                  min={attr.minInt ?? undefined}
                  max={attr.maxInt ?? undefined}
                  value={typeof attributes[attr.key] === "number" ? String(attributes[attr.key]) : ""}
                  onChange={(event) =>
                    setAttributes((current) => ({ ...current, [attr.key]: Number(event.target.value) }))
                  }
                />
              ) : null}
            </div>
          </section>
        ))}

        {canPick && !singleStaff && needsStaff ? (
          <section>
            <h2 className="text-sm font-semibold uppercase tracking-wide opacity-70">{catalog.attendantLabel}</h2>
            <div className="mt-3 flex flex-wrap gap-2">
              {canBrowse || service?.allowAny ? (
                <Choice
                  active={anyAttendant}
                  label={canBrowse ? "Ver horarios libres" : "Cualquiera disponible"}
                  color={tenant.branding.primary}
                  onClick={() => {
                    setAnyAttendant(true);
                    setStaffId(null);
                  }}
                />
              ) : null}
              {catalog.staff.map((person) => (
                <Choice
                  key={person.id}
                  active={!anyAttendant && staffId === person.id}
                  label={person.displayName}
                  color={tenant.branding.primary}
                  onClick={() => {
                    setAnyAttendant(false);
                    setStaffId(person.id);
                  }}
                />
              ))}
            </div>
          </section>
        ) : null}

        {canPick && !singleResource && needsResource ? (
          <section>
            <h2 className="text-sm font-semibold uppercase tracking-wide opacity-70">{catalog.attendantLabel}</h2>
            <div className="mt-3 flex flex-wrap gap-2">
              {catalog.resources.map((resource) => (
                <Choice
                  key={resource.id}
                  active={resourceId === resource.id}
                  label={resource.name}
                  color={tenant.branding.primary}
                  onClick={() => setResourceId(resource.id)}
                />
              ))}
            </div>
          </section>
        ) : null}

        <section>
          <h2 className="text-sm font-semibold uppercase tracking-wide opacity-70">Fecha</h2>
          <div className="mt-3 flex w-full max-w-full gap-2 overflow-x-auto pb-2">
            {days.map((day) => {
              const iso = day.toISODate() ?? "";
              const active = iso === date;
              return (
                <button
                  key={iso}
                  type="button"
                  onClick={() => {
                    setDate(iso);
                    setSlot(null);
                  }}
                  className="min-h-11 min-w-16 shrink-0 rounded-2xl px-3 py-2 text-center"
                  style={{
                    background: active ? tenant.branding.primary : "white",
                    color: active ? "white" : tenant.branding.primary,
                  }}
                >
                  <span className="block text-xs uppercase">{day.setLocale("es").toFormat("ccc")}</span>
                  <span className="block text-lg font-semibold">{day.toFormat("d")}</span>
                </button>
              );
            })}
          </div>
        </section>

        <section>
          <h2 className="text-sm font-semibold uppercase tracking-wide opacity-70">Horario</h2>
          <div className="mt-3 grid grid-cols-3 gap-2">
            {slots.map((item) => (
              <button
                key={item.start}
                type="button"
                onClick={() => {
                  setSlot(item);
                  void loadAttendants(item);
                }}
                className="min-h-11 rounded-2xl text-base font-medium"
                style={{
                  background: slot?.start === item.start ? tenant.branding.accent : "white",
                  color: slot?.start === item.start ? "white" : tenant.branding.primary,
                }}
              >
                {item.label}
              </button>
            ))}
          </div>
          {slots.length === 0 ? <p className="mt-3 text-sm opacity-70">No hay horarios para este día.</p> : null}
        </section>

        {canBrowse && slot && attendants.length > 0 ? (
          <section data-testid="attendants-at-time">
            <h2 className="text-sm font-semibold uppercase tracking-wide opacity-70">Quién está libre a esa hora</h2>
            <div className="mt-3 flex flex-wrap gap-2">
              {attendants.map((person) => (
                <Choice
                  key={`${person.staffId}-${person.resourceId}`}
                  active={staffId === person.staffId && resourceId === person.resourceId}
                  label={person.staffName ?? person.resourceName ?? "Disponible"}
                  color={tenant.branding.primary}
                  onClick={() => {
                    setAnyAttendant(false);
                    setStaffId(person.staffId);
                    setResourceId(person.resourceId);
                  }}
                />
              ))}
            </div>
          </section>
        ) : null}

        <section className="space-y-3">
          <h2 className="text-sm font-semibold uppercase tracking-wide opacity-70">Tus datos</h2>
          <input
            className="min-h-11 w-full rounded-2xl border border-black/10 bg-white px-4"
            placeholder="Nombre"
            value={customerName}
            onChange={(event) => setCustomerName(event.target.value)}
          />
          <input
            className="min-h-11 w-full rounded-2xl border border-black/10 bg-white px-4"
            placeholder="Teléfono"
            value={customerPhone}
            onChange={(event) => setCustomerPhone(event.target.value)}
          />
        </section>
        {error ? (
          <p className="rounded-2xl bg-white px-4 py-3 text-sm" data-testid="booking-error">
            {error}
          </p>
        ) : null}
      </div>

      <aside className="hidden rounded-3xl bg-white p-5 md:block">
        <Summary
          tenant={tenant}
          serviceName={service?.name ?? ""}
          durationMinutes={durationMinutes}
          priceMinor={priceMinor}
          slot={slot}
          assisted={assisted}
        />
      </aside>

      <div
        className="fixed inset-x-0 bottom-0 border-t border-black/5 p-4 md:static md:col-span-2 md:border-0 md:p-0"
        style={{ background: tenant.branding.background }}
      >
        <button
          type="button"
          disabled={busy || !customerName || !customerPhone || (!assisted && !slot) || !attributesReady}
          onClick={() => void submit()}
          className="min-h-12 w-full rounded-2xl text-base font-semibold text-white disabled:opacity-50"
          style={{ background: tenant.branding.primary }}
        >
          {tenant.publicCta}
        </button>
      </div>
    </div>
  );
}

function Choice({
  active,
  label,
  color,
  onClick,
}: {
  active: boolean;
  label: string;
  color: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="min-h-11 rounded-2xl px-4 text-sm font-medium"
      style={{ background: active ? color : "white", color: active ? "white" : color }}
    >
      {label}
    </button>
  );
}

function Summary({
  tenant,
  serviceName,
  durationMinutes,
  priceMinor,
  slot,
  assisted,
}: {
  tenant: PublicTenant;
  serviceName: string;
  durationMinutes: number | null;
  priceMinor: number | null;
  slot: Slot | null;
  assisted: boolean;
}) {
  return (
    <div>
      <h2 className="text-lg font-semibold">Resumen</h2>
      <p className="mt-3">{serviceName}</p>
      {durationMinutes ? <p className="text-sm opacity-70">{durationMinutes} min</p> : null}
      {slot ? <p className="mt-2">{slot.label}</p> : <p className="mt-2 opacity-70">{assisted ? "Horario a confirmar" : "Elegí un horario"}</p>}
      {priceMinor !== null ? <p className="mt-2 font-medium">{formatPrice(priceMinor, tenant.currency)}</p> : null}
    </div>
  );
}
