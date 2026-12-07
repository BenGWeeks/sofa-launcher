<script lang="ts">
  import { formatSats, piggyTheme, type PiggyWallet } from '@shared/piggy';
  import { themeArt } from './art';

  /** One wallet as a small card, in its theme (the mobile app's wallet card, for the TV). */
  let { wallet, index, focused = false, onclick }: { wallet: PiggyWallet; index: number; focused?: boolean; onclick?: () => void } = $props();
  const theme = $derived(piggyTheme(wallet.theme));
</script>

<button class="card" class:focused tabindex="-1" {onclick} style:--from={theme.from} style:--to={theme.to} style:--accent-c={theme.accent}>
  <img class="art" src={themeArt(wallet.theme)} alt="" />
  {#if index < 9}<span class="n">{index + 1}</span>{/if}
  <span class="name">{wallet.name}</span>
  <span class="balance">
    {#if wallet.balanceSats !== null}<b>{formatSats(wallet.balanceSats)}</b> sats{:else if wallet.status === 'error'}Can’t read{:else}Loading…{/if}
    {#if wallet.status === 'error'}<i class="warn" title={wallet.error}>!</i>{/if}
  </span>
</button>

<style>
  .card { all: unset; position: relative; display: flex; flex-direction: column; justify-content: flex-end; gap: 0.2rem; box-sizing: border-box;
          width: 18rem; height: 9.5rem; padding: 1rem 1.2rem; border-radius: 1.2rem; overflow: hidden; color: #fff; cursor: pointer;
          background: linear-gradient(135deg, var(--from), var(--to)); box-shadow: 0 0.6rem 1.4rem rgba(20, 0, 40, 0.35);
          transition: transform 0.15s ease, box-shadow 0.15s ease; }
  .card.focused { transform: scale(1.08); box-shadow: 0 0 0 0.3rem var(--focus-ring), 0 0 2rem var(--accent-glow), 0 0.8rem 1.6rem rgba(20, 0, 40, 0.45); }
  .art { position: absolute; right: -1rem; top: -0.8rem; width: 9rem; height: 9rem; object-fit: contain; opacity: 0.8; pointer-events: none; }
  .n { position: absolute; left: 0.9rem; top: 0.7rem; min-width: 2rem; height: 2rem; border-radius: 0.5rem; display: grid; place-items: center;
       background: rgba(0, 0, 0, 0.3); font-size: var(--text-min); font-weight: 700; }
  .name, .balance { position: relative; text-shadow: 0 0.1rem 0.4rem rgba(0, 0, 0, 0.55); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .name { font-size: 1.7rem; font-weight: 700; }
  .balance { font-size: var(--text-min); display: flex; align-items: center; gap: 0.4rem; }
  .balance b { font-size: 1.5rem; color: var(--accent-c); }
  .warn { font-style: normal; display: inline-grid; place-items: center; width: 1.7rem; height: 1.7rem; border-radius: 50%; background: #ff5b5b; color: #fff; font-weight: 800; font-size: var(--text-min); }
</style>
