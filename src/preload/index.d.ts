import type { SofaApi } from '@shared/types';
import type { ContainersApi } from '@shared/containers';
import type { PiggyApi } from '@shared/piggy';
declare global {
  interface Window {
    sofa: SofaApi;
    sofaContainers: ContainersApi;
    sofaPiggy: PiggyApi;
  }
}
export {};
