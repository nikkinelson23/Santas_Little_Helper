/**
 * Seams for future integrations. NONE of these are connected today.
 *
 * Rule: an integration is only "usable" after a real connection AND a live
 * verification call succeeded. Until then the UI must say "Not connected"
 * and nothing may claim an event was synced, a push was sent or a route
 * was planned. Calls to an unverified integration throw.
 */
import type { IsoDate } from "./dates";
import type { Reminder } from "./types";

export type IntegrationId = "google_calendar" | "outlook_calendar" | "web_push" | "route_planning";

export type IntegrationStatus =
  | "not_connected" // nothing set up
  | "connected_unverified" // credentials stored, no successful live test yet
  | "verified" // last live test passed
  | "error"; // last live test or call failed

export interface IntegrationState {
  id: IntegrationId;
  label: string;
  status: IntegrationStatus;
  lastVerifiedAt?: string | null;
  lastError?: string | null;
}

export const INTEGRATION_LABELS: Record<IntegrationId, string> = {
  google_calendar: "Google Calendar",
  outlook_calendar: "Outlook Calendar",
  web_push: "Phone notifications",
  route_planning: "Route planning",
};

export class IntegrationNotConnectedError extends Error {
  constructor(public readonly integration: IntegrationId, status: IntegrationStatus) {
    super(`${INTEGRATION_LABELS[integration]} is ${status.replace("_", " ")}; nothing was sent.`);
    this.name = "IntegrationNotConnectedError";
  }
}

export function isUsable(s: IntegrationState | undefined): boolean {
  return s?.status === "verified";
}

/** What every integration status endpoint returns until proven otherwise. */
export function defaultIntegrationStates(stored: Partial<Record<IntegrationId, IntegrationState>> = {}): IntegrationState[] {
  return (Object.keys(INTEGRATION_LABELS) as IntegrationId[]).map(
    (id) => stored[id] ?? { id, label: INTEGRATION_LABELS[id], status: "not_connected", lastVerifiedAt: null, lastError: null },
  );
}

export function assertUsable(id: IntegrationId, states: IntegrationState[]): void {
  const s = states.find((x) => x.id === id);
  if (!isUsable(s)) throw new IntegrationNotConnectedError(id, s?.status ?? "not_connected");
}

/* ---------------- Calendar (Google, Outlook) ---------------- */

export interface ExternalEvent {
  externalId: string;
  title: string;
  startsOn: IsoDate;
  startTime?: string | null;
  endTime?: string | null;
  location?: string | null;
}

export interface CalendarProvider {
  id: "google_calendar" | "outlook_calendar";
  /** Live call used to move connected_unverified -> verified. */
  verify(): Promise<{ ok: true } | { ok: false; error: string }>;
  /** Import busy blocks/events to avoid planning visits on top of meetings. */
  listEvents(range: { from: IsoDate; to: IsoDate }): Promise<ExternalEvent[]>;
  /** Push a reminder or visit as an event; returns the provider's event id. */
  upsertEvent(r: Pick<Reminder, "id" | "title" | "dueOn" | "dueTime" | "notes">, existingExternalId?: string | null): Promise<string>;
  deleteEvent(externalId: string): Promise<void>;
}

/* ---------------- Push notifications (Web Push on the PWA) ---------------- */

export interface PushMessage {
  title: string;
  body: string;
  url: string; // deep link into the app
  tag: string; // collapses duplicates on the device
}

export interface NotificationProvider {
  id: "web_push";
  verify(): Promise<{ ok: true } | { ok: false; error: string }>;
  send(subscriptionId: string, msg: PushMessage): Promise<void>;
}

/* ---------------- Route planning (optional) ---------------- */

export interface RoutePlanner {
  id: "route_planning";
  verify(): Promise<{ ok: true } | { ok: false; error: string }>;
  optimize(stops: { id: string; lat: number; lng: number }[], start?: { lat: number; lng: number }): Promise<{ order: string[]; totalMinutes: number; totalKm: number }>;
}

/**
 * Registry the API uses. Nothing is registered today; register an
 * implementation only together with a passing verify() and tests.
 */
export class IntegrationRegistry {
  private calendars = new Map<string, CalendarProvider>();
  private push?: NotificationProvider;
  private routes?: RoutePlanner;

  constructor(private readonly states: () => IntegrationState[]) {}

  registerCalendar(p: CalendarProvider) {
    this.calendars.set(p.id, p);
  }
  registerPush(p: NotificationProvider) {
    this.push = p;
  }
  registerRoutes(p: RoutePlanner) {
    this.routes = p;
  }

  calendar(id: CalendarProvider["id"]): CalendarProvider {
    assertUsable(id, this.states());
    const p = this.calendars.get(id);
    if (!p) throw new IntegrationNotConnectedError(id, "not_connected");
    return p;
  }
  pushProvider(): NotificationProvider {
    assertUsable("web_push", this.states());
    if (!this.push) throw new IntegrationNotConnectedError("web_push", "not_connected");
    return this.push;
  }
  routePlanner(): RoutePlanner {
    assertUsable("route_planning", this.states());
    if (!this.routes) throw new IntegrationNotConnectedError("route_planning", "not_connected");
    return this.routes;
  }
}
