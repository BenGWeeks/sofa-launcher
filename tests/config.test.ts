import { describe, expect, it } from 'vitest';
import { ConfigError, DEFAULT_BUTTONS, parseConfig, SEED_CONFIG } from '../src/main/config';
import { BACKGROUND_IDS } from '../src/shared/backgrounds';

describe('parseConfig', () => {
  it('parses the seed config into ten apps in order', () => {
    const c = parseConfig(SEED_CONFIG);
    expect(c.apps.map((a) => a.id)).toEqual(['jellyfin', 'jellyseerr', 'netflix', 'prime', 'youtube', 'homeassistant', 'nodie', 'audible', 'fountain', 'tidal']);
    expect(c.apps.find((a) => a.id === 'homeassistant')?.url).toBe('http://homeassistant.local:8123');
    expect(c.buttons).toEqual(DEFAULT_BUTTONS);
  });

  it('merges catalogue defaults with overrides', () => {
    const c = parseConfig('[[apps]]\nid = "nf"\ncatalogue = "netflix"\nname = "Films"');
    expect(c.apps[0]).toMatchObject({ id: 'nf', name: 'Films', type: 'web', url: 'https://www.netflix.com/browse', wmClass: 'sofa-nf' });
  });

  it('keeps catalogue wmClass for desktop apps', () => {
    const c = parseConfig('[[apps]]\nid = "jellyfin"\ncatalogue = "jellyfin"');
    expect(c.apps[0]?.wmClass).toBe('jellyfin-desktop');
  });

  it('skips hidden apps', () => {
    const c = parseConfig('[[apps]]\nid = "nf"\ncatalogue = "netflix"\nhidden = true');
    expect(c.apps).toEqual([]);
  });

  it('overrides individual buttons', () => {
    const c = parseConfig('[buttons]\nhome = "Ctrl+Alt+Shift+F1"\nback = "Ctrl+Alt+Shift+F2"');
    expect(c.buttons.home).toBe('Ctrl+Alt+Shift+F1');
    expect(c.buttons.power).toBe(DEFAULT_BUTTONS.power);
    expect(c.buttons.back).toBe('Ctrl+Alt+Shift+F2');
  });

  it.each([
    ['http (not https) urls', '[[apps]]\nid = "x"\ntype = "web"\nurl = "http://example.com"'],
    ['javascript: urls', '[[apps]]\nid = "x"\ntype = "web"\nurl = "javascript:alert(1)"'],
    ['web apps without a url', '[[apps]]\nid = "x"\ntype = "web"'],
    ['desktop apps without a command', '[[apps]]\nid = "x"\ntype = "desktop"'],
    ['unknown catalogue entries', '[[apps]]\nid = "x"\ncatalogue = "nope"'],
    ['duplicate ids', '[[apps]]\nid = "x"\ncatalogue = "netflix"\n[[apps]]\nid = "x"\ncatalogue = "prime"'],
    ['ids with odd characters', '[[apps]]\nid = "../evil"\ncatalogue = "netflix"'],
    ['wmClass with regex characters', '[[apps]]\nid = "x"\ntype = "desktop"\ncommand = ["a"]\nwmClass = ".*"'],
    ['unknown keys', '[[apps]]\nid = "x"\ncatalogue = "netflix"\nshell = "rm -rf ~"'],
    ['arbitrary browser paths', '[[apps]]\nid = "x"\ncatalogue = "netflix"\nbrowser = "/tmp/evil"'],
    ['removed homeOpensPanel option', '[ui]\nhomeOpensPanel = true'],
    ['bad TOML', '[[apps'],
  ])('rejects %s', (_label, toml) => {
    expect(() => parseConfig(toml)).toThrow(ConfigError);
  });
});

describe('app lifecycle metadata', () => {
  it('resolves catalogue metadata and explicit overrides', () => {
    const config = parseConfig(SEED_CONFIG);
    expect(config.apps.find((a) => a.id === 'jellyfin')?.flatpak).toBe('org.jellyfin.JellyfinDesktop');
    expect(config.apps.find((a) => a.id === 'nodie')?.keepOnClose).toBeUndefined();
    expect(parseConfig('[[apps]]\nid="n"\ncatalogue="nodie"\nkeepOnClose=false\nflatpak="org.example.App-1"').apps[0])
      .toMatchObject({ keepOnClose: false, flatpak: 'org.example.App-1' });
  });

  it.each(['', 'org.example/App', 'org.example App', 'org.example;kill', 'org.example\\nApp'])('rejects invalid Flatpak id %j', (id) => {
    expect(() => parseConfig(`[[apps]]\nid="x"\ncatalogue="jellyfin"\nflatpak="${id}"`)).toThrow(ConfigError);
  });

  it('requires a boolean keepOnClose', () => {
    expect(() => parseConfig('[[apps]]\nid="x"\ncatalogue="nodie"\nkeepOnClose="true"')).toThrow(ConfigError);
  });
});

describe('Niblie catalogue', () => {
  it('requires an instance URL and preserves the TV view’s own keyboard handling', () => {
    const entry = '[[apps]]\nid="niblie"\ncatalogue="niblie"';
    expect(() => parseConfig(entry)).toThrow('web apps need a url');
    expect(() => parseConfig(`${entry}\nurl="http://niblie.example.com/app/tv"`)).toThrow(ConfigError);
    expect(parseConfig(`${entry}\nurl="https://niblie.example.com/app/tv"`).apps[0]).toMatchObject({ name: 'Niblie', type: 'web', image: 'niblie', remoteNavigation: false });
    expect(parseConfig(`${entry}\nurl="http://127.0.0.1:3000/app/tv"`).apps[0]?.url).toBe('http://127.0.0.1:3000/app/tv');
  });
});

describe('Jellyseerr catalogue', () => {
  it('requires a user-specific HTTPS URL', () => {
    const entry = '[[apps]]\nid="jellyseerr"\ncatalogue="jellyseerr"';
    expect(() => parseConfig(entry)).toThrow('web apps need a url');
    expect(() => parseConfig(`${entry}\nurl="http://requests.example.com"`)).toThrow(ConfigError);
    expect(parseConfig(`${entry}\nurl="https://requests.example.com"`).apps[0]).toMatchObject({
      id: 'jellyseerr', name: 'Jellyseerr', type: 'web', brand: 'jellyseerr', url: 'https://requests.example.com',
    });
  });
});


describe('appearance schema', () => {
  it('defaults to knowall with or without ui', () => {
    expect(parseConfig('').ui.theme).toBe('knowall');
    expect(parseConfig('[ui]\ndefaultBrowser="edge"').ui.theme).toBe('knowall');
    expect(parseConfig(SEED_CONFIG).ui.theme).toBe('knowall');
  });
  it.each(['knowall', 'nodie'])('accepts %s', (theme) => {
    expect(parseConfig(`[ui]\ntheme="${theme}"`).ui.theme).toBe(theme);
  });
  it('defaults the background to midnight and accepts every listed one', () => {
    expect(parseConfig('').ui.background).toBe('midnight');
    expect(parseConfig(SEED_CONFIG).ui.background).toBe('midnight');
    expect(BACKGROUND_IDS).toHaveLength(21);
    expect(BACKGROUND_IDS.slice(12)).toEqual(['pavement-lights', 'glove-and-hat', 'toe-stand', 'moonlit-night', 'stage-lean', 'moonwalk', 'snowy-night', 'fairy-lights', 'tree-glow']);
    for (const id of BACKGROUND_IDS) expect(parseConfig(`[ui]\nbackground="${id}"`).ui.background).toBe(id);
    expect(() => parseConfig('[ui]\nbackground="beach"')).toThrow(ConfigError);
  });
  it('rejects unsupported themes', () => {
    expect(() => parseConfig('[ui]\ntheme="blue"')).toThrow(ConfigError);
  });
});

describe('camera input configuration', () => {
  it('derives one shared connection and separate selectable inputs from the camera inventory', () => {
    const result = parseConfig('[[apps]]\nid="homeassistant"\ncatalogue="homeassistant"\nurl="https://ha.example"\n[[cameras]]\nid="door"\nname="Front door"\nentity="camera.door"');
    expect(result.homeAssistantUrl).toBe('https://ha.example');
    expect(result.apps.slice(-2)).toMatchObject([{id:'all-cameras',type:'camera',entity:'all'},{id:'camera-door',type:'camera',entity:'camera.door'}]);
  });
  it('rejects duplicate entity inputs, invalid entities and missing connection URLs', () => {
    const camera = '[[cameras]]\nid="door"\nname="Door"\nentity="camera.door"';
    expect(() => parseConfig(camera)).toThrow('Home Assistant URL');
    expect(() => parseConfig('[homeAssistant]\nurl="https://ha.example"\n'+camera+'\n[[cameras]]\nid="door2"\nname="Again"\nentity="camera.door"')).toThrow('Duplicate camera');
    expect(() => parseConfig('[homeAssistant]\nurl="https://ha.example"\n'+camera.replace('camera.door','switch.lock'))).toThrow();
  });
  it('accepts an optional preview_entity for the home tile, validated like entity', () => {
    const camera = '[homeAssistant]\nurl="https://ha.example"\n[[cameras]]\nid="door"\nname="Door"\nentity="camera.door"';
    expect(parseConfig(camera).apps.at(-1)).not.toHaveProperty('previewEntity');
    expect(parseConfig(camera + '\npreview_entity="camera.door_fluent"').apps.at(-1)).toMatchObject({ id: 'camera-door', entity: 'camera.door', previewEntity: 'camera.door_fluent' });
    for (const bad of ['"switch.door"', '"camera.Door"', '"camera.door/../x"', '"https://ha.example/api/hls/x"', '""', '7']) {
      expect(() => parseConfig(camera + '\npreview_entity=' + bad)).toThrow();
    }
    expect(parseConfig(camera).apps.at(-1)).not.toHaveProperty('liveTile');
    expect(parseConfig(camera + '\nlive_tile=false').apps.at(-1)).toMatchObject({ liveTile: false });
    expect(parseConfig(camera + '\nlive_tile=true').apps.at(-1)).toMatchObject({ liveTile: true });
    for (const bad of ['"yes"', '1', '"true"']) expect(() => parseConfig(camera + '\nlive_tile=' + bad)).toThrow();
    // Two cameras may share a low-resolution entity; the camera entities themselves stay unique.
    expect(() => parseConfig(camera + '\npreview_entity="camera.sub"\n[[cameras]]\nid="b"\nname="B"\nentity="camera.b"\npreview_entity="camera.sub"')).not.toThrow();
  });
});

describe('games', () => {
  it('puts a catalogue game, or any app marked group = "games", in the Games group', () => {
    const roblox = parseConfig('[[apps]]\nid = "roblox"\ncatalogue = "roblox"').apps[0];
    expect(roblox).toMatchObject({ id: 'roblox', name: 'Roblox', type: 'desktop', group: 'games', flatpak: 'org.vinegarhq.Sober', wmClass: 'org.vinegarhq.Sober' });
    expect(roblox?.command).toEqual(['flatpak', 'run', 'org.vinegarhq.Sober']);
    expect(parseConfig('[[apps]]\nid = "x"\ntype = "desktop"\ncommand = ["supertux2"]\ngroup = "games"').apps[0]?.group).toBe('games');
    expect(parseConfig('[[apps]]\nid = "roblox"\ncatalogue = "roblox"\ngroup = "apps"').apps[0]?.group).toBeUndefined();
    expect(parseConfig(SEED_CONFIG).apps.some((a) => a.group)).toBe(false);
  });

  it('keeps configured games in config order among the apps', () => {
    const c = parseConfig('[[apps]]\nid = "roblox"\ncatalogue = "roblox"\n[[apps]]\nid = "netflix"\ncatalogue = "netflix"\n[[apps]]\nid = "tux"\ntype = "desktop"\ncommand = ["supertux2"]\ngroup = "games"');
    expect(c.apps.filter((a) => a.group === 'games').map((a) => a.id)).toEqual(['roblox', 'tux']);
  });

  it('defaults Steam games on with nothing hidden, and normalises hidden ids', () => {
    expect(parseConfig('').games).toEqual({ enabled: true, hidden: [], fetchArt: true });
    expect(parseConfig(SEED_CONFIG).games).toEqual({ enabled: true, hidden: [], fetchArt: true });
    expect(parseConfig('[games]\nfetchArt = false').games.fetchArt).toBe(false);
    expect(parseConfig('[games]\nenabled = false\nhidden = ["552990", 431960]').games).toEqual({ enabled: false, hidden: ['552990', '431960'], fetchArt: true });
  });

  it.each([
    ['an unknown group', '[[apps]]\nid = "x"\ncatalogue = "netflix"\ngroup = "films"'],
    ['unknown [games] keys', '[games]\nsteamPath = "/tmp"'],
    ['non-numeric hidden ids', '[games]\nhidden = ["../x"]'],
    ['negative hidden ids', '[games]\nhidden = [-1]'],
    ['a non-boolean enabled', '[games]\nenabled = "yes"'],
  ])('rejects %s', (_label, toml) => {
    expect(() => parseConfig(toml)).toThrow(ConfigError);
  });
});

describe('[[apps]] art', () => {
  const app = (extra: string) => parseConfig(`[[apps]]\nid = "invaders"\nname = "Invaders"\ntype = "web"\nurl = "https://example.com/"\ngroup = "games"\n${extra}`).apps[0]!;
  it('gives a web game in the Games row its own picture', () => {
    expect(app('art = "/home/tv/.config/sofa-launcher/tiles/invaders.png"')).toMatchObject({ group: 'games', type: 'web', art: '/home/tv/.config/sofa-launcher/tiles/invaders.png' });
    expect(app('').art).toBeUndefined();
    expect(app('art = "/pictures/Invaders.JPEG"').art).toBe('/pictures/Invaders.JPEG');
  });
  it.each(['art = "invaders.png"', 'art = "~/invaders.png"', 'art = "/tmp/../etc/passwd.png"', 'art = "/tmp/invaders.svg"', 'art = "https://example.com/a.png"', 'art = "/tmp/a\\nb.png"', 'art = "/tmp/./a.png"'])('rejects %s', (extra) => {
    expect(() => app(extra)).toThrow(ConfigError);
  });
});

describe('[[apps]] art on an app that is not a game', () => {
  const web = (extra: string) => parseConfig(`[[apps]]\nid = "plebeian"\nname = "Plebeian Market"\ntype = "web"\nurl = "https://plebeian.market/"\n${extra}`).apps[0]!;
  it('accepts a picture for a web app in the Apps row', () => {
    const a = web('art = "/home/tv/.config/sofa-launcher/tiles/plebeian.png"');
    expect(a.art).toBe('/home/tv/.config/sofa-launcher/tiles/plebeian.png');
    expect(a.group).toBeUndefined();
    expect(web('').art).toBeUndefined();
  });
  it('accepts a picture for a catalogue app, keeping its brand', () => {
    const a = parseConfig('[[apps]]\nid = "netflix"\ncatalogue = "netflix"\nart = "/pictures/n.jpg"').apps[0]!;
    expect(a).toMatchObject({ brand: 'netflix', art: '/pictures/n.jpg' });
  });
  it('still rejects a relative path', () => {
    expect(() => web('art = "plebeian.png"')).toThrow(ConfigError);
  });
});

describe('a catalogue entry used as another kind of app', () => {
  it('keeps the name and look, not how the other kind is started or checked', () => {
    const web = parseConfig('[[apps]]\nid = "jellyfin"\ncatalogue = "jellyfin"\ntype = "web"\nurl = "https://jellyfin.example.com"').apps[0]!;
    expect(web).toMatchObject({ name: 'Jellyfin', type: 'web', url: 'https://jellyfin.example.com', brand: 'jellyfin', wmClass: 'sofa-jellyfin' });
    expect(web.flatpak).toBeUndefined();
    expect(web.command).toBeUndefined();
    const desktop = parseConfig('[[apps]]\nid = "jellyfin"\ncatalogue = "jellyfin"').apps[0]!;
    expect(desktop).toMatchObject({ type: 'desktop', flatpak: 'org.jellyfin.JellyfinDesktop', wmClass: 'jellyfin-desktop' });
  });
});

describe('voice_echo_cancel', () => {
  it('is on unless switched off, and the seed config says how', () => {
    expect(parseConfig('').voiceEchoCancel).toBe(true);
    expect(parseConfig(SEED_CONFIG).voiceEchoCancel).toBe(true);
    expect(parseConfig('voice_echo_cancel = false').voiceEchoCancel).toBe(false);
    expect(parseConfig(SEED_CONFIG.replace('# voice_echo_cancel = false', 'voice_echo_cancel = false')).voiceEchoCancel).toBe(false);
    expect(() => parseConfig('voice_echo_cancel = "off"')).toThrow(ConfigError);
  });
});

describe('wake_word', () => {
  it('is "home" unless set, takes off, home or always, and the seed config says how', () => {
    expect(parseConfig('').wakeWord).toBe('home');
    expect(parseConfig(SEED_CONFIG).wakeWord).toBe('home');
    for (const choice of ['off', 'home', 'always'] as const) expect(parseConfig(`wake_word = "${choice}"`).wakeWord).toBe(choice);
    expect(parseConfig(SEED_CONFIG.replace('# wake_word = "off"', 'wake_word = "off"')).wakeWord).toBe('off');
    expect(() => parseConfig('wake_word = true')).toThrow(ConfigError);
    expect(() => parseConfig('wake_word = "apps"')).toThrow(ConfigError);
  });
});

describe('voice_bar', () => {
  it('is on unless switched off, and the seed config says how', () => {
    expect(parseConfig('').voiceBar).toBe(true);
    expect(parseConfig(SEED_CONFIG).voiceBar).toBe(true);
    expect(parseConfig('voice_bar = false').voiceBar).toBe(false);
    expect(parseConfig(SEED_CONFIG.replace('# voice_bar = false', 'voice_bar = false')).voiceBar).toBe(false);
    expect(() => parseConfig('voice_bar = "yes"')).toThrow(ConfigError);
  });
});

describe('voice_transcripts', () => {
  it('is off unless set, and the seed config says how', () => {
    expect(parseConfig('').voiceTranscriptHours).toBeNull();
    expect(parseConfig(SEED_CONFIG).voiceTranscriptHours).toBeNull();
    expect(parseConfig(SEED_CONFIG).voiceTranscriptsWarning).toBeUndefined();
    expect(parseConfig(SEED_CONFIG.replace('# voice_transcripts = 24', 'voice_transcripts = 24')).voiceTranscriptHours).toBe(24);
  });
  it('takes "off" or a whole number of hours from 1 to 168', () => {
    expect(parseConfig('voice_transcripts = "off"')).toMatchObject({ voiceTranscriptHours: null });
    expect(parseConfig('voice_transcripts = "off"').voiceTranscriptsWarning).toBeUndefined();
    for (const hours of [1, 24, 48, 168]) expect(parseConfig(`voice_transcripts = ${hours}`).voiceTranscriptHours).toBe(hours);
  });
  it('anything else is off, with a warning that does not quote the value, and the rest of the config still loads', () => {
    for (const bad of ['0', '169', '-1', '24.5', '1e9', '"24"', '"on"', '"Off"', 'true', '[24]', '{ hours = 24 }', '"secret words"']) {
      const config = parseConfig(`voice_transcripts = ${bad}\n[ui]\ntheme = "nodie"\n`);
      expect(config.voiceTranscriptHours, bad).toBeNull();
      expect(config.voiceTranscriptsWarning, bad).toMatch(/voice_transcripts must be "off" or a whole number of hours from 1 to 168; transcripts are off/);
      expect(config.voiceTranscriptsWarning).not.toContain('secret');
      expect(config.ui.theme).toBe('nodie');
    }
  });
});
