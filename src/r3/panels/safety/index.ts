/**
 * What happens after "It's a camera": are you safe, leave first, what to do now, call, who to tell, and "not a camera after
 * all". They come with findPanels ('@/r3/panels/find'); a page without finds can take them alone:
 *
 *   ...safetyPanels({ placeId, nav, onMenu })
 *
 * The page needs a 'find' panel as well: "What to do now" closes to it. The bright page is links.message, the report links.report.
 */
export { safetyPanels, type SafetyPanels } from './panels';
export { dial, useEmergency } from './useEmergency';
export { countryChoices, type Emergency, emergencyOf } from './emergency';
