<script lang="ts">
  import { onMount } from 'svelte';
  import { followAppearanceState } from './appearance';
  import { DEFAULT_BACKGROUND } from '@shared/backgrounds';
  import type { Background, MicrophoneState, ScreenState, Theme, TileState, VoiceTranscripts, WakeWord } from '@shared/types';
  import { BROWSER_NAMES, type BrowserChoice, type BrowserState } from '@shared/browsers';
  import Menu from './Menu.svelte';
  import BackgroundPicker from './BackgroundPicker.svelte';
  import EditHome from './EditHome.svelte';
  import CloseApps from './CloseApps.svelte';
  import CloseButton from './CloseButton.svelte';
  import { untrack } from 'svelte';

  let { apps = [], onchoose, onclose, initial }: {
    /** Home's tiles: Close apps… shows each running app's picture. */
    apps?: TileState[];
    onchoose: (id: 'button-test' | 'guide' | 'about') => void;
    onclose: () => void;
    /** Open a sub-screen straight away (screenshots). */
    initial?: 'edit-home';
  } = $props();
  const MIC_ICON = 'M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5 11a7 7 0 0 0 14 0M12 18v3M8 21h8';
  let microphone = $state<MicrophoneState | null>(null);
  /** One line in a Settings entry; Settings → Microphone has the whole description. */
  const brief = (text: string) => (text.length > 56 ? `${text.slice(0, 55).trimEnd()}…` : text);
  const options = $derived([
    { id: 'close-apps', icon: 'M4 5h16M4 12h16M4 19h9M16 16l5 5M21 16l-5 5', label: 'Close apps…', hint: 'Close apps still running behind Home' },
    { id: 'button-test', icon: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z', label: 'Button test', hint: 'Check every remote button' },
    { id: 'guide', remoteIcon: 'info', icon: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM12 16v-4M12 8h.01', label: 'Remote guide', hint: 'What each button does' },
    { id: 'theme', icon: 'M12 3a9 9 0 1 0 9 9c0-2-4-1-4-4s-3-5-5-5z', label: 'Theme', hint: 'KnowAll green / Nodie orange' },
    { id: 'background', icon: 'M3 5h18v14H3zM3 16l5-5 4 4 3-3 6 6', label: 'Background', hint: 'Home screen backdrop' },
    { id: 'browser', icon: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM2 12h20M12 2c-6 6-6 14 0 20 6-6 6-14 0-20z', label: 'Browser', hint: 'Browser for web apps' },
    { id: 'screen', icon: 'M3 4h18v12H3zM8 20h8M12 16v4', label: 'Screen', hint: 'Which screen Sofa appears on' },
    { id: 'about', icon: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3M12 17h.01', label: 'About' },
    { id: 'quit', remoteIcon: 'power', icon: 'M18.4 6.6a9 9 0 1 1-12.8 0M12 2v10', label: 'Quit completely', hint: 'Home won’t bring it back until you restart it' },
    { id: 'edit-home', icon: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM16.5 13v7M13 16.5h7', label: 'Edit home screen', hint: 'Show or hide apps, games and cameras' },
    { id: 'clear-history', icon: 'M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5M12 7v5l3 2', label: 'Clear watch history', hint: 'Forget what has been played' },
    { id: 'microphone', icon: MIC_ICON, label: 'Microphone', hint: microphone ? brief(microphone.description) : 'What Record listens with' },
    { id: 'wake-word', icon: 'M12 4a7 7 0 0 0-7 7v3a2 2 0 0 0 2 2h1v-5H5M12 4a7 7 0 0 1 7 7v3a2 2 0 0 1-2 2h-1v-5h3M16 16v1a3 3 0 0 1-3 3h-1', label: 'Hey Nodie', hint: 'When Sofa listens for her name' },
  ] as const);

  const confirmOptions = [
    { id: 'cancel', remoteIcon: 'back', icon: 'M9 14L4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3', label: 'Cancel' },
    { id: 'quit', remoteIcon: 'power', icon: 'M18.4 6.6a9 9 0 1 1-12.8 0M12 2v10', label: 'Quit completely', hint: 'The remote can’t reopen it until you log in again' },
  ] as const;
  let browserMenu = $state(false);
  let browserError = $state(false);
  let browsers = $state<BrowserState>({ choice: 'default', installed: [], defaultBrowser: null });
  onMount(() => { void window.sofa.browsers().then((state) => { browsers = state; }); });
  const browserOptions = $derived([
    { id: 'default', icon: browsers.choice === 'default' ? 'M5 12l4 4L19 6' : '', selected: browsers.choice === 'default', label: `System default (${browsers.defaultBrowser ? BROWSER_NAMES[browsers.defaultBrowser] : 'No browser found'})` },
    ...browsers.installed.map((id) => ({ id, icon: browsers.choice === id ? 'M5 12l4 4L19 6' : '', selected: browsers.choice === id, label: BROWSER_NAMES[id] })),
  ]);
  async function chooseBrowser(id: string) {
    try {
      await window.sofa.setBrowser(id as BrowserChoice);
      browsers = await window.sofa.browsers();
      browserMenu = false;
      browserError = false;
    } catch { browserError = true; }
  }
  let microphoneMenu = $state(false);
  let microphoneError = $state(false);
  const readMicrophone = async () => { try { microphone = await window.sofa.microphone(); } catch { /* stays as it was */ } };
  onMount(() => { void readMicrophone(); });
  const microphoneOptions = $derived([
    { id: 'used', info: true, icon: MIC_ICON, label: 'Microphone', hint: microphone?.description ?? 'Default microphone' },
    {
      id: 'echo-cancel', icon: microphone?.available && microphone.echoCancel ? 'M5 12l4 4L19 6' : '', label: 'Echo cancelling',
      selected: !!microphone?.available && microphone.echoCancel, disabled: !microphone?.available,
      hint: !microphone?.available ? 'Not available' : microphone.echoCancel ? 'On' : 'Off',
    },
  ]);
  /** OK on Echo cancelling: the other way round, kept in config.toml; the row above then names the microphone now used. */
  async function toggleEchoCancel() {
    if (!microphone?.available) return;
    try {
      await window.sofa.setEchoCancel(!microphone.echoCancel);
      microphone = await window.sofa.microphone();
      microphoneError = false;
    } catch { microphoneError = true; }
  }
  let screenMenu = $state(false);
  /** Counts Settings choices: a screen list that arrives after another choice is ignored. */
  let choiceCount = 0;
  let screenError = $state(false);
  let screens = $state<ScreenState>({ choice: 'auto', screens: [] });
  const TICK = 'M5 12l4 4L19 6';
  const screenOptions = $derived.by(() => {
    const primary = screens.screens.find((s) => s.primary);
    const options = [
      { id: 'auto', icon: screens.choice === 'auto' ? TICK : '', selected: screens.choice === 'auto', label: 'Automatic', hint: `The primary screen${primary ? ` (${primary.name})` : ''}` },
      ...screens.screens.map((s) => ({
        id: s.name, icon: screens.choice === s.name ? TICK : '', selected: screens.choice === s.name,
        label: s.builtIn ? 'Built-in screen' : s.name,
        hint: `${s.builtIn ? `${s.name} · ` : ''}${s.width}×${s.height}${s.current ? ' · Sofa is here' : ''}`,
      })),
    ];
    // A chosen screen that is unplugged stays in the list, so it can be seen and changed.
    if (screens.choice !== 'auto' && !screens.screens.some((s) => s.name === screens.choice)) {
      options.push({ id: screens.choice, icon: TICK, selected: true, label: screens.choice, hint: 'Not plugged in: Sofa is on the primary screen' });
    }
    return options;
  });
  async function openScreens() {
    const request = choiceCount;
    try { screens = await window.sofa.screens(); } catch { /* the list stays as it was */ }
    if (request !== choiceCount) return;
    screenMenu = true;
  }
  /** Closes the whole menu on success: Home has moved, and is in full view on its new screen. */
  async function chooseScreen(id: string) {
    try {
      await window.sofa.setScreen(id);
      screenError = false;
      screenMenu = false;
      onclose();
    } catch { screenError = true; }
  }
  let themeMenu = $state(false);
  let theme = $state<Theme>('knowall');
  let themeError = $state(false);
  let backgroundMenu = $state(false);
  let background = $state<Background>(DEFAULT_BACKGROUND);
  let backgroundError = $state(false);
  onMount(() => followAppearanceState(window.sofa, (state) => { theme = state.theme; background = state.background; }));
  const themeOptions = $derived([
    { id: 'knowall', icon: theme === 'knowall' ? 'M5 12l4 4L19 6' : '', selected: theme === 'knowall', label: 'KnowAll green', hint: theme === 'knowall' ? 'Current theme' : undefined },
    { id: 'nodie', icon: theme === 'nodie' ? 'M5 12l4 4L19 6' : '', selected: theme === 'nodie', label: 'Nodie orange', hint: theme === 'nodie' ? 'Current theme' : undefined },
  ]);
  async function chooseTheme(id: string) {
    try {
      await window.sofa.setTheme(id as Theme);
      theme = id as Theme;
      themeMenu = false;
      themeError = false;
    } catch { themeError = true; }
  }
  /** Closes the whole menu on success, so the new backdrop is in full view. */
  async function chooseBackground(id: Background) {
    try {
      await window.sofa.setBackground(id);
      background = id;
      backgroundError = false;
      backgroundMenu = false;
      onclose();
    } catch { backgroundError = true; }
  }
  // ---- "Hey Nodie" ----
  let wakeMenu = $state(false);
  let wakeWord = $state<WakeWord>('home');
  let wakeError = $state(false);
  const wakeChoices: { id: WakeWord; label: string; hint: string }[] = [
    { id: 'off', label: 'Off', hint: 'The microphone opens only when you press Record' },
    { id: 'home', label: 'Home only', hint: 'Listens on this home screen, never over an app' },
    { id: 'always', label: 'Always', hint: 'Listens over apps too' },
  ];
  // ---- the transcript of what she hears (voice_transcripts): the setting only, never what was said ----
  const TRANSCRIPT_ICON = 'M6 3h9l4 4v14H6zM14 3v5h5M9 12h7M9 16h7';
  let transcripts = $state<VoiceTranscripts>('off');
  let transcriptMenu = $state(false);
  let transcriptError = $state(false);
  /** Where the Hey Nodie list starts highlighted: back on the transcript row after choosing a period. */
  let wakeFocus = $state(0);
  const transcriptLabel = (value: VoiceTranscripts) => (value === 'off' ? 'Off' : value === 24 ? '24 hours' : value === 168 ? '7 days' : `${value} hours`);
  const transcriptChoices: { id: string; value: VoiceTranscripts; label: string; hint: string }[] = [
    { id: 'off', value: 'off', label: 'Off', hint: 'Nothing Nodie hears is kept' },
    { id: '24', value: 24, label: '24 hours', hint: 'What she heard and replied, for a day' },
    { id: '168', value: 168, label: '7 days', hint: 'What she heard and replied, for a week' },
  ];
  const transcriptOptions = $derived.by(() => {
    const options = transcriptChoices.map((o) => ({ id: o.id, label: o.label, hint: o.hint, icon: transcripts === o.value ? TICK : '', selected: transcripts === o.value }));
    // A period set in config.toml that is not one of these stays in the list, so it can be seen and changed.
    if (!transcriptChoices.some((o) => o.value === transcripts)) options.push({ id: String(transcripts), label: transcriptLabel(transcripts), hint: 'Set in config.toml', icon: TICK, selected: true });
    return options;
  });
  const wakeOptions = $derived([
    ...wakeChoices.map((o) => ({ ...o, icon: wakeWord === o.id ? TICK : '', selected: wakeWord === o.id })),
    { id: 'transcripts', icon: TRANSCRIPT_ICON, label: 'Keep a transcript of what Nodie hears', hint: transcriptLabel(transcripts) },
  ]);
  async function openWakeWord() {
    const request = choiceCount;
    try { wakeWord = await window.sofa.wakeWord(); } catch { /* shown as it was */ }
    try { transcripts = await window.sofa.voiceTranscripts(); } catch { /* shown as it was */ }
    if (request !== choiceCount) return;
    wakeFocus = Math.max(0, wakeChoices.findIndex((o) => o.id === wakeWord));
    wakeMenu = true;
  }
  async function chooseTranscripts(id: string) {
    const value: VoiceTranscripts = id === 'off' ? 'off' : Number(id);
    try {
      await window.sofa.setVoiceTranscripts(value);
      transcripts = value;
      transcriptMenu = false;
      transcriptError = false;
    } catch { transcriptError = true; }
  }
  async function chooseWakeWord(id: string) {
    if (id === 'transcripts') {
      wakeFocus = wakeOptions.findIndex((o) => o.id === 'transcripts');
      transcriptMenu = true;
      return;
    }
    try {
      await window.sofa.setWakeWord(id as WakeWord);
      wakeWord = id as WakeWord;
      wakeMenu = false;
      wakeError = false;
    } catch { wakeError = true; }
  }
  let confirmQuit = $state(false);
  /** Close apps…: the same list as the slide-up menu's, here on Home. */
  let closeApps = $state(false);
  let editHome = $state(untrack(() => initial === 'edit-home'));
  /** Settings reopens on the entry it was left from. */
  let returnFocus = $state(0);

  function choose(id: string) {
    choiceCount += 1;
    returnFocus = options.findIndex((o) => o.id === id);
    if (id === 'browser') return (browserMenu = true);
    if (id === 'screen') return void openScreens();
    if (id === 'microphone') { void readMicrophone(); return (microphoneMenu = true); }
    if (id === 'wake-word') return void openWakeWord();
    if (id === 'theme') return (themeMenu = true);
    if (id === 'background') return (backgroundMenu = true);
    if (id === 'quit') return (confirmQuit = true);
    if (id === 'close-apps') return (closeApps = true);
    if (id === 'clear-history') { onclose(); return void window.sofa.clearWatchHistory().catch(() => undefined); }
    if (id === 'edit-home') { returnFocus = options.findIndex((o) => o.id === id); return (editHome = true); }
    onclose();
    onchoose(id as 'button-test' | 'guide' | 'about');
  }

  function confirm(id: string) {
    if (id === 'quit') void window.sofa.quit();
    else confirmQuit = false;
  }
</script>

{#if browserMenu}
  <Menu title={browserError ? 'Couldn’t save browser. Try again?' : 'Browser'} options={browserOptions} initialFocus={Math.max(0, browserOptions.findIndex((o) => o.id === browsers.choice))} onchoose={(id) => void chooseBrowser(id)} onclose={() => { browserMenu = false; browserError = false; }} />
{:else if screenMenu}
  <Menu title={screenError ? 'Couldn’t save screen. Try again?' : 'Screen'} options={screenOptions} initialFocus={Math.max(0, screenOptions.findIndex((o) => o.id === screens.choice))} onchoose={(id) => void chooseScreen(id)} onclose={() => { screenMenu = false; screenError = false; }} />
{:else if microphoneMenu}
  <Menu title={microphoneError ? 'Couldn’t save microphone. Try again?' : 'Microphone'} options={microphoneOptions} initialFocus={1} note={microphone && !microphone.available ? 'Set up PipeWire echo cancellation to use it' : undefined} onchoose={() => void toggleEchoCancel()} onclose={() => { microphoneMenu = false; microphoneError = false; }} />
{:else if transcriptMenu}
  <Menu title={transcriptError ? 'Couldn’t save. Try again?' : 'Keep a transcript of what Nodie hears'} options={transcriptOptions} initialFocus={Math.max(0, transcriptOptions.findIndex((o) => o.selected))} note="Stored only on this PC, deleted automatically after the period" onchoose={(id) => void chooseTranscripts(id)} onclose={() => { transcriptMenu = false; transcriptError = false; }} />
{:else if wakeMenu}
  <Menu title={wakeError ? 'Couldn’t save. Try again?' : 'Hey Nodie · a dot shows while listening'} options={wakeOptions} initialFocus={wakeFocus} note="Also switch on “Hey Nodie” in Nodie’s Settings → Privacy" onchoose={(id) => void chooseWakeWord(id)} onclose={() => { wakeMenu = false; wakeError = false; }} />
{:else if themeMenu}
  <Menu title={themeError ? 'Couldn’t save theme. Try again?' : 'Theme'} options={themeOptions} initialFocus={theme === 'nodie' ? 1 : 0} onchoose={(id) => void chooseTheme(id)} onclose={() => { themeMenu = false; themeError = false; }} />
{:else if backgroundMenu}
  <BackgroundPicker current={background} error={backgroundError} onchoose={(id) => void chooseBackground(id)} onclose={() => { backgroundMenu = false; backgroundError = false; }} />
{:else if closeApps}
  <!-- Back (or the ✕) returns to Settings, on Close apps…; a click on the dimmed area does too. -->
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <div class="dim" role="dialog" aria-modal="true" aria-label="Close apps" tabindex="-1" onclick={(e) => { if (e.target === e.currentTarget) closeApps = false; }}>
    <div class="close-apps">
      <CloseButton onclick={() => (closeApps = false)} />
      <CloseApps {apps} onback={() => (closeApps = false)} backTo="Settings" />
    </div>
  </div>
{:else if editHome}
  <EditHome onclose={() => (editHome = false)} />
{:else if confirmQuit}
  <Menu title="Quit Sofa Launcher?" options={confirmOptions} onchoose={confirm} onclose={() => (confirmQuit = false)} initialFocus={0} />
{:else}
  <Menu title="Settings" initialFocus={returnFocus} {options} onchoose={choose} {onclose} />
{/if}

<style>
  /* The same box as Sofa's menus (Menu.svelte), wide enough for a row of the running apps. */
  .dim { position: fixed; inset: 0; background: rgba(3, 4, 6, 0.72); backdrop-filter: blur(0.3rem);
         display: flex; align-items: center; justify-content: center; z-index: 10; }
  .close-apps { position: relative; width: 91rem; max-width: 94vw; border-radius: 1.6rem; padding: 2.4rem 3.4rem 2rem 2.4rem; background: #141922;
                box-shadow: 0 0 0 1px #262e3c, 0 2rem 5rem rgba(0, 0, 0, 0.7); display: flex; flex-direction: column; gap: .5rem; min-height: 22rem; box-sizing: border-box; }
</style>
