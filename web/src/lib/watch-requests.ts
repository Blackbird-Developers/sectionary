// Asking Blimp for a store it does not check weekly yet (BLIMP-80, on Art's form from draft #198 and Buna's request
// routes from BLIMP-79). One customer action, "Add to Watch", in three cases, decided by the server from the store's
// coverage, never by the page:
//   index    the store is not in the library: Art's privacy note, then "Site Indexing Requested"
//   monitor  the store is in the library without weekly checks: the short note, then "Weekly Monitoring Requested"
//   (weekly) the store is checked weekly: the normal add or a confirmed swap, no request at all
// A blocked store, or one a Blimp admin removed, is "unavailable": only WATCH_UNAVAILABLE, no form, no action.
// The request itself and its type live on the server (GET and POST /api/watch/requests); the page keeps nothing.

import type { WatchCoverage, WatchRequestKind } from "@/contracts/api";

export type { WatchRequest, WatchRequestKind, WatchRequestStatus } from "@/contracts/api";

// The two texts for a library store are Art's, kept with his form (draft #198 at 94b7f8a).
export { MONITORING_NOTE, MONITORING_REQUESTED } from "@/components/watch-indexing-request";

/**
 * The kind of request a store's coverage calls for, or null when there is none to make: checked weekly (the normal
 * add), paused, or unavailable. The server decides the kind it saves; this only chooses the form to show first.
 */
export const requestKindFor = (status: WatchCoverage["status"]): WatchRequestKind | null =>
  status === "unknown" ? "index" : status === "library" ? "monitor" : null;
