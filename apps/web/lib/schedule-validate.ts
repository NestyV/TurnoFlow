import { isLocalTime, timeAfter } from "./catalog-access";

export type BreakItem = { start: string; end: string };

export function validateScheduleWindow(
  startLocal: string,
  endLocal: string,
  breaks: BreakItem[],
): Record<string, string[]> | null {
  const fields: Record<string, string[]> = {};
  if (!isLocalTime(startLocal)) fields.startLocal = ["Hora de inicio inválida."];
  if (!isLocalTime(endLocal)) fields.endLocal = ["Hora de fin inválida."];
  if (isLocalTime(startLocal) && isLocalTime(endLocal) && !timeAfter(startLocal, endLocal)) {
    fields.endLocal = ["El horario no puede cruzar medianoche."];
  }
  for (const [index, item] of breaks.entries()) {
    if (!isLocalTime(item.start) || !isLocalTime(item.end) || !timeAfter(item.start, item.end)) {
      fields[`breaks.${index}`] = ["Break inválido."];
    } else if (item.start < startLocal || item.end > endLocal) {
      fields[`breaks.${index}`] = ["El break tiene que caer dentro de la jornada."];
    }
  }
  return Object.keys(fields).length > 0 ? fields : null;
}
