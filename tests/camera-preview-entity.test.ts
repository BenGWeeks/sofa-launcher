import { describe, expect, it } from 'vitest';
import { batterySensor, chooseStillEntity, choosePreviewEntity, stillCandidate, isBatteryCamera, previewCandidates } from '../src/main/camera-preview-entity';

const states = (...entries: [string, string][]) => new Map(entries.map(([id, state]) => [id, { state }]));

describe('home tile low-resolution entity', () => {
  it('looks for a Reolink-style _fluent sibling', () => {
    expect(previewCandidates('camera.barn_clear')).toEqual(['camera.barn_fluent', 'camera.barn_clear_fluent']);
    expect(previewCandidates('camera.barn_live_view')).toEqual(['camera.barn_fluent', 'camera.barn_live_view_fluent']);
    expect(previewCandidates('camera.barn')).toEqual(['camera.barn_fluent']);
    expect(previewCandidates('camera.reolink_video_doorbell_wifi_fluent')).toEqual(['camera.reolink_video_doorbell_wifi_fluent']);
  });
  it('picks the first sibling Home Assistant lists and that is not unavailable', () => {
    expect(choosePreviewEntity('camera.barn_clear', states(['camera.barn_clear', 'idle'], ['camera.barn_fluent', 'idle']))).toBe('camera.barn_fluent');
    expect(choosePreviewEntity('camera.barn', states(['camera.barn_fluent', 'streaming']))).toBe('camera.barn_fluent');
    expect(choosePreviewEntity('camera.barn_live_view', states(['camera.barn_fluent', 'unavailable'], ['camera.barn_live_view_fluent', 'idle']))).toBe('camera.barn_live_view_fluent');
  });
  it('keeps the configured entity when there is no usable sibling', () => {
    expect(choosePreviewEntity('camera.barn_live_view', states(['camera.barn_live_view', 'idle']))).toBe('camera.barn_live_view');
    expect(choosePreviewEntity('camera.barn', states(['camera.barn_fluent', 'unavailable']))).toBe('camera.barn');
    expect(choosePreviewEntity('camera.barn', states())).toBe('camera.barn');
    // Only whole-suffix siblings: another camera's name is never guessed at.
    expect(choosePreviewEntity('camera.barn', states(['camera.barn_door_fluent', 'idle'], ['camera.fluent', 'idle']))).toBe('camera.barn');
  });
  it('uses an entity that is already the low-resolution one, whatever its state', () => {
    expect(choosePreviewEntity('camera.door_fluent', states(['camera.door_fluent', 'unavailable'], ['camera.door_fluent_fluent', 'idle']))).toBe('camera.door_fluent');
    expect(choosePreviewEntity('camera.door_fluent', states())).toBe('camera.door_fluent');
  });
});

describe('battery camera detection', () => {
  it('names the battery sensor of the camera’s device', () => {
    expect(batterySensor('camera.barn_live_view')).toBe('sensor.barn_battery');
    expect(batterySensor('camera.barn_fluent')).toBe('sensor.barn_battery');
    expect(batterySensor('camera.barn_clear')).toBe('sensor.barn_battery');
    expect(batterySensor('camera.barn_snapshot')).toBe('sensor.barn_battery');
    expect(batterySensor('camera.barn')).toBe('sensor.barn_battery');
    expect(batterySensor('camera.barn_door_live_view')).toBe('sensor.barn_door_battery');
  });
  it('treats a camera as battery-powered only when that sensor exists', () => {
    expect(isBatteryCamera('camera.barn_live_view', new Set(['sensor.barn_battery']))).toBe(true);
    expect(isBatteryCamera('camera.barn_live_view', new Set(['sensor.barn_door_battery', 'sensor.coop_battery']))).toBe(false);
    expect(isBatteryCamera('camera.reolink_video_doorbell_wifi_fluent', new Set())).toBe(false);
  });
});

describe('home tile still entity', () => {
  it('uses a Ring camera\'s Last recording entity when Home Assistant has it', () => {
    expect(stillCandidate('camera.barn_live_view')).toBe('camera.barn_last_recording');
    expect(stillCandidate('camera.coop')).toBe('camera.coop_last_recording');
    expect(chooseStillEntity('camera.barn_live_view', states(['camera.barn_last_recording', 'idle']))).toBe('camera.barn_last_recording');
  });
  it('keeps the configured camera when there is no usable Last recording entity', () => {
    expect(chooseStillEntity('camera.barn_live_view', states())).toBe('camera.barn_live_view');
    expect(chooseStillEntity('camera.barn_live_view', states(['camera.barn_last_recording', 'unavailable']))).toBe('camera.barn_live_view');
  });
});
