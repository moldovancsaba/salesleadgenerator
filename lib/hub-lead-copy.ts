// How the rest of the app recognises a lead the hub copied in (issue #428). No imports, so any module can use it.

/** Filter: leads the client found or was given itself. */
export const NOT_A_COPY = { 'hubCopy.hub': { $exists: false } } as const;

/**
 * Filter: every lead except copies nobody has worked on, which still stand in Discovered. Research jobs, the weekly
 * deal-size job and stale-lead rules use it, so copying thousands of leads starts nothing by itself.
 */
export const WITHOUT_UNTOUCHED_COPIES = { $nor: [{ 'hubCopy.hub': { $exists: true }, kanbanColumn: 'DISCOVERED' }] };
