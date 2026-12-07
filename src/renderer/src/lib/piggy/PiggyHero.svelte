<script lang="ts">
  import { fillLevel, formatSats } from '@shared/piggy';
  import { pigArt } from './art';

  /**
   * The big piggy: the graffiti pig from the Lightning Piggy card, filling up with gold as the
   * balance grows, holding a little Genesis Piggy display (the 3D-printed case's screen) that
   * shows the balance. Coins drop in when a balance arrives or goes up.
   */
  let { sats, walletId, dim = false, still = false }: {
    sats: number | null; walletId: string; dim?: boolean;
    /** No coin shower (screenshots: a picture caught mid-drop looks like a mistake). */
    still?: boolean;
  } = $props();

  const pig = pigArt();
  const level = $derived(fillLevel(sats));
  const digits = $derived(sats === null ? '…' : formatSats(sats));
  /** Long balances shrink to stay on the little screen. */
  const size = $derived(digits.length > 9 ? 0.72 : digits.length > 7 ? 0.86 : 1);

  /** Coins in flight, each with its own key so a new drop restarts the animation. */
  let coins = $state<{ key: number; x: number; delay: number }[]>([]);
  let nextKey = 0;
  let seen: { id: string; sats: number | null } = { id: '', sats: null };
  $effect(() => {
    const was = seen;
    seen = { id: walletId, sats };
    if (still || sats === null || sats <= 0) return;
    // A balance arriving for the first time, or going up: a little shower of coins.
    if (was.id === walletId && was.sats !== null && sats <= was.sats) return;
    const count = was.id === walletId && was.sats !== null ? 4 : 6;
    coins = Array.from({ length: count }, (_, i) => ({ key: nextKey++, x: 40 + ((i * 37) % 14), delay: i * 0.18 }));
    const clear = setTimeout(() => (coins = []), 2600);
    return () => clearTimeout(clear);
  });
</script>

<div class="hero" class:dim style:--level={level} style:--pig="url({pig})">
  <div class="pig" aria-hidden="true">
    <img src={pig} alt="" />
    <!-- The gold, in the shape of the pig: rises from its feet. -->
    <div class="gold"><div class="fill"></div></div>
    <span class="spark s1">✦</span><span class="spark s2">✦</span><span class="spark s3">✦</span>
  </div>
  {#each coins as coin (coin.key)}
    <svg class="coin" style:--x="{coin.x}%" style:--d="{coin.delay}s" viewBox="0 0 40 40" aria-hidden="true">
      <circle cx="20" cy="20" r="18" fill="#FFD700" stroke="#E0A800" stroke-width="3" />
      <circle cx="20" cy="20" r="12.5" fill="none" stroke="#FFF3A6" stroke-width="1.6" opacity="0.8" />
      <path d="M22 8 13 22h6l-2 10 10-15h-6z" fill="#B8860B" />
    </svg>
  {/each}
  <div class="device" role="img" aria-label={sats === null ? 'Balance loading' : `${formatSats(sats)} sats`}>
    <span class="ear left"></span><span class="ear right"></span>
    <div class="screen">
      <span class="digits" style:--size={size}>{digits}</span>
      <span class="unit">sats</span>
    </div>
    <span class="screw tl"></span><span class="screw tr"></span><span class="screw bl"></span><span class="screw br"></span>
  </div>
</div>

<style>
  .hero { position: relative; width: 30rem; height: 29.5rem; flex: none; }
  .hero.dim .device .screen { opacity: 0.6; }
  .pig { position: absolute; inset: 0 0 3.6rem; isolation: isolate; animation: bob 4s ease-in-out infinite; }
  .pig img { width: 100%; height: 100%; object-fit: contain; filter: drop-shadow(0 1.2rem 1.6rem rgba(40, 0, 80, 0.45)); }
  /* The gold layer is masked to the pig's own outline, then blended so the graffiti still shows through. */
  .gold { position: absolute; inset: 0; -webkit-mask: var(--pig) center / contain no-repeat; mask: var(--pig) center / contain no-repeat;
          mix-blend-mode: color; opacity: 0.9; pointer-events: none; }
  /* The pig fills its picture from about 12% (feet) to 88% (ears): the level maps into that band. */
  .fill { position: absolute; left: 0; right: 0; bottom: 0; height: calc((0.12 + var(--level) * 0.76) * 100%);
          background: linear-gradient(to top, #ff9f00, #ffd000 75%, #ffe14d); transition: height 1.6s cubic-bezier(0.2, 0.8, 0.2, 1); }
  .fill::before { content: ''; position: absolute; left: -10%; right: -10%; top: -0.7rem; height: 0.8rem;
                  background: radial-gradient(1.6rem 0.8rem at 50% 100%, #ffe14d 98%, transparent 100%) 0 0 / 3.2rem 0.8rem repeat-x;
                  animation: wave 3s linear infinite; }
  .spark { position: absolute; color: #fff7c2; font-size: 2.2rem; text-shadow: 0 0 1rem #ffd700; animation: twinkle 2.4s ease-in-out infinite; }
  .s1 { left: 6%; top: 18%; } .s2 { right: 8%; top: 8%; animation-delay: 0.8s; font-size: 1.6rem; } .s3 { right: 2%; top: 46%; animation-delay: 1.6s; }
  .coin { position: absolute; left: var(--x); top: -1rem; width: 3.2rem; height: 3.2rem; opacity: 0; z-index: 2;
          animation: drop 1.3s cubic-bezier(0.5, 0, 0.75, 0) var(--d) forwards; filter: drop-shadow(0 0.3rem 0.4rem rgba(0, 0, 0, 0.35)); }

  /* The Genesis Piggy: a 3D-printed case (white PLA, layer lines) with ears, around a little screen. */
  .device { position: absolute; left: 50%; bottom: 0; width: 23rem; transform: translateX(-50%) rotate(-2.5deg); z-index: 3;
            padding: 1.3rem 1.5rem 1.5rem; border-radius: 1.6rem;
            background: repeating-linear-gradient(to bottom, rgba(0, 0, 0, 0.035) 0 1px, transparent 1px 4px), linear-gradient(#fbf8f2, #e7e1d6);
            box-shadow: 0 0.55rem 0 #c9c1b3, 0 1.4rem 2.4rem rgba(30, 0, 60, 0.5); }
  .ear { position: absolute; top: -1.3rem; width: 3.4rem; height: 2.6rem; background: linear-gradient(#fbf8f2, #ece6db); border-radius: 0.8rem 0.8rem 0.3rem 0.3rem; z-index: -1; }
  .ear.left { left: 2.4rem; transform: rotate(-14deg); } .ear.right { right: 2.4rem; transform: rotate(14deg); }
  .screen { display: flex; align-items: baseline; justify-content: center; gap: 0.8rem; padding: 0.9rem 1.2rem 0.8rem; border-radius: 0.8rem;
            background: linear-gradient(160deg, #eef4e6, #d5dfc8); box-shadow: inset 0 0.25rem 0.6rem rgba(0, 0, 0, 0.28); color: #15171a; }
  .digits { font-size: calc(4.8rem * var(--size)); font-weight: 800; letter-spacing: -0.03em; line-height: 1; font-variant-numeric: tabular-nums; }
  .unit { font-size: 2rem; font-weight: 700; }
  .screw { position: absolute; width: 0.7rem; height: 0.7rem; border-radius: 50%; background: radial-gradient(circle at 35% 35%, #fff, #b9b1a3); }
  .tl { left: 0.55rem; top: 0.55rem; } .tr { right: 0.55rem; top: 0.55rem; } .bl { left: 0.55rem; bottom: 0.55rem; } .br { right: 0.55rem; bottom: 0.55rem; }

  @keyframes bob { 0%, 100% { transform: translateY(0); } 50% { transform: translateY(-0.7rem); } }
  @keyframes wave { to { background-position: 3.2rem 0; } }
  @keyframes twinkle { 0%, 100% { opacity: 0.25; transform: scale(0.8); } 50% { opacity: 1; transform: scale(1.15); } }
  @keyframes drop { 0% { opacity: 0; transform: translateY(0) rotate(0); } 12% { opacity: 1; } 80% { opacity: 1; } 100% { opacity: 0; transform: translateY(8rem) rotate(200deg); } }
  /* Still: no bobbing, no sparkles, no coins; the gold is simply at its level. */
  @media (prefers-reduced-motion: reduce) {
    .pig, .fill::before, .spark { animation: none !important; }
    .coin { display: none; }
  }
  :global(:root[data-motion="reduce"]) .pig, :global(:root[data-motion="reduce"]) .spark { animation: none !important; }
  :global(:root[data-motion="reduce"]) .coin { display: none; }
</style>
