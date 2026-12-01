import type { DesktopUpdate } from '../shared.js';

type DownloadedUpdate =
  { phase: 'manual'; reveal(): void } | { phase: 'ready'; install(onError: (error: unknown) => void): void };

export interface UpdateOffer {
  version: string;
  download(progress: (percent: number) => void): Promise<DownloadedUpdate | null>;
}

export type FindUpdate = (version: string) => Promise<UpdateOffer | undefined>;

export function createUpdateController(version: string, find?: FindUpdate) {
  let state: DesktopUpdate = { version, phase: 'idle' };
  let offer: UpdateOffer | undefined;
  let downloaded: DownloadedUpdate | null = null;

  function fail(error: unknown) {
    state = { version, phase: 'error', error: error instanceof Error ? error.message : String(error) };
    offer = undefined;
    downloaded = null;
  }

  return {
    status: () => state,
    async check() {
      if (!find || !['idle', 'current', 'error'].includes(state.phase)) return state;
      state = { version, phase: 'checking' };
      try {
        offer = await find(version);
        state = offer
          ? { version, phase: 'available', nextVersion: offer.version }
          : { version, phase: 'current' };
      } catch (error) {
        fail(error);
      }
      return state;
    },
    async download() {
      if (state.phase !== 'available' || !offer) return state;
      const nextVersion = offer.version;
      state = { version, nextVersion, phase: 'downloading', percent: 0 };
      let active = true;
      try {
        downloaded = await offer.download((percent) => {
          if (active) state = { ...state, percent: Math.round(percent) };
        });
        state = { version, nextVersion, phase: downloaded?.phase ?? 'available' };
      } catch (error) {
        fail(error);
      } finally {
        active = false;
      }
      return state;
    },
    reveal() {
      if (downloaded?.phase === 'manual') downloaded.reveal();
    },
    install() {
      if (state.phase !== 'ready' || downloaded?.phase !== 'ready') throw Error('请先下载更新。');
      const installer = downloaded;
      state = { ...state, phase: 'installing' };
      try {
        installer.install((error) => {
          if (downloaded === installer && state.phase === 'installing') fail(error);
        });
      } catch (error) {
        fail(error);
        throw error;
      }
    },
  };
}
