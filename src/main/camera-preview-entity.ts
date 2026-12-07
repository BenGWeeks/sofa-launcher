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

/**
 * The battery-level sensor a battery camera's device would have: `sensor.<name>_battery`, where
 * <name> is the camera entity without a trailing `_live_view`, `_fluent`, `_clear` or `_snapshot`
 * (camera.barn_live_view → sensor.barn_battery). A camera with one runs on batteries, and a live
 * tile would keep it awake: its home tile shows stills instead.
 */
export function batterySensor(entity: string): string {
  return `sensor.${entity.replace(/^camera\./, '').replace(/_(live_view|fluent|clear|snapshot)$/, '')}_battery`;
}
export function isBatteryCamera(entity: string, batteries: ReadonlySet<string>): boolean {
  return batteries.has(batterySensor(entity));
}
