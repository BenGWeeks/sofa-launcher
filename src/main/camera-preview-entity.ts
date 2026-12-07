/**
 * Which Home Assistant entity a home-screen camera tile plays: the camera's low-resolution stream
 * where there is one. `preview_entity` in config.toml always wins (see CameraTiles). Otherwise this
 * small guess covers the Reolink integration's naming, where each camera has a high-resolution
 * entity and a low-resolution `…_fluent` one:
 *
 *   camera.barn_clear      → camera.barn_fluent
 *   camera.barn_live_view  → camera.barn_fluent, then camera.barn_live_view_fluent
 *   camera.barn            → camera.barn_fluent
 *   camera.barn_fluent     → itself
 *
 * A candidate counts only if Home Assistant lists it and it isn't unavailable (a disabled entity is
 * not listed at all). With no such sibling the configured entity is used, as before.
 */
export function previewCandidates(entity: string): string[] {
  if (entity.endsWith('_fluent')) return [entity];
  return [...new Set([`${entity.replace(/_(clear|live_view)$/, '')}_fluent`, `${entity}_fluent`])];
}

export function choosePreviewEntity(entity: string, states: ReadonlyMap<string, { state: string }>): string {
  for (const candidate of previewCandidates(entity)) {
    const found = states.get(candidate);
    if (found && found.state !== 'unavailable') return candidate;
  }
  return entity;
}

/** A camera entity's device name: without `camera.` and a trailing `_live_view`, `_fluent`, `_clear` or `_snapshot`. */
const deviceName = (entity: string): string => entity.replace(/^camera\./, '').replace(/_(live_view|fluent|clear|snapshot)$/, '');

/**
 * Which entity a home tile's still comes from. Home Assistant's Ring integration gives each camera
 * a "Live view" entity, which only streams (asked for a still it answers 500), and a "Last
 * recording" one, which serves a picture from the camera's latest recording without waking it:
 *
 *   camera.barn_live_view → camera.barn_last_recording
 *
 * Used when Home Assistant lists it and it isn't unavailable; otherwise the configured entity.
 */
export function stillCandidate(entity: string): string {
  return `camera.${deviceName(entity)}_last_recording`;
}
export function chooseStillEntity(entity: string, states: ReadonlyMap<string, { state: string }>): string {
  const candidate = stillCandidate(entity);
  const found = states.get(candidate);
  return found && found.state !== 'unavailable' ? candidate : entity;
}

/**
 * The battery-level sensor a battery camera's device would have: `sensor.<name>_battery`, where
 * <name> is the camera entity without a trailing `_live_view`, `_fluent`, `_clear` or `_snapshot`
 * (camera.barn_live_view → sensor.barn_battery). A camera with one runs on batteries, and a live
 * tile would keep it awake: its home tile shows stills instead.
 */
export function batterySensor(entity: string): string {
  return `sensor.${deviceName(entity)}_battery`;
}
export function isBatteryCamera(entity: string, batteries: ReadonlySet<string>): boolean {
  return batteries.has(batterySensor(entity));
}
