/**
 * #380 T1: venue wall-clock time is a display concern outside playback state.
 * A show start (a UTC instant) and an IANA time zone turn a project tick into
 * the local clock reading; nothing here feeds back into cue times, so daylight
 * saving changes can move a label but never a cue.
 */
import { TICKS_PER_SECOND } from "./ticks";

export interface VenueSchedule { startUtcMs: number; timeZone: string }

/** The UTC instant a project tick plays at, for a show that starts at `startUtcMs`. */
export function venueInstant(schedule: VenueSchedule, tick: number): number {
  return schedule.startUtcMs + Math.floor((tick * 1000) / TICKS_PER_SECOND);
}

/** The local wall-clock reading at a tick, e.g. "02:30:00 BST". */
export function venueClock(schedule: VenueSchedule, tick: number): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone: schedule.timeZone, hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23", timeZoneName: "short" })
    .format(new Date(venueInstant(schedule, tick)));
}
