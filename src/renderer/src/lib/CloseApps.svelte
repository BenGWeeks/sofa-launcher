<script lang="ts">
  import { onMount, tick } from 'svelte';
  import type { RunningAppRow, TileState } from '@shared/types';
  import RemoteIcon from './RemoteIcon.svelte';
  import Tile from './Tile.svelte';
  import { BACK_KEYS } from './nav';
  import { Visits, closeStep, pageCloses, confirmingAfterRefresh, focusAfterRefresh, moveCloseFocus, rowNote, sameRow, CloseAppsList, type Confirming } from './close-apps';

  /**
   * "Close apps…": the running apps as main lists them (Nod.ie and keepOnClose apps never are),
   * one row of cards; OK asks "Close X?", OK again closes it. Shown by the slide-up menu over an
   * app and by Home's Menu. Open while it is on screen: the list is read when it appears and with
   * each close, and nothing more is read or shown once it has gone (Back, Home, the panel hidden).
   * `apps`: the tiles, for each row's picture. `onback`: Back. `onhome`: main went Home after
   * closing the app under the slide-up menu. `backTo`: where Back goes, for its hint.
   */
  let { apps, onback, onhome = () => undefined, backTo = 'the menu' }: { apps: TileState[]; onback: () => void; onhome?: () => void; backTo?: string } = $props();

  let rows = $state<RunningAppRow[]>([]);
  /** The list has been read once: until then nothing is shown (not "No apps are running"). */
  let loaded = $state(false);
  /** The first read failed (and none has answered since). */
  let readFailed = $state(false);
  /** The row a close is on its way for (this opening's or an earlier one's), by id and token: it says "Closing…". */
  let closing = $state<Confirming | null>(pageCloses.label);
  let focus = $state(0);
  let confirming = $state<Confirming | null>(null);
  /** A second OK given while another close was on its way: sent once that one is answered, if "Close X?" still shows for it. */
  let queued = $state<Confirming | null>(null);
  /** The app that close was for, for "Close X? after Y closes" (kept until the queued one goes); null if not listed. */
  let waitingFor = $state<string | null>(null);
  /** That close has been answered and the list is being read again before the queued one may go: no close is sent meanwhile. */
  let draining = $state(false);
  /** What a waiting second OK is waiting for, in its row's note. */
  const waitingNote = $derived(waitingFor ? `after ${waitingFor} closes` : draining ? 'checking the list…' : 'after the close under way');
  /** Answers from an earlier opening of the list are dropped. */
  const visits = new Visits();
  function showRows(next: RunningAppRow[]) {
    // "Close X?" goes with its row: dropped if that row has gone or changed, never moved to another.
    confirming = confirmingAfterRefresh(next, confirming);
    if (!sameRow(queued, confirming)) queued = null;
    focus = focusAfterRefresh(next, rows[focus]?.id ?? null, focus);
    rows = next;
    loaded = true;
    readFailed = false;
  }
  /** The list as main reads it: on opening, and with (and a little after) each close. */
  const list = new CloseAppsList(() => window.sofa.runningApps(), showRows, undefined, () => { if (!loaded) readFailed = true; });
  /**
   * The close on its way has been answered (or given up on): its row's note goes. A second OK
   * waiting for it is sent only once the list has been read again after that answer, and only if
   * that read still lists the same row (same token) with "Close X?" still showing for it.
   */
  function whenAnswered(token: number) {
    void pageCloses.whenIdle().then(() => {
      if (!visits.fresh(token) || pageCloses.busy || draining) return;
      closing = null;
      if (!queued) return;
      draining = true;
      void list.readNow().then((answered) => {
        draining = false;
        if (!visits.fresh(token) || pageCloses.busy) return;
        const waiting = queued;
        queued = null;
        // A read that failed confirms nothing: the queued close is dropped, and its "Close X?" with
        // it (an OK now asks again, it never sends on the rows from before).
        if (!answered) { confirming = null; return; }
        const row = rows.find((r) => sameRow(r, waiting));
        if (row && waiting && sameRow(waiting, confirming)) send(row, waiting);
      });
    });
  }
  onMount(() => {
    const token = visits.start();
    list.start();
    // Opened again while a close from an earlier opening is still being answered: that answer is
    // the earlier opening's, so read the list again once it has come, for the app it closed.
    // A close that succeeded gets this opening's usual look again a little later, for a window that lingers.
    // A close given up on (no answer in time) that answers after all: read again for it.
    const offLate = pageCloses.onLateAnswer((answer) => {
      if (!visits.fresh(token)) return;
      list.readNow();
      if (answer.outcome === 'closed') list.afterClosed();
    });
    if (pageCloses.busy) {
      void pageCloses.whenIdle().then((answer) => {
        if (!visits.fresh(token)) return;
        list.readNow();
        if (answer?.outcome === 'closed') list.afterClosed();
      });
      whenAnswered(token);
    }
    return () => { offLate(); visits.end(); list.stop(); };
  });

  function chooseRow() {
    const row = rows[focus];
    // The row being closed says "Closing…": OK on it does nothing more.
    if (!row || (pageCloses.busy && sameRow(row, closing))) return;
    const step = closeStep(row, confirming);
    // The first OK only asks "Close X?", for the snapshot the row was listed with (even while
    // another app is closing: asking sends nothing).
    if ('ask' in step) { confirming = step.ask; queued = null; return; }
    // One close at a time, from this opening or an earlier one: this one goes once that is answered
    // (and the list read again after it, if that is under way: nothing is sent on the rows from before).
    if (pageCloses.busy || draining) {
      if (!queued) {
        queued = confirming;
        waitingFor = rows.find((r) => sameRow(r, closing))?.name ?? null;
        if (pageCloses.busy) whenAnswered(visits.token);
      }
      return;
    }
    send(row, { id: row.id, token: step.close });
  }

  /** The second OK: main closes it only if it is still what the row showed ('changed' otherwise: the list is read again). */
  function send(row: RunningAppRow, confirmed: Confirming) {
    const token = visits.token;
    confirming = null;
    // Its rows are shown if main read them after the list shown (main's stamp), whichever answers first.
    const visit = list.current;
    const sent = pageCloses.run(() => window.sofa.closeRunningApp(row.id, confirmed.token), confirmed);
    if (!sent) return;
    closing = confirmed;
    whenAnswered(token);
    void sent
      .then(({ outcome, home, stamp, rows: after }) => {
        if (!visits.fresh(token)) return;
        if (home) { visits.end(); list.stop(); onhome(); return; }
        list.apply(visit, { stamp, rows: after });
        if (outcome === 'closed') list.afterClosed(); // its window may linger after it was told to close
      })
      // Failed, or not answered in time (main may still be closing it): never left showing a row
      // that may be gone, read the list again. A late answer is not used.
      .catch(() => { if (visits.fresh(token)) list.readNow(); });
  }

  function onkeydown(e: KeyboardEvent) {
    if (e.repeat && !e.key.startsWith('Arrow')) return e.preventDefault();
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const next = moveCloseFocus(focus, e.key, rows.length);
      if (next !== focus) { confirming = null; queued = null; }
      focus = next;
    } else if (e.key === 'Enter') chooseRow();
    else if (BACK_KEYS.has(e.key)) onback();
    else if (!e.key.startsWith('Arrow')) return;
    e.preventDefault();
  }
  $effect(() => {
    const index = focus;
    void tick().then(() => document.querySelectorAll('.running > .running-app')[index]?.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
  });
</script>

<svelte:window {onkeydown} />

<div class="head">
  <span class="title">Close apps<small> · running now</small></span>
  <span class="hints"><span>OK, then OK again, closes · <span class="k"><RemoteIcon name="back" /></span>Back returns to {backTo}</span></span>
</div>
<div class="running" aria-label="Running apps">
  {#each rows as row, i (row.id)}
    {@const tile = apps.find(a => a.id === row.id)}
    {@const note = rowNote(row, confirming, closing, sameRow(queued, confirming) && confirming?.id === row.id ? waitingNote : null)}
    <button class="running-app" class:f={i === focus} class:asking={confirming?.id === row.id} tabindex="-1"
            onclick={() => { if (focus !== i) { confirming = null; queued = null; } focus = i; chooseRow(); }}>
      <span class="running-art">{#if tile}<Tile app={tile} bare />{/if}</span>
      <span class="running-name">{row.name}</span>
      {#if note}<span class="running-note" class:playing={row.playing && confirming?.id !== row.id && !sameRow(row, closing)}>{note}</span>{/if}
    </button>
  {:else}
    {#if loaded}<p class="running-empty">No apps are running.</p>{:else if readFailed}<p class="running-empty">Couldn’t read the running apps.</p>{/if}
  {/each}
</div>

<style>
  .head { display: flex; justify-content: space-between; align-items: baseline; }
  .title { font-size: 1.5rem; font-weight: 600; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .title small { font-size: var(--text-min); font-weight: 400; color: var(--muted); margin-left: 0.3rem; }
  .hints { display: flex; gap: 2rem; font-size: var(--text-min); color: #9aa4b6; white-space: nowrap; flex: none; margin-left: 2rem; }
  .k { display: inline-flex; align-items: center; justify-content: center; min-width: 1.9rem; height: 1.9rem; padding: 0 0.45rem; margin-right: 0.5rem;
       border-radius: 0.45rem; background: #222a38; color: #fff; font-weight: 700; font-size: var(--text-min); vertical-align: middle; }
  /* One row of cards, like the tiles, each with its picture, name and a short note. */
  .running { display:flex; gap:1.2rem; overflow-x:auto; scrollbar-width:none; padding:.9rem .4rem .4rem; flex:1; align-items:flex-start; scroll-padding-inline:.8rem; }
  .running-app { all:unset; flex:none; width:12rem; display:flex; flex-direction:column; gap:.45rem; padding:.7rem; border-radius:1rem; background:#141922; box-shadow:inset 0 0 0 1px #2a3240;
                 transition:transform 120ms, background 120ms; }
  .running-art :global(.slot) { --ts:.62; }
  .running-name { font-size:var(--text-min); font-weight:600; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  .running-note { font-size:var(--text-min); color:var(--muted); line-height:1.2; }
  .running-note.playing { color:var(--accent); }
  .running-app.f { background:#1f2734; transform:scale(1.04); box-shadow:0 0 0 .25rem var(--focus-ring), 0 0 2rem var(--accent-glow); opacity:1; }
  .running-app.asking { background:#3a1418; box-shadow:0 0 0 .25rem #ff5c5c, 0 0 2rem rgba(255, 92, 92, .45); }
  .running-app.asking .running-note { color:#ffd2d2; font-weight:700; }
  .running-empty { font-size:var(--text-min); color:var(--muted); }
</style>
