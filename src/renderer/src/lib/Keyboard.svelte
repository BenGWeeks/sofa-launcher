<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { BACK_KEYS } from './nav';
  import { keyboardRows, moveKeyboardFocus, MIC_FOCUS, type KeyboardPage } from './keyboard-layout';
  import RemoteIcon from './RemoteIcon.svelte';

  /** `demo` pictures the keyboard just after a dictation, for the screenshot. */
  let { demo = false }: { demo?: boolean } = $props();


  let page = $state<KeyboardPage>('letters');
  let text = $state('');
  let focus = $state(0);
  /** The top-row key Up left for the microphone, so Down goes back to it. */
  let micReturn = -1;
  let shift = $state(false);
  let recording = $state(false);
  let busy = $state(false);
  let transcribing = $state(false);
  let status = $state('Select a field in the app first. Input opens this keyboard.');
  let stream: MediaStream | null = null;
  let recorder: MediaRecorder | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  const rows = $derived(keyboardRows(page, shift));
  const keys = $derived(rows.flat());
  const indexFor = (row: number, column: number) => rows.slice(0, row).reduce((sum, keys) => sum + keys.length, 0) + column;

  function releaseMic() {
    clearTimeout(timer);
    stream?.getTracks().forEach((track) => track.stop());
    stream = null;
    recording = false;
    void window.sofa.keyboardMic(false);
  }

  async function microphone() {
    if (recording) { recorder?.stop(); releaseMic(); return; }
    if (busy) return;
    busy = true;
    status = 'Opening microphone…';
    try {
      await window.sofa.keyboardMic(true);
      const capture = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      if (disposed) { capture.getTracks().forEach((track) => track.stop()); return; }
      stream = capture;
      const chunks: Blob[] = [];
      recorder = new MediaRecorder(capture, { mimeType: 'audio/webm' });
      recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
      recorder.onstop = async () => {
        releaseMic();
        if (disposed) return;
        busy = true;
        transcribing = true;
        status = 'Transcribing locally…';
        try {
          const audio = new Uint8Array(await new Blob(chunks, { type: 'audio/webm' }).arrayBuffer());
          const result = await window.sofa.keyboardTranscribe(audio);
          if (disposed) return;
          text = (text ? text + ' ' : '') + result;
          text = text.slice(0, 2000);
          status = result ? 'Press OK to search, or choose Type text to only type the words.' : 'No speech detected. Try again.';
          // One press from here: OK on Search types the words and presses Enter.
          if (result) focus = keys.indexOf('Search');
        } catch { if (!disposed) status = 'Speech unavailable. You can still use the keys below.'; }
        finally { busy = false; transcribing = false; }
      };
      recorder.start();
      recording = true;
      status = 'Listening… press OK on the microphone to stop (maximum 15 seconds).';
      timer = setTimeout(() => { if (recorder?.state === 'recording') recorder.stop(); }, 15000);
    } catch {
      releaseMic();
      status = 'Microphone unavailable. You can still use the keys below.';
    } finally { busy = false; }
  }

  async function choose(index: number) {
    if (index === MIC_FOCUS) { await microphone(); return; }
    const key = keys[index];
    if (!key) return;
    if (key === 'Cancel') { void window.sofa.panelDismiss(); return; }
    if (busy || recording) return;
    switch (key) {
      case 'ABC': page = 'letters'; focus = 0; break;
      case '#+=': page = 'symbols'; focus = 0; break;
      case 'Shift': shift = !shift; break;
      case 'Space': text = (text + ' ').slice(0, 2000); break;
      case 'Delete': text = [...text].slice(0, -1).join(''); break;
      case 'Clear': text = ''; break;
      case 'Type text':
      case 'Search':
        busy = true;
        try { await window.sofa.keyboardType(text, key === 'Search'); }
        catch { status = 'Could not type into the app. Select the field and try again.'; }
        finally { busy = false; }
        break;
      default: text = (text + key).slice(0, 2000);
    }
  }

  function onkeydown(event: KeyboardEvent) {
    if (BACK_KEYS.has(event.key)) { event.preventDefault(); void window.sofa.panelDismiss(); return; }
    if (event.key.startsWith('Arrow')) {
      const next = moveKeyboardFocus(rows, focus, event.key, micReturn);
      if (next === MIC_FOCUS && focus !== MIC_FOCUS) micReturn = focus;
      focus = next;
    }
    else if (event.key === 'Enter' && !event.repeat) void choose(focus);
    else return;
    event.preventDefault();
  }

  onMount(() => {
    if (!demo) return;
    text = 'Snowden NSA encryption pull';
    focus = keys.indexOf('Search');
    status = 'Press OK to search, or choose Type text to only type the words.';
  });

  onDestroy(() => {
    disposed = true;
    if (recorder?.state === 'recording') recorder.stop();
    releaseMic();
  });
</script>

<svelte:window {onkeydown} />
<div class="keyboard">
  <div class="heading"><strong>Keyboard / microphone</strong><span>Arrows select · OK chooses · Up for the microphone · Back cancels</span></div>
  <div class="entry">
    <div class="text" aria-label="Text to type">{text || 'Enter text, or press Up and speak…'}<span class="caret">▏</span></div>
    <button class="mic" class:focused={focus === MIC_FOCUS} class:recording class:transcribing aria-pressed={recording}
      aria-label={recording ? 'Stop listening' : transcribing ? 'Transcribing' : 'Microphone: speak instead of typing'}
      onclick={() => { focus = MIC_FOCUS; void choose(MIC_FOCUS); }}>
      <RemoteIcon name={recording ? 'stop' : 'mic'} />
      <span>{recording ? 'Listening' : transcribing ? 'Working…' : 'Speak'}</span>
    </button>
  </div>
  <div class="keys">
    {#each rows as row, rowIndex}
      <div class="key-row" class:letter-middle={page === 'letters' && rowIndex === 2}>
      {#each row as key, column}
        {@const index = indexFor(rowIndex, column)}
        <button class:space={key === 'Space'} class:action={['Shift', 'Delete', 'ABC', '#+=', 'Type text', 'Search', 'Cancel'].includes(key)} class:focused={index === focus} onclick={() => { focus = index; void choose(index); }}>{key === 'Space' ? 'space' : key === 'Delete' ? '⌫' : key === 'Shift' ? (shift ? '⇧ ON' : '⇧') : key}</button>
      {/each}
      </div>
    {/each}
  </div>
  <p role="status">{status}</p>
</div>

<style>
  .keyboard { display:flex; flex-direction:column; gap:0.65rem; margin-top:auto; padding-bottom:0.4rem; }
  .heading { display:flex; justify-content:space-between; align-items:center; font-size:var(--text-min); }
  .heading span { color:var(--muted); }
  .entry { display:flex; gap:0.6rem; align-items:stretch; }
  .text { flex:1; display:flex; align-items:center; background:#131b26; padding:0.6rem 1rem; border-radius:0.5rem; min-height:3.4rem; font-size:1.5rem; white-space:pre-wrap; overflow:auto; max-height:4rem; overflow-wrap:anywhere; }
  .caret { color:var(--accent); }
  .keys { display:flex; flex-direction:column; gap:0.5rem; }
  .key-row { display:flex; gap:0.4rem; justify-content:center; }
  .letter-middle { padding:0 5%; }
  button { flex:1; background:#e1e4e9; color:#151a22; border:0; border-radius:0.6rem; padding:0.65rem 0.2rem; min-height:2.6rem; font-size:1.3rem; }
  button.action { background:#374254; color:#fff; font-size:var(--text-min); }
  button.space { flex:3; }
  /* The microphone: beside the text box and in the accent colour, so talking is the obvious way in. */
  button.mic { flex:none; display:flex; align-items:center; justify-content:center; gap:0.5rem; min-width:10.5rem; padding:0.4rem 1.2rem;
               background:#131b26; color:var(--accent); font-size:1.25rem; font-weight:600; box-shadow:0 0 0 0.12rem var(--accent) inset; }
  button.mic :global(.remote-icon) { width:2.1rem; height:2.1rem; }
  button.mic.recording { background:var(--accent); color:var(--accent-contrast); animation:listening 1.4s ease-in-out infinite; }
  button.mic.recording :global(.remote-icon) { width:1.5rem; height:1.5rem; }
  button.mic.transcribing { color:var(--muted); box-shadow:0 0 0 0.12rem var(--muted) inset; }
  button.focused { background:var(--accent); color:var(--accent-contrast); outline:0.15rem solid var(--focus-ring); }
  button.mic.focused { outline-offset:0.15rem; box-shadow:none; }
  @keyframes listening { 0%, 100% { box-shadow:0 0 0 0 var(--accent-glow); } 50% { box-shadow:0 0 0 0.7rem transparent; } }
  @media (prefers-reduced-motion: reduce) { button.mic.recording { animation:none; box-shadow:0 0 0 0.3rem var(--accent-glow); } }
  p { margin:0; color:var(--muted); font-size:var(--text-min); }
</style>
